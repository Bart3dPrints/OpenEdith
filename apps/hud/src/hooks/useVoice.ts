import { useCallback, useEffect, useRef, useState } from "react";
import type { ConversationState, Settings, VoiceUtteranceResult } from "@openedith/contracts";
import { apiRequest, describeError, errorCode } from "../lib/api";
import {
  VoiceCapture,
  blobToBase64,
  listAudioInputs,
  type AudioDevice,
  type CaptureState,
  type LevelSnapshot,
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

export function shouldPauseCapture(state: ConversationState, settings: Settings | null): boolean {
  if (state === "thinking" || state === "transcribing" || state === "executing_tools" || state === "awaiting_confirmation") return true;
  if (state === "speaking" && !settings?.bargeIn) return true;
  return false;
}

export interface VoiceController {
  micEnabled: boolean;
  state: CaptureState;
  level: LevelSnapshot;
  devices: AudioDevice[];
  error: { code: string; message: string } | null;
  lastHeard: string | null;
  lastWake: VoiceUtteranceResult["wake"] | null;
  start: () => Promise<void>;
  stop: () => void;
  refreshDevices: () => Promise<AudioDevice[]>;
  changeDevice: (deviceId: string) => Promise<void>;
  clearError: () => void;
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

  settingsRef.current = options.settings;
  conversationStateRef.current = options.conversationState;
  patchSettingsRef.current = options.patchSettings;
  onSpeechStartRef.current = options.onSpeechStart;
  onUtteranceResultRef.current = options.onUtteranceResult;
  onErrorToastRef.current = options.onErrorToast;

  const setEnabledBoth = useCallback((value: boolean) => {
    micEnabledRef.current = value;
    setMicEnabled(value);
  }, []);

  const ensureCapture = useCallback((): VoiceCapture => {
    if (captureRef.current) return captureRef.current;
    const capture = new VoiceCapture({
      getSettings: () => settingsRef.current as Settings,
      onLevel: (next) => setLevel(next),
      onState: (next) => {
        if (busyRef.current && next === "ready") return;
        setState(next);
      },
      onSpeechStart: () => {
        void Promise.resolve(onSpeechStartRef.current()).catch(() => undefined);
      },
      onSpeechEnd: (segment) => {
        void (async () => {
          busyRef.current = true;
          // Freeze local VAD for the duration of cloud transcription and request handling.
          captureRef.current?.setPaused(true);
          setState("transcribing");
          const currentState = conversationStateRef.current;
          const mode = currentState === "standby" || currentState === "disabled" || currentState === "wake_detected" ? "wake" : "command";
          try {
            const audioBase64 = await blobToBase64(segment.blob);
            const result = await apiRequest<VoiceUtteranceResult>("/api/voice/utterance", {
              method: "POST",
              body: {
                audioBase64,
                mimeType: segment.mimeType,
                durationMs: Math.round(segment.durationMs),
                mode,
                clientNoise: {
                  condition: segment.noiseCondition,
                  rms: Number(segment.rms.toFixed(4)),
                  noiseFloor: Number(segment.noiseFloor.toFixed(4)),
                },
              },
            });
            setError(null);
            setLastHeard(result.text || null);
            setLastWake(result.wake ?? null);
            await Promise.resolve(onUtteranceResultRef.current(result));
            const captureNow = captureRef.current;
            if (captureNow?.isActive()) {
              const pause = shouldPauseCapture(result.conversationState, settingsRef.current);
              captureNow.setPaused(pause);
              busyRef.current = false;
              if (micEnabledRef.current) setState(pause ? "processing" : "ready");
            } else {
              busyRef.current = false;
              setState("idle");
            }
          } catch (caught) {
            busyRef.current = false;
            const code = errorCode(caught);
            const message = describeError(caught);
            setError({ code, message });
            onErrorToastRef.current?.(message);
            const captureNow = captureRef.current;
            if (captureNow?.isActive()) {
              captureNow.setPaused(shouldPauseCapture(conversationStateRef.current, settingsRef.current));
              if (micEnabledRef.current) setState("ready");
            } else {
              setState("idle");
            }
          }
        })();
      },
      onError: (nextError) => {
        setError(nextError);
        onErrorToastRef.current?.(nextError.message);
      },
    });
    captureRef.current = capture;
    return capture;
  }, []);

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
    setEnabledBoth(true);
    busyRef.current = false;
    const capture = ensureCapture();
    const started = await capture.start(currentSettings.microphoneId || "default");
    if (!started) setEnabledBoth(false);
    await refreshDevices();
  }, [ensureCapture, refreshDevices, setEnabledBoth]);

  const stop = useCallback(() => {
    setEnabledBoth(false);
    busyRef.current = false;
    captureRef.current?.stop();
    setState("idle");
    setLevel(EMPTY_LEVEL);
    setLastWake(null);
  }, [setEnabledBoth]);

  const changeDevice = useCallback(
    async (deviceId: string) => {
      setError(null);
      try {
        await patchSettingsRef.current({ microphoneId: deviceId });
      } catch (caught) {
        setError({ code: errorCode(caught), message: describeError(caught) });
        return;
      }
      if (micEnabledRef.current) {
        const capture = ensureCapture();
        setState("requesting");
        const started = await capture.start(deviceId);
        if (!started) setEnabledBoth(false);
        await refreshDevices();
      }
    },
    [ensureCapture, refreshDevices, setEnabledBoth],
  );

  const clearError = useCallback(() => setError(null), []);

  // Pause VAD while EDITH is processing a turn; resume afterward when the mic stays enabled.
  useEffect(() => {
    const capture = captureRef.current;
    if (!capture?.isActive()) {
      if (!micEnabledRef.current) return;
      return;
    }
    // Never resume VAD while a cloud transcript or turn is still in flight.
    const pause = busyRef.current || shouldPauseCapture(options.conversationState, options.settings);
    capture.setPaused(pause);
    if (!busyRef.current) {
      setState(pause ? "processing" : "ready");
    }
  }, [options.conversationState, options.settings]);

  // Track input device changes and recover after a microphone reconnect.
  useEffect(() => {
    if (typeof navigator === "undefined" || !navigator.mediaDevices) return;
    void refreshDevices();
    const handler = () => {
      void (async () => {
        const list = await refreshDevices();
        const capture = captureRef.current;
        if (!micEnabledRef.current || !capture || capture.isActive() || restartingRef.current) return;
        if (list.length === 0) return;
        restartingRef.current = true;
        try {
          const wanted = settingsRef.current?.microphoneId || "default";
          const nextId = wanted === "default" || list.some((device) => device.deviceId === wanted) ? wanted : list[0]!.deviceId;
          setError(null);
          const started = await capture.start(nextId);
          if (!started) setEnabledBoth(false);
        } finally {
          restartingRef.current = false;
        }
      })();
    };
    navigator.mediaDevices.addEventListener("devicechange", handler);
    return () => navigator.mediaDevices.removeEventListener("devicechange", handler);
  }, [refreshDevices, setEnabledBoth]);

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
    lastHeard,
    lastWake,
    start,
    stop,
    refreshDevices,
    changeDevice,
    clearError,
  };
}
