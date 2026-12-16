import { useCallback, useEffect, useRef, useState } from "react";
import type { ConversationState, Settings, VoiceUtteranceResult } from "@openedith/contracts";
import { apiRequest, describeError, errorCode } from "../lib/api";
import {
  VoiceCapture,
  blobToBase64,
  classifyVoiceError,
  listAudioInputs,
  type AudioDevice,
  type CaptureState,
  type ClassifiedVoiceError,
  type LevelSnapshot,
  type VoiceDiagnosticEntry,
  type VoiceDiagnosticKind,
} from "../lib/voice";

const EMPTY_LEVEL: LevelSnapshot = {
  rms: 0,
  peak: 0,
  noiseFloor: 0.006,
  threshold: 0.02,
  condition: "quiet",
  zeroCrossingRate: 0,
  speaking: false,
  meter: 0,
};

const MAX_DIAGNOSTICS = 24;

export function shouldPauseCapture(state: ConversationState, settings: Settings | null): boolean {
  if (state === "thinking" || state === "transcribing" || state === "executing_tools" || state === "awaiting_confirmation") return true;
  if (state === "speaking" && !settings?.bargeIn) return true;
  return false;
}

/** Voice states in which the microphone should actively capture (or be able to capture). */
export function isCaptureFriendlyState(state: ConversationState): boolean {
  return state === "standby" || state === "disabled" || state === "wake_detected" || state === "listening" || state === "followup_listening" || state === "speaking";
}

function diagnosticKindForState(state: CaptureState): VoiceDiagnosticKind {
  if (state === "transcribing") return "stt";
  if (state === "denied" || state === "unavailable" || state === "error") return "error";
  return "capture";
}

export interface VoiceController {
  micEnabled: boolean;
  state: CaptureState;
  level: LevelSnapshot;
  devices: AudioDevice[];
  error: { code: string; message: string } | null;
  errorInfo: ClassifiedVoiceError | null;
  diagnostics: VoiceDiagnosticEntry[];
  lastHeard: string | null;
  lastWake: VoiceUtteranceResult["wake"] | null;
  start: () => Promise<void>;
  stop: () => void;
  refreshDevices: () => Promise<AudioDevice[]>;
  changeDevice: (deviceId: string) => Promise<void>;
  clearError: () => void;
  clearDiagnostics: () => void;
}

interface UseVoiceOptions {
  settings: Settings | null;
  conversationState: ConversationState;
  patchSettings: (patch: Partial<Settings>) => Promise<unknown>;
  onSpeechStart: () => void | Promise<void>;
  onUtteranceResult: (result: VoiceUtteranceResult) => void | Promise<void>;
  onErrorToast?: (message: string) => void;
}

export function useVoice(options: UseVoiceOptions): VoiceController {
  const [micEnabled, setMicEnabled] = useState(false);
  const [state, setState] = useState<CaptureState>("idle");
  const [level, setLevel] = useState<LevelSnapshot>(EMPTY_LEVEL);
  const [devices, setDevices] = useState<AudioDevice[]>([]);
  const [error, setError] = useState<{ code: string; message: string } | null>(null);
  const [errorInfo, setErrorInfo] = useState<ClassifiedVoiceError | null>(null);
  const [diagnostics, setDiagnostics] = useState<VoiceDiagnosticEntry[]>([]);
  const [lastHeard, setLastHeard] = useState<string | null>(null);
  const [lastWake, setLastWake] = useState<VoiceUtteranceResult["wake"] | null>(null);

  const settingsRef = useRef(options.settings);
  const conversationStateRef = useRef(options.conversationState);
  const patchSettingsRef = useRef(options.patchSettings);
  const onSpeechStartRef = useRef(options.onSpeechStart);
  const onUtteranceResultRef = useRef(options.onUtteranceResult);
  const onErrorToastRef = useRef(options.onErrorToast);
  const captureRef = useRef<VoiceCapture | null>(null);
  const micEnabledRef = useRef(false);
  const busyRef = useRef(false);
  const restartingRef = useRef(false);
  const lastStartFailureAtRef = useRef(0);

  settingsRef.current = options.settings;
  conversationStateRef.current = options.conversationState;
  patchSettingsRef.current = options.patchSettings;
  onSpeechStartRef.current = options.onSpeechStart;
  onUtteranceResultRef.current = options.onUtteranceResult;
  onErrorToastRef.current = options.onErrorToast;

  const pushDiagnostic = useCallback((kind: VoiceDiagnosticKind, message: string) => {
    const entry: VoiceDiagnosticEntry = { at: new Date().toISOString(), kind, message };
    setDiagnostics((current) => [...current.slice(-(MAX_DIAGNOSTICS - 1)), entry]);
  }, []);

  const setEnabledBoth = useCallback((value: boolean) => {
    micEnabledRef.current = value;
    setMicEnabled(value);
  }, []);

  const reportError = useCallback(
    (code: string, message: string): ClassifiedVoiceError => {
      const info = classifyVoiceError(code, message);
      setError({ code, message: info.message });
      setErrorInfo(info);
      pushDiagnostic("error", `${info.title} [${info.category}]: ${info.message}`);
      onErrorToastRef.current?.(`${info.title}: ${info.message}`);
      return info;
    },
    [pushDiagnostic],
  );

  const ensureCapture = useCallback((): VoiceCapture => {
    if (captureRef.current) return captureRef.current;
    const capture = new VoiceCapture({
      getSettings: () => settingsRef.current as Settings,
      onLevel: (next) => setLevel(next),
      onState: (next) => {
        if (busyRef.current && next === "ready") return;
        setState(next);
      },
      onDiagnostic: (entry) => pushDiagnostic(entry.kind, entry.message),
      onSpeechStart: () => {
        void Promise.resolve(onSpeechStartRef.current()).catch(() => undefined);
      },
      onSpeechEnd: (segment) => {
        if (busyRef.current) {
          pushDiagnostic("speech", "Ignored an overlapping utterance while the previous turn is still active.");
          return;
        }
        void (async () => {
          busyRef.current = true;
          // Freeze local VAD for the duration of cloud transcription and request handling.
          captureRef.current?.setPaused(true);
          setState("transcribing");
          pushDiagnostic("stt", `Uploading ${(segment.durationMs / 1000).toFixed(1)} s PCM WAV utterance to cloud speech recognition…`);
          const currentState = conversationStateRef.current;
          const mode = currentState === "standby" || currentState === "disabled" || currentState === "wake_detected" ? "wake" : "command";
          const startedAt = Date.now();
          try {
            const audioBase64 = await blobToBase64(segment.blob);
            const result = await apiRequest<VoiceUtteranceResult>("/api/voice/utterance", {
              method: "POST",
              body: {
                audioBase64,
                mimeType: segment.mimeType || "audio/wav",
                durationMs: Math.round(segment.durationMs),
                mode,
                clientNoise: {
                  condition: segment.noiseCondition,
                  rms: Number(segment.rms.toFixed(4)),
                  noiseFloor: Number(segment.noiseFloor.toFixed(4)),
                },
              },
            });
            const latency = Date.now() - startedAt;
            setError(null);
            setErrorInfo(null);
            setLastHeard(result.text || null);
            setLastWake(result.wake ?? null);
            if (result.turn) {
              pushDiagnostic(
                "task",
                `Turn ${result.turn.status} via ${result.turn.model ?? "free cloud model"} in ${(latency / 1000).toFixed(1)} s · ${result.turn.toolsUsed.length} tool${result.turn.toolsUsed.length === 1 ? "" : "s"}.`,
              );
            } else if (result.wake?.detected) {
              pushDiagnostic("wake", `Wake phrase “${result.wake.matchedPhrase ?? "detected"}” accepted (confidence ${result.wake.confidence.toFixed(2)}). Listening for the request.`);
            } else if (result.text.trim()) {
              pushDiagnostic("wake", `Heard “${result.text.slice(0, 80)}” but no wake phrase matched.`);
            } else {
              pushDiagnostic("stt", "Cloud speech recognition returned an empty transcript.");
            }
            await Promise.resolve(onUtteranceResultRef.current(result));
            const captureNow = captureRef.current;
            if (captureNow?.isActive()) {
              // Use the state returned by this utterance so the mic resumes for follow-up listening
              // even before the parent re-renders with the new conversation state.
              const pause = shouldPauseCapture(result.conversationState, settingsRef.current);
              captureNow.setPaused(pause);
              busyRef.current = false;
              if (micEnabledRef.current) setState(pause ? "processing" : "ready");
              pushDiagnostic(pause ? "capture" : "lifecycle", pause ? "Microphone paused while EDITH handles the turn." : "Microphone ready for follow-up listening.");
            } else {
              busyRef.current = false;
              setState("idle");
            }
          } catch (caught) {
            busyRef.current = false;
            const code = errorCode(caught);
            const message = describeError(caught);
            reportError(code, message);
            const captureNow = captureRef.current;
            if (captureNow?.isActive()) {
              const pause = shouldPauseCapture(conversationStateRef.current, settingsRef.current);
              captureNow.setPaused(pause);
              if (micEnabledRef.current) setState(pause ? "processing" : "ready");
            } else {
              setState("idle");
            }
          }
        })();
      },
      onError: (nextError) => {
        reportError(nextError.code, nextError.message);
      },
    });
    captureRef.current = capture;
    return capture;
  }, [pushDiagnostic, reportError]);

  const refreshDevices = useCallback(async (): Promise<AudioDevice[]> => {
    try {
      const list = await listAudioInputs();
      setDevices(list);
      return list;
    } catch {
      setDevices([]);
      return [];
    }
  }, []);

  const start = useCallback(async () => {
    const currentSettings = settingsRef.current;
    if (!currentSettings) return;
    setError(null);
    setErrorInfo(null);
    setEnabledBoth(true);
    busyRef.current = false;
    lastStartFailureAtRef.current = 0;
    pushDiagnostic("lifecycle", "Starting microphone capture…");
    const capture = ensureCapture();
    const started = await capture.start(currentSettings.microphoneId || "default");
    if (!started) {
      setEnabledBoth(false);
      lastStartFailureAtRef.current = Date.now();
    }
    await refreshDevices();
  }, [ensureCapture, pushDiagnostic, refreshDevices, setEnabledBoth]);

  const stop = useCallback(() => {
    setEnabledBoth(false);
    busyRef.current = false;
    captureRef.current?.stop();
    setState("idle");
    setLevel(EMPTY_LEVEL);
    setLastWake(null);
    pushDiagnostic("lifecycle", "Microphone turned off.");
  }, [pushDiagnostic, setEnabledBoth]);

  const changeDevice = useCallback(
    async (deviceId: string) => {
      setError(null);
      setErrorInfo(null);
      try {
        await patchSettingsRef.current({ microphoneId: deviceId });
      } catch (caught) {
        reportError(errorCode(caught), describeError(caught));
        return;
      }
      pushDiagnostic("device", "Input microphone selection changed.");
      if (micEnabledRef.current) {
        const capture = ensureCapture();
        setState("requesting");
        const started = await capture.start(deviceId);
        if (!started) {
          setEnabledBoth(false);
          lastStartFailureAtRef.current = Date.now();
        }
        await refreshDevices();
      }
    },
    [ensureCapture, pushDiagnostic, refreshDevices, reportError, setEnabledBoth],
  );

  const clearError = useCallback(() => {
    setError(null);
    setErrorInfo(null);
  }, []);

  const clearDiagnostics = useCallback(() => setDiagnostics([]), []);

  // Pause VAD while EDITH is processing a turn; resume afterward when the mic stays enabled.
  useEffect(() => {
    const capture = captureRef.current;
    if (!capture) return;
    const pause = busyRef.current || shouldPauseCapture(options.conversationState, options.settings);
    if (capture.isActive()) {
      capture.setPaused(pause);
      if (!busyRef.current) setState(pause ? "processing" : "ready");
      return;
    }
    // Auto-recover capture when the conversation returns to a listening-friendly state
    // and the user still wants the microphone on (for example after a transient failure).
    if (!micEnabledRef.current || pause || restartingRef.current) return;
    if (!isCaptureFriendlyState(options.conversationState)) return;
    const sinceFailure = Date.now() - lastStartFailureAtRef.current;
    if (lastStartFailureAtRef.current > 0 && sinceFailure < 5000) return;
    restartingRef.current = true;
    pushDiagnostic("lifecycle", "Restarting microphone capture automatically.");
    void (async () => {
      try {
        const wanted = settingsRef.current?.microphoneId || "default";
        setState("requesting");
        const started = await capture.start(wanted);
        if (!started) {
          setEnabledBoth(false);
          lastStartFailureAtRef.current = Date.now();
        } else {
          await refreshDevices();
        }
      } finally {
        restartingRef.current = false;
      }
    })();
  }, [options.conversationState, options.settings, pushDiagnostic, refreshDevices, setEnabledBoth]);

  // Track input device changes and recover after a microphone reconnect or removal of the selected device.
  useEffect(() => {
    if (typeof navigator === "undefined" || !navigator.mediaDevices) return;
    void refreshDevices();
    const handler = () => {
      void (async () => {
        const list = await refreshDevices();
        const capture = captureRef.current;
        if (!micEnabledRef.current || !capture || restartingRef.current) return;
        if (list.length === 0) {
          pushDiagnostic("device", "No audio input devices are available right now.");
          return;
        }
        const wanted = settingsRef.current?.microphoneId || "default";
        const wantedMissing = wanted !== "default" && !list.some((device) => device.deviceId === wanted);
        if (capture.isActive() && !wantedMissing) return;
        restartingRef.current = true;
        pushDiagnostic("device", wantedMissing ? "Selected microphone was removed; switching to an available input." : "Audio device change detected; reopening microphone capture.");
        try {
          const nextId = wantedMissing ? (list[0]?.deviceId ?? "default") : wanted;
          setError(null);
          setErrorInfo(null);
          const started = await capture.start(nextId);
          if (!started) {
            setEnabledBoth(false);
            lastStartFailureAtRef.current = Date.now();
          }
        } finally {
          restartingRef.current = false;
        }
      })();
    };
    navigator.mediaDevices.addEventListener("devicechange", handler);
    return () => navigator.mediaDevices.removeEventListener("devicechange", handler);
  }, [pushDiagnostic, refreshDevices, setEnabledBoth]);

  // Resume audio capture after the HUD becomes visible or focused again (sleep/wake, app switch).
  useEffect(() => {
    if (typeof document === "undefined") return;
    const onForeground = () => {
      if (document.visibilityState === "hidden") return;
      captureRef.current?.ensureRunning();
    };
    document.addEventListener("visibilitychange", onForeground);
    window.addEventListener("focus", onForeground);
    window.addEventListener("pageshow", onForeground);
    return () => {
      document.removeEventListener("visibilitychange", onForeground);
      window.removeEventListener("focus", onForeground);
      window.removeEventListener("pageshow", onForeground);
    };
  }, []);

  useEffect(() => {
    return () => {
      captureRef.current?.stop();
      captureRef.current = null;
    };
  }, []);

  return {
    micEnabled,
    state,
    level,
    devices,
    error,
    errorInfo,
    diagnostics,
    lastHeard,
    lastWake,
    start,
    stop,
    refreshDevices,
    changeDevice,
    clearError,
    clearDiagnostics,
  };
}

// Re-export helper so components can classify errors without importing lib/voice directly.
export { classifyVoiceError };
export type { ClassifiedVoiceError, VoiceDiagnosticEntry };
