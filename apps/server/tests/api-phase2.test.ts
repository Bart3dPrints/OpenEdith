import { describe, expect, test } from "bun:test";
import { FIXTURE_ACCOUNT_ID } from "../src/integrations/email/fixture";
import { oauthResultPage } from "../src/integrations/oauth";
import { apiRequest, chatFetch, errorCodeOf, jsonOf, makeTestApp } from "./helpers";

async function makeCtx() {
  const mock = chatFetch();
  const ctx = await makeTestApp({ fetchImpl: mock.fetchImpl, fixtures: true });
  return { ...ctx, mock };
}

function req(ctx: Awaited<ReturnType<typeof makeCtx>>, path: string, options: Parameters<typeof apiRequest>[3] = {}) {
  return apiRequest(ctx.app, ctx.token, path, options);
}

describe("Phase 2 API integration", () => {
  test("capabilities endpoint returns an honest server-computed report", async () => {
    const ctx = await makeCtx();
    try {
      const res = await req(ctx, "/api/capabilities");
      expect(res.status).toBe(200);
      const report = await jsonOf(res);
      expect(typeof report.checkedAt).toBe("string");
      expect(Number.isFinite(Date.parse(report.checkedAt))).toBe(true);
      expect(report.platform).toBe(process.platform);
      expect(Array.isArray(report.capabilities)).toBe(true);
      expect(report.capabilities.length).toBeGreaterThanOrEqual(15);
      const ids = new Set(report.capabilities.map((item: any) => item.id));
      for (const required of [
        "cloud_ai",
        "speech_to_text",
        "microphone",
        "voice_output",
        "speaker_recognition",
        "audio_guard",
        "email",
        "calendar",
        "web_research",
        "file_tools",
        "shell",
        "apps_control",
        "screen_awareness",
        "persistent_memory",
      ]) {
        expect(ids.has(required)).toBe(true);
      }
      for (const item of report.capabilities) {
        expect(typeof item.title).toBe("string");
        expect(typeof item.description).toBe("string");
        expect(typeof item.detail).toBe("string");
        expect(["available", "connected", "permission_required", "auth_required", "unavailable", "error", "verified"]).toContain(item.status);
        if (item.action) {
          expect(["route", "url", "settings"]).toContain(item.action.kind);
          expect(typeof item.action.label).toBe("string");
        }
      }
      const guard = report.capabilities.find((item: any) => item.id === "audio_guard");
      expect(guard.status).toBe("verified");
      expect(guard.detail.toLowerCase()).toContain("blocked");
      const speaker = report.capabilities.find((item: any) => item.id === "speaker_recognition");
      expect(speaker.status).toBe("unavailable");
      const cloudAi = report.capabilities.find((item: any) => item.id === "cloud_ai");
      // Mocked catalog makes OmniRoute online, but the report must still be explicit about live verification.
      expect(["available", "connected", "verified"]).toContain(cloudAi.status);
      const forced = await req(ctx, "/api/capabilities?refresh=1");
      expect(forced.status).toBe(200);
    } finally {
      await ctx.cleanup();
    }
  });

  test("voice voices and playback cancel routes are honest when unconfigured", async () => {
    const ctx = await makeCtx();
    try {
      const voices = await req(ctx, "/api/voice/voices");
      expect(voices.status).toBe(200);
      const catalog = await jsonOf(voices);
      expect(catalog.configured).toBe(false);
      expect(catalog.availability).toBe("unavailable");
      expect(catalog.voices).toEqual([]);
      const cancel = await req(ctx, "/api/voice/playback/cancel", { method: "POST", body: {} });
      expect(cancel.status).toBe(200);
      expect((await jsonOf(cancel)).cancelled).toBe(0);
    } finally {
      await ctx.cleanup();
    }
  });

  test("email diagnostics, threads, attachments and drafts use real fixture data", async () => {
    const ctx = await makeCtx();
    try {
      const diagnostics = await req(ctx, "/api/email/diagnostics");
      expect(diagnostics.status).toBe(200);
      const diag = await jsonOf(diagnostics);
      expect(diag.anyConnected).toBe(true);
      expect(diag.accounts.some((account: any) => account.provider === "fixture" && account.canSend)).toBe(true);
      expect(diag.providers.map((provider: any) => provider.provider)).toEqual(["gmail", "outlook"]);
      expect(diag.providers.every((provider: any) => provider.configured === false && provider.missing.length > 0)).toBe(true);

      const threads = await req(ctx, "/api/email/threads", {
        method: "POST",
        body: { query: "scout", accountId: FIXTURE_ACCOUNT_ID, limit: 50 },
      });
      expect(threads.status).toBe(200);
      const threadBody = await jsonOf(threads);
      expect(threadBody.status).toBe("ok");
      expect(threadBody.threadCount).toBeGreaterThan(0);
      expect(threadBody.expandedTerms.some((term: string) => /scouting/i.test(term))).toBe(true);

      const search = await req(ctx, "/api/email/search", { method: "POST", body: { query: "scout", accountId: FIXTURE_ACCOUNT_ID, limit: 50 } });
      const found = await jsonOf(search);
      expect(found.messages.length).toBeGreaterThan(5);
      const trip = found.messages.find((message: any) => /Camping Trip/i.test(message.subject));
      expect(trip).toBeTruthy();

      const attachments = await req(ctx, "/api/email/attachments", {
        method: "POST",
        body: { accountId: FIXTURE_ACCOUNT_ID, messageId: trip.id },
      });
      expect(attachments.status).toBe(200);
      const attachmentBody = await jsonOf(attachments);
      expect(attachmentBody.attachments.length).toBe(1);
      expect(attachmentBody.attachments[0].filename).toContain("Permission-Form");

      const draft = await req(ctx, "/api/email/drafts", {
        method: "POST",
        body: {
          accountId: FIXTURE_ACCOUNT_ID,
          to: ["leader@example.test"],
          subject: "Re: Troop 255 Spring Camping Trip permission form",
          body: "I will return the signed form by Friday.",
        },
      });
      expect(draft.status).toBe(200);
      const draftBody = await jsonOf(draft);
      expect(draftBody.status).toBe("draft_created");
      expect(typeof draftBody.draftId).toBe("string");

      // No unapproved send route is exposed to the HUD.
      const rawSend = await req(ctx, "/api/email/send", { method: "POST", body: { accountId: FIXTURE_ACCOUNT_ID } });
      expect(rawSend.status).toBe(404);
      expect(errorCodeOf(await jsonOf(rawSend))).toBe("not_found");
    } finally {
      await ctx.cleanup();
    }
  });

  test("calendar upcoming route reports account errors without prompting the OS", async () => {
    const ctx = await makeCtx();
    try {
      const res = await req(ctx, "/api/calendar/upcoming?days=3&accountId=missing-account");
      expect(res.status).toBe(200);
      const body = await jsonOf(res);
      expect(body.status).toBe("no_account");
      expect(body.events).toEqual([]);
    } finally {
      await ctx.cleanup();
    }
  });

  test("OAuth result page escapes titles and messages", () => {
    const html = oauthResultPage("<script>title</script>", "<img src=x onerror=alert(1)> & \"quoted\"", false);
    expect(html).not.toContain("<script>title</script>");
    expect(html).not.toContain("<img src=x");
    expect(html).toContain("&lt;script&gt;title&lt;/script&gt;");
    expect(html).toContain("&lt;img src=x onerror=alert(1)&gt;");
    expect(html).toContain("&amp;");
  });

  test("provider connection test reports verified only on the expected marker", async () => {
    const okCtx = await makeCtx();
    try {
      okCtx.mock.calls.length = 0;
      // Replace the chat response for this test with the expected marker.
      const marker = chatFetch({ onChat: () => new Response("data: {\"choices\":[{\"delta\":{\"content\":\"OPENEDITH_OK\"}}]}\n\ndata: [DONE]\n\n", { headers: { "Content-Type": "text/event-stream" } }) });
      const app = await makeTestApp({ fetchImpl: marker.fetchImpl, fixtures: true });
      try {
        const res = await apiRequest(app.app, app.token, "/api/providers/test", { method: "POST", body: {} });
        const body = await jsonOf(res);
        expect(body.ok).toBe(true);
        expect(body.verified).toBe(true);
        expect(body.model).toBe("omniroute:edith-free");
      } finally {
        await app.cleanup();
      }
    } finally {
      await okCtx.cleanup();
    }
  });
});
