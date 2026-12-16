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
  blob: Blob;
  mimeType: string;
  durationMs: number;
  noiseCondition: NoiseCondition;
  rms: number;
  noiseFloor: number;
  sampleRate: number;
}

export interface VoiceCaptureCallbacks {
  onLevel(level: LevelSnapshot): void;
  onState(state: CaptureState): void;
  onSpeechStart(): void;
  onSpeechEnd(segment: SpeechSegment): void;
  onError(error: { code: string; message: string }): void;
  getSettings(): Settings;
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
      const multiplier = 2.2 + settings.noiseSensitivity * 1.8;
      const margin = 0.003 + settings.noiseSensitivity * 0.006;
      this.threshold = clamp(this.noiseFloor * multiplier + margin, 0.009, 0.2);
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

/**
 * Continuous microphone listener. Audio never leaves this class except as short
 * segments passed to onSpeechEnd. It opens MediaRecorder only while speech is
 * detected, never routes the analyser to the output device, and never stores audio.
 */
export class VoiceCapture {
  private stream: MediaStream | null = null;
  private audioContext: AudioContext | null = null;
  private analyser: AnalyserNode | null = null;
  private sourceNode: MediaStreamAudioSourceNode | null = null;
  private samples: Float32Array<ArrayBuffer> | null = null;
  private timer: number | null = null;
  private recorder: MediaRecorder | null = null;
  private discardRecorders = new WeakSet<MediaRecorder>();
  private tracker = new NoiseTracker(() => this.callbacks.getSettings());
  private active = false;
  private paused = false;
  private speaking = false;
  private aboveThresholdFrames = 0;
  private silenceStartedAt: number | null = null;
  private speechStartedAt = 0;
  private currentNoise: NoiseCondition = "quiet";
  private currentFloor = 0.006;
  private currentRms = 0;
  private sampleRate = 48000;
  private starting = false;

  constructor(private readonly callbacks: VoiceCaptureCallbacks) {}

  isActive(): boolean {
    return this.active;
  }

  isPaused(): boolean {
    return this.paused;
  }

  setPaused(paused: boolean): void {
    this.paused = paused;
    if (paused && this.speaking) {
      // A turn started while a segment was being captured: discard the partial segment.
      this.discardActiveRecorder();
      this.speaking = false;
      this.silenceStartedAt = null;
      this.aboveThresholdFrames = 0;
      this.callbacks.onState("processing");
    }
  }

  async start(deviceId: string): Promise<boolean> {
    if (this.starting) return false;
    this.starting = true;
    this.callbacks.onState("requesting");
    try {
      if (typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia) {
        throw Object.assign(new Error("This environment does not support microphone capture."), { name: "NotSupportedError" });
      }
      if (typeof AudioContext === "undefined" && typeof (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext === "undefined") {
        throw Object.assign(new Error("Web Audio analysis is not available in this browser."), { name: "NotSupportedError" });
      }
      this.teardown();
      this.tracker.reset();
      const audioConstraints: MediaTrackConstraints = {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: false,
      };
      if (deviceId && deviceId !== "default") audioConstraints.deviceId = { exact: deviceId };
      const stream = await navigator.mediaDevices.getUserMedia({ audio: audioConstraints, video: false });
      this.stream = stream;
      const AudioCtor = window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      const context = new AudioCtor();
      this.audioContext = context;
      if (context.state === "suspended") await context.resume().catch(() => undefined);
      this.sampleRate = context.sampleRate;
      const analyser = context.createAnalyser();
      analyser.fftSize = 2048;
      analyser.smoothingTimeConstant = 0.55;
      const source = context.createMediaStreamSource(stream);
      source.connect(analyser);
      // Intentionally DO NOT connect the analyser or source to context.destination.
      this.sourceNode = source;
      this.analyser = analyser;
      this.samples = new Float32Array(new ArrayBuffer(analyser.fftSize * 4));
      const track = stream.getAudioTracks()[0];
      if (track) {
        track.onended = () => {
          if (!this.active) return;
          this.teardown();
          this.callbacks.onState("error");
          this.callbacks.onError({
            code: "microphone_disconnected",
            message: "The microphone disconnected. Reconnect it or choose another input, then start listening again.",
          });
        };
      }
      this.active = true;
      this.paused = false;
      this.speaking = false;
      this.aboveThresholdFrames = 0;
      this.silenceStartedAt = null;
      this.callbacks.onState("ready");
      this.timer = window.setInterval(() => this.tick(), 50);
      return true;
    } catch (error) {
      this.teardown();
      const name = (error as { name?: string }).name ?? "";
      if (name === "NotAllowedError" || name === "SecurityError" || name === "PermissionDeniedError") {
        this.callbacks.onState("denied");
        this.callbacks.onError({
          code: "microphone_permission_denied",
          message: "Microphone permission was denied. Allow microphone access in your browser or system privacy settings, then try again.",
        });
      } else if (name === "OverconstrainedError" || name === "ConstraintNotSatisfiedError") {
        this.callbacks.onState("unavailable");
        this.callbacks.onError({
          code: "microphone_not_found",
          message: "The selected microphone is no longer available. Choose another input device and try again.",
        });
      } else if (name === "NotFoundError" || name === "DevicesNotFoundError") {
        this.callbacks.onState("unavailable");
        this.callbacks.onError({
          code: "microphone_not_found",
          message: "No microphone was found. Connect an input device and scan again.",
        });
      } else if (name === "NotReadableError" || name === "TrackStartError") {
        this.callbacks.onState("unavailable");
        this.callbacks.onError({
          code: "microphone_in_use",
          message: "The microphone could not be opened. Another app may be using it, or the selected device is unavailable.",
        });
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
    this.active = false;
    if (this.speaking) {
      this.speaking = false;
      this.discardActiveRecorder();
    }
    this.teardown();
    this.callbacks.onState("idle");
  }

  private teardown(): void {
    this.active = false;
    if (this.timer !== null) {
      window.clearInterval(this.timer);
      this.timer = null;
    }
    if (this.recorder) {
      this.recorder.ondataavailable = null;
      this.recorder.onstop = null;
      this.recorder.onerror = null;
      try {
        if (this.recorder.state !== "inactive") this.recorder.stop();
      } catch {
        // Recorder already stopped.
      }
      this.recorder = null;
    }
    try {
      this.sourceNode?.disconnect();
      this.analyser?.disconnect();
    } catch {
      // Nodes already disconnected.
    }
    this.sourceNode = null;
    this.analyser = null;
    if (this.stream) {
      for (const track of this.stream.getTracks()) {
        track.onended = null;
        track.stop();
      }
    }
    this.stream = null;
    if (this.audioContext) {
      void this.audioContext.close().catch(() => undefined);
    }
    this.audioContext = null;
    this.samples = null;
    this.speaking = false;
    this.aboveThresholdFrames = 0;
    this.silenceStartedAt = null;
  }

  private startRecorder(): boolean {
    if (!this.stream) return false;
    const mimeType = chooseRecorderMimeType();
    let recorder: MediaRecorder;
    try {
      recorder = mimeType ? new MediaRecorder(this.stream, { mimeType }) : new MediaRecorder(this.stream);
    } catch (error) {
      this.callbacks.onError({
        code: "recorder_unavailable",
        message: `The browser could not start audio segment capture: ${(error as Error).message}`,
      });
      return false;
    }
    this.recorder = recorder;
    const chunks: Blob[] = [];
    recorder.ondataavailable = (event) => {
      // Ignore late chunks from a recorder that was replaced by a newer utterance.
      if (this.recorder === recorder && event.data && event.data.size > 0) chunks.push(event.data);
    };
    recorder.onerror = () => {
      this.callbacks.onError({ code: "recorder_error", message: "Audio segment capture failed. Text chat is still available." });
    };
    recorder.onstop = () => {
      const recorderMime = recorder.mimeType || mimeType || "audio/webm";
      const discard = this.discardRecorders.has(recorder);
      if (this.recorder === recorder) this.recorder = null;
      if (discard || chunks.length === 0) {
        if (this.active && !this.paused) this.callbacks.onState("ready");
        return;
      }
      const blob = new Blob(chunks, { type: recorderMime });
      const durationMs = Date.now() - this.speechStartedAt;
      if (durationMs < 250) {
        if (this.active && !this.paused) this.callbacks.onState("ready");
        return;
      }
      this.callbacks.onState("processing");
      this.callbacks.onSpeechEnd({
        blob,
        mimeType: recorderMime,
        durationMs,
        noiseCondition: this.currentNoise,
        rms: this.currentRms,
        noiseFloor: this.currentFloor,
        sampleRate: this.sampleRate,
      });
    };
    recorder.start(250);
    return true;
  }

  private stopRecorder(): void {
    if (this.recorder && this.recorder.state !== "inactive") {
      try {
        this.recorder.stop();
      } catch {
        // onstop may already have run.
      }
    }
  }

  private discardActiveRecorder(): void {
    if (this.recorder) {
      this.discardRecorders.add(this.recorder);
      this.stopRecorder();
    }
  }

  private tick(): void {
    if (!this.active || !this.analyser || !this.samples) return;
    const settings = this.callbacks.getSettings();
    this.analyser.getFloatTimeDomainData(this.samples);
    const samples = this.samples;
    let peak = 0;
    for (let i = 0; i < samples.length; i++) {
      const abs = Math.abs(samples[i]!);
      if (abs > peak) peak = abs;
    }
    const rawRms = computeRms(samples);
    const rawZcr = computeZeroCrossingRate(samples);
    const analysis = this.tracker.update(rawRms, rawZcr, this.speaking || this.paused);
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
      speaking: this.speaking,
      meter: analysis.meter,
    });

    if (this.paused) return;
    const now = Date.now();
    const startThreshold = analysis.threshold * (settings.noiseHandling === "auto" ? 0.72 : 0.8);
    const continueThreshold = analysis.threshold * 0.52;

    if (!this.speaking) {
      if (gated > startThreshold) this.aboveThresholdFrames++;
      else this.aboveThresholdFrames = Math.max(0, this.aboveThresholdFrames - 1);
      if (this.aboveThresholdFrames >= 3) {
        this.aboveThresholdFrames = 0;
        this.speaking = true;
        this.silenceStartedAt = null;
        this.speechStartedAt = now;
        if (!this.startRecorder()) {
          this.speaking = false;
          this.aboveThresholdFrames = 0;
          this.silenceStartedAt = null;
          this.paused = true;
          this.callbacks.onState("error");
          return;
        }
        this.callbacks.onState("capturing");
        this.callbacks.onSpeechStart();
      }
    } else {
      if (gated > continueThreshold) {
        this.silenceStartedAt = null;
      } else if (this.silenceStartedAt === null) {
        this.silenceStartedAt = now;
      }
      const silenceMs = this.silenceStartedAt === null ? 0 : now - this.silenceStartedAt;
      const maxUtteranceMs = 30_000;
      if (silenceMs >= settings.endOfSpeechMs || now - this.speechStartedAt >= maxUtteranceMs) {
        this.speaking = false;
        this.silenceStartedAt = null;
        this.stopRecorder();
        this.callbacks.onState("processing");
      }
    }

  }
}
