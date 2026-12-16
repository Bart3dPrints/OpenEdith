import type { Settings } from "@openedith/contracts";

export type NoiseCondition = "quiet" | "fan" | "keyboard" | "conversation" | "unknown";
export type CaptureState =
  | "idle"
  | "requesting"
  | "ready"
  | "capturing"
  | "stopping"
  | "transcribing"
  | "processing"
  | "denied"
  | "unavailable"
  | "error";

export interface AudioDevice {
  deviceId: string;
  label: string;
}

export interface LevelSnapshot {
  rms: number;
  peak: number;
  noiseFloor: number;
  threshold: number;
  condition: NoiseCondition;
  zeroCrossingRate: number;
  speaking: boolean;
  meter: number;
}

export interface SpeechSegment {
  /** 16-bit PCM WAV mono recording that includes the pre-roll before speech onset. */
  blob: Blob;
  mimeType: string;
  durationMs: number;
  noiseCondition: NoiseCondition;
  rms: number;
  noiseFloor: number;
  sampleRate: number;
  /** True when the segment began with buffered pre-roll audio from before VAD trigger. */
  includesPreRoll?: boolean;
  speechMs?: number;
}

export type VoiceDiagnosticKind = "capture" | "speech" | "stt" | "wake" | "task" | "error" | "device" | "lifecycle";

export interface VoiceDiagnosticEntry {
  at: string;
  kind: VoiceDiagnosticKind;
  message: string;
}

export interface VoiceCaptureCallbacks {
  onLevel(level: LevelSnapshot): void;
  onState(state: CaptureState): void;
  onSpeechStart(): void;
  onSpeechEnd(segment: SpeechSegment): void;
  onError(error: { code: string; message: string }): void;
  getSettings(): Settings;
  onDiagnostic?(entry: Omit<VoiceDiagnosticEntry, "at">): void;
}

export type VoiceErrorCategory =
  | "mic_permission"
  | "mic_unavailable"
  | "mic_error"
  | "wake_not_detected"
  | "transcription"
  | "speaker"
  | "cloud_ai"
  | "task"
  | "conversation"
  | "network"
  | "session"
  | "unknown";

export interface ClassifiedVoiceError {
  code: string;
  category: VoiceErrorCategory;
  title: string;
  message: string;
  hint?: string;
}

/** Root-mean-square amplitude of normalized Float32 audio samples. */
export function computeRms(samples: Float32Array): number {
  if (samples.length === 0) return 0;
  let sum = 0;
  for (let i = 0; i < samples.length; i++) {
    const value = samples[i]!;
    sum += value * value;
  }
  return Math.sqrt(sum / samples.length);
}

/** Zero-crossing rate in the range 0..1. Useful for distinguishing tonal hum from percussive noise. */
export function computeZeroCrossingRate(samples: Float32Array): number {
  if (samples.length < 2) return 0;
  let crossings = 0;
  let previous = samples[0]!;
  for (let i = 1; i < samples.length; i++) {
    const current = samples[i]!;
    if ((previous >= 0 && current < 0) || (previous < 0 && current >= 0)) crossings++;
    previous = current;
  }
  return crossings / (samples.length - 1);
}

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

// ---------------------------------------------------------------------------
// Error classification (distinct causes instead of one generic cloud error)
// ---------------------------------------------------------------------------

export function classifyVoiceError(code: string, message?: string): ClassifiedVoiceError {
  const fallback = message?.trim() ?? "";
  const base = { code, message: fallback };
  const micPermission = () =>
    classify("mic_permission", "Microphone permission denied", "Allow microphone access in System Settings → Privacy & Security → Microphone, then turn the microphone on again.", base);
  const micUnavailable = (title: string, hint: string) => classify("mic_unavailable", title, hint, base);
  const transcription = (title: string, hint?: string) => classify("transcription", title, hint, base);

  if (code === "microphone_permission_denied" || code === "permission_denied") return micPermission();
  if (code === "microphone_not_found") return micUnavailable("No microphone found", "Connect an input device, scan devices, and try again.");
  if (code === "microphone_in_use") return micUnavailable("Microphone is busy", "Another app may be using the microphone. Close it or choose another input device.");
  if (code === "microphone_disconnected") return micUnavailable("Microphone disconnected", "Reconnect the device or choose another input. EDITH resumes capture when the device returns.");
  if (code === "microphone_unavailable") return micUnavailable("Microphone unavailable", "Check the selected input device and system microphone permission.");
  if (code === "recorder_unavailable" || code === "recorder_error") return classify("mic_error", "Audio capture failed", "The audio capture pipeline could not start. Try selecting another microphone or restarting the backend.", base);
  if (code === "wake_not_detected" || code === "no_wake_phrase") {
    return classify("wake_not_detected", "Wake phrase not detected", "Say “Hey Edith” or “Edith”, or add custom wake phrases in Voice calibration. Text chat is still available.", base);
  }
  if (code === "speaker_verification_unavailable" || code === "speaker_enrollment_unavailable") {
    return classify("speaker", "Speaker recognition unavailable", "No free cloud voice-signature provider is configured. Switch speaker mode to Anyone or enable Guest mode. Speaker recognition is never authentication for sensitive actions.", base);
  }
  if (code === "stt_unconfigured") {
    return transcription("Cloud speech recognition is not configured", "Text chat still works. Add a free cloud STT key (Groq, Deepgram, NVIDIA or a custom cloud endpoint) in Connections → Speech & OAuth credentials.");
  }
  if (code === "stt_auth_error") return transcription("Speech provider rejected the credentials", "Check or replace the speech provider API key in Connections.");
  if (code === "stt_rate_limited") return transcription("Speech provider rate limit reached", "Wait a few seconds and speak again, or choose another free STT provider.");
  if (code === "stt_timeout") return transcription("Speech recognition timed out", "Check the network connection, then speak again or retry with a shorter utterance.");
  if (code === "stt_network_error") return transcription("Could not reach the speech provider", "Check the network connection and the STT endpoint in Connections.");
  if (code === "stt_config_error") return transcription("Speech provider configuration is invalid", "Check the STT base URL in Connections. Local speech models are never used.");
  if (code === "stt_provider_error") return transcription("Speech recognition failed", "The cloud speech provider returned an error. Text chat is still available.");
  if (code === "invalid_audio" || code === "empty_audio" || code === "audio_too_large" || code === "invalid_voice_utterance") {
    return transcription("The recorded utterance could not be used", "Try speaking again, a little longer. Text chat is still available.");
  }
  if (code === "speaking_active") return classify("conversation", "EDITH is still replying", "Wait for the reply to finish, press Cancel, or enable interruption while speaking.", base);
  if (code === "unauthorized" || code === "invalid_token" || code === "forbidden_origin" || code === "invalid_host") {
    return classify("session", "HUD session expired", "Pair the HUD again to continue. No microphone audio was sent.", base);
  }
  if (code === "network_error" || code === "backend_unreachable" || code === "desktop_connection_failed" || code === "failed_to_fetch") {
    return classify("network", "Local OpenEdith backend unreachable", "The local backend did not respond. Check that OpenEdith is running, then try again.", base);
  }
  if (
    code === "provider_not_configured" ||
    code === "provider_auth_error" ||
    code === "provider_rate_limited" ||
    code === "provider_timeout" ||
    code === "provider_network_error" ||
    code === "provider_http_error" ||
    code === "provider_error" ||
    code === "provider_test_failed" ||
    code === "all_providers_failed" ||
    code === "no_free_models" ||
    code === "no_provider" ||
    code === "no_provider_available" ||
    code === "cloud_ai_unavailable" ||
    code === "model_unavailable" ||
    code === "empty_completion" ||
    code === "invalid_provider_response"
  ) {
    return classify("cloud_ai", "Cloud AI unavailable", "Your speech was transcribed, but no free cloud model completed the request. Check your free provider key or start OmniRoute in Connections, then test the connection.", base);
  }
  if (
    code === "tool_failed" ||
    code === "tool_denied" ||
    code === "tool_timeout" ||
    code === "task_failed" ||
    code === "turn_failed" ||
    code === "agent_failed" ||
    code === "step_limit_reached" ||
    code.startsWith("tool_") ||
    code.startsWith("agent_")
  ) {
    return classify("task", "Task execution failed", "Your speech was understood, but the requested action did not complete. Open Activity for tool evidence and the exact error.", base);
  }
  return classify("unknown", "Voice input problem", "Text chat is still available. Check Diagnostics for details.", base);
}

function classify(category: VoiceErrorCategory, title: string, hint: string | undefined, base: { code: string; message: string }): ClassifiedVoiceError {
  return { code: base.code, category, title, message: base.message || hint || title, ...(hint ? { hint } : {}) };
}

// ---------------------------------------------------------------------------
// Non-AI acoustic signal processing
// ---------------------------------------------------------------------------

/**
 * Adaptive acoustic signal processing only (no AI model). Tracks the background
 * noise floor and produces speech start/stop thresholds with hysteresis.
 */
export class NoiseTracker {
  noiseFloor = 0.006;
  threshold = 0.02;
  condition: NoiseCondition = "quiet";
  private initialized = false;
  private history: number[] = [];
  private zcrHistory: number[] = [];
  private calibrationFrames = 0;

  constructor(private readonly getSettings: () => Settings) {}

  reset(): void {
    this.noiseFloor = 0.006;
    this.threshold = 0.02;
    this.condition = "quiet";
    this.initialized = false;
    this.history = [];
    this.zcrHistory = [];
    this.calibrationFrames = 0;
  }

  update(rawRms: number, rawZcr: number, isSpeech: boolean): { threshold: number; noiseFloor: number; condition: NoiseCondition; meter: number } {
    const settings = this.getSettings();
    const gain = settings.micGain;
    const rms = rawRms * gain;
    const handling = settings.noiseHandling;

    if (!this.initialized) {
      // First frames seed the floor instead of jumping from zero to full scale.
      this.noiseFloor = clamp(rms, 0.001, 0.12);
      this.initialized = true;
    }

    if (handling === "auto") {
      if (this.calibrationFrames < 16 && !isSpeech) {
        this.calibrationFrames++;
        const weight = 1 / (this.calibrationFrames + 2);
        this.noiseFloor = clamp(this.noiseFloor * (1 - weight) + rms * weight, 0.001, 0.12);
      } else if (!isSpeech) {
        const alpha = rms > this.noiseFloor ? 0.035 : 0.008;
        this.noiseFloor = clamp(this.noiseFloor * (1 - alpha) + rms * alpha, 0.001, 0.12);
      }
    }

    if (handling === "off") {
      this.threshold = 0.022;
    } else if (handling === "manual") {
      // Manual sensitivity: 0 => ~0.012, 1 => ~0.12.
      const base = 0.012 + settings.noiseSensitivity * 0.108;
      this.threshold = clamp(base, 0.008, 0.2);
    } else {
      // Auto: stay above the measured floor with a modest margin so quiet speech still triggers.
      const multiplier = 1.9 + settings.noiseSensitivity * 1.5;
      const margin = 0.002 + settings.noiseSensitivity * 0.004;
      this.threshold = clamp(this.noiseFloor * multiplier + margin, 0.0095, 0.2);
    }

    this.history.push(rms);
    if (this.history.length > 40) this.history.shift();
    this.zcrHistory.push(rawZcr);
    if (this.zcrHistory.length > 40) this.zcrHistory.shift();
    this.condition = this.classify();

    // Meter is perceptual (sqrt) and only for display, never sent as audio.
    const meter = clamp(Math.sqrt(rms * 14), 0, 1);
    return { threshold: this.threshold, noiseFloor: this.noiseFloor, condition: this.condition, meter };
  }

  private classify(): NoiseCondition {
    if (this.history.length < 5) return "unknown";
    const mean = this.history.reduce((a, b) => a + b, 0) / this.history.length;
    const variance = this.history.reduce((a, b) => a + (b - mean) ** 2, 0) / this.history.length;
    const std = Math.sqrt(variance);
    const zcr = this.zcrHistory.reduce((a, b) => a + b, 0) / this.zcrHistory.length;
    if (mean < 0.0045) return "quiet";
    if (mean < 0.016 && std < mean * 0.22 && zcr < 0.12) return "fan";
    if (zcr > 0.16 && std > mean * 0.55) return "keyboard";
    if (mean > Math.max(0.016, this.noiseFloor * 1.45)) return "conversation";
    if (mean < 0.01) return "quiet";
    return "unknown";
  }
}

// ---------------------------------------------------------------------------
// PCM buffering, WAV encoding and VAD state machine
// ---------------------------------------------------------------------------

/** Fixed-capacity mono sample ring buffer used to preserve audio from before speech onset. */
export class PcmRingBuffer {
  private readonly data: Float32Array;
  private writeIndex = 0;
  private filled = 0;

  constructor(capacitySamples: number) {
    this.data = new Float32Array(Math.max(1, Math.floor(capacitySamples)));
  }

  get length(): number {
    return this.filled;
  }

  get capacity(): number {
    return this.data.length;
  }

  clear(): void {
    this.writeIndex = 0;
    this.filled = 0;
  }

  push(samples: Float32Array): void {
    if (samples.length === 0) return;
    const cap = this.data.length;
    if (samples.length >= cap) {
      this.data.set(samples.subarray(samples.length - cap));
      this.writeIndex = 0;
      this.filled = cap;
      return;
    }
    const first = Math.min(samples.length, cap - this.writeIndex);
    this.data.set(samples.subarray(0, first), this.writeIndex);
    const rest = samples.length - first;
    if (rest > 0) this.data.set(samples.subarray(first), 0);
    this.writeIndex = (this.writeIndex + samples.length) % cap;
    this.filled = Math.min(cap, this.filled + samples.length);
  }

  /** Returns the buffered samples in chronological order (oldest first). */
  snapshot(): Float32Array {
    const cap = this.data.length;
    const out = new Float32Array(this.filled);
    if (this.filled === 0) return out;
    if (this.filled < cap) {
      out.set(this.data.subarray(0, this.filled));
      return out;
    }
    const tailLength = cap - this.writeIndex;
    out.set(this.data.subarray(this.writeIndex, cap), 0);
    if (this.writeIndex > 0) out.set(this.data.subarray(0, this.writeIndex), tailLength);
    return out;
  }

  snapshotLast(samples: number): Float32Array {
    const all = this.snapshot();
    if (samples <= 0) return new Float32Array(0);
    return all.length <= samples ? all : all.subarray(all.length - samples);
  }
}

/** Encodes mono/multi-channel float samples as a 16-bit little-endian PCM WAV file. */
export function encodePcm16Wav(samples: Float32Array, sampleRate: number, channels = 1): Uint8Array<ArrayBuffer> {
  const ch = Math.max(1, Math.floor(channels));
  const frames = Math.floor(samples.length / ch);
  const dataBytes = frames * ch * 2;
  const out = new Uint8Array(44 + dataBytes);
  const view = new DataView(out.buffer);
  const writeAscii = (offset: number, text: string) => {
    for (let i = 0; i < text.length; i++) out[offset + i] = text.charCodeAt(i) & 0xff;
  };
  writeAscii(0, "RIFF");
  view.setUint32(4, 36 + dataBytes, true);
  writeAscii(8, "WAVE");
  writeAscii(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, ch, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * ch * 2, true); // byte rate
  view.setUint16(32, ch * 2, true); // block align
  view.setUint16(34, 16, true); // bits per sample
  writeAscii(36, "data");
  view.setUint32(40, dataBytes, true);
  let offset = 44;
  const total = frames * ch;
  for (let i = 0; i < total; i++) {
    const value = samples[i] ?? 0;
    const clamped = value > 1 ? 1 : value < -1 ? -1 : value;
    view.setInt16(offset, clamped < 0 ? Math.round(clamped * 32768) : Math.round(clamped * 32767), true);
    offset += 2;
  }
  return out;
}

/** Joins sample chunks into one contiguous buffer. */
export function concatSamples(chunks: Float32Array[]): Float32Array {
  let total = 0;
  for (const chunk of chunks) total += chunk.length;
  const out = new Float32Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}

export interface VadUpdateInput {
  gatedRms: number;
  startThreshold: number;
  continueThreshold: number;
  now: number;
  endOfSpeechMs: number;
  maxUtteranceMs?: number;
  startFrames?: number;
}

/** Pure voice-activity gate with hysteresis. Returns "start", "end" or null for each frame. */
export class VadGate {
  private aboveThresholdFrames = 0;
  private _speaking = false;
  private silenceStartedAt: number | null = null;
  private _speechStartedAt = 0;

  get isSpeaking(): boolean {
    return this._speaking;
  }

  get speechStartedAtMs(): number {
    return this._speechStartedAt;
  }

  get silenceMsAt(): number | null {
    return this.silenceStartedAt;
  }

  reset(): void {
    this.aboveThresholdFrames = 0;
    this._speaking = false;
    this.silenceStartedAt = null;
    this._speechStartedAt = 0;
  }

  update(input: VadUpdateInput): "start" | "end" | null {
    if (!this._speaking) {
      if (input.gatedRms > input.startThreshold) this.aboveThresholdFrames++;
      else this.aboveThresholdFrames = Math.max(0, this.aboveThresholdFrames - 1);
      if (this.aboveThresholdFrames >= (input.startFrames ?? 3)) {
        this.aboveThresholdFrames = 0;
        this._speaking = true;
        this.silenceStartedAt = null;
        this._speechStartedAt = input.now;
        return "start";
      }
      return null;
    }
    if (input.gatedRms > input.continueThreshold) {
      this.silenceStartedAt = null;
    } else if (this.silenceStartedAt === null) {
      this.silenceStartedAt = input.now;
    }
    const silenceMs = this.silenceStartedAt === null ? 0 : input.now - this.silenceStartedAt;
    const maxMs = input.maxUtteranceMs ?? 30_000;
    if (silenceMs >= input.endOfSpeechMs || input.now - this._speechStartedAt >= maxMs) {
      this._speaking = false;
      this.silenceStartedAt = null;
      return "end";
    }
    return null;
  }
}

// ---------------------------------------------------------------------------
// Browser helpers
// ---------------------------------------------------------------------------

/** Kept for compatibility with older callers; continuous capture now sends PCM WAV. */
export function chooseRecorderMimeType(): string {
  if (typeof MediaRecorder === "undefined" || typeof MediaRecorder.isTypeSupported !== "function") return "";
  const candidates = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4", "audio/ogg;codecs=opus"];
  for (const mime of candidates) {
    if (MediaRecorder.isTypeSupported(mime)) return mime;
  }
  return "";
}

export async function listAudioInputs(): Promise<AudioDevice[]> {
  if (typeof navigator === "undefined" || !navigator.mediaDevices?.enumerateDevices) return [];
  const devices = await navigator.mediaDevices.enumerateDevices();
  return devices
    .filter((device) => device.kind === "audioinput")
    .map((device, index) => ({
      deviceId: device.deviceId || "default",
      label: device.label || `Microphone ${index + 1}`,
    }));
}

export async function blobToBase64(blob: Blob): Promise<string> {
  const buffer = await blob.arrayBuffer();
  const bytes = new Uint8Array(buffer);
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

const TAP_WORKLET_NAME = "edith-pcm-tap";
const TAP_FRAME_SIZE = 2048;
const PRE_ROLL_SECONDS = 0.75;
const MAX_UTTERANCE_MS = 30_000;
const MIN_ACTIVE_SPEECH_MS = 150;

const TAP_WORKLET_SOURCE = `
class EdithPcmTapProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super();
    const size = (options && options.processorOptions && options.processorOptions.frameSize) || 2048;
    this.frameSize = size;
    this.buf = new Float32Array(size);
    this.len = 0;
  }
  process(inputs) {
    const input = inputs[0];
    const channel = input && input[0];
    if (channel && channel.length) {
      let i = 0;
      while (i < channel.length) {
        const n = Math.min(channel.length - i, this.frameSize - this.len);
        this.buf.set(channel.subarray(i, i + n), this.len);
        this.len += n;
        i += n;
        if (this.len === this.frameSize) {
          const out = this.buf;
          this.port.postMessage(out, [out.buffer]);
          this.buf = new Float32Array(this.frameSize);
          this.len = 0;
        }
      }
    }
    // Output channels stay silent (zeros). The node is wired to a zero-gain sink
    // only so the graph keeps pulling input frames; nothing is routed to speakers.
    return true;
  }
}
registerProcessor(${JSON.stringify(TAP_WORKLET_NAME)}, EdithPcmTapProcessor);
`;

/**
 * Continuous microphone listener.
 *
 * Captures raw PCM frames from the selected input through an AudioWorklet (or
 * ScriptProcessor fallback), keeps a rolling pre-roll buffer so the first word
 * is never cut off, applies non-AI voice activity detection, and emits short
 * 16-bit PCM WAV utterances at speech end. Audio never leaves this class except
 * as those utterance segments, is never stored, and is never routed to any
 * output device or playback API.
 */
export class VoiceCapture {
  private stream: MediaStream | null = null;
  private audioContext: AudioContext | null = null;
  private sourceNode: MediaStreamAudioSourceNode | null = null;
  private tapNode: AudioWorkletNode | ScriptProcessorNode | null = null;
  private zeroGain: GainNode | null = null;
  private workletUrl: string | null = null;
  private watchdog: number | null = null;
  private generation = 0;
  private attempt = 0;
  private tracker = new NoiseTracker(() => this.callbacks.getSettings());
  private gate = new VadGate();
  private ring: PcmRingBuffer | null = null;
  private chunks: Float32Array[] = [];
  private active = false;
  private paused = false;
  private speaking = false;
  private starting = false;
  private sampleRate = 48_000;
  private currentNoise: NoiseCondition = "quiet";
  private currentFloor = 0.006;
  private currentRms = 0;
  private speechStartedAtMs = 0;
  private lastVoicedAtMs = 0;
  private tapKind: "worklet" | "script" | "none" = "none";

  constructor(private readonly callbacks: VoiceCaptureCallbacks) {}

  isActive(): boolean {
    return this.active;
  }

  isPaused(): boolean {
    return this.paused;
  }

  /** Which capture path is active. Useful for diagnostics. */
  getTapKind(): "worklet" | "script" | "none" {
    return this.tapKind;
  }

  private diagnostic(kind: VoiceDiagnosticKind, message: string): void {
    this.callbacks.onDiagnostic?.({ kind, message });
  }

  setPaused(paused: boolean): void {
    if (paused === this.paused) return;
    this.paused = paused;
    // Never carry a partial utterance across pause transitions.
    this.gate.reset();
    this.ring?.clear();
    this.chunks = [];
    this.speaking = false;
    if (paused) {
      if (this.active) this.callbacks.onState("processing");
      this.diagnostic("capture", "Listening paused while the current turn is handled.");
    } else if (this.active) {
      this.callbacks.onState("ready");
      this.diagnostic("capture", "Listening resumed.");
    }
  }

  /** Resumes a suspended audio context (for example after sleep/wake or hidden window). */
  ensureRunning(): void {
    if (!this.active || !this.audioContext) return;
    const state = this.audioContext.state as string;
    if (state !== "running" && state !== "closed") {
      void this.audioContext
        .resume()
        .then(() => this.diagnostic("lifecycle", "Audio capture context resumed."))
        .catch(() => undefined);
    }
  }

  async start(deviceId: string): Promise<boolean> {
    if (this.starting) return false;
    this.starting = true;
    this.callbacks.onState("requesting");
    this.diagnostic("lifecycle", "Requesting microphone access…");
    try {
      if (typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia) {
        throw Object.assign(new Error("This environment does not support microphone capture."), { name: "NotSupportedError" });
      }
      const AudioCtor = typeof window !== "undefined" ? window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext : undefined;
      if (!AudioCtor) {
        throw Object.assign(new Error("Web Audio capture is not available in this browser."), { name: "NotSupportedError" });
      }
      this.teardown();
      const attempt = ++this.attempt;
      this.tracker.reset();
      this.gate.reset();
      this.chunks = [];
      this.ring = null;
      this.sampleRate = 48_000;
      this.currentNoise = "quiet";
      this.currentFloor = 0.006;
      this.currentRms = 0;
      this.speaking = false;
      this.paused = false;
      this.tapKind = "none";

      const baseConstraints: MediaTrackConstraints = {
        echoCancellation: true,
        noiseSuppression: true,
        // Browser-side input gain only; OS microphone/system audio settings are never touched.
        autoGainControl: true,
        channelCount: { ideal: 1 },
        sampleRate: { ideal: 48_000 },
      };
      let stream: MediaStream;
      try {
        const exact: MediaTrackConstraints = deviceId && deviceId !== "default" ? { ...baseConstraints, deviceId: { exact: deviceId } } : baseConstraints;
        stream = await navigator.mediaDevices.getUserMedia({ audio: exact, video: false });
      } catch (firstError) {
        const name = (firstError as { name?: string }).name ?? "";
        if ((name === "OverconstrainedError" || name === "ConstraintNotSatisfiedError" || name === "NotFoundError") && deviceId && deviceId !== "default") {
          this.diagnostic("device", "Selected microphone was unavailable; falling back to the system default input.");
          stream = await navigator.mediaDevices.getUserMedia({ audio: baseConstraints, video: false });
        } else {
          throw firstError;
        }
      }
      this.stream = stream;
      if (attempt !== this.attempt) {
        // stop() was called while waiting for device permission; release the new stream quietly.
        for (const track of stream.getTracks()) track.stop();
        this.stream = null;
        return false;
      }
      const context = new AudioCtor();
      this.audioContext = context;
      if (context.state === "suspended") await context.resume().catch(() => undefined);
      if (attempt !== this.attempt) {
        void context.close().catch(() => undefined);
        this.audioContext = null;
        for (const track of stream.getTracks()) {
          track.onended = null;
          track.stop();
        }
        this.stream = null;
        return false;
      }
      this.sampleRate = context.sampleRate || 48_000;
      this.ring = new PcmRingBuffer(Math.max(1024, Math.round(this.sampleRate * PRE_ROLL_SECONDS)));

      const source = context.createMediaStreamSource(stream);
      this.sourceNode = source;
      // Zero-gain sink: keeps the graph pulling audio frames while producing total silence.
      const zeroGain = context.createGain();
      zeroGain.gain.value = 0;
      zeroGain.connect(context.destination);
      this.zeroGain = zeroGain;

      this.generation += 1;
      const gen = this.generation;
      let attached = false;
      if (typeof AudioWorkletNode !== "undefined" && context.audioWorklet && typeof context.audioWorklet.addModule === "function") {
        try {
          const url = URL.createObjectURL(new Blob([TAP_WORKLET_SOURCE], { type: "application/javascript" }));
          this.workletUrl = url;
          await context.audioWorklet.addModule(url);
          if (attempt !== this.attempt) {
            this.cleanupWorkletUrl();
            void context.close().catch(() => undefined);
            this.audioContext = null;
            for (const track of stream.getTracks()) track.stop();
            this.stream = null;
            return false;
          }
          const node = new AudioWorkletNode(context, TAP_WORKLET_NAME, {
            numberOfInputs: 1,
            numberOfOutputs: 1,
            outputChannelCount: [1],
            channelCount: 1,
            channelCountMode: "explicit",
            processorOptions: { frameSize: TAP_FRAME_SIZE },
          });
          node.port.onmessage = (event) => {
            if (gen !== this.generation || !this.active) return;
            const data = event.data as Float32Array | undefined;
            if (data && data.length) this.handleFrame(data, gen);
          };
          node.onprocessorerror = () => {
            if (gen !== this.generation || !this.active) return;
            this.diagnostic("capture", "Audio worklet failed; switching to the compatibility capture path.");
            this.attachScriptProcessor(context, source, zeroGain, gen);
          };
          source.connect(node);
          node.connect(zeroGain);
          this.tapNode = node;
          this.tapKind = "worklet";
          attached = true;
        } catch {
          this.cleanupWorkletUrl();
          this.diagnostic("capture", "Audio worklet unavailable; using the compatibility PCM capture path.");
        }
      }
      if (!attached) {
        const ok = this.attachScriptProcessor(context, source, zeroGain, gen);
        if (!ok) throw new Error("Web Audio capture nodes could not be created.");
      }

      const track = stream.getAudioTracks()[0];
      if (track) {
        track.onended = () => {
          if (gen !== this.generation || !this.active) return;
          this.handleTrackLost(gen);
        };
      }
      this.active = true;
      this.paused = false;
      this.watchdog = window.setInterval(() => this.watchdogTick(gen), 2000);
      this.callbacks.onState("ready");
      this.diagnostic("capture", `Microphone capture ready (${this.tapKind === "worklet" ? "AudioWorklet" : "ScriptProcessor"} PCM, ${Math.round(this.sampleRate / 1000)} kHz, ${Math.round(PRE_ROLL_SECONDS * 1000)} ms pre-roll).`);
      return true;
    } catch (error) {
      this.teardown();
      const name = (error as { name?: string }).name ?? "";
      if (name === "NotAllowedError" || name === "SecurityError" || name === "PermissionDeniedError") {
        this.callbacks.onState("denied");
        this.callbacks.onError({
          code: "microphone_permission_denied",
          message: "Microphone permission was denied. Allow microphone access in System Settings → Privacy & Security → Microphone (or your browser site settings), then try again.",
        });
      } else if (name === "OverconstrainedError" || name === "ConstraintNotSatisfiedError" || name === "NotFoundError" || name === "DevicesNotFoundError") {
        this.callbacks.onState("unavailable");
        this.callbacks.onError({
          code: "microphone_not_found",
          message: "The selected microphone is not available. Connect an input device or choose another input, then try again.",
        });
      } else if (name === "NotReadableError" || name === "TrackStartError" || name === "AbortError") {
        this.callbacks.onState("unavailable");
        this.callbacks.onError({
          code: "microphone_in_use",
          message: "The microphone could not be opened. Another app may be using it, or the selected device is unavailable.",
        });
      } else if (name === "NotSupportedError") {
        this.callbacks.onState("unavailable");
        this.callbacks.onError({ code: "microphone_unavailable", message: (error as Error).message || "Microphone capture is not supported in this environment." });
      } else {
        this.callbacks.onState("unavailable");
        this.callbacks.onError({
          code: "microphone_unavailable",
          message: `Microphone capture is unavailable: ${(error as Error).message || "unknown error"}`,
        });
      }
      return false;
    } finally {
      this.starting = false;
    }
  }

  stop(): void {
    const wasActive = this.active;
    this.active = false;
    this.paused = false;
    this.speaking = false;
    this.teardown();
    this.callbacks.onState("idle");
    if (wasActive) this.diagnostic("lifecycle", "Microphone capture stopped.");
  }

  private attachScriptProcessor(context: AudioContext, source: MediaStreamAudioSourceNode, zeroGain: GainNode, gen: number): boolean {
    this.cleanupWorkletUrl();
    try {
      if (this.tapNode) {
        try {
          if ("port" in this.tapNode) this.tapNode.port.onmessage = null;
          this.tapNode.disconnect();
        } catch {
          // Already disconnected.
        }
        this.tapNode = null;
      }
      const processor = context.createScriptProcessor(TAP_FRAME_SIZE, 1, 1);
      processor.onaudioprocess = (event) => {
        if (gen !== this.generation || !this.active) return;
        const input = event.inputBuffer.getChannelData(0);
        if (input && input.length) this.handleFrame(new Float32Array(input), gen);
      };
      source.connect(processor);
      processor.connect(zeroGain);
      this.tapNode = processor;
      this.tapKind = "script";
      return true;
    } catch {
      return false;
    }
  }

  private watchdogTick(gen: number): void {
    if (gen !== this.generation || !this.active) return;
    const track = this.stream?.getAudioTracks()[0];
    if (!track || track.readyState === "ended") {
      this.handleTrackLost(gen);
      return;
    }
    if (this.audioContext) {
      const state = this.audioContext.state as string;
      if (state !== "running" && state !== "closed") {
        void this.audioContext.resume().catch(() => undefined);
      }
    }
  }

  private handleTrackLost(gen: number): void {
    if (gen !== this.generation || !this.active) return;
    this.teardown();
    this.callbacks.onState("error");
    this.callbacks.onError({
      code: "microphone_disconnected",
      message: "The microphone disconnected. Reconnect it or choose another input, then start listening again.",
    });
  }

  private cleanupWorkletUrl(): void {
    if (this.workletUrl) {
      try {
        URL.revokeObjectURL(this.workletUrl);
      } catch {
        // Ignore revoke errors.
      }
      this.workletUrl = null;
    }
  }

  private teardown(): void {
    this.generation += 1;
    this.attempt += 1;
    this.active = false;
    if (this.watchdog !== null) {
      window.clearInterval(this.watchdog);
      this.watchdog = null;
    }
    if (this.tapNode) {
      try {
        if ("port" in this.tapNode) this.tapNode.port.onmessage = null;
        if ("onaudioprocess" in this.tapNode) this.tapNode.onaudioprocess = null;
        this.tapNode.disconnect();
      } catch {
        // Already disconnected.
      }
      this.tapNode = null;
    }
    try {
      this.sourceNode?.disconnect();
    } catch {
      // Already disconnected.
    }
    try {
      this.zeroGain?.disconnect();
    } catch {
      // Already disconnected.
    }
    this.sourceNode = null;
    this.zeroGain = null;
    if (this.stream) {
      for (const track of this.stream.getTracks()) {
        track.onended = null;
        try {
          track.stop();
        } catch {
          // Track already stopped.
        }
      }
    }
    this.stream = null;
    if (this.audioContext) {
      void this.audioContext.close().catch(() => undefined);
    }
    this.audioContext = null;
    this.cleanupWorkletUrl();
    this.gate.reset();
    this.ring?.clear();
    this.chunks = [];
    this.speaking = false;
    this.tapKind = "none";
  }

  private handleFrame(samples: Float32Array, gen: number): void {
    if (gen !== this.generation || !this.active) return;
    if (samples.length === 0) return;
    const settings = this.callbacks.getSettings();
    let peak = 0;
    for (let i = 0; i < samples.length; i++) {
      const abs = Math.abs(samples[i]!);
      if (abs > peak) peak = abs;
    }
    const rawRms = computeRms(samples);
    const rawZcr = computeZeroCrossingRate(samples);
    const analysis = this.tracker.update(rawRms, rawZcr, this.gate.isSpeaking || this.paused);
    const gated = rawRms * settings.micGain;
    this.currentNoise = analysis.condition;
    this.currentFloor = analysis.noiseFloor;
    this.currentRms = rawRms;
    this.callbacks.onLevel({
      rms: rawRms,
      peak,
      noiseFloor: analysis.noiseFloor,
      threshold: analysis.threshold,
      condition: analysis.condition,
      zeroCrossingRate: rawZcr,
      speaking: this.gate.isSpeaking,
      meter: analysis.meter,
    });

    if (this.paused) return;

    if (!this.gate.isSpeaking) {
      this.ring?.push(samples);
      const decision = this.gate.update({
        gatedRms: gated,
        startThreshold: analysis.threshold * (settings.noiseHandling === "auto" ? 0.68 : 0.78),
        continueThreshold: analysis.threshold * 0.48,
        now: Date.now(),
        endOfSpeechMs: settings.endOfSpeechMs,
        maxUtteranceMs: MAX_UTTERANCE_MS,
      });
      if (decision === "start") {
        const now = Date.now();
        this.speaking = true;
        this.speechStartedAtMs = this.gate.speechStartedAtMs || now;
        this.lastVoicedAtMs = now;
        // Seed the utterance with the rolling pre-roll so sentence starts are intact.
        const preRoll = this.ring?.snapshot() ?? new Float32Array(0);
        this.chunks = preRoll.length > 0 ? [preRoll] : [];
        this.ring?.clear();
        this.callbacks.onState("capturing");
        this.callbacks.onSpeechStart();
        this.diagnostic("speech", `Speech detected; capturing with ${Math.round((preRoll.length / this.sampleRate) * 1000)} ms pre-roll.`);
      }
      return;
    }

    this.chunks.push(new Float32Array(samples));
    const now = Date.now();
    const continueThreshold = analysis.threshold * 0.48;
    if (gated > continueThreshold) this.lastVoicedAtMs = now;
    const decision = this.gate.update({
      gatedRms: gated,
      startThreshold: analysis.threshold * (settings.noiseHandling === "auto" ? 0.68 : 0.78),
      continueThreshold,
      now,
      endOfSpeechMs: settings.endOfSpeechMs,
      maxUtteranceMs: MAX_UTTERANCE_MS,
    });
    if (decision === "end") {
      this.finishUtterance(Math.max(0, this.lastVoicedAtMs - this.speechStartedAtMs));
    }
  }

  private finishUtterance(activeSpeechMs: number): void {
    const chunks = this.chunks;
    this.chunks = [];
    this.speaking = false;
    this.ring?.clear();
    const samples = concatSamples(chunks);
    const durationMs = (samples.length / this.sampleRate) * 1000;
    if (durationMs < 250 || activeSpeechMs < MIN_ACTIVE_SPEECH_MS) {
      this.gate.reset();
      if (this.active && !this.paused) this.callbacks.onState("ready");
      this.diagnostic("speech", "Short sound ignored (too brief to be a spoken request).");
      return;
    }
    const wav = encodePcm16Wav(samples, this.sampleRate, 1);
    const blob = new Blob([wav], { type: "audio/wav" });
    this.callbacks.onState("processing");
    this.diagnostic("speech", `Utterance captured: ${(durationMs / 1000).toFixed(1)} s PCM WAV (${Math.round(activeSpeechMs)} ms voiced).`);
    this.callbacks.onSpeechEnd({
      blob,
      mimeType: "audio/wav",
      durationMs,
      noiseCondition: this.currentNoise,
      rms: this.currentRms,
      noiseFloor: this.currentFloor,
      sampleRate: this.sampleRate,
      includesPreRoll: true,
      speechMs: activeSpeechMs,
    });
  }
}
