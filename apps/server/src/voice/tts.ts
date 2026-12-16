import { randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync, chmodSync } from "node:fs";
import { join as joinPath } from "node:path";
import type { Settings } from "@openedith/contracts";
import { AppError } from "../core/errors";
import { redactString } from "../core/redact";
import type { SecretStore } from "../security/secrets";
import { assertSafePublicUrl } from "../security/ssrf";
import type { SettingsService } from "../settings/service";
import type { AudioOutputGuard } from "./guard";
import type { SpeechProviderStatus } from "./stt";

interface TtsProviderConfig {
  id: string;
  baseUrl: string;
  apiKey: string | null;
  model: string;
}

interface ResolvedTts extends TtsProviderConfig {
  endpoint: string;
}

export interface TtsOptions {
  secrets: SecretStore;
  settings: SettingsService;
  guard: AudioOutputGuard;
  cacheDir: string;
  env?: NodeJS.ProcessEnv;
  fetchImpl?: typeof fetch;
  validateUrl?: (url: string) => Promise<unknown>;
}

export interface TtsOverrides {
  provider?: Settings["ttsProvider"];
  voice?: string;
  speed?: number;
  pitch?: number;
}

export interface TtsResult {
  provider: string;
  voice: string;
  speed: number;
  pitch: number;
  pitchApplied: boolean;
  model: string;
  mimeType: string;
  filePath: string;
  audioBase64: string;
  /** Size of the generated audio artifact in bytes. */
  bytes: number;
  /** Rough duration estimate in milliseconds (computed from WAV frames or bitrate heuristic). */
  durationMsEstimate: number;
  /**
   * Synthesis never authorizes playback. Playback authorization is a separate step
   * (see voice/output.ts): it requires both the development/release guard and the user's
   * voiceOutputEnabled setting.
   */
  playbackAllowed: boolean;
  guard: ReturnType<AudioOutputGuard["status"]>;
}

export interface TtsVoiceOption {
  id: string;
  label: string;
  style?: string;
}

export interface TtsVoiceCatalog {
  provider: string;
  configured: boolean;
  availability: "documented" | "configured_only" | "unavailable";
  voices: TtsVoiceOption[];
  detail: string;
}

/**
 * Voices documented for OpenAI-compatible `/audio/speech` endpoints (for example the
 * OpenAI-compatible cloud providers EDITH can target). Only these documented IDs are
 * offered; the settings screen never lists a voice that the provider cannot generate.
 */
export const OPENAI_COMPATIBLE_VOICES: readonly TtsVoiceOption[] = [
  { id: "alloy", label: "Alloy", style: "balanced neutral" },
  { id: "ash", label: "Ash", style: "clear male" },
  { id: "ballad", label: "Ballad", style: "warm British-style male" },
  { id: "coral", label: "Coral", style: "warm female" },
  { id: "echo", label: "Echo", style: "crisp male" },
  { id: "fable", label: "Fable", style: "expressive British-style narrator" },
  { id: "nova", label: "Nova", style: "bright female" },
  { id: "onyx", label: "Onyx", style: "deep male" },
  { id: "sage", label: "Sage", style: "calm female" },
  { id: "shimmer", label: "Shimmer", style: "soft female" },
  { id: "verse", label: "Verse", style: "expressive neutral" },
] as const;

export function estimateSpeechDurationMs(mimeType: string, audio: Buffer): number {
  if (audio.length === 0) return 0;
  const lower = mimeType.toLowerCase();
  if (lower.includes("wav") || (audio.length >= 12 && audio.toString("ascii", 0, 4) === "RIFF")) {
    try {
      const parsed = parseWav16(audio);
      const frames = parsed.samples[0]?.length ?? 0;
      if (parsed.sampleRate > 0 && frames > 0) return Math.round((frames / parsed.sampleRate) * 1000);
    } catch {
      // Fall through to the bitrate heuristic below (for example 24-bit WAV).
    }
  }
  // Speech audio encoded around 128 kbps is roughly 16 KB per second.
  return Math.max(300, Math.round((audio.length / 16_000) * 1000));
}

function join(base: string, path: string): string {
  return `${base.replace(/\/+$/, "")}/${path.replace(/^\/+/, "")}`;
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function applyPronunciations(text: string, pronunciations: Record<string, string>): string {
  let output = text;
  for (const [word, replacement] of Object.entries(pronunciations)) {
    if (!word.trim()) continue;
    // Use explicit alphanumeric boundaries so words that start or end with symbols (for example "C++") still match.
    output = output.replace(new RegExp(`(?<![A-Za-z0-9])${escapeRegex(word)}(?![A-Za-z0-9])`, "gi"), replacement);
  }
  return output;
}

function extensionFor(mimeType: string): string {
  if (mimeType.includes("wav")) return "wav";
  if (mimeType.includes("ogg") || mimeType.includes("opus")) return "ogg";
  if (mimeType.includes("mpeg") || mimeType.includes("mp3")) return "mp3";
  if (mimeType.includes("aac")) return "aac";
  if (mimeType.includes("flac")) return "flac";
  return "audio";
}

/** Parses 16-bit PCM WAV and returns channel data plus header metadata. */
export function parseWav16(buffer: Buffer): { sampleRate: number; channels: number; samples: Float32Array[]; bitsPerSample: number } {
  if (buffer.length < 44 || buffer.toString("ascii", 0, 4) !== "RIFF" || buffer.toString("ascii", 8, 12) !== "WAVE") {
    throw new AppError("tts_invalid_audio", "The TTS provider returned an invalid WAV file.", 502);
  }
  let offset = 12;
  let channels = 1;
  let sampleRate = 16_000;
  let bitsPerSample = 16;
  let dataStart = -1;
  let dataLength = 0;
  while (offset + 8 <= buffer.length) {
    const id = buffer.toString("ascii", offset, offset + 4);
    const size = buffer.readUInt32LE(offset + 4);
    const body = offset + 8;
    if (id === "fmt " && body + 16 <= buffer.length) {
      channels = buffer.readUInt16LE(body + 2) || 1;
      sampleRate = buffer.readUInt32LE(body + 4) || 16_000;
      bitsPerSample = buffer.readUInt16LE(body + 14);
    } else if (id === "data") {
      dataStart = body;
      dataLength = Math.min(size, buffer.length - body);
      break;
    }
    offset = body + size + (size % 2);
  }
  if (dataStart < 0 || dataLength <= 0) throw new AppError("tts_invalid_audio", "The TTS WAV file has no audio data.", 502);
  if (bitsPerSample !== 16) throw new AppError("tts_pitch_unsupported", `Pitch shift requires 16-bit PCM WAV (provider returned ${bitsPerSample}-bit).`, 422);
  const bytesPerFrame = 2 * channels;
  const frames = Math.floor(dataLength / bytesPerFrame);
  const samples = Array.from({ length: channels }, () => new Float32Array(frames));
  for (let frame = 0; frame < frames; frame++) {
    for (let channel = 0; channel < channels; channel++) {
      samples[channel]![frame] = buffer.readInt16LE(dataStart + frame * bytesPerFrame + channel * 2) / 32768;
    }
  }
  return { sampleRate, channels, samples, bitsPerSample };
}

function encodeWav16(sampleRate: number, channels: number, samples: Float32Array[]): Buffer {
  const frames = samples[0]?.length ?? 0;
  const dataBytes = frames * channels * 2;
  const buffer = Buffer.alloc(44 + dataBytes);
  buffer.write("RIFF", 0, "ascii");
  buffer.writeUInt32LE(36 + dataBytes, 4);
  buffer.write("WAVE", 8, "ascii");
  buffer.write("fmt ", 12, "ascii");
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20);
  buffer.writeUInt16LE(channels, 22);
  buffer.writeUInt32LE(sampleRate, 24);
  buffer.writeUInt32LE(sampleRate * channels * 2, 28);
  buffer.writeUInt16LE(channels * 2, 32);
  buffer.writeUInt16LE(16, 34);
  buffer.write("data", 36, "ascii");
  buffer.writeUInt32LE(dataBytes, 40);
  let offset = 44;
  for (let frame = 0; frame < frames; frame++) {
    for (let channel = 0; channel < channels; channel++) {
      const value = Math.max(-1, Math.min(1, samples[channel]![frame] ?? 0));
      buffer.writeInt16LE(Math.round(value * 32767), offset);
      offset += 2;
    }
  }
  return buffer;
}

/**
 * Ordinary local signal processing (allowed): resample by pitch ratio, then overlap-add
 * time-stretch to retain duration. It is deterministic and does not use any AI model.
 */
export function pitchShiftSamples(samples: Float32Array, semitones: number): Float32Array {
  const n = samples.length;
  if (n === 0 || semitones === 0) return new Float32Array(samples);
  const ratio = 2 ** (semitones / 12);
  const resampledLength = Math.max(1, Math.floor(n / ratio));
  const resampled = new Float32Array(resampledLength);
  for (let i = 0; i < resampledLength; i++) {
    const src = i * ratio;
    const low = Math.floor(src);
    const frac = src - low;
    const a = samples[Math.min(n - 1, low)] ?? 0;
    const b = samples[Math.min(n - 1, low + 1)] ?? 0;
    resampled[i] = a + (b - a) * frac;
  }
  const grain = 1024;
  const hop = 512;
  const out = new Float32Array(n);
  const weights = new Float32Array(n);
  for (let pos = 0; pos < n; pos += hop) {
    const inPos = Math.floor(pos / ratio);
    for (let i = 0; i < grain; i++) {
      const dst = pos + i;
      const src = inPos + i;
      if (dst >= n || src >= resampledLength) break;
      const w = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (grain - 1));
      out[dst] = out[dst]! + resampled[src]! * w;
      weights[dst] = weights[dst]! + w;
    }
  }
  for (let i = 0; i < n; i++) {
    if (weights[i]! > 1e-4) out[i] = out[i]! / weights[i]!;
  }
  return out;
}

export function pitchShiftWav(buffer: Buffer, semitones: number): { buffer: Buffer; applied: boolean } {
  if (semitones === 0) return { buffer, applied: false };
  const parsed = parseWav16(buffer);
  const shifted = parsed.samples.map((channel) => pitchShiftSamples(channel, semitones));
  return { buffer: encodeWav16(parsed.sampleRate, parsed.channels, shifted), applied: true };
}

async function readError(response: Response): Promise<string> {
  const text = await response.text().catch(() => "");
  try {
    const json = JSON.parse(text) as { error?: { message?: string } | string; message?: string; detail?: string };
    if (typeof json.error === "string") return json.error;
    if (json.error && typeof json.error === "object" && json.error.message) return json.error.message;
    return json.message ?? json.detail ?? text.slice(0, 240);
  } catch {
    return text.slice(0, 240) || `HTTP ${response.status}`;
  }
}

export class TextToSpeechService {
  private readonly secrets: SecretStore;
  private readonly settings: SettingsService;
  private readonly env: NodeJS.ProcessEnv;
  private readonly fetchImpl: typeof fetch;
  private readonly validateUrl: (url: string) => Promise<unknown>;
  private lastError: string | null = null;

  constructor(private readonly options: TtsOptions) {
    this.secrets = options.secrets;
    this.settings = options.settings;
    this.env = options.env ?? process.env;
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.validateUrl = options.validateUrl ?? (async (url) => assertSafePublicUrl(url));
  }

  private effectiveSettings(overrides: TtsOverrides = {}): Settings {
    const base = this.settings.get();
    const next: Settings = { ...base };
    if (overrides.provider) next.ttsProvider = overrides.provider;
    if (overrides.voice) next.ttsVoice = overrides.voice;
    if (typeof overrides.speed === "number") next.ttsSpeed = overrides.speed;
    if (typeof overrides.pitch === "number") next.ttsPitch = overrides.pitch;
    return next;
  }

  private async configFor(id: string, settings: Settings): Promise<TtsProviderConfig | { missing: string }> {
    if (id === "nvidia") {
      const apiKey = await this.secrets.get("provider.nvidia.apiKey");
      const base = (await this.secrets.get("provider.nvidia.ttsBaseUrl")) || this.env.NVIDIA_TTS_BASE_URL || "";
      if (!apiKey) return { missing: "NVIDIA API key is not configured." };
      if (!base) return { missing: "NVIDIA TTS requires a cloud TTS base URL (set it in Connections)." };
      return { id: "nvidia", baseUrl: base, apiKey, model: settings.ttsModel || "tts-1" };
    }
    if (id === "openai-compatible") {
      const base = (await this.secrets.get("provider.openai-compatible.ttsBaseUrl")) || this.env.OPENAI_COMPATIBLE_TTS_BASE_URL || "";
      if (!base) return { missing: "Custom cloud TTS base URL is not configured." };
      const apiKey = await this.secrets.get("provider.openai-compatible.apiKey");
      return { id: "openai-compatible", baseUrl: base, apiKey, model: settings.ttsModel || "tts-1" };
    }
    return { missing: "Unknown TTS provider." };
  }

  private async resolve(overrides: TtsOverrides = {}): Promise<{ resolved: ResolvedTts | null; detail: string }> {
    const settings = this.effectiveSettings(overrides);
    const requested = settings.ttsProvider;
    if (requested === "off") return { resolved: null, detail: "Voice output is turned off in settings." };
    const order = requested === "auto" ? ["nvidia", "openai-compatible"] : [requested];
    const missing: string[] = [];
    for (const id of order) {
      const config = await this.configFor(id, settings);
      if ("missing" in config) {
        missing.push(config.missing);
        continue;
      }
      const endpoint = join(config.baseUrl, "/audio/speech");
      return { resolved: { ...config, endpoint }, detail: `${config.id} · ${config.model}` };
    }
    return {
      resolved: null,
      detail: requested === "auto" ? "No cloud speech-synthesis endpoint is configured. Add a custom or NVIDIA TTS base URL in Connections; local TTS models are not used." : missing[0] ?? "Voice provider is not configured.",
    };
  }

  async status(): Promise<SpeechProviderStatus> {
    const { resolved, detail } = await this.resolve();
    const settings = this.settings.get();
    if (!resolved) return { provider: settings.ttsProvider, configured: false, detail };
    if (this.lastError) return { provider: resolved.id, configured: true, detail: `Last error: ${this.lastError}` };
    return { provider: resolved.id, configured: true, detail };
  }

  /**
   * Lists only voices that the resolved provider is known to accept. A saved provider
   * is not the same as a verified live connection; `detail` stays factual.
   */
  async voices(overrides: TtsOverrides = {}): Promise<TtsVoiceCatalog> {
    const settings = this.effectiveSettings(overrides);
    const { resolved, detail } = await this.resolve(overrides);
    if (!resolved) {
      return { provider: settings.ttsProvider, configured: false, availability: "unavailable", voices: [], detail };
    }
    if (resolved.id === "openai-compatible") {
      return {
        provider: resolved.id,
        configured: true,
        availability: "documented",
        voices: [...OPENAI_COMPATIBLE_VOICES],
        detail: `Documented OpenAI-compatible voices. Your endpoint may support a different voice set; EDITH sends the selected ID unchanged. Model: ${resolved.model}.`,
      };
    }
    // NVIDIA NIM speech endpoints differ by model; no public fixed catalog is assumed.
    const configuredVoice = settings.ttsVoice.trim();
    const voices: TtsVoiceOption[] = configuredVoice
      ? [{ id: configuredVoice, label: configuredVoice, style: "configured voice" }]
      : [];
    return {
      provider: resolved.id,
      configured: true,
      availability: voices.length > 0 ? "configured_only" : "unavailable",
      voices,
      detail: voices.length > 0
        ? `The ${resolved.id} speech endpoint is model-specific; only the configured voice ID is listed. Choose another voice only if that cloud model documents it.`
        : `The ${resolved.id} speech endpoint is model-specific and no voice is configured yet. Enter a voice ID from the provider's documentation in Settings.`,
    };
  }

  async synthesize(text: string, overrides: TtsOverrides = {}): Promise<TtsResult> {
    const settings = this.effectiveSettings(overrides);
    const cleanInput = text.trim();
    if (!cleanInput) throw new AppError("empty_text", "There is no text to synthesize.", 422);
    if (cleanInput.length > 4000) throw new AppError("text_too_long", "Speech synthesis text must be 4000 characters or fewer.", 422);
    const { resolved, detail } = await this.resolve(overrides);
    if (!resolved) throw new AppError("tts_unconfigured", detail, 503);
    const spoken = applyPronunciations(cleanInput, settings.ttsPronunciations);
    const pitch = settings.ttsPitch;
    const responseFormat = pitch !== 0 ? "wav" : "mp3";
    try {
      await this.validateUrl(resolved.endpoint);
    } catch (error) {
      throw new AppError("tts_config_error", `The TTS provider URL was rejected: ${(error as Error).message}`, 422);
    }
    const body: Record<string, unknown> = {
      model: resolved.model,
      input: spoken,
      voice: settings.ttsVoice,
      speed: settings.ttsSpeed,
      response_format: responseFormat,
    };
    const headers: Record<string, string> = { "Content-Type": "application/json", Accept: "audio/*, application/json" };
    if (resolved.apiKey) headers.Authorization = `Bearer ${resolved.apiKey}`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 60_000);
    try {
      const response = await this.fetchImpl(resolved.endpoint, { method: "POST", headers, body: JSON.stringify(body), signal: controller.signal });
      if (!response.ok) {
        const message = redactString(await readError(response)).slice(0, 300);
        const code = response.status === 401 || response.status === 403 ? "tts_auth_error" : response.status === 429 ? "tts_rate_limited" : "tts_provider_error";
        this.lastError = `${response.status} ${message}`;
        throw new AppError(code, `${resolved.id} speech synthesis failed (HTTP ${response.status}): ${message}`, response.status === 429 ? 429 : 502);
      }
      let audio: Buffer<ArrayBufferLike> = Buffer.from(await response.arrayBuffer());
      if (audio.byteLength === 0) throw new AppError("tts_empty_audio", "The TTS provider returned empty audio.", 502);
      const contentType = (response.headers.get("content-type") ?? "audio/mpeg").split(";")[0]!.trim().toLowerCase();
      let mimeType = contentType.startsWith("audio/") ? contentType : "audio/mpeg";
      let pitchApplied = false;
      if (pitch !== 0) {
        if (!mimeType.includes("wav") && !(audio.toString("ascii", 0, 4) === "RIFF")) {
          throw new AppError("tts_pitch_unsupported", "The configured TTS provider did not return WAV audio, so pitch shifting cannot be applied. Set pitch to 0 or use a WAV-capable cloud TTS endpoint.", 422);
        }
        const shifted = pitchShiftWav(audio, pitch);
        audio = shifted.buffer;
        pitchApplied = shifted.applied;
        mimeType = "audio/wav";
      }
      mkdirSync(this.options.cacheDir, { recursive: true, mode: 0o700 });
      const filePath = joinPath(this.options.cacheDir, `${randomUUID()}.${extensionFor(mimeType)}`);
      writeFileSync(filePath, audio, { mode: 0o600 });
      try {
        chmodSync(filePath, 0o600);
      } catch {
        // Best effort.
      }
      this.lastError = null;
      const guard = this.options.guard.status();
      return {
        provider: resolved.id,
        voice: settings.ttsVoice,
        speed: settings.ttsSpeed,
        pitch,
        pitchApplied,
        model: resolved.model,
        mimeType,
        filePath,
        audioBase64: audio.toString("base64"),
        bytes: audio.byteLength,
        durationMsEstimate: estimateSpeechDurationMs(mimeType, audio),
        // Synthesis never authorizes playback. This build never plays audio.
        playbackAllowed: false,
        guard,
      };
    } catch (error) {
      if (error instanceof AppError) throw error;
      if (controller.signal.aborted) {
        this.lastError = "request timed out";
        throw new AppError("tts_timeout", `${resolved.id} speech synthesis timed out.`, 504);
      }
      const message = redactString((error as Error).message || "network error");
      this.lastError = message;
      throw new AppError("tts_network_error", `Could not reach ${resolved.id} speech synthesis: ${message}`, 502);
    } finally {
      clearTimeout(timer);
    }
  }
}
