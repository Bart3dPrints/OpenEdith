import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AppError } from "../src/core/errors";
import { EventBus } from "../src/core/events";
import { MemorySecretStore } from "../src/security/secrets";
import { SettingsService } from "../src/settings/service";
import { AudioOutputGuard } from "../src/voice/guard";
import {
  TextToSpeechService,
  applyPronunciations,
  parseWav16,
  pitchShiftSamples,
  pitchShiftWav,
} from "../src/voice/tts";

const scratch = mkdtempSync(join(tmpdir(), "openedith-voice-test-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

function makeWav(sampleRate: number, seconds: number, frequency: number): Buffer {
  const frames = Math.floor(sampleRate * seconds);
  const dataBytes = frames * 2;
  const buffer = Buffer.alloc(44 + dataBytes);
  buffer.write("RIFF", 0, "ascii");
  buffer.writeUInt32LE(36 + dataBytes, 4);
  buffer.write("WAVE", 8, "ascii");
  buffer.write("fmt ", 12, "ascii");
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20);
  buffer.writeUInt16LE(1, 22);
  buffer.writeUInt32LE(sampleRate, 24);
  buffer.writeUInt32LE(sampleRate * 2, 28);
  buffer.writeUInt16LE(2, 32);
  buffer.writeUInt16LE(16, 34);
  buffer.write("data", 36, "ascii");
  buffer.writeUInt32LE(dataBytes, 40);
  for (let i = 0; i < frames; i++) {
    const value = Math.round(Math.sin((2 * Math.PI * frequency * i) / sampleRate) * 0.6 * 32767);
    buffer.writeInt16LE(value, 44 + i * 2);
  }
  return buffer;
}

function zeroCrossings(samples: Float32Array): number {
  let count = 0;
  for (let i = 1; i < samples.length; i++) {
    if ((samples[i - 1]! < 0 && samples[i]! >= 0) || (samples[i - 1]! >= 0 && samples[i]! < 0)) count++;
  }
  return count;
}

function expectAppError(error: unknown, code: string, status: number): void {
  expect(error).toBeInstanceOf(AppError);
  const appError = error as AppError;
  expect(appError.code).toBe(code);
  expect(appError.status).toBe(status);
}

async function makeTts(options: { secrets?: Record<string, string>; settings?: Record<string, unknown>; fetchImpl?: typeof fetch } = {}) {
  const dir = mkdtempSync(join(scratch, "tts-"));
  const events = new EventBus();
  const settings = new SettingsService(join(dir, "settings.json"), events);
  settings.load();
  if (options.settings) settings.update(options.settings);
  const secrets = new MemorySecretStore(options.secrets ?? {});
  const guard = new AudioOutputGuard(true, false);
  const tts = new TextToSpeechService({
    secrets,
    settings,
    guard,
    cacheDir: join(dir, "cache"),
    env: {},
    fetchImpl: options.fetchImpl,
    validateUrl: async () => undefined,
  });
  return { dir, settings, secrets, guard, tts };
}

describe("audio output guard", () => {
  test("development mode blocks playback even with the env opt-in", () => {
    const guard = new AudioOutputGuard(true, true);
    const status = guard.status();
    expect(status.devMode).toBe(true);
    expect(status.audibleAllowed).toBe(false);
    expect(guard.canPlay()).toBe(false);
    let caught: unknown;
    try {
      guard.assertPlaybackAllowed();
    } catch (error) {
      caught = error;
    }
    expect((caught as { code?: string }).code).toBe("audio_guard_active");
    expect(() => guard.play(Buffer.from("x"))).toThrow();
  });

  test("release mode without explicit opt-in blocks playback", () => {
    const guard = new AudioOutputGuard(false, false);
    expect(guard.status().audibleAllowed).toBe(false);
    expect(guard.canPlay()).toBe(false);
    expect(() => guard.assertPlaybackAllowed()).toThrow("EDITH_ALLOW_AUDIBLE_OUTPUT=1");
    expect(() => guard.play(Buffer.from("x"))).toThrow();
  });

  test("release opt-in reports allowed but play() still refuses to output audio", () => {
    const guard = new AudioOutputGuard(false, true);
    expect(guard.status().audibleAllowed).toBe(true);
    expect(guard.canPlay()).toBe(true);
    expect(() => guard.assertPlaybackAllowed()).not.toThrow();
    expect(() => guard.play(Buffer.from("x"))).toThrow("Audio playback is not implemented");
  });
});

describe("pronunciations and pitch shift", () => {
  test("applyPronunciations replaces whole words only and is case-insensitive", () => {
    const out = applyPronunciations("Hello EDITH, edith. edithx stays.", { EDITH: "EE-dith", "": "ignored" });
    expect(out).toBe("Hello EE-dith, EE-dith. edithx stays.");
  });

  test("applyPronunciations handles regex characters in words", () => {
    const out = applyPronunciations("Use C++ daily", { "C++": "see plus plus" });
    expect(out).toBe("Use see plus plus daily");
  });

  test("pitchShiftSamples keeps length and doubles frequency at +12 semitones", () => {
    const sampleRate = 16_000;
    const frames = 8000;
    const input = new Float32Array(frames);
    for (let i = 0; i < frames; i++) input[i] = Math.sin((2 * Math.PI * 440 * i) / sampleRate) * 0.5;
    const shifted = pitchShiftSamples(input, 12);
    expect(shifted.length).toBe(input.length);
    const before = zeroCrossings(input);
    const after = zeroCrossings(shifted);
    // A one-octave shift should roughly double the number of zero crossings.
    expect(after).toBeGreaterThan(before * 1.6);
    expect(after).toBeLessThan(before * 2.4);
  });

  test("pitchShiftSamples returns copies for zero shift and handles empty input", () => {
    const input = new Float32Array([0.1, -0.1, 0.2]);
    const same = pitchShiftSamples(input, 0);
    expect(same).toEqual(input);
    expect(same).not.toBe(input);
    expect(pitchShiftSamples(new Float32Array(0), 3).length).toBe(0);
  });

  test("pitchShiftWav returns a valid 16-bit WAV and applies zero shift as a no-op", () => {
    const wav = makeWav(16_000, 0.2, 440);
    const parsed = parseWav16(wav);
    expect(parsed.sampleRate).toBe(16_000);
    expect(parsed.channels).toBe(1);
    expect(parsed.bitsPerSample).toBe(16);
    expect(parsed.samples[0]!.length).toBe(3200);

    const noop = pitchShiftWav(wav, 0);
    expect(noop.applied).toBe(false);
    expect(noop.buffer).toBe(wav);

    const shifted = pitchShiftWav(wav, 4);
    expect(shifted.applied).toBe(true);
    const reparsed = parseWav16(shifted.buffer);
    expect(reparsed.sampleRate).toBe(16_000);
    expect(reparsed.samples[0]!.length).toBe(3200);
    const before = zeroCrossings(parsed.samples[0]!);
    const after = zeroCrossings(reparsed.samples[0]!);
    expect(after).toBeGreaterThan(before * 1.15);
  });

  test("parseWav16 rejects invalid or non-16-bit WAV data", () => {
    expect(() => parseWav16(Buffer.from("not a wav file at all, definitely not a wave file"))).toThrow(AppError);
    const eightBit = makeWav(8000, 0.05, 300);
    eightBit.writeUInt16LE(8, 34);
    let caught: unknown;
    try {
      parseWav16(eightBit);
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(AppError);
    expect((caught as AppError).code).toBe("tts_pitch_unsupported");
  });
});

describe("cloud text-to-speech service", () => {
  const baseSecrets = { "provider.openai-compatible.ttsBaseUrl": "https://tts.example.test/v1", "provider.openai-compatible.apiKey": "tts-test-key" };

  test("synthesizes MP3 at pitch 0 with pronunciations and never allows playback", async () => {
    const requests: Array<{ url: string; headers: Record<string, string>; body: any }> = [];
    const audio = Buffer.from("ID3-test-mp3-bytes");
    const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
      requests.push({
        url: String(input),
        headers: (init?.headers ?? {}) as Record<string, string>,
        body: JSON.parse(String(init?.body ?? "{}")),
      });
      return new Response(audio, { status: 200, headers: { "Content-Type": "audio/mpeg" } });
    }) as unknown as typeof fetch;
    const { tts } = await makeTts({
      secrets: baseSecrets,
      settings: {
        ttsProvider: "openai-compatible",
        ttsVoice: "nova",
        ttsSpeed: 1.25,
        ttsPronunciations: { EDITH: "EE-dith" },
        ttsPitch: 0,
      },
      fetchImpl,
    });
    const result = await tts.synthesize("Hello EDITH, how are you?");
    expect(result.provider).toBe("openai-compatible");
    expect(result.voice).toBe("nova");
    expect(result.speed).toBe(1.25);
    expect(result.pitch).toBe(0);
    expect(result.pitchApplied).toBe(false);
    expect(result.mimeType).toBe("audio/mpeg");
    expect(result.playbackAllowed).toBe(false);
    expect(result.guard.audibleAllowed).toBe(false);
    expect(result.audioBase64).toBe(audio.toString("base64"));
    expect(result.filePath.endsWith(".mp3")).toBe(true);
    expect(existsSync(result.filePath)).toBe(true);
    expect(statSync(result.filePath).size).toBe(audio.length);
    expect(requests.length).toBe(1);
    expect(requests[0]!.url).toBe("https://tts.example.test/v1/audio/speech");
    expect(requests[0]!.headers.Authorization).toBe("Bearer tts-test-key");
    expect(requests[0]!.body.input).toBe("Hello EE-dith, how are you?");
    expect(requests[0]!.body.voice).toBe("nova");
    expect(requests[0]!.body.speed).toBe(1.25);
    expect(requests[0]!.body.response_format).toBe("mp3");
    expect(requests[0]!.body.model).toBe("tts-1");
    const status = await tts.status();
    expect(status.configured).toBe(true);
    expect(status.provider).toBe("openai-compatible");
  });

  test("requests WAV and applies local pitch shift when pitch is non-zero", async () => {
    const wav = makeWav(16_000, 0.2, 440);
    let requestBody: any;
    const fetchImpl = (async (_input: string | URL | Request, init?: RequestInit) => {
      requestBody = JSON.parse(String(init?.body ?? "{}"));
      return new Response(wav, { status: 200, headers: { "Content-Type": "audio/wav" } });
    }) as unknown as typeof fetch;
    const { tts } = await makeTts({
      secrets: baseSecrets,
      settings: { ttsProvider: "openai-compatible", ttsPitch: 3 },
      fetchImpl,
    });
    const result = await tts.synthesize("Pitch test");
    expect(requestBody.response_format).toBe("wav");
    expect(result.pitch).toBe(3);
    expect(result.pitchApplied).toBe(true);
    expect(result.mimeType).toBe("audio/wav");
    expect(result.playbackAllowed).toBe(false);
    expect(result.filePath.endsWith(".wav")).toBe(true);
    const output = Buffer.from(result.audioBase64, "base64");
    expect(readFileSync(result.filePath).equals(output)).toBe(true);
    expect(() => parseWav16(output)).not.toThrow();
  });

  test("rejects pitch shift when the provider does not return WAV", async () => {
    const fetchImpl = (async () => new Response(Buffer.from("ID3-mp3"), { status: 200, headers: { "Content-Type": "audio/mpeg" } })) as unknown as typeof fetch;
    const { tts } = await makeTts({
      secrets: baseSecrets,
      settings: { ttsProvider: "openai-compatible", ttsPitch: 2 },
      fetchImpl,
    });
    let caught: unknown;
    try {
      await tts.synthesize("Hello");
    } catch (error) {
      caught = error;
    }
    expectAppError(caught, "tts_pitch_unsupported", 422);
  });

  test("returns tts_unconfigured when no cloud provider is configured or provider is off", async () => {
    const { tts } = await makeTts();
    let caught: unknown;
    try {
      await tts.synthesize("Hello");
    } catch (error) {
      caught = error;
    }
    expectAppError(caught, "tts_unconfigured", 503);
    const off = await makeTts({ secrets: baseSecrets, settings: { ttsProvider: "off" } });
    let offError: unknown;
    try {
      await off.tts.synthesize("Hello");
    } catch (error) {
      offError = error;
    }
    expectAppError(offError, "tts_unconfigured", 503);
  });

  test("validates text and handles provider errors", async () => {
    const { tts } = await makeTts({ secrets: baseSecrets, settings: { ttsProvider: "openai-compatible" }, fetchImpl: (async () => new Response("{}", { status: 200 })) as unknown as typeof fetch });
    let empty: unknown;
    try {
      await tts.synthesize("   ");
    } catch (error) {
      empty = error;
    }
    expectAppError(empty, "empty_text", 422);

    const rateLimited = await makeTts({
      secrets: baseSecrets,
      settings: { ttsProvider: "openai-compatible" },
      fetchImpl: (async () => new Response(JSON.stringify({ error: { message: "slow down" } }), { status: 429, headers: { "Content-Type": "application/json" } })) as unknown as typeof fetch,
    });
    let limited: unknown;
    try {
      await rateLimited.tts.synthesize("Hello");
    } catch (error) {
      limited = error;
    }
    expectAppError(limited, "tts_rate_limited", 429);
    const status = await rateLimited.tts.status();
    expect(status.detail).toContain("Last error");

    const authFail = await makeTts({
      secrets: baseSecrets,
      settings: { ttsProvider: "openai-compatible" },
      fetchImpl: (async () => new Response(JSON.stringify({ error: { message: "bad key" } }), { status: 401, headers: { "Content-Type": "application/json" } })) as unknown as typeof fetch,
    });
    let authError: unknown;
    try {
      await authFail.tts.synthesize("Hello");
    } catch (error) {
      authError = error;
    }
    expectAppError(authError, "tts_auth_error", 502);

    const emptyAudio = await makeTts({
      secrets: baseSecrets,
      settings: { ttsProvider: "openai-compatible" },
      fetchImpl: (async () => new Response(new Uint8Array(0), { status: 200, headers: { "Content-Type": "audio/mpeg" } })) as unknown as typeof fetch,
    });
    let emptyAudioError: unknown;
    try {
      await emptyAudio.tts.synthesize("Hello");
    } catch (error) {
      emptyAudioError = error;
    }
    expectAppError(emptyAudioError, "tts_empty_audio", 502);
  });
});
