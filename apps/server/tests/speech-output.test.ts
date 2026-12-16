import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FakeClock } from "../src/core/clock";
import { EventBus } from "../src/core/events";
import { MemorySecretStore } from "../src/security/secrets";
import { SettingsService } from "../src/settings/service";
import { AudioOutputGuard } from "../src/voice/guard";
import {
  DevBlockedSink,
  NoopSink,
  SpeechOutputService,
  SpeechPlaybackQueue,
  type OutputSink,
  type OutputSinkResult,
  type SpeechArtifact,
} from "../src/voice/output";
import { TextToSpeechService, estimateSpeechDurationMs } from "../src/voice/tts";

const scratch = mkdtempSync(join(tmpdir(), "openedith-speech-output-test-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

function silentWav(sampleRate = 16_000, seconds = 0.25): Buffer {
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
  // Samples stay at zero: this WAV is silent.
  return buffer;
}

class MockSink implements OutputSink {
  readonly name = "mock-silent";
  readonly calls: SpeechArtifact[] = [];
  handler: (artifact: SpeechArtifact, signal?: AbortSignal) => Promise<OutputSinkResult> = async () => ({ status: "played", detail: "mock playback completed" });

  async play(artifact: SpeechArtifact, signal?: AbortSignal): Promise<OutputSinkResult> {
    this.calls.push(artifact);
    return this.handler(artifact, signal);
  }
}

function makeArtifact(id: string, overrides: Partial<SpeechArtifact> = {}): SpeechArtifact {
  return {
    id,
    text: "Hello from EDITH.",
    filePath: join(scratch, `${id}.wav`),
    mimeType: "audio/wav",
    bytes: 8000,
    durationMsEstimate: 500,
    provider: "openai-compatible",
    voice: "nova",
    model: "tts-1",
    createdAt: new Date(0).toISOString(),
    ...overrides,
  };
}

async function makeSetup(options: { devMode?: boolean; allowAudible?: boolean; setting?: boolean; sink?: OutputSink } = {}) {
  const dir = mkdtempSync(join(scratch, "setup-"));
  const clock = new FakeClock();
  const events = new EventBus();
  const settings = new SettingsService(join(dir, "settings.json"), events);
  settings.load();
  if (options.setting) settings.update({ voiceOutputEnabled: true });
  const secrets = new MemorySecretStore({
    "provider.openai-compatible.ttsBaseUrl": "https://tts.example.test/v1",
    "provider.openai-compatible.apiKey": "tts-test-key",
  });
  const guard = new AudioOutputGuard(options.devMode ?? true, options.allowAudible ?? false);
  const tts = new TextToSpeechService({
    secrets,
    settings,
    guard,
    cacheDir: join(dir, "cache"),
    env: {},
    fetchImpl: (async () => new Response(silentWav(), { status: 200, headers: { "Content-Type": "audio/wav" } })) as unknown as typeof fetch,
    validateUrl: async () => undefined,
  });
  const sink = options.sink ?? new MockSink();
  const queue = new SpeechPlaybackQueue({ guard, settings, events, tts, sink, clock });
  const service = new SpeechOutputService({ guard, settings, events, tts, sink, clock });
  return { dir, clock, events, settings, guard, tts, sink, queue, service };
}

function eventTypes(events: EventBus): string[] {
  return events.recent(50).map((event) => event.type);
}

describe("speech output pipeline and guard", () => {
  test("development guard blocks playback even when the user setting is enabled and a sink exists", async () => {
    const sink = new MockSink();
    const { settings, events, queue, service } = await makeSetup({ devMode: true, allowAudible: true, setting: true, sink });
    expect(settings.get().voiceOutputEnabled).toBe(true);
    const authorization = queue.authorize();
    expect(authorization.authorized).toBe(false);
    expect(authorization.reason).toContain("Development audio guard");
    expect(authorization.guard.devMode).toBe(true);

    const { authorization: submitAuth, completion } = queue.submit(makeArtifact("blocked-1"));
    expect(submitAuth.authorized).toBe(false);
    const record = await completion;
    expect(record.status).toBe("blocked");
    expect(record.audible).toBe(false);
    expect(sink.calls.length).toBe(0);
    expect(eventTypes(events)).toContain("speech.blocked");
    expect(eventTypes(events)).toContain("speech.completed");

    // Full synthesis pipeline also stays blocked: artifact is created, nothing is played.
    const submission = await service.synthesizeAndSubmit("Silent pipeline test.");
    expect(submission.authorization.authorized).toBe(false);
    expect(submission.artifact.bytes).toBeGreaterThan(0);
    expect(submission.artifact.durationMsEstimate).toBeGreaterThan(0);
    expect((await submission.completion).status).toBe("blocked");
    expect(sink.calls.length).toBe(0);
  });

  test("release guard still requires the voiceOutputEnabled setting and a registered sink", async () => {
    const disabled = await makeSetup({ devMode: false, allowAudible: true, setting: false });
    const authDisabled = disabled.queue.authorize();
    expect(authDisabled.authorized).toBe(false);
    expect(authDisabled.reason).toContain("Voice output is disabled");
    const blocked = await disabled.queue.submit(makeArtifact("setting-off"));
    expect((await blocked.completion).status).toBe("blocked");

    const noSink = await makeSetup({ devMode: false, allowAudible: true, setting: true, sink: undefined });
    // Force no sink by constructing a queue directly without the default mock sink.
    const { guard, settings, events, tts, clock } = noSink;
    const queueNoSink = new SpeechPlaybackQueue({ guard, settings, events, tts, clock });
    const authNoSink = queueNoSink.authorize();
    expect(authNoSink.authorized).toBe(false);
    expect(authNoSink.reason).toContain("No output sink");
    expect((await queueNoSink.submit(makeArtifact("no-sink")).completion).status).toBe("blocked");
  });

  test("dev-blocked and noop sinks never report audio as played", async () => {
    const artifact = makeArtifact("sink-check");
    expect((await new DevBlockedSink().play(artifact)).status).toBe("skipped");
    expect((await new NoopSink().play(artifact)).status).toBe("skipped");
  });

  test("authorized release queue plays sequentially and emits synthesis then completion events", async () => {
    const sink = new MockSink();
    const { events, queue, clock } = await makeSetup({ devMode: false, allowAudible: true, setting: true, sink });
    const order: string[] = [];
    let releaseFirst: (() => void) | null = null;
    sink.handler = async (artifact) => {
      order.push(`start:${artifact.id}`);
      if (artifact.id === "first") {
        await new Promise<void>((resolve) => {
          releaseFirst = resolve;
        });
      }
      order.push(`end:${artifact.id}`);
      return { status: "played", detail: "ok" };
    };

    const first = queue.submit(makeArtifact("first"));
    const second = queue.submit(makeArtifact("second"));
    expect(first.authorization.authorized).toBe(true);
    expect(queue.size()).toBe(2);
    // Wait until the first item starts playing.
    for (let i = 0; i < 20 && !releaseFirst; i++) await new Promise((resolve) => setTimeout(resolve, 1));
    expect(order).toEqual(["start:first"]);
    expect(queue.isActive()).toBe(true);
    releaseFirst!();
    const [firstRecord, secondRecord] = await Promise.all([first.completion, second.completion]);
    expect(firstRecord.status).toBe("played");
    expect(firstRecord.audible).toBe(true);
    expect(secondRecord.status).toBe("played");
    expect(order).toEqual(["start:first", "end:first", "start:second", "end:second"]);
    expect(queue.size()).toBe(0);
    expect(sink.calls.map((call) => call.id)).toEqual(["first", "second"]);

    const completedEvents = events.recent(20).filter((event) => event.type === "speech.completed");
    expect(completedEvents.map((event) => event.data.artifactId)).toEqual(["first", "second"]);
    expect(completedEvents[0]!.data.completedAt).toBe(new Date(clock.now()).toISOString());
    expect(events.recent(20).filter((event) => event.type === "voice.synthesis").every((event) => event.data.playable === true)).toBe(true);
  });

  test("cancelling a queued item settles it as cancelled and skips the sink; cancelling the current item unblocks the queue", async () => {
    const sink = new MockSink();
    const { queue, events } = await makeSetup({ devMode: false, allowAudible: true, setting: true, sink });
    let releaseFirst: (() => void) | null = null;
    sink.handler = async (artifact, signal) => {
      if (artifact.id === "current") {
        await new Promise<void>((resolve) => {
          releaseFirst = resolve;
          signal?.addEventListener("abort", () => resolve(), { once: true });
        });
        return { status: "played", detail: "finished after cancel" };
      }
      return { status: "played", detail: "ok" };
    };
    const current = queue.submit(makeArtifact("current"));
    const queued = queue.submit(makeArtifact("queued"));
    const last = queue.submit(makeArtifact("last"));
    for (let i = 0; i < 20 && !releaseFirst; i++) await new Promise((resolve) => setTimeout(resolve, 1));

    // Cancel the waiting item before it starts.
    expect(queue.cancel("queued")).toBe(1);
    expect((await queued.completion).status).toBe("cancelled");
    expect(sink.calls.some((call) => call.id === "queued")).toBe(false);

    // Cancel the currently playing item; the next queued item still plays.
    expect(queue.cancel("current")).toBe(1);
    const currentRecord = await current.completion;
    expect(currentRecord.status).toBe("cancelled");
    const lastRecord = await last.completion;
    expect(lastRecord.status).toBe("played");
    expect(sink.calls.map((call) => call.id)).toEqual(["current", "last"]);
    expect(events.recent(30).filter((event) => event.type === "speech.completed").map((event) => event.data.status)).toContain("cancelled");
  });

  test("disabling voice output after enqueue blocks the next utterance at play time", async () => {
    const sink = new MockSink();
    const { queue, settings } = await makeSetup({ devMode: false, allowAudible: true, setting: true, sink });
    let releaseFirst: (() => void) | null = null;
    sink.handler = async (artifact) => {
      if (artifact.id === "one") {
        await new Promise<void>((resolve) => {
          releaseFirst = resolve;
        });
      }
      return { status: "played" };
    };
    const one = queue.submit(makeArtifact("one"));
    const two = queue.submit(makeArtifact("two"));
    for (let i = 0; i < 20 && !releaseFirst; i++) await new Promise((resolve) => setTimeout(resolve, 1));
    settings.update({ voiceOutputEnabled: false });
    releaseFirst!();
    expect((await one.completion).status).toBe("played");
    expect((await two.completion).status).toBe("blocked");
    expect(sink.calls.map((call) => call.id)).toEqual(["one"]);
  });

  test("sink failures and full queues report honest non-audible completions", async () => {
    const sink = new MockSink();
    const { queue } = await makeSetup({ devMode: false, allowAudible: true, setting: true, sink });
    sink.handler = async () => ({ status: "failed", detail: "sink error" });
    const record = await queue.submit(makeArtifact("fail-1")).completion;
    expect(record.status).toBe("failed");
    expect(record.audible).toBe(false);
    expect(record.detail).toBe("sink error");

    const tiny = await makeSetup({ devMode: false, allowAudible: true, setting: true, sink: new MockSink() });
    const tinyQueue = new SpeechPlaybackQueue({
      guard: tiny.guard,
      settings: tiny.settings,
      events: tiny.events,
      tts: tiny.tts,
      sink: tiny.sink,
      clock: tiny.clock,
      maxQueue: 1,
    });
    let release: (() => void) | null = null;
    (tiny.sink as MockSink).handler = async () => {
      await new Promise<void>((resolve) => {
        release = resolve;
      });
      return { status: "played" };
    };
    const first = tinyQueue.submit(makeArtifact("q1"));
    for (let i = 0; i < 20 && !release; i++) await new Promise((resolve) => setTimeout(resolve, 1));
    const rejected = await tinyQueue.submit(makeArtifact("q2")).completion;
    expect(rejected.status).toBe("failed");
    expect(rejected.detail).toContain("queue is full");
    release!();
    expect((await first.completion).status).toBe("played");
  });
});

describe("TTS artifact metadata and voice catalog", () => {
  test("estimateSpeechDurationMs uses WAV frames and a bounded heuristic otherwise", () => {
    const wav = silentWav(16_000, 0.5);
    expect(estimateSpeechDurationMs("audio/wav", wav)).toBe(500);
    expect(estimateSpeechDurationMs("audio/mpeg", Buffer.alloc(32_000))).toBe(2000);
    expect(estimateSpeechDurationMs("audio/mpeg", Buffer.alloc(10))).toBe(300);
    expect(estimateSpeechDurationMs("audio/wav", Buffer.alloc(0))).toBe(0);
  });

  test("voices() lists documented OpenAI-compatible voices only when a provider is configured", async () => {
    const unconfiguredDir = mkdtempSync(join(scratch, "unconfigured-"));
    const unconfiguredSettings = new SettingsService(join(unconfiguredDir, "settings.json"), new EventBus());
    unconfiguredSettings.load();
    const unconfiguredTts = new TextToSpeechService({
      secrets: new MemorySecretStore({}),
      settings: unconfiguredSettings,
      guard: new AudioOutputGuard(true, false),
      cacheDir: join(unconfiguredDir, "cache"),
      env: {},
      validateUrl: async () => undefined,
    });
    const empty = await unconfiguredTts.voices();
    expect(empty.configured).toBe(false);
    expect(empty.availability).toBe("unavailable");
    expect(empty.voices).toEqual([]);

    const configured = await makeSetup();
    configured.settings.update({ ttsProvider: "openai-compatible", ttsVoice: "nova" });
    const catalog = await configured.tts.voices();
    expect(catalog.configured).toBe(true);
    expect(catalog.availability).toBe("documented");
    expect(catalog.provider).toBe("openai-compatible");
    const ids = catalog.voices.map((voice) => voice.id);
    expect(ids).toContain("nova");
    expect(ids).toContain("alloy");
    // Unknown / Kokoro-only IDs are not advertised for an OpenAI-compatible endpoint.
    expect(ids).not.toContain("bm_george");
    expect(ids).not.toContain("robotic");
    expect(catalog.detail).toContain("tts-1");
  });

  test("NVIDIA voices list only the configured voice ID because its catalog is model-specific", async () => {
    const dir = mkdtempSync(join(scratch, "nvidia-"));
    const settings = new SettingsService(join(dir, "settings.json"), new EventBus());
    settings.load();
    settings.update({ ttsProvider: "nvidia", ttsVoice: "custom-voice-id", ttsModel: "custom-tts" });
    const tts = new TextToSpeechService({
      secrets: new MemorySecretStore({
        "provider.nvidia.apiKey": "nvapi-test",
        "provider.nvidia.ttsBaseUrl": "https://tts.example.test/v1",
      }),
      settings,
      guard: new AudioOutputGuard(true, false),
      cacheDir: join(dir, "cache"),
      env: {},
      validateUrl: async () => undefined,
    });
    const catalog = await tts.voices();
    expect(catalog.configured).toBe(true);
    expect(catalog.availability).toBe("configured_only");
    expect(catalog.voices.map((voice) => voice.id)).toEqual(["custom-voice-id"]);
    expect(catalog.voices.length).toBe(1);
  });

  test("synthesize returns artifact byte size and duration estimate while playback stays false", async () => {
    const { settings, tts } = await makeSetup({ setting: true });
    settings.update({ ttsProvider: "openai-compatible", ttsVoice: "nova", ttsPitch: 0 });
    const result = await tts.synthesize("Hello silent world.");
    expect(result.bytes).toBe(44 + 16_000 * 0.25 * 2);
    expect(result.durationMsEstimate).toBe(250);
    expect(result.playbackAllowed).toBe(false);
    expect(result.guard.audibleAllowed).toBe(false);
  });
});
