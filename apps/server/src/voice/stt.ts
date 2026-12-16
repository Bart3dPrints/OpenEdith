import type { Settings } from "@openedith/contracts";
import { AppError } from "../core/errors";
import { redactString } from "../core/redact";
import type { SecretStore } from "../security/secrets";
import { assertSafePublicUrl } from "../security/ssrf";
import type { SettingsService } from "../settings/service";
import { extractBase64 } from "./text";

export interface SttResult {
  text: string;
  provider: string;
  language?: string;
  latencyMs: number;
}

export interface SpeechProviderStatus {
  provider: string;
  configured: boolean;
  detail: string;
}

interface SttProviderConfig {
  id: string;
  protocol: "openai" | "deepgram";
  baseUrl: string;
  apiKey: string | null;
  model: string;
}

interface ResolvedStt extends SttProviderConfig {
  endpoint: string;
}

export interface NormalizedAudio {
  mimeType: string;
  extension: string;
  filename: string;
}

const AUDIO_MIME_ALIASES: Record<string, string> = {
  "audio/wav": "audio/wav",
  "audio/x-wav": "audio/wav",
  "audio/wave": "audio/wav",
  "audio/vnd.wave": "audio/wav",
  "audio/webm": "audio/webm",
  "audio/ogg": "audio/ogg",
  "audio/opus": "audio/ogg",
  "audio/mp4": "audio/mp4",
  "audio/m4a": "audio/mp4",
  "audio/x-m4a": "audio/mp4",
  "audio/mpeg": "audio/mpeg",
  "audio/mp3": "audio/mpeg",
  "audio/flac": "audio/flac",
  "audio/x-flac": "audio/flac",
};

/**
 * Detects the container from magic bytes first, then falls back to the declared MIME
 * type. Cloud STT endpoints use the filename extension to pick a decoder, so a WAV
 * upload must never be labelled `speech.webm`.
 */
export function normalizeAudioPayload(audio: Buffer, declaredMimeType: string): NormalizedAudio {
  const declared = (declaredMimeType || "").split(";")[0]!.trim().toLowerCase();
  let mimeType = AUDIO_MIME_ALIASES[declared] ?? "";
  if (audio.length >= 12 && audio.toString("ascii", 0, 4) === "RIFF" && audio.toString("ascii", 8, 12) === "WAVE") {
    mimeType = "audio/wav";
  } else if (audio.length >= 4 && audio.toString("ascii", 0, 4) === "OggS") {
    mimeType = "audio/ogg";
  } else if (audio.length >= 4 && audio.toString("ascii", 0, 4) === "fLaC") {
    mimeType = "audio/flac";
  } else if (audio.length >= 12 && audio.toString("ascii", 4, 8) === "ftyp") {
    mimeType = "audio/mp4";
  } else if (audio.length >= 4 && audio[0] === 0x1a && audio[1] === 0x45 && audio[2] === 0xdf && audio[3] === 0xa3) {
    mimeType = "audio/webm";
  } else if (audio.length >= 3 && audio.toString("ascii", 0, 3) === "ID3") {
    mimeType = "audio/mpeg";
  }
  if (!mimeType) mimeType = declared.startsWith("audio/") ? declared : "audio/webm";
  const extension =
    mimeType === "audio/wav" ? "wav" :
    mimeType === "audio/ogg" ? "ogg" :
    mimeType === "audio/mp4" ? "m4a" :
    mimeType === "audio/mpeg" ? "mp3" :
    mimeType === "audio/flac" ? "flac" : "webm";
  return { mimeType, extension, filename: `speech.${extension}` };
}

export interface SttOptions {
  secrets: SecretStore;
  settings: SettingsService;
  env?: NodeJS.ProcessEnv;
  fetchImpl?: typeof fetch;
  validateUrl?: (url: string) => Promise<unknown>;
}

function join(base: string, path: string): string {
  return `${base.replace(/\/+$/, "")}/${path.replace(/^\/+/, "")}`;
}

async function readError(response: Response): Promise<string> {
  const text = await response.text().catch(() => "");
  if (!text) return `HTTP ${response.status}`;
  try {
    const json = JSON.parse(text) as { error?: { message?: string } | string; message?: string; err_msg?: string };
    if (typeof json.error === "string") return json.error;
    if (json.error && typeof json.error === "object" && json.error.message) return json.error.message;
    return json.message ?? json.err_msg ?? text.slice(0, 240);
  } catch {
    return text.slice(0, 240);
  }
}

export class SpeechToTextService {
  private readonly secrets: SecretStore;
  private readonly settings: SettingsService;
  private readonly env: NodeJS.ProcessEnv;
  private readonly fetchImpl: typeof fetch;
  private readonly validateUrl: (url: string) => Promise<unknown>;
  private lastError: string | null = null;

  constructor(options: SttOptions) {
    this.secrets = options.secrets;
    this.settings = options.settings;
    this.env = options.env ?? process.env;
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.validateUrl = options.validateUrl ?? (async (url) => assertSafePublicUrl(url));
  }

  private secretsFor(providerId: string, settings: Settings): Promise<SttProviderConfig | { missing: string }> {
    return (async () => {
      if (providerId === "groq") {
        const apiKey = await this.secrets.get("provider.groq.apiKey");
        if (!apiKey) return { missing: "Groq API key is not configured." };
        return { id: "groq", protocol: "openai" as const, baseUrl: "https://api.groq.com/openai/v1", apiKey, model: settings.sttModel || "whisper-large-v3-turbo" };
      }
      if (providerId === "deepgram") {
        const apiKey = await this.secrets.get("provider.deepgram.apiKey");
        if (!apiKey) return { missing: "Deepgram API key is not configured." };
        return { id: "deepgram", protocol: "deepgram" as const, baseUrl: "https://api.deepgram.com/v1", apiKey, model: settings.sttModel || "nova-3" };
      }
      if (providerId === "nvidia") {
        const apiKey = await this.secrets.get("provider.nvidia.apiKey");
        if (!apiKey) return { missing: "NVIDIA API key is not configured." };
        const base = (await this.secrets.get("provider.nvidia.sttBaseUrl")) || this.env.NVIDIA_STT_BASE_URL || "";
        if (!base) return { missing: "NVIDIA speech-to-text requires a cloud STT base URL (set it in Connections)." };
        return { id: "nvidia", protocol: "openai" as const, baseUrl: base, apiKey, model: settings.sttModel || "openai/whisper-large-v3" };
      }
      if (providerId === "openai-compatible") {
        const base = (await this.secrets.get("provider.openai-compatible.sttBaseUrl")) || this.env.OPENAI_COMPATIBLE_STT_BASE_URL || "";
        if (!base) return { missing: "Custom cloud STT base URL is not configured." };
        const apiKey = await this.secrets.get("provider.openai-compatible.apiKey");
        return { id: "openai-compatible", protocol: "openai" as const, baseUrl: base, apiKey, model: settings.sttModel || "whisper-1" };
      }
      return { missing: "Unknown speech provider." };
    })();
  }

  private async resolve(): Promise<{ resolved: ResolvedStt | null; detail: string }> {
    const settings = this.settings.get();
    const requested = settings.sttProvider;
    if (requested === "off") return { resolved: null, detail: "Speech recognition is turned off in settings." };
    const order = requested === "auto" ? ["groq", "deepgram", "nvidia", "openai-compatible"] : [requested];
    const missing: string[] = [];
    for (const id of order) {
      const config = await this.secretsFor(id, settings);
      if ("missing" in config) {
        missing.push(config.missing);
        continue;
      }
      const isDeepgram = config.protocol === "deepgram";
      const language = settings.sttLanguage || "en";
      const endpoint = isDeepgram
        ? `${join(config.baseUrl, "/listen")}?model=${encodeURIComponent(config.model)}&smart_format=true&language=${encodeURIComponent(language)}`
        : join(config.baseUrl, "/audio/transcriptions");
      return { resolved: { ...config, endpoint }, detail: `${config.id} · ${config.model}` };
    }
    return { resolved: null, detail: requested === "auto" ? "No cloud speech-recognition provider is configured. Add a Groq or Deepgram key, or configure a custom cloud STT endpoint." : missing[0] ?? "Speech provider is not configured." };
  }

  async status(): Promise<SpeechProviderStatus> {
    const { resolved, detail } = await this.resolve();
    const settings = this.settings.get();
    if (!resolved) return { provider: settings.sttProvider, configured: false, detail };
    if (this.lastError) return { provider: resolved.id, configured: true, detail: `Last error: ${this.lastError}` };
    return { provider: resolved.id, configured: true, detail };
  }

  /** True if any cloud STT provider is available, regardless of the currently selected provider. */
  async anyConfigured(): Promise<boolean> {
    for (const id of ["groq", "deepgram", "nvidia", "openai-compatible"]) {
      const config = await this.secretsFor(id, this.settings.get());
      if (!("missing" in config)) return true;
    }
    return false;
  }

  async transcribe(input: { audioBase64: string; mimeType: string; language?: string; prompt?: string }): Promise<SttResult> {
    const { resolved, detail } = await this.resolve();
    if (!resolved) throw new AppError("stt_unconfigured", detail, 503);
    let audio: Buffer;
    try {
      audio = extractBase64(input.audioBase64).buffer;
    } catch (error) {
      throw new AppError("invalid_audio", (error as Error).message || "Invalid audio payload.", 400);
    }
    if (audio.byteLength === 0) throw new AppError("empty_audio", "The audio segment was empty.", 400);
    if (audio.byteLength > 12 * 1024 * 1024) throw new AppError("audio_too_large", "Audio segments must be 12 MB or smaller.", 413);
    try {
      await this.validateUrl(resolved.endpoint);
    } catch (error) {
      throw new AppError("stt_config_error", `The speech provider URL was rejected: ${(error as Error).message}`, 422);
    }

    const settings = this.settings.get();
    const language = (input.language || settings.sttLanguage || "en").trim();
    // Accept WAV (from the HUD's continuous PCM capture), WebM/Opus (older recorders),
    // M4A/MP4 (Safari/WKWebView), OGG, MP3 and FLAC. Detect by content, not just by header.
    const normalized = normalizeAudioPayload(audio, input.mimeType);
    const mimeType = normalized.mimeType;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 45_000);
    const started = performance.now();
    try {
      let response: Response;
      if (resolved.protocol === "deepgram") {
        response = await this.fetchImpl(resolved.endpoint, {
          method: "POST",
          headers: { Authorization: `Token ${resolved.apiKey}`, "Content-Type": mimeType, Accept: "application/json" },
          body: audio,
          signal: controller.signal,
        });
      } else {
        const form = new FormData();
        form.append("file", new Blob([new Uint8Array(audio)], { type: mimeType }), normalized.filename);
        form.append("model", resolved.model);
        if (language && language !== "auto") form.append("language", language.split("-")[0] || language);
        form.append("response_format", "json");
        // Optional vocabulary hint supplied by the caller (never ambient audio or secrets).
        const prompt = typeof input.prompt === "string" ? input.prompt.trim().slice(0, 400) : "";
        if (prompt) form.append("prompt", prompt);
        const headers: Record<string, string> = { Accept: "application/json" };
        if (resolved.apiKey) headers.Authorization = `Bearer ${resolved.apiKey}`;
        response = await this.fetchImpl(resolved.endpoint, { method: "POST", headers, body: form, signal: controller.signal });
      }
      if (!response.ok) {
        const detailText = redactString(await readError(response)).slice(0, 300);
        const code = response.status === 401 || response.status === 403 ? "stt_auth_error" : response.status === 429 ? "stt_rate_limited" : "stt_provider_error";
        this.lastError = `${response.status} ${detailText}`;
        throw new AppError(code, `${resolved.id} speech recognition failed (HTTP ${response.status}): ${detailText}`, response.status === 429 ? 429 : 502);
      }
      const body = (await response.json()) as Record<string, unknown>;
      let text = "";
      let detectedLanguage: string | undefined = language;
      if (resolved.protocol === "deepgram") {
        const results = body.results as Record<string, unknown> | undefined;
        const channels = results?.channels as Array<Record<string, unknown>> | undefined;
        const alternatives = channels?.[0]?.alternatives as Array<Record<string, unknown>> | undefined;
        text = typeof alternatives?.[0]?.transcript === "string" ? (alternatives[0].transcript as string) : "";
        const detected = channels?.[0]?.detected_language;
        if (typeof detected === "string") detectedLanguage = detected;
      } else {
        text = typeof body.text === "string" ? body.text : "";
        if (typeof body.language === "string") detectedLanguage = body.language;
      }
      this.lastError = null;
      return { text: text.trim(), provider: resolved.id, language: detectedLanguage, latencyMs: Math.round(performance.now() - started) };
    } catch (error) {
      if (error instanceof AppError) throw error;
      if (controller.signal.aborted) {
        this.lastError = "request timed out";
        throw new AppError("stt_timeout", `${resolved.id} speech recognition timed out.`, 504);
      }
      const message = redactString((error as Error).message || "network error");
      this.lastError = message;
      throw new AppError("stt_network_error", `Could not reach ${resolved.id} speech recognition: ${message}`, 502);
    } finally {
      clearTimeout(timer);
    }
  }
}
