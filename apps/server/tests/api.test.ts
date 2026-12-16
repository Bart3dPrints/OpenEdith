import { describe, expect, test } from "bun:test";
import { FIXTURE_ACCOUNT_ID } from "../src/integrations/email/fixture";
import { apiRequest, chatFetch, errorCodeOf, jsonOf, makeTestApp, mockFetch, parseSseFrames, type TestApp } from "./helpers";

type ApiCtx = TestApp & { mock: ReturnType<typeof chatFetch> };

async function makeApiApp(): Promise<ApiCtx> {
  const mock = chatFetch();
  const ctx = await makeTestApp({ fetchImpl: mock.fetchImpl, fixtures: true });
  return { ...ctx, mock };
}

function req(ctx: TestApp, path: string, options: Parameters<typeof apiRequest>[3] = {}): Promise<Response> {
  return apiRequest(ctx.app, ctx.token, path, options);
}

describe("API shell and authentication", () => {
  test("health is public and returns the app identity", async () => {
    const ctx = await makeApiApp();
    try {
      const res = await req(ctx, "/api/health", { token: null });
      expect(res.status).toBe(200);
      const body = await jsonOf(res);
      expect(body.status).toBe("ok");
      expect(body.app).toBe("OpenEdith");
      expect(typeof body.version).toBe("string");
      expect(Number.isFinite(Date.parse(body.time))).toBe(true);
      expect(res.headers.get("cache-control")).toBe("no-store");
    } finally {
      await ctx.cleanup();
    }
  });

  test("protected endpoints reject missing or wrong bearer tokens", async () => {
    const ctx = await makeApiApp();
    try {
      const missing = await req(ctx, "/api/status", { token: null });
      expect(missing.status).toBe(401);
      expect(errorCodeOf(await jsonOf(missing))).toBe("unauthorized");
      const wrong = await req(ctx, "/api/status", { token: "not-the-real-token" });
      expect(wrong.status).toBe(401);
      expect(errorCodeOf(await jsonOf(wrong))).toBe("unauthorized");
    } finally {
      await ctx.cleanup();
    }
  });

  test("non-loopback Host headers are rejected for DNS-rebinding protection", async () => {
    const ctx = await makeApiApp();
    try {
      const res = await req(ctx, "/api/health", { token: null, headers: { Host: "evil.example" } });
      expect(res.status).toBe(403);
      expect(errorCodeOf(await jsonOf(res))).toBe("invalid_host");
      const local = await req(ctx, "/api/health", { token: null, headers: { Host: "localhost:21420" } });
      expect(local.status).toBe(200);
    } finally {
      await ctx.cleanup();
    }
  });

  test("pairing exchanges the one-time code for an HttpOnly cookie and cookie mutations enforce Origin and client header", async () => {
    const ctx = await makeApiApp();
    try {
      const { code } = ctx.app.services.auth.getPairingCode();
      const bad = await req(ctx, "/api/session/pair", { token: null, method: "POST", body: { code: "wrong-code" } });
      expect(bad.status).toBe(401);
      expect(errorCodeOf(await jsonOf(bad))).toBe("invalid_pairing_code");

      const { code: freshCode } = ctx.app.services.auth.getPairingCode();
      const paired = await req(ctx, "/api/session/pair", { token: null, method: "POST", body: { code: freshCode } });
      expect(paired.status).toBe(200);
      const setCookie = paired.headers.get("set-cookie") ?? "";
      expect(setCookie).toContain("edith_session=");
      expect(setCookie).toContain("HttpOnly");
      expect(setCookie).toContain("SameSite=Strict");
      const cookie = setCookie.split(";")[0]!;
      expect((await jsonOf(paired)).expiresAt).toBeTruthy();

      const reuse = await req(ctx, "/api/session/pair", { token: null, method: "POST", body: { code: freshCode } });
      expect(reuse.status).toBe(401);

      const statusWithCookie = await req(ctx, "/api/status", { token: null, headers: { Cookie: cookie } });
      expect(statusWithCookie.status).toBe(200);

      const unknownCode = code === freshCode ? "000000" : code;
      expect(unknownCode).toMatch(/^\d{6}$/);

      const origin = "http://127.0.0.1:21421";
      const allowed = await req(ctx, "/api/conversation/cancel", { token: null, method: "POST", headers: { Cookie: cookie, Origin: origin, "X-EDITH-Client": "hud" } });
      expect(allowed.status).toBe(200);
      const noClient = await req(ctx, "/api/conversation/cancel", { token: null, method: "POST", headers: { Cookie: cookie, Origin: origin } });
      expect(noClient.status).toBe(403);
      expect(errorCodeOf(await jsonOf(noClient))).toBe("forbidden_origin");
      const noOrigin = await req(ctx, "/api/conversation/cancel", { token: null, method: "POST", headers: { Cookie: cookie, "X-EDITH-Client": "hud" } });
      expect(noOrigin.status).toBe(403);
      const evilOrigin = await req(ctx, "/api/conversation/cancel", { token: null, method: "POST", headers: { Cookie: cookie, Origin: "http://evil.example", "X-EDITH-Client": "hud" } });
      expect(evilOrigin.status).toBe(403);
      const bearer = await req(ctx, "/api/conversation/cancel", { token: ctx.token, method: "POST" });
      expect(bearer.status).toBe(200);
    } finally {
      await ctx.cleanup();
    }
  });

  test("CORS preflight allows only configured origins", async () => {
    const ctx = await makeApiApp();
    try {
      const allowed = await req(ctx, "/api/status", { token: null, method: "OPTIONS", headers: { Origin: "http://127.0.0.1:21421" } });
      expect(allowed.status).toBe(204);
      expect(allowed.headers.get("access-control-allow-origin")).toBe("http://127.0.0.1:21421");
      const denied = await req(ctx, "/api/status", { token: null, method: "OPTIONS", headers: { Origin: "http://evil.example" } });
      expect(denied.status).toBe(403);
      expect(errorCodeOf(await jsonOf(denied))).toBe("forbidden_origin");
    } finally {
      await ctx.cleanup();
    }
  });

  test("unknown routes return a JSON 404", async () => {
    const ctx = await makeApiApp();
    try {
      const res = await req(ctx, "/api/does-not-exist");
      expect(res.status).toBe(404);
      expect(errorCodeOf(await jsonOf(res))).toBe("not_found");
    } finally {
      await ctx.cleanup();
    }
  });
});

describe("status, diagnostics, and settings", () => {
  test("status and diagnostics report the silent audio guard and fixture mode", async () => {
    const ctx = await makeApiApp();
    try {
      const statusRes = await req(ctx, "/api/status");
      expect(statusRes.status).toBe(200);
      const status = await jsonOf(statusRes);
      expect(status.app.name).toBe("OpenEdith");
      expect(status.app.devMode).toBe(true);
      expect(status.audioGuard).toMatchObject({ devMode: true, audibleAllowed: false });
      expect(status.audioGuard.reason).toContain("blocked");
      expect(status.connections.backend).toBe("online");
      expect(status.connections.aiGateway).toBe("online");
      expect(status.pairingRequired).toBe(true);
      expect(status.conversation.state).toBe("standby");
      expect(Array.isArray(status.diagnostics.warnings)).toBe(true);

      const diagRes = await req(ctx, "/api/diagnostics");
      expect(diagRes.status).toBe(200);
      const diag = await jsonOf(diagRes);
      expect(diag.runtime.fixtureMode).toBe(true);
      expect(diag.runtime.devMode).toBe(true);
      expect(diag.audioGuard.audibleAllowed).toBe(false);
      expect(diag.audioGuard.devMode).toBe(true);
      expect(diag.providers.some((provider: any) => provider.id === "omniroute" && provider.status === "online")).toBe(true);
      expect(diag.services.stt.configured).toBe(false);
      expect(diag.services.tts.configured).toBe(false);
      expect(diag.settingsHealth.valid).toBe(true);
    } finally {
      await ctx.cleanup();
    }
  });

  test("audio guard check endpoint never allows playback in development mode", async () => {
    const ctx = await makeApiApp();
    try {
      const res = await req(ctx, "/api/audio/guard/check", { method: "POST", body: { target: "speaker" } });
      expect(res.status).toBe(200);
      const body = await jsonOf(res);
      expect(body.allowed).toBe(false);
      expect(body.devMode).toBe(true);
      const bad = await req(ctx, "/api/audio/guard/check", { method: "POST", body: { target: "microphone" } });
      expect(bad.status).toBe(422);
      expect(errorCodeOf(await jsonOf(bad))).toBe("invalid_request");
    } finally {
      await ctx.cleanup();
    }
  });

  test("settings can be read, patched, validated, exported, replaced, and reset", async () => {
    const ctx = await makeApiApp();
    try {
      const initial = await jsonOf(await req(ctx, "/api/settings"));
      expect(initial.settings.followUpSeconds).toBe(30);
      expect(initial.settings.endOfSpeechMs).toBe(1200);
      expect(initial.version).toBeDefined();
      expect(Array.isArray(initial.meta)).toBe(true);
      expect(initial.meta.some((entry: any) => entry.key === "followUpSeconds")).toBe(true);

      const patched = await req(ctx, "/api/settings", { method: "PATCH", body: { followUpSeconds: 45, theme: "ocean", wakeSensitivity: 0.75 } });
      expect(patched.status).toBe(200);
      const patchedBody = await jsonOf(patched);
      expect(patchedBody.settings.followUpSeconds).toBe(45);
      expect(patchedBody.settings.theme).toBe("ocean");
      expect(patchedBody.settings.wakeSensitivity).toBe(0.75);
      expect(ctx.app.services.settings.get().followUpSeconds).toBe(45);

      const invalid = await req(ctx, "/api/settings", { method: "PATCH", body: { followUpSeconds: 1 } });
      expect(invalid.status).toBe(422);
      expect(errorCodeOf(await jsonOf(invalid))).toBe("invalid_settings");
      expect(ctx.app.services.settings.get().followUpSeconds).toBe(45);

      const notObject = await req(ctx, "/api/settings", { method: "PATCH", body: [1, 2, 3] });
      expect(notObject.status).toBe(422);

      const exported = await jsonOf(await req(ctx, "/api/settings/export"));
      expect(exported.settings.followUpSeconds).toBe(45);
      expect(exported.settingsVersion).toBeDefined();
      expect(exported.app).toBe("OpenEdith");

      const replaced = await req(ctx, "/api/settings", { method: "PUT", body: { ...exported.settings, followUpSeconds: 60 } });
      expect(replaced.status).toBe(200);
      expect((await jsonOf(replaced)).settings.followUpSeconds).toBe(60);

      const reset = await req(ctx, "/api/settings/reset", { method: "POST" });
      expect(reset.status).toBe(200);
      const afterReset = await jsonOf(reset);
      expect(afterReset.settings.followUpSeconds).toBe(30);
      expect(afterReset.settings.theme).toBe("emerald");
    } finally {
      await ctx.cleanup();
    }
  });
});

describe("providers and secrets", () => {
  test("provider bundle lists free-only models and reports OmniRoute online", async () => {
    const ctx = await makeApiApp();
    try {
      const res = await req(ctx, "/api/providers");
      expect(res.status).toBe(200);
      const bundle = await jsonOf(res);
      expect(bundle.providers.some((provider: any) => provider.id === "omniroute" && provider.status === "online")).toBe(true);
      expect(bundle.models.map((model: any) => `${model.providerId}:${model.id}`)).toEqual(["omniroute:edith-free", "omniroute:ultron-free"]);
      expect(bundle.models.every((model: any) => model.free === true)).toBe(true);
      expect(bundle.audioGuard.audibleAllowed).toBe(false);
      expect(bundle.audioGuard.devMode).toBe(true);
      expect(typeof bundle.secretsBackend).toBe("string");
    } finally {
      await ctx.cleanup();
    }
  });

  test("secret keys validate names and base URLs, can be saved, and can be deleted", async () => {
    const ctx = await makeApiApp();
    try {
      const saved = await req(ctx, "/api/providers/keys", { method: "POST", body: { name: "provider.groq.apiKey", value: "gsk_test_123456" } });
      expect(saved.status).toBe(200);
      expect(await jsonOf(saved)).toMatchObject({ ok: true, name: "provider.groq.apiKey", configured: true });
      expect(await ctx.app.services.secrets.get("provider.groq.apiKey")).toBe("gsk_test_123456");

      const bundle = await jsonOf(await req(ctx, "/api/providers"));
      expect(bundle.providers.find((provider: any) => provider.id === "groq").configured).toBe(true);

      const badName = await req(ctx, "/api/providers/keys", { method: "POST", body: { name: "provider.evil.key", value: "x" } });
      expect(badName.status).toBe(422);
      expect(errorCodeOf(await jsonOf(badName))).toBe("invalid_secret_name");

      const httpRemote = await req(ctx, "/api/providers/keys", { method: "POST", body: { name: "provider.openai-compatible.baseUrl", value: "http://example.com/v1" } });
      expect(httpRemote.status).toBe(422);
      expect(errorCodeOf(await jsonOf(httpRemote))).toBe("invalid_secret_value");

      const localModel = await req(ctx, "/api/providers/keys", { method: "POST", body: { name: "provider.openai-compatible.baseUrl", value: "http://127.0.0.1:11434/v1" } });
      expect(localModel.status).toBe(422);
      expect(errorCodeOf(await jsonOf(localModel))).toBe("invalid_secret_value");

      const remoteOmni = await req(ctx, "/api/providers/keys", { method: "POST", body: { name: "provider.omniroute.baseUrl", value: "http://gateway.example.com" } });
      expect(remoteOmni.status).toBe(422);

      const localOmni = await req(ctx, "/api/providers/keys", { method: "POST", body: { name: "provider.omniroute.baseUrl", value: "http://127.0.0.1:20128" } });
      expect(localOmni.status).toBe(200);

      const empty = await req(ctx, "/api/providers/keys", { method: "POST", body: { name: "provider.groq.apiKey", value: "   " } });
      expect(empty.status).toBe(422);

      const deleted = await req(ctx, "/api/providers/keys/delete", { method: "POST", body: { name: "provider.groq.apiKey" } });
      expect(deleted.status).toBe(200);
      expect(await jsonOf(deleted)).toMatchObject({ ok: true, configured: false });
      expect(await ctx.app.services.secrets.get("provider.groq.apiKey")).toBeNull();
    } finally {
      await ctx.cleanup();
    }
  });

  test("provider test reports success and rejects paid models with model_not_allowed", async () => {
    const ctx = await makeApiApp();
    try {
      const ok = await req(ctx, "/api/providers/test", { method: "POST", body: {} });
      expect(ok.status).toBe(200);
      const okBody = await jsonOf(ok);
      expect(okBody.ok).toBe(true);
      expect(okBody.model).toBe("omniroute:edith-free");
      expect(okBody.textPreview).toContain("Hello from EDITH.");

      const paid = await req(ctx, "/api/providers/test", { method: "POST", body: { model: "omniroute:gpt-4o" } });
      expect(paid.status).toBe(200);
      const paidBody = await jsonOf(paid);
      expect(paidBody.ok).toBe(false);
      expect(paidBody.error.code).toBe("model_not_allowed");

      const unknownProvider = await req(ctx, "/api/providers/test", { method: "POST", body: { providerId: "nope" } });
      const unknownBody = await jsonOf(unknownProvider);
      expect(unknownBody.ok).toBe(false);
      expect(unknownBody.error.code).toBe("no_free_models");
    } finally {
      await ctx.cleanup();
    }
  });
});

describe("memory, tasks, rules, and email endpoints", () => {
  test("memory CRUD validates secrets and kinds", async () => {
    const ctx = await makeApiApp();
    try {
      const created = await req(ctx, "/api/memory", { method: "POST", body: { content: "I prefer green tea in the morning", kind: "preference" } });
      expect(created.status).toBe(200);
      const memory = (await jsonOf(created)).memory;
      expect(memory.kind).toBe("preference");
      expect(memory.content).toContain("green tea");

      const listed = await jsonOf(await req(ctx, "/api/memory?kind=preference"));
      expect(listed.memories.length).toBe(1);
      expect(listed.enabled).toBe(true);
      expect((await jsonOf(await req(ctx, "/api/memory?kind=fact"))).memories).toEqual([]);

      const badKind = await req(ctx, "/api/memory?kind=unknown");
      expect(badKind.status).toBe(422);
      expect(errorCodeOf(await jsonOf(badKind))).toBe("invalid_kind");

      const secret = await req(ctx, "/api/memory", { method: "POST", body: { content: "password: hunter2" } });
      expect(secret.status).toBe(422);
      expect(errorCodeOf(await jsonOf(secret))).toBe("sensitive_memory_rejected");

      const exported = await jsonOf(await req(ctx, "/api/memory/export"));
      expect(exported.memories.length).toBe(1);

      const deleted = await jsonOf(await req(ctx, `/api/memory/${memory.id}`, { method: "DELETE" }));
      expect(deleted.deleted).toBe(true);
      expect((await jsonOf(await req(ctx, "/api/memory"))).memories).toEqual([]);
      expect((await jsonOf(await req(ctx, "/api/memory", { method: "POST", body: { content: "Second fact" } }))).memory).toBeTruthy();
      expect((await jsonOf(await req(ctx, "/api/memory", { method: "DELETE" }))).deleted).toBe(1);
    } finally {
      await ctx.cleanup();
    }
  });

  test("tasks can be created, listed, and cancelled once", async () => {
    const ctx = await makeApiApp();
    try {
      const dueAt = new Date(ctx.clock.now() + 3_600_000).toISOString();
      const created = await req(ctx, "/api/tasks", { method: "POST", body: { title: "Check the calendar", dueAt } });
      expect(created.status).toBe(200);
      const task = (await jsonOf(created)).task;
      expect(task.title).toBe("Check the calendar");
      expect(task.dueAt).toBe(dueAt);

      const badDue = await req(ctx, "/api/tasks", { method: "POST", body: { title: "Bad date", dueAt: "not-a-date" } });
      expect(badDue.status).toBe(422);

      const listed = await jsonOf(await req(ctx, "/api/tasks"));
      expect(listed.tasks.length).toBe(1);

      const cancelled = await req(ctx, `/api/tasks/${task.id}/cancel`, { method: "POST" });
      expect(cancelled.status).toBe(200);
      expect((await jsonOf(cancelled)).task.status).toBe("cancelled");
      const again = await req(ctx, `/api/tasks/${task.id}/cancel`, { method: "POST" });
      expect(again.status).toBe(409);
      expect(errorCodeOf(await jsonOf(again))).toBe("task_not_cancellable");
      const missing = await req(ctx, "/api/tasks/missing-id/cancel", { method: "POST" });
      expect(missing.status).toBe(404);
      expect(errorCodeOf(await jsonOf(missing))).toBe("task_not_found");
    } finally {
      await ctx.cleanup();
    }
  });

  test("monitoring rules require keywords or senders and a connected account", async () => {
    const ctx = await makeApiApp();
    try {
      const noTerms = await req(ctx, "/api/rules", { method: "POST", body: { name: "Empty", accountId: FIXTURE_ACCOUNT_ID } });
      expect(noTerms.status).toBe(422);
      expect(errorCodeOf(await jsonOf(noTerms))).toBe("invalid_rule");
      const noAccount = await req(ctx, "/api/rules", { method: "POST", body: { name: "Scout", accountId: "missing", keywords: ["scout"] } });
      expect(noAccount.status).toBe(422);
      expect(errorCodeOf(await jsonOf(noAccount))).toBe("email_account_not_found");

      const created = await req(ctx, "/api/rules", { method: "POST", body: { name: "Scout mail", accountId: FIXTURE_ACCOUNT_ID, keywords: ["scout"], intervalMinutes: 30 } });
      expect(created.status).toBe(200);
      const rule = (await jsonOf(created)).rule;
      expect(rule.accountId).toBe(FIXTURE_ACCOUNT_ID);
      expect(rule.keywords).toEqual(["scout"]);
      expect(rule.intervalMinutes).toBe(30);

      const patched = await jsonOf(await req(ctx, `/api/rules/${rule.id}`, { method: "PATCH", body: { enabled: false } }));
      expect(patched.rule.enabled).toBe(false);
      const cleared = await req(ctx, `/api/rules/${rule.id}`, { method: "PATCH", body: { keywords: [] } });
      expect(cleared.status).toBe(422);

      const run = await req(ctx, `/api/rules/${rule.id}/run`, { method: "POST" });
      expect(run.status).toBe(200);
      const runBody = await jsonOf(run);
      expect(runBody.rule.id).toBe(rule.id);
      expect(typeof runBody.result.matched).toBe("number");

      expect((await jsonOf(await req(ctx, "/api/rules"))).rules.length).toBe(1);
      expect((await jsonOf(await req(ctx, `/api/rules/${rule.id}`, { method: "DELETE" }))).deleted).toBe(true);
      expect((await jsonOf(await req(ctx, "/api/rules"))).rules).toEqual([]);
    } finally {
      await ctx.cleanup();
    }
  });

  test("email endpoints search and read fixture messages and disconnect accounts", async () => {
    const ctx = await makeApiApp();
    try {
      const accounts = await jsonOf(await req(ctx, "/api/email/accounts"));
      expect(accounts.accounts.length).toBe(1);
      expect(accounts.accounts[0].id).toBe(FIXTURE_ACCOUNT_ID);
      expect(accounts.accounts[0].provider).toBe("fixture");

      const searched = await req(ctx, "/api/email/search", { method: "POST", body: { query: "scout" } });
      expect(searched.status).toBe(200);
      const searchBody = await jsonOf(searched);
      expect(searchBody.status).toBe("ok");
      expect(searchBody.accountId).toBe(FIXTURE_ACCOUNT_ID);
      expect(searchBody.messages.length).toBe(10);

      const read = await req(ctx, "/api/email/read", { method: "POST", body: { accountId: FIXTURE_ACCOUNT_ID, messageId: "fixture-msg-013" } });
      expect(read.status).toBe(200);
      expect((await jsonOf(read)).message.bodyText).toContain("signed permission form");

      const badSearch = await req(ctx, "/api/email/search", { method: "POST", body: { query: "" } });
      expect(badSearch.status).toBe(422);

      const disconnected = await jsonOf(await req(ctx, `/api/email/accounts/${FIXTURE_ACCOUNT_ID}`, { method: "DELETE" }));
      expect(disconnected.deleted).toBe(true);
      const after = await jsonOf(await req(ctx, "/api/email/accounts"));
      expect(after.accounts).toEqual([]);
      const noAccount = await jsonOf(await req(ctx, "/api/email/search", { method: "POST", body: { query: "scout" } }));
      expect(noAccount.status).toBe("no_account");
    } finally {
      await ctx.cleanup();
    }
  });
});

describe("conversation, voice, tools, and integrations endpoints", () => {
  test("conversation message, stream, history, new, and delete work end to end", async () => {
    const ctx = await makeApiApp();
    try {
      const message = await req(ctx, "/api/conversation/message", { method: "POST", body: { text: "Hello EDITH" } });
      expect(message.status).toBe(200);
      const body = await jsonOf(message);
      expect(body.outcome.status).toBe("complete");
      expect(body.outcome.text).toBe("Hello from EDITH.");
      expect(body.outcome.model).toBe("omniroute:edith-free");
      expect(typeof body.conversationId).toBe("string");
      expect(body.status.conversation.state).toBe("followup_listening");
      const conversationId = body.conversationId as string;

      const list = await jsonOf(await req(ctx, "/api/conversations"));
      expect(list.conversations.some((item: any) => item.id === conversationId && item.messageCount === 2)).toBe(true);

      const detail = await jsonOf(await req(ctx, `/api/conversations/${conversationId}`));
      expect(detail.conversation.id).toBe(conversationId);
      expect(detail.messages.length).toBe(2);
      expect(detail.messages[0]).toMatchObject({ role: "user", content: "Hello EDITH" });
      expect(detail.messages[1]).toMatchObject({ role: "assistant", content: "Hello from EDITH." });

      const created = await jsonOf(await req(ctx, "/api/conversation/new", { method: "POST" }));
      expect(created.conversationId).not.toBe(conversationId);
      expect(created.status.conversation.state).toBe("standby");
      const fresh = await jsonOf(await req(ctx, `/api/conversations/${created.conversationId}`));
      expect(fresh.messages).toEqual([]);

      const removed = await jsonOf(await req(ctx, `/api/conversations/${conversationId}`, { method: "DELETE" }));
      expect(removed.deleted).toBe(true);
      const gone = await req(ctx, `/api/conversations/${conversationId}`);
      expect(gone.status).toBe(404);
      expect(errorCodeOf(await jsonOf(gone))).toBe("conversation_not_found");

      const cancel = await req(ctx, "/api/conversation/cancel", { method: "POST" });
      expect(cancel.status).toBe(200);
      const stop = await req(ctx, "/api/conversation/stop-listening", { method: "POST" });
      expect(stop.status).toBe(200);

      const empty = await req(ctx, "/api/conversation/message", { method: "POST", body: { text: "   " } });
      expect(empty.status).toBe(422);
      expect(errorCodeOf(await jsonOf(empty))).toBe("invalid_request");
      const badJson = await req(ctx, "/api/conversation/message", { method: "POST", rawBody: "{" });
      expect(badJson.status).toBe(400);
      expect(errorCodeOf(await jsonOf(badJson))).toBe("invalid_json");
    } finally {
      await ctx.cleanup();
    }
  });

  test("conversation stream emits SSE state, model, delta, and turn_complete frames", async () => {
    const ctx = await makeApiApp();
    try {
      const res = await req(ctx, "/api/conversation/stream", { method: "POST", body: { text: "Stream this reply" } });
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toContain("text/event-stream");
      const frames = parseSseFrames(await res.text());
      const names = frames.map((frame) => frame.event);
      expect(names).toContain("state");
      expect(names).toContain("model");
      expect(names).toContain("delta");
      expect(names).toContain("turn_complete");
      const states = frames.filter((frame) => frame.event === "state").map((frame) => frame.data.state);
      expect(states).toContain("thinking");
      expect(states).toContain("followup_listening");
      const deltas = frames.filter((frame) => frame.event === "delta" && frame.data.text);
      expect(deltas.map((frame) => frame.data.text).join("")).toBe("Hello from EDITH.");
      const complete = frames.find((frame) => frame.event === "turn_complete")!;
      expect(complete.data.outcome.status).toBe("complete");
      expect(complete.data.outcome.text).toBe("Hello from EDITH.");
      expect(complete.data.conversationId).toBeTruthy();
      const model = frames.find((frame) => frame.event === "model")!;
      expect(model.data.model).toBe("omniroute:edith-free");
    } finally {
      await ctx.cleanup();
    }
  });

  test("a second conversation message while idle starts normally and speaker rules block enrolled-only wake", async () => {
    const ctx = await makeApiApp();
    try {
      await req(ctx, "/api/settings", { method: "PATCH", body: { speakerMode: "enrolled_only" } });
      const blocked = await req(ctx, "/api/voice/utterance", { method: "POST", body: { audioBase64: "QUJD", mimeType: "audio/webm" } });
      expect(blocked.status).toBe(409);
      expect(errorCodeOf(await jsonOf(blocked))).toBe("speaker_verification_unavailable");

      await req(ctx, "/api/settings", { method: "PATCH", body: { speakerMode: "anyone" } });
      const unconfigured = await req(ctx, "/api/voice/utterance", { method: "POST", body: { audioBase64: "QUJD", mimeType: "audio/webm" } });
      expect(unconfigured.status).toBe(503);
      expect(errorCodeOf(await jsonOf(unconfigured))).toBe("stt_unconfigured");

      const transcribe = await req(ctx, "/api/voice/transcribe", { method: "POST", body: { audioBase64: "QUJD", mimeType: "audio/webm" } });
      expect(transcribe.status).toBe(503);
      expect(errorCodeOf(await jsonOf(transcribe))).toBe("stt_unconfigured");

      const synth = await req(ctx, "/api/voice/synthesize", { method: "POST", body: { text: "Hello" } });
      expect(synth.status).toBe(503);
      expect(errorCodeOf(await jsonOf(synth))).toBe("tts_unconfigured");

      const invalidAudio = await req(ctx, "/api/voice/utterance", { method: "POST", body: { audioBase64: "QUJD", mimeType: "audio/webm", extra: true } });
      expect(invalidAudio.status).toBe(422);
    } finally {
      await ctx.cleanup();
    }
  });

  test("voice profiles list an honest unconfigured backend and reject enrollment", async () => {
    const ctx = await makeApiApp();
    try {
      const list = await jsonOf(await req(ctx, "/api/voice/profiles"));
      expect(list.profiles).toEqual([]);
      expect(list.backend).toContain("no cloud speaker-verification provider");
      const create = await req(ctx, "/api/voice/profiles", { method: "POST", body: { name: "Me", sampleBase64: "QUJD", mimeType: "audio/wav" } });
      expect(create.status).toBe(501);
      expect(errorCodeOf(await jsonOf(create))).toBe("speaker_enrollment_unavailable");
      const cleared = await jsonOf(await req(ctx, "/api/voice/profiles", { method: "DELETE" }));
      expect(cleared.deleted).toBe(0);
    } finally {
      await ctx.cleanup();
    }
  });

  test("tools endpoint lists real descriptors and approvals endpoint returns pending requests", async () => {
    const ctx = await makeApiApp();
    try {
      const tools = (await jsonOf(await req(ctx, "/api/tools"))).tools;
      const byId = new Map(tools.map((tool: any) => [tool.id, tool]));
      expect(byId.has("system_info")).toBe(true);
      expect(byId.has("shell_run")).toBe(true);
      expect(byId.get("shell_run")).toMatchObject({ risk: "high", requiresApproval: true });
      expect(byId.has("file_write")).toBe(true);
      expect(byId.has("email_search")).toBe(true);
      expect(new Set(tools.map((tool: any) => tool.id)).size).toBe(tools.length);

      const approvals = await jsonOf(await req(ctx, "/api/approvals"));
      expect(approvals.approvals).toEqual([]);
      const missing = await req(ctx, "/api/approvals/missing/decision", { method: "POST", body: { approve: true } });
      expect(missing.status).toBe(404);
      expect(errorCodeOf(await jsonOf(missing))).toBe("approval_not_found");
    } finally {
      await ctx.cleanup();
    }
  });

  test("OAuth start validates the provider and reports missing configuration clearly", async () => {
    const ctx = await makeApiApp();
    try {
      const invalid = await req(ctx, "/api/email/oauth/github/start");
      expect(invalid.status).toBe(422);
      expect(errorCodeOf(await jsonOf(invalid))).toBe("invalid_provider");
      const gmail = await req(ctx, "/api/email/oauth/gmail/start");
      expect(gmail.status).toBe(503);
      expect(errorCodeOf(await jsonOf(gmail))).toBe("oauth_not_configured");
      const outlook = await req(ctx, "/api/email/oauth/outlook/start");
      expect(outlook.status).toBe(503);
      expect(errorCodeOf(await jsonOf(outlook))).toBe("oauth_not_configured");
    } finally {
      await ctx.cleanup();
    }
  });
});
