import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FakeClock } from "../src/core/clock";
import { AppError } from "../src/core/errors";
import { EventBus } from "../src/core/events";
import { testProviderConnection } from "../src/providers/connection-test";
import { ProviderRegistry } from "../src/providers/registry";
import { ModelPerformanceTracker, ModelRouter, classifyIntent, classifyTask } from "../src/providers/router";
import { ProviderHttpError } from "../src/providers/types";
import { MemorySecretStore } from "../src/security/secrets";
import { SettingsService } from "../src/settings/service";
import { SpeechToTextService, normalizeAudioPayload } from "../src/voice/stt";
import { chatFetch, chatTextResponse, chatToolCallResponse, jsonResponse, mockFetch } from "./helpers";

const scratch = mkdtempSync(join(tmpdir(), "openedith-provider-test-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

function makeRegistry(options: { secrets?: Record<string, string>; fetchImpl?: typeof fetch } = {}) {
  const clock = new FakeClock();
  const offlineFetch = (async () => new Response("offline", { status: 503 })) as unknown as typeof fetch;
  const registry = new ProviderRegistry(new MemorySecretStore(options.secrets ?? {}), {}, options.fetchImpl ?? offlineFetch, clock);
  const router = new ModelRouter(registry, clock);
  return { registry, router, clock };
}

async function catchError(fn: () => unknown): Promise<unknown> {
  try {
    await fn();
  } catch (error) {
    return error;
  }
  return undefined;
}

describe("free-only provider registry", () => {
  test("OmniRoute advertises only the existing built-in combo when discovery fails, and keeps free allowed combos when listed", async () => {
    const offline = makeRegistry({ fetchImpl: (async () => { throw new Error("connection refused"); }) as unknown as typeof fetch });
    const models = await offline.registry.getModels();
    expect(models.map((model) => model.modelKey)).toEqual(["omniroute:ultron-free"]);
    expect(models.every((model) => model.free && model.providerId === "omniroute" && model.source === "combo")).toBe(true);

    const filtered = makeRegistry({
      fetchImpl: mockFetch(() => jsonResponse({ data: [{ id: "edith-free" }, { id: "ultron-free" }, { id: "gpt-4o" }, { id: "my-paid-combo" }] })).fetchImpl,
    });
    const discovered = await filtered.registry.getModels();
    expect(discovered.map((model) => model.id).sort()).toEqual(["edith-free", "ultron-free"]);
  });

  test("OmniRoute is reported online when the gateway health endpoint answers", async () => {
    const mock = chatFetch();
    const { registry } = makeRegistry({ fetchImpl: mock.fetchImpl });
    const health = await registry.getHealth();
    const omni = health.find((item) => item.id === "omniroute")!;
    expect(omni.status).toBe("online");
    expect(omni.configured).toBe(true);
    expect(health.find((item) => item.id === "nvidia")!.status).toBe("unconfigured");
    expect(health.find((item) => item.id === "openrouter")!.status).toBe("unconfigured");
    expect(health.find((item) => item.id === "groq")!.status).toBe("unconfigured");
    expect(health.find((item) => item.id === "openai-compatible")!.status).toBe("unconfigured");
  });

  test("NVIDIA discovery removes embedding, speech, image, and audio models", async () => {
    const fetchImpl = mockFetch((call) => {
      if (call.url.includes("127.0.0.1:20128")) return jsonResponse({ data: [{ id: "edith-free" }, { id: "ultron-free" }] });
      if (call.url === "https://integrate.api.nvidia.com/v1/models") {
        return jsonResponse({
          data: [
            { id: "meta/llama-3.3-70b-instruct" },
            { id: "nvidia/nv-embedqa-e5-v5" },
            { id: "openai/whisper-large-v3" },
            { id: "stabilityai/stable-diffusion-xl" },
            { id: "deepseek-ai/deepseek-r1" },
            { id: "nvidia/parakeet-tdt-0.6b" },
          ],
        });
      }
      return jsonResponse({ error: { message: "unexpected" } }, 404);
    }).fetchImpl;
    const { registry } = makeRegistry({ secrets: { "provider.nvidia.apiKey": "nvapi-test" }, fetchImpl });
    const models = (await registry.getModels()).filter((model) => model.providerId === "nvidia");
    expect(models.map((model) => model.id)).toEqual(["deepseek-ai/deepseek-r1", "meta/llama-3.3-70b-instruct"]);
    expect(models.every((model) => model.free)).toBe(true);
    const deepseek = models.find((model) => model.id === "deepseek-ai/deepseek-r1")!;
    expect(deepseek.capabilities.tools).toBe(false);
    expect(deepseek.capabilities.reasoning).toBe(true);
  });

  test("OpenRouter keeps only zero-price text models and the :free suffix", async () => {
    const fetchImpl = mockFetch((call) => {
      if (call.url.includes("127.0.0.1:20128")) return jsonResponse({ data: [{ id: "edith-free" }, { id: "ultron-free" }] });
      if (call.url === "https://openrouter.ai/api/v1/models") {
        return jsonResponse({
          data: [
            { id: "meta-llama/llama-3.3-70b-instruct:free", pricing: { prompt: "0", completion: "0" }, architecture: { output_modalities: ["text"] } },
            { id: "vendor/paid-model", pricing: { prompt: "0.000001", completion: "0.000002" }, architecture: { output_modalities: ["text"] } },
            { id: "vendor/free-zero", pricing: { prompt: "0", completion: "0" }, architecture: { output_modalities: ["text"] } },
            { id: "vendor/free-image", pricing: { prompt: "0", completion: "0" }, architecture: { output_modalities: ["image"] } },
            { id: "vendor/no-pricing" },
            { id: "vendor/free-suffix:free", architecture: { output_modalities: ["text"] } },
            { id: "vendor/partial-free", pricing: { prompt: "0", completion: "0.0001" }, architecture: { output_modalities: ["text"] } },
          ],
        });
      }
      return jsonResponse({ error: { message: "unexpected" } }, 404);
    }).fetchImpl;
    const { registry } = makeRegistry({ secrets: { "provider.openrouter.apiKey": "or-test" }, fetchImpl });
    const models = (await registry.getModels()).filter((model) => model.providerId === "openrouter");
    expect(models.map((model) => model.id).sort()).toEqual([
      "meta-llama/llama-3.3-70b-instruct:free",
      "vendor/free-suffix:free",
      "vendor/free-zero",
    ]);
    expect(models.every((model) => model.free)).toBe(true);
  });

  test("Groq discovery removes speech models", async () => {
    const fetchImpl = mockFetch((call) => {
      if (call.url.includes("127.0.0.1:20128")) return jsonResponse({ data: [{ id: "edith-free" }, { id: "ultron-free" }] });
      if (call.url === "https://api.groq.com/openai/v1/models") {
        return jsonResponse({
          data: [{ id: "llama-3.3-70b-versatile" }, { id: "whisper-large-v3" }, { id: "distil-whisper-large-v3-en" }, { id: "openai/gpt-oss-120b" }],
        });
      }
      return jsonResponse({ error: { message: "unexpected" } }, 404);
    }).fetchImpl;
    const { registry } = makeRegistry({ secrets: { "provider.groq.apiKey": "gsk_test" }, fetchImpl });
    const models = (await registry.getModels()).filter((model) => model.providerId === "groq");
    expect(models.map((model) => model.id).sort()).toEqual(["llama-3.3-70b-versatile", "openai/gpt-oss-120b"]);
  });

  test("chat rejects paid models and unknown providers before any network call", async () => {
    const mock = chatFetch();
    const { registry } = makeRegistry({ fetchImpl: mock.fetchImpl });
    const paid = await catchError(() => registry.chat("omniroute", "gpt-4o", { messages: [{ role: "user", content: "hi" }] }));
    expect(paid).toBeInstanceOf(ProviderHttpError);
    expect((paid as ProviderHttpError).code).toBe("model_not_allowed");
    const unknown = await catchError(() => registry.chat("not-a-provider", "model", { messages: [{ role: "user", content: "hi" }] }));
    expect(unknown).toBeInstanceOf(ProviderHttpError);
    expect((unknown as ProviderHttpError).code).toBe("unknown_provider");
    expect(mock.calls.some((call) => call.url.endsWith("/chat/completions"))).toBe(false);
  });

  test("streaming responses parse text deltas and tool calls", async () => {
    const mock = chatFetch({
      onChat: (body) => {
        if (body.tools && body.tools.length > 0) {
          return chatToolCallResponse([{ id: "call_1", name: "system_info", arguments: {} }]);
        }
        return chatTextResponse(["Hello", " ", "world"]);
      },
    });
    const { registry } = makeRegistry({ fetchImpl: mock.fetchImpl });
    const tool = {
      id: "system_info",
      title: "System information",
      description: "Read safe system information.",
      risk: "low" as const,
      parameters: { type: "object", properties: {} },
      platforms: ["all" as const],
      timeoutMs: 8000,
      requiresApproval: false,
    };
    const response = await registry.chat("omniroute", "edith-free", {
      messages: [{ role: "user", content: "hi" }],
      tools: [tool],
      toolChoice: "auto",
    });
    expect(response.providerId).toBe("omniroute");
    expect(response.model).toBe("edith-free");
    expect(response.toolCalls.length).toBe(1);
    expect(response.toolCalls[0]).toMatchObject({ id: "call_1", name: "system_info", arguments: {} });
    expect(response.finishReason).toBe("tool_calls");
    const chatCall = mock.calls.find((call) => call.url.endsWith("/chat/completions"))!;
    expect(chatCall.body.stream).toBe(true);
    expect(chatCall.body.messages[0]).toEqual({ role: "user", content: "hi" });
    expect(chatCall.body.tools[0].function.name).toBe("system_info");
    expect(chatCall.body.tools[0].type).toBe("function");

    const textDeltas: string[] = [];
    const plain = await registry.chat("omniroute", "edith-free", {
      messages: [{ role: "user", content: "hello" }],
      onTextDelta: (delta) => textDeltas.push(delta),
    });
    expect(plain.text).toBe("Hello world");
    expect(textDeltas).toEqual(["Hello", " ", "world"]);
  });

  test("non-streaming JSON completions are accepted too", async () => {
    const mock = chatFetch({
      onChat: () =>
        jsonResponse({
          choices: [{ message: { content: "JSON reply" }, finish_reason: "stop" }],
          usage: { prompt_tokens: 5, completion_tokens: 2, total_tokens: 7 },
        }),
    });
    const { registry } = makeRegistry({ fetchImpl: mock.fetchImpl });
    const response = await registry.chat("omniroute", "edith-free", { messages: [{ role: "user", content: "hello" }] });
    expect(response.text).toBe("JSON reply");
    expect(response.finishReason).toBe("stop");
    expect(response.usage?.totalTokens).toBe(7);
  });
});

describe("model routing", () => {
  test("classifyTask picks modes from the request text", () => {
    expect(classifyTask([{ role: "user", content: "hi" }], "auto", true).mode).toBe("fast");
    expect(classifyTask([{ role: "user", content: "Help me debug this TypeScript function" }], "auto", true).mode).toBe("coding");
    expect(classifyTask([{ role: "user", content: "Analyze the trade-offs of this architecture" }], "auto", true).mode).toBe("reasoning");
    expect(classifyTask([{ role: "user", content: "open the calendar" }], "auto", true).mode).toBe("tools");
    expect(classifyTask([{ role: "user", content: "open the calendar" }], "auto", false).mode).toBe("balanced");
    expect(classifyTask([{ role: "user", content: "tell me a story" }], "auto", true).mode).toBe("balanced");
    expect(classifyTask([{ role: "user", content: "x".repeat(401) }], "auto", true).mode).toBe("reasoning");
    expect(classifyTask([{ role: "user", content: "hi" }], "coding", true)).toEqual({ mode: "coding", reason: "Requested routing mode: coding" });
  });

  test("manual routing validates the model selection against the free catalog", async () => {
    const mock = chatFetch();
    const { router } = makeRegistry({ fetchImpl: mock.fetchImpl });
    const ok = await router.plan({ messages: [{ role: "user", content: "hello" }], mode: "manual", manualModel: "omniroute:edith-free" });
    expect(ok.mode).toBe("manual");
    expect(ok.candidates.map((candidate) => candidate.modelKey)).toEqual(["omniroute:edith-free"]);

    const missing = await catchError(() => router.plan({ messages: [{ role: "user", content: "hello" }], mode: "manual", manualModel: "" }));
    expect((missing as ProviderHttpError).code).toBe("manual_model_required");
    const invalidKey = await catchError(() => router.plan({ messages: [{ role: "user", content: "hello" }], mode: "manual", manualModel: "no-colon" }));
    expect((invalidKey as ProviderHttpError).code).toBe("manual_model_required");
    const paid = await catchError(() => router.plan({ messages: [{ role: "user", content: "hello" }], mode: "manual", manualModel: "omniroute:gpt-4o" }));
    expect((paid as ProviderHttpError).code).toBe("manual_model_unavailable");
  });

  test("router falls back to the next free combo after a provider failure", async () => {
    const mock = chatFetch({
      onChat: (body) => {
        if (body.model === "edith-free") return jsonResponse({ error: { message: "gateway down" } }, 503);
        return chatTextResponse(["Fallback ", "works."]);
      },
    });
    const { router } = makeRegistry({ fetchImpl: mock.fetchImpl });
    const fallbacks: string[] = [];
    const response = await router.chat({
      messages: [{ role: "user", content: "hello" }],
      onFallback: (failure) => fallbacks.push(`${failure.providerId}:${failure.modelId}:${failure.code}`),
    });
    expect(response.providerId).toBe("omniroute");
    expect(response.model).toBe("ultron-free");
    expect(response.text).toBe("Fallback works.");
    expect(response.attempts.length).toBe(2);
    expect(response.attempts[0]).toMatchObject({ modelId: "edith-free", ok: false, code: "provider_error" });
    expect(response.attempts[1]).toMatchObject({ modelId: "ultron-free", ok: true });
    expect(fallbacks).toEqual(["omniroute:edith-free:provider_error"]);
  });

  test("router reports all_providers_failed with the last errors", async () => {
    const mock = chatFetch({ onChat: () => jsonResponse({ error: { message: "gateway unavailable" } }, 503) });
    const { router } = makeRegistry({ fetchImpl: mock.fetchImpl });
    const error = await catchError(() => router.chat({ messages: [{ role: "user", content: "hello" }] }));
    expect(error).toBeInstanceOf(ProviderHttpError);
    expect((error as ProviderHttpError).code).toBe("all_providers_failed");
    expect((error as ProviderHttpError).message).toContain("gateway unavailable");
  });

  test("router surfaces manual mode errors from chat()", async () => {
    const mock = chatFetch();
    const { router } = makeRegistry({ fetchImpl: mock.fetchImpl });
    const error = await catchError(() => router.chat({ messages: [{ role: "user", content: "hello" }], mode: "manual", manualModel: "omniroute:gpt-4o" }));
    expect((error as ProviderHttpError).code).toBe("manual_model_unavailable");
  });
});

describe("cloud speech-to-text service", () => {
  async function makeStt(secrets: Record<string, string>, settings: Record<string, unknown>, fetchImpl?: typeof fetch) {
    const dir = mkdtempSync(join(scratch, "stt-"));
    const settingsService = new SettingsService(join(dir, "settings.json"), new EventBus());
    settingsService.load();
    settingsService.update(settings);
    const stt = new SpeechToTextService({
      secrets: new MemorySecretStore(secrets),
      settings: settingsService,
      env: {},
      fetchImpl,
      validateUrl: async () => undefined,
    });
    return { stt, settingsService };
  }

  const audioB64 = Buffer.from("fake-webm-audio-bytes").toString("base64");

  test("unconfigured or disabled providers return stt_unconfigured", async () => {
    const { stt } = await makeStt({}, {});
    const error = await catchError(() => stt.transcribe({ audioBase64: audioB64, mimeType: "audio/webm" }));
    expect(error).toBeInstanceOf(AppError);
    expect((error as AppError).code).toBe("stt_unconfigured");
    expect((error as AppError).status).toBe(503);
    const status = await stt.status();
    expect(status.configured).toBe(false);
    expect(await stt.anyConfigured()).toBe(false);

    const off = await makeStt({ "provider.groq.apiKey": "gsk_test" }, { sttProvider: "off" });
    const offError = await catchError(() => off.stt.transcribe({ audioBase64: audioB64, mimeType: "audio/webm" }));
    expect((offError as AppError).code).toBe("stt_unconfigured");
    expect(await off.stt.anyConfigured()).toBe(true);
  });

  test("Groq transcription uploads form data and returns the transcript", async () => {
    let captured: { url: string; headers: Record<string, string>; form: FormData } | null = null;
    const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
      captured = {
        url: String(input),
        headers: (init?.headers ?? {}) as Record<string, string>,
        form: init?.body as FormData,
      };
      return jsonResponse({ text: "  hello from groq  ", language: "en" });
    }) as unknown as typeof fetch;
    const { stt } = await makeStt({ "provider.groq.apiKey": "gsk_test" }, { sttProvider: "groq", sttLanguage: "en-US" }, fetchImpl);
    const result = await stt.transcribe({ audioBase64: `data:audio/webm;base64,${audioB64}`, mimeType: "audio/webm" });
    expect(result.text).toBe("hello from groq");
    expect(result.provider).toBe("groq");
    expect(result.language).toBe("en");
    expect(captured).not.toBeNull();
    expect(captured!.url).toBe("https://api.groq.com/openai/v1/audio/transcriptions");
    expect(captured!.headers.Authorization).toBe("Bearer gsk_test");
    expect(captured!.form.get("model")).toBe("whisper-large-v3-turbo");
    expect(captured!.form.get("language")).toBe("en");
    expect(captured!.form.get("response_format")).toBe("json");
    expect(captured!.form.get("file")).toBeTruthy();
    expect((await stt.status()).configured).toBe(true);
  });

  test("Deepgram transcription uses raw audio and the Token header", async () => {
    let captured: { url: string; headers: Record<string, string> } | null = null;
    const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
      captured = { url: String(input), headers: (init?.headers ?? {}) as Record<string, string> };
      return jsonResponse({
        results: { channels: [{ alternatives: [{ transcript: "hello from deepgram" }], detected_language: "en-GB" }] },
      });
    }) as unknown as typeof fetch;
    const { stt } = await makeStt({ "provider.deepgram.apiKey": "dg_test" }, { sttProvider: "deepgram", sttLanguage: "en" }, fetchImpl);
    const result = await stt.transcribe({ audioBase64: audioB64, mimeType: "audio/webm" });
    expect(result.text).toBe("hello from deepgram");
    expect(result.provider).toBe("deepgram");
    expect(result.language).toBe("en-GB");
    expect(captured!.url).toBe("https://api.deepgram.com/v1/listen?model=nova-3&smart_format=true&language=en");
    expect(captured!.headers.Authorization).toBe("Token dg_test");
  });

  test("invalid base64 audio is rejected before any network call", async () => {
    let called = false;
    const fetchImpl = (async () => {
      called = true;
      return jsonResponse({ text: "never" });
    }) as unknown as typeof fetch;
    const { stt } = await makeStt({ "provider.groq.apiKey": "gsk_test" }, { sttProvider: "groq" }, fetchImpl);
    const error = await catchError(() => stt.transcribe({ audioBase64: "!!!not-base64!!!", mimeType: "audio/webm" }));
    expect(error).toBeInstanceOf(AppError);
    expect((error as AppError).code).toBe("invalid_audio");
    expect((error as AppError).status).toBe(400);
    expect(called).toBe(false);
  });

  test("provider HTTP errors map to stt error codes", async () => {
    const rateLimited = await makeStt(
      { "provider.groq.apiKey": "gsk_test" },
      { sttProvider: "groq" },
      (async () => jsonResponse({ error: { message: "too many requests" } }, 429)) as unknown as typeof fetch,
    );
    const limited = await catchError(() => rateLimited.stt.transcribe({ audioBase64: audioB64, mimeType: "audio/webm" }));
    expect((limited as AppError).code).toBe("stt_rate_limited");
    expect((limited as AppError).status).toBe(429);

    const authFail = await makeStt(
      { "provider.deepgram.apiKey": "dg_bad" },
      { sttProvider: "deepgram" },
      (async () => jsonResponse({ err_msg: "invalid credentials" }, 401)) as unknown as typeof fetch,
    );
    const auth = await catchError(() => authFail.stt.transcribe({ audioBase64: audioB64, mimeType: "audio/webm" }));
    expect((auth as AppError).code).toBe("stt_auth_error");
    expect((auth as AppError).status).toBe(502);
  });
});

describe("Phase 2 routing intelligence and connection tests", () => {
  test("classifyIntent distinguishes simple, coding, reasoning, web research and computer control", () => {
    expect(classifyIntent("hello", true)).toMatchObject({ kind: "simple", mode: "fast" });
    expect(classifyIntent("Fix the TypeScript compile error in this function", true)).toMatchObject({ kind: "coding", mode: "coding" });
    expect(classifyIntent("Analyze the trade-offs of this architecture", true)).toMatchObject({ kind: "reasoning", mode: "reasoning" });
    expect(classifyIntent("Search the web and compare sources about battery recycling", true)).toMatchObject({ kind: "web_research", mode: "tools" });
    expect(classifyIntent("Open Safari and click the download button", true)).toMatchObject({ kind: "computer_control", mode: "tools" });
    expect(classifyIntent("Switch to the Finder window and close it", true)).toMatchObject({ kind: "computer_control", mode: "tools" });
    expect(classifyIntent("Open the calendar", true)).toMatchObject({ kind: "action", mode: "tools" });
    expect(classifyIntent("Search the web and compare sources", false)).toMatchObject({ kind: "reasoning", mode: "reasoning" });
    expect(classifyTask([{ role: "user", content: "Search the web for free speech APIs" }], "auto", true).reason).toContain("Web research");
    expect(classifyTask([{ role: "user", content: "Open Safari and click the download button" }], "auto", true).reason).toContain("Computer-control");
  });

  test("performance tracker is neutral for new models, bounded, and penalises repeated failures", () => {
    const tracker = new ModelPerformanceTracker(3);
    expect(tracker.adjustment("a")).toBe(0);
    tracker.record("a", { ok: true, latencyMs: 1200, at: 1 });
    // One sample is not enough to change routing scores.
    expect(tracker.adjustment("a")).toBe(0);
    tracker.record("a", { ok: true, latencyMs: 1100, at: 2 });
    expect(tracker.adjustment("a")).toBeGreaterThan(4);
    tracker.record("b", { ok: false, latencyMs: 0, at: 3 });
    tracker.record("b", { ok: false, latencyMs: 0, at: 4 });
    expect(tracker.adjustment("b")).toBeLessThan(-6);
    tracker.record("c", { ok: true, latencyMs: 4000, at: 5 });
    tracker.record("d", { ok: true, latencyMs: 4000, at: 6 });
    expect(tracker.size()).toBe(3);
    expect(tracker.snapshot("a")).toBeUndefined();
    expect(tracker.snapshot("b")?.consecutiveFailures).toBe(2);
  });

  test("router keeps the same model for follow-up turns after a fallback cooldown expires", async () => {
    const mock = chatFetch({
      onChat: (body) => {
        if (body.model === "edith-free") return jsonResponse({ error: { message: "gateway down" } }, 503);
        return chatTextResponse(["OK"]);
      },
    });
    const { router, clock, registry } = makeRegistry({ fetchImpl: mock.fetchImpl });
    const first = await router.chat({ messages: [{ role: "user", content: "hello" }], sessionKey: "conv-1" });
    expect(first.model).toBe("ultron-free");
    clock.advance(31_000);
    // Health/model caches expire after 5 minutes; refresh just the provider cache expiry is not needed here.
    await registry.getModels(true);
    const second = await router.chat({ messages: [{ role: "user", content: "thanks" }], sessionKey: "conv-1" });
    expect(second.attempts.length).toBe(1);
    expect(second.model).toBe("ultron-free");
    expect(router.performanceSnapshot("omniroute:ultron-free")?.successes).toBe(2);
    expect(router.performanceSnapshot("omniroute:edith-free")?.consecutiveFailures).toBe(1);
  });

  test("router switches models when the task type changes even inside the same conversation", async () => {
    const models = [
      { id: "edith-free" },
      { id: "ultron-free" },
    ];
    const mock = chatFetch({
      models,
      onChat: () => chatTextResponse(["ok"]),
    });
    const { router } = makeRegistry({ fetchImpl: mock.fetchImpl });
    const simple = await router.plan({ messages: [{ role: "user", content: "hello" }], sessionKey: "conv-mode" });
    expect(simple.mode).toBe("fast");
    const coding = await router.plan({ messages: [{ role: "user", content: "debug this typescript function" }], sessionKey: "conv-mode" });
    expect(coding.mode).toBe("coding");
    expect(coding.candidates.length).toBeGreaterThan(0);
  });

  test("testProviderConnection verifies real completions and reports failures truthfully", async () => {
    let reply = "OPENEDITH_OK";
    const mock = chatFetch({
      onChat: () => chatTextResponse([reply]),
    });
    const { router, registry } = makeRegistry({ fetchImpl: mock.fetchImpl });
    const good = await testProviderConnection({ registry, router }, {});
    expect(good.ok).toBe(true);
    expect(good.verified).toBe(true);
    expect(good.model).toBe("omniroute:edith-free");
    expect(good.textPreview).toBe("OPENEDITH_OK");
    expect(good.latencyMs).toBeGreaterThanOrEqual(0);

    reply = "I am not sure what you want.";
    const unverified = await testProviderConnection({ registry, router }, { providerId: "omniroute", model: "edith-free" });
    expect(unverified.ok).toBe(true);
    expect(unverified.verified).toBe(false);

    // Mentioning the marker in a sentence is not proof; the marker must be the reply itself.
    reply = "I cannot say OPENEDITH_OK right now.";
    const mentioned = await testProviderConnection({ registry, router }, { providerId: "omniroute", model: "edith-free" });
    expect(mentioned.ok).toBe(true);
    expect(mentioned.verified).toBe(false);

    reply = "```\nOPENEDITH_OK\n```";
    const fenced = await testProviderConnection({ registry, router }, { providerId: "omniroute", model: "edith-free" });
    expect(fenced.ok).toBe(true);
    expect(fenced.verified).toBe(true);

    reply = "";
    const empty = await testProviderConnection({ registry, router }, { providerId: "omniroute", model: "edith-free" });
    expect(empty.ok).toBe(false);
    expect(empty.error?.code).toBe("empty_completion");

    const failing = chatFetch({ onChat: () => jsonResponse({ error: { message: "bad gateway" } }, 503) });
    const failingReg = makeRegistry({ fetchImpl: failing.fetchImpl });
    const failure = await testProviderConnection(failingReg, {});
    expect(failure.ok).toBe(false);
    expect(failure.verified).toBe(false);
    expect(failure.error?.message.length).toBeGreaterThan(0);

    const missing = await testProviderConnection({ registry, router }, { providerId: "nvidia" });
    expect(missing.ok).toBe(false);
    expect(missing.error?.code).toBe("no_free_models");
  });

  test("OmniRoute stays online with built-in free combos when /v1/models needs a client API key", async () => {
    const fetchImpl = mockFetch((call) => {
      if (call.url.endsWith("/api/health")) return jsonResponse({ status: "ok" });
      if (call.url.endsWith("/models")) return jsonResponse({ error: { message: "Authentication required" } }, 401);
      return jsonResponse({ error: { message: "unexpected" } }, 404);
    }).fetchImpl;
    const { registry } = makeRegistry({ fetchImpl });
    const health = await registry.getHealth();
    const omni = health.find((item) => item.id === "omniroute")!;
    expect(omni.status).toBe("online");
    expect(omni.detail).toContain("free combo");
    expect(omni.detail).toContain("401");
    // Internal combo ids are not shown in user-facing health text.
    expect(omni.detail.toLowerCase()).not.toContain("ultron");
    // A saved key or a healthy gateway is never treated as a verified model call.
    expect(omni.detail).toContain("Test connection");
  });

  test("OmniRoute stays online when /api/health requires auth but /v1/models works", async () => {
    const fetchImpl = mockFetch((call) => {
      if (call.url.endsWith("/api/health")) return jsonResponse({ error: { code: "AUTH_001", message: "Authentication required" } }, 401);
      if (call.url.endsWith("/models")) return jsonResponse({ data: [{ id: "ultron-free", object: "model", owned_by: "omniroute" }] });
      return jsonResponse({ error: { message: "unexpected" } }, 404);
    }).fetchImpl;
    const { registry } = makeRegistry({ fetchImpl });
    const health = await registry.getHealth();
    const omni = health.find((item) => item.id === "omniroute")!;
    expect(omni.status).toBe("online");
    expect(omni.detail).toContain("/v1/models");
    expect(omni.detail.toLowerCase()).not.toContain("ultron");
  });
});

describe("STT audio normalization and WAV uploads", () => {
  function tinyWav(): Buffer {
    const buffer = Buffer.alloc(44);
    buffer.write("RIFF", 0, "ascii");
    buffer.writeUInt32LE(36, 4);
    buffer.write("WAVE", 8, "ascii");
    buffer.write("fmt ", 12, "ascii");
    buffer.writeUInt32LE(16, 16);
    buffer.writeUInt16LE(1, 20);
    buffer.writeUInt16LE(1, 22);
    buffer.writeUInt32LE(16_000, 24);
    buffer.writeUInt32LE(32_000, 28);
    buffer.writeUInt16LE(2, 32);
    buffer.writeUInt16LE(16, 34);
    buffer.write("data", 36, "ascii");
    buffer.writeUInt32LE(0, 40);
    return buffer;
  }

  test("normalizeAudioPayload detects containers by magic bytes and picks the right extension", () => {
    const wav = tinyWav();
    expect(normalizeAudioPayload(wav, "audio/webm")).toEqual({ mimeType: "audio/wav", extension: "wav", filename: "speech.wav" });
    expect(normalizeAudioPayload(Buffer.from("OggS-fake"), "application/octet-stream")).toMatchObject({ mimeType: "audio/ogg", filename: "speech.ogg" });
    expect(normalizeAudioPayload(Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0, 0]), "audio/webm")).toMatchObject({ mimeType: "audio/webm", filename: "speech.webm" });
    const mp4 = Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from("ftypM4A ", "ascii")]);
    expect(normalizeAudioPayload(mp4, "audio/x-m4a")).toMatchObject({ mimeType: "audio/mp4", filename: "speech.m4a" });
    expect(normalizeAudioPayload(Buffer.from("ID3fake"), "audio/mpeg")).toMatchObject({ mimeType: "audio/mpeg", filename: "speech.mp3" });
    expect(normalizeAudioPayload(Buffer.from("plain-bytes"), "audio/x-wav")).toMatchObject({ mimeType: "audio/wav", filename: "speech.wav" });
  });

  test("Groq upload uses speech.wav and forwards the optional prompt hint", async () => {
    let captured: { form: FormData; url: string } | null = null;
    const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
      captured = { form: init?.body as FormData, url: String(input) };
      return jsonResponse({ text: "hello from wav" });
    }) as unknown as typeof fetch;
    const dir = mkdtempSync(join(scratch, "stt-wav-"));
    const settings = new SettingsService(join(dir, "settings.json"), new EventBus());
    settings.load();
    settings.update({ sttProvider: "groq" });
    const stt = new SpeechToTextService({
      secrets: new MemorySecretStore({ "provider.groq.apiKey": "gsk_test" }),
      settings,
      env: {},
      fetchImpl,
      validateUrl: async () => undefined,
    });
    const result = await stt.transcribe({
      audioBase64: `data:audio/webm;base64,${tinyWav().toString("base64")}`,
      mimeType: "audio/webm",
      prompt: "Hey Edith, EDITH",
    });
    expect(result.text).toBe("hello from wav");
    const file = captured!.form.get("file") as File;
    expect(file.name).toBe("speech.wav");
    expect(file.type).toBe("audio/wav");
    expect(captured!.form.get("prompt")).toBe("Hey Edith, EDITH");
  });
});
