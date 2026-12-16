import { describe, expect, test } from "bun:test";
import { CapabilityService, buildCapabilityReport, type CapabilityDeps } from "../src/capabilities";
import type { TestApp } from "./helpers";
import { chatFetch, makeTestApp } from "./helpers";

function depsFrom(ctx: TestApp, overrides: Partial<CapabilityDeps> = {}): CapabilityDeps {
  const s = ctx.app.services;
  return {
    platform: "darwin",
    settings: s.settings,
    guard: s.guard,
    providerRegistry: s.providerRegistry,
    stt: s.stt,
    tts: s.tts,
    email: s.email,
    secrets: ctx.secrets,
    registry: s.registry,
    clock: ctx.clock,
    env: {},
    ...overrides,
  };
}

describe("capability report", () => {
  test("reports honest default states for a fresh development install", async () => {
    const mock = chatFetch();
    const ctx = await makeTestApp({ fetchImpl: mock.fetchImpl });
    try {
      const report = await buildCapabilityReport(depsFrom(ctx));
      expect(report.platform).toBe("darwin");
      expect(report.checkedAt).toBe(new Date(ctx.clock.now()).toISOString());
      const byId = Object.fromEntries(report.capabilities.map((item) => [item.id, item]));

      for (const id of [
        "cloud_ai",
        "speech_to_text",
        "text_to_speech",
        "voice_output",
        "microphone",
        "wake_phrase",
        "speaker_recognition",
        "audio_guard",
        "persistent_memory",
        "email",
        "calendar",
        "web_research",
        "file_tools",
        "shell",
        "apps_control",
        "accessibility",
        "screen_awareness",
        "notifications",
        "background_tasks",
      ]) {
        expect(byId[id]).toBeDefined();
        expect(byId[id]!.title.length).toBeGreaterThan(2);
        expect(byId[id]!.description.length).toBeGreaterThan(10);
        expect(byId[id]!.detail.length).toBeGreaterThan(10);
        expect(byId[id]!.checkedAt).toBe(report.checkedAt);
      }

      // OmniRoute health + /v1/models answered in the mock, so cloud AI is reachable (but not "verified" for chat).
      expect(byId.cloud_ai!.status).toBe("connected");
      expect(byId.cloud_ai!.detail).toContain("reachable");
      expect(byId.cloud_ai!.detail).toContain("Test connection");

      // Speech providers are not configured in a fresh install: no fake enrollment or voice listing.
      expect(byId.speech_to_text!.status).toBe("auth_required");
      expect(byId.text_to_speech!.status).toBe("auth_required");
      expect(byId.speaker_recognition!.status).toBe("unavailable");
      expect(byId.speaker_recognition!.detail).toContain("not permitted");

      // Development guard makes audible output unavailable even if the user enables the setting.
      ctx.app.services.settings.update({ voiceOutputEnabled: true });
      const guarded = await buildCapabilityReport(depsFrom(ctx));
      const voiceOutput = guarded.capabilities.find((item) => item.id === "voice_output")!;
      expect(voiceOutput.status).toBe("unavailable");
      expect(voiceOutput.detail).toContain("Development audio guard");
      const guardItem = guarded.capabilities.find((item) => item.id === "audio_guard")!;
      expect(guardItem.status).toBe("verified");
      expect(guardItem.detail).toContain("blocked");

      // Permissions and settings are surfaced with concrete actions rather than dead controls.
      expect(byId.microphone!.status).toBe("permission_required");
      expect(byId.microphone!.action).toMatchObject({ kind: "url" });
      expect(String(byId.microphone!.action!.target)).toContain("Privacy_Microphone");
      expect(byId.accessibility!.status).toBe("permission_required");
      expect(String(byId.accessibility!.action!.target)).toContain("Privacy_Accessibility");
      expect(byId.email!.status).toBe("auth_required");
      expect(byId.email!.detail).toContain("OAuth client");
      expect(byId.calendar!.status).toBe("auth_required");
      expect(byId.web_research!.status).toBe("available");
      expect(byId.file_tools!.status).toBe("available");
      expect(byId.shell!.status).toBe("available");
      expect(byId.apps_control!.status).toBe("available");
      expect(byId.screen_awareness!.status).toBe("unavailable");
      expect(byId.screen_awareness!.action).toMatchObject({ kind: "settings" });
      expect(byId.notifications!.status).toBe("available");
      expect(byId.background_tasks!.status).toBe("available");
      expect(byId.persistent_memory!.status).toBe("available");
    } finally {
      await ctx.cleanup();
    }
  });

  test("reports gateway auth problems, disabled features and enabled screen awareness accurately", async () => {
    const failingFetch = (async () => {
      throw new Error("connect ECONNREFUSED 127.0.0.1:20128");
    }) as unknown as typeof fetch;
    const ctx = await makeTestApp({ fetchImpl: failingFetch });
    try {
      ctx.app.services.settings.update({
        screenAwareness: true,
        notificationsEnabled: false,
        backgroundTasksEnabled: false,
        memoryEnabled: false,
        voiceOutputEnabled: false,
        launchAtLogin: false,
      });
      const report = await buildCapabilityReport(depsFrom(ctx));
      const byId = Object.fromEntries(report.capabilities.map((item) => [item.id, item]));
      expect(byId.cloud_ai!.status).toBe("error");
      expect(byId.cloud_ai!.detail).toContain("OmniRoute");
      expect(byId.screen_awareness!.status).toBe("permission_required");
      expect(byId.screen_awareness!.action).toMatchObject({ kind: "url" });
      expect(byId.notifications!.status).toBe("unavailable");
      expect(byId.background_tasks!.status).toBe("unavailable");
      expect(byId.persistent_memory!.status).toBe("unavailable");

      // Windows uses Windows-specific settings URLs and availability.
      const win = await buildCapabilityReport(depsFrom(ctx, { platform: "win32" }));
      const winById = Object.fromEntries(win.capabilities.map((item) => [item.id, item]));
      expect(winById.microphone!.status).toBe("permission_required");
      expect(String(winById.microphone!.action!.target)).toContain("ms-settings:privacy-microphone");
      expect(winById.accessibility!.status).toBe("available");
      expect(winById.apps_control!.status).toBe("available");
    } finally {
      await ctx.cleanup();
    }
  });

  test("reflects configured TTS providers and connected mail/calendar accounts", async () => {
    const mock = chatFetch();
    const ctx = await makeTestApp({
      fetchImpl: mock.fetchImpl,
      secrets: {
        "provider.openai-compatible.ttsBaseUrl": "https://tts.example.test/v1",
        "provider.openai-compatible.apiKey": "tts-test-key",
        "oauth.google.clientId": "google-client-id-test",
        "oauth.google.clientSecret": "google-client-secret-test",
      },
    });
    try {
      ctx.app.services.settings.update({ ttsProvider: "openai-compatible", ttsVoice: "nova" });
      ctx.app.services.db.upsertEmailAccount({
        id: "acct-1",
        provider: "gmail",
        email: "family.mailbox@example.test",
        label: "Test Gmail",
        connected: true,
        scopes: ["gmail.readonly", "calendar.readonly"],
      });
      const report = await buildCapabilityReport(depsFrom(ctx));
      const byId = Object.fromEntries(report.capabilities.map((item) => [item.id, item]));
      expect(byId.text_to_speech!.status).toBe("available");
      expect(byId.text_to_speech!.detail).toContain("Documented OpenAI-compatible voices");
      expect(byId.email!.status).toBe("connected");
      expect(byId.email!.detail).toContain("1 account connected");
      expect(byId.calendar!.status).toBe("available");

      // A connected account without a calendar scope reports permission_required instead of available.
      ctx.app.services.db.upsertEmailAccount({
        id: "acct-1",
        provider: "gmail",
        email: "family.mailbox@example.test",
        label: "Test Gmail",
        connected: true,
        scopes: ["gmail.readonly"],
      });
      const noScope = await buildCapabilityReport(depsFrom(ctx));
      const cal = noScope.capabilities.find((item) => item.id === "calendar")!;
      expect(cal.status).toBe("permission_required");
      expect(cal.detail).toContain("calendar");

      // No accounts connected but OAuth client credentials exist: auth_required with clear next step.
      ctx.app.services.db.deleteEmailAccount("acct-1");
      const noAccounts = await buildCapabilityReport(depsFrom(ctx));
      const email = noAccounts.capabilities.find((item) => item.id === "email")!;
      expect(email.status).toBe("auth_required");
      expect(email.detail).toContain("OAuth client credentials are present");
    } finally {
      await ctx.cleanup();
    }
  });

  test("CapabilityService caches briefly and invalidate/force recompute", async () => {
    const mock = chatFetch();
    const ctx = await makeTestApp({ fetchImpl: mock.fetchImpl });
    try {
      const service = new CapabilityService(depsFrom(ctx), 10_000);
      const first = await service.get();
      const second = await service.get();
      expect(second).toBe(first);
      await ctx.app.services.settings.update({ memoryEnabled: false });
      // Cached for 10 seconds: settings change alone does not rebuild yet.
      expect((await service.get()).capabilities.find((item) => item.id === "persistent_memory")!.status).toBe("available");
      ctx.clock.advance(10_001);
      const rebuilt = await service.get();
      expect(rebuilt).not.toBe(first);
      expect(rebuilt.capabilities.find((item) => item.id === "persistent_memory")!.status).toBe("unavailable");
      const forced = await service.get(true);
      expect(forced).not.toBe(rebuilt);
      service.invalidate();
      const afterInvalidate = await service.get();
      expect(afterInvalidate).not.toBe(forced);
    } finally {
      await ctx.cleanup();
    }
  });
});
