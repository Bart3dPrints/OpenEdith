import { describe, expect, test } from "bun:test";
import { AppError } from "../src/core/errors";
import { makeTestApp, type TestApp } from "./helpers";

type ConvCtx = TestApp;

async function makeConvApp(fetchImpl?: typeof fetch): Promise<ConvCtx> {
  return makeTestApp({ fetchImpl });
}

function expectAppError(error: unknown, code: string, status: number): void {
  expect(error).toBeInstanceOf(AppError);
  expect((error as AppError).code).toBe(code);
  expect((error as AppError).status).toBe(status);
}

async function catchError(fn: () => unknown): Promise<unknown> {
  try {
    await fn();
  } catch (error) {
    return error;
  }
  return undefined;
}

function statesOf(events: Array<{ event: string; data: Record<string, any> }>): string[] {
  return events.filter((item) => item.event === "state").map((item) => item.data.state);
}

describe("conversation state machine and follow-up timing", () => {
  test("default follow-up listening lasts 30 seconds after a response completes", async () => {
    const ctx = await makeConvApp();
    try {
      const machine = ctx.app.services.machine;
      const events: Array<{ event: string; data: Record<string, any> }> = [];
      ctx.app.services.events.on("conversation.state", (event: any) => events.push({ event: "state", data: event.data }));

      const snapshot = machine.onResponseComplete();
      expect(snapshot.state).toBe("followup_listening");
      expect(snapshot.followUpMs).toBe(30_000);
      expect(snapshot.endOfSpeechMs).toBe(1200);
      expect(snapshot.unlimitedConversation).toBe(false);
      expect(snapshot.followUpDeadline).toBe(new Date(ctx.clock.now() + 30_000).toISOString());

      ctx.clock.advance(28_999);
      expect(machine.state).toBe("followup_listening");
      ctx.clock.advance(1_000);
      expect(machine.state).toBe("followup_listening");
      ctx.clock.advance(1);
      expect(machine.state).toBe("standby");
      expect(machine.snapshot().followUpDeadline).toBeUndefined();
      expect(events.some((event) => event.data.reason === "followup_timeout" && event.data.state === "standby")).toBe(true);
    } finally {
      await ctx.cleanup();
    }
  });

  test("the follow-up duration and end-of-speech pause are separate settings", async () => {
    const ctx = await makeConvApp();
    try {
      const { settings, machine } = ctx.app.services;
      settings.update({ followUpSeconds: 45, endOfSpeechMs: 800 });
      machine.onResponseComplete();
      expect(machine.snapshot().followUpMs).toBe(45_000);
      expect(machine.snapshot().endOfSpeechMs).toBe(800);
      ctx.clock.advance(44_999);
      expect(machine.state).toBe("followup_listening");
      ctx.clock.advance(1);
      expect(machine.state).toBe("standby");

      // Changing the end-of-speech pause does not change the follow-up timer.
      settings.update({ endOfSpeechMs: 2500, followUpSeconds: 5 });
      machine.onResponseComplete();
      expect(ctx.clock.pendingCount()).toBe(1);
      ctx.clock.advance(4_999);
      expect(machine.state).toBe("followup_listening");
      ctx.clock.advance(1);
      expect(machine.state).toBe("standby");
    } finally {
      await ctx.cleanup();
    }
  });

  test("unlimited conversation mode keeps listening without a countdown", async () => {
    const ctx = await makeConvApp();
    try {
      ctx.app.services.settings.update({ unlimitedConversation: true });
      const snapshot = ctx.app.services.machine.onResponseComplete();
      expect(snapshot.state).toBe("followup_listening");
      expect(snapshot.unlimitedConversation).toBe(true);
      expect(snapshot.followUpDeadline).toBeUndefined();
      expect(ctx.clock.pendingCount()).toBe(0);
      ctx.clock.advance(24 * 60 * 60_000);
      expect(ctx.app.services.machine.state).toBe("followup_listening");
    } finally {
      await ctx.cleanup();
    }
  });

  test("speech that starts just before the timer expires cancels the timer and lets the user finish", async () => {
    const ctx = await makeConvApp();
    try {
      const machine = ctx.app.services.machine;
      machine.onResponseComplete();
      ctx.clock.advance(29_500);
      expect(machine.state).toBe("followup_listening");
      const snapshot = machine.onSpeechStarted("command");
      expect(snapshot.state).toBe("listening");
      expect(snapshot.followUpDeadline).toBeUndefined();
      expect(ctx.clock.pendingCount()).toBe(0);
      ctx.clock.advance(10_000);
      expect(machine.state).toBe("listening");
    } finally {
      await ctx.cleanup();
    }
  });

  test("wake detection moves through wake_detected to listening, and stop/cancel/disable transitions work", async () => {
    const ctx = await makeConvApp();
    try {
      const machine = ctx.app.services.machine;
      expect(machine.state).toBe("standby");
      const wake = machine.onWakeDetected();
      expect(wake.state).toBe("listening");
      expect(machine.stopListening("user_stop").state).toBe("standby");
      machine.onResponseComplete();
      expect(machine.cancel("cancelled").state).toBe("standby");
      expect(ctx.clock.pendingCount()).toBe(0);
      expect(machine.disable().state).toBe("disabled");
      expect(machine.enable().state).toBe("standby");
      // A disabled machine does not start a follow-up timer.
      machine.disable();
      expect(machine.onResponseComplete().state).toBe("disabled");
      expect(ctx.clock.pendingCount()).toBe(0);
    } finally {
      await ctx.cleanup();
    }
  });

  test("the timer starts after the response completes, not when generation begins", async () => {
    const mock = (await import("./helpers")).chatFetch();
    const ctx = await makeConvApp(mock.fetchImpl);
    try {
      const events: Array<{ event: string; data: Record<string, any> }> = [];
      let sawThinkingAt: number | null = null;
      let timerPendingDuringThinking = -1;
      const turn = await ctx.app.services.conversation.handleText({
        text: "Hello",
        emit: (event, data) => {
          events.push({ event, data });
          if (event === "state" && data.state === "thinking" && sawThinkingAt === null) {
            sawThinkingAt = ctx.clock.now();
            timerPendingDuringThinking = ctx.clock.pendingCount();
          }
        },
      });
      expect(turn.status).toBe("complete");
      expect(sawThinkingAt).not.toBeNull();
      expect(timerPendingDuringThinking).toBe(0);
      const snapshot = ctx.app.services.machine.snapshot();
      expect(snapshot.state).toBe("followup_listening");
      expect(Date.parse(snapshot.followUpDeadline!)).toBe(ctx.clock.now() + 30_000);
      const turnCompleteIndex = events.findIndex((item) => item.event === "turn_complete");
      const followupIndex = events.findIndex((item) => item.event === "state" && item.data.state === "followup_listening");
      expect(followupIndex).toBeGreaterThanOrEqual(0);
      expect(turnCompleteIndex).toBeGreaterThan(followupIndex);
    } finally {
      await ctx.cleanup();
    }
  });

  test("each completed follow-up interaction resets the timer and keeps the conversation context", async () => {
    const mock = (await import("./helpers")).chatFetch();
    const ctx = await makeConvApp(mock.fetchImpl);
    try {
      const first = await ctx.app.services.conversation.handleText({ text: "The secret number is seven." });
      expect(first.status).toBe("complete");
      const conversationId = ctx.app.services.machine.id!;
      expect(conversationId).toBeTruthy();
      ctx.clock.advance(20_000);
      expect(ctx.app.services.machine.state).toBe("followup_listening");
      const second = await ctx.app.services.conversation.handleText({ text: "Multiply it by six.", conversationId, source: "followup" });
      expect(second.status).toBe("complete");
      expect(ctx.app.services.machine.id).toBe(conversationId);
      expect(ctx.app.services.machine.state).toBe("followup_listening");
      const deadline = Date.parse(ctx.app.services.machine.snapshot().followUpDeadline!);
      expect(deadline).toBe(ctx.clock.now() + 30_000);
      ctx.clock.advance(29_999);
      expect(ctx.app.services.machine.state).toBe("followup_listening");
      ctx.clock.advance(1);
      expect(ctx.app.services.machine.state).toBe("standby");

      const chatCall = mock.calls.filter((call) => call.url.endsWith("/chat/completions"))[1]!;
      const userMessages = chatCall.body.messages.filter((message: any) => message.role === "user");
      expect(userMessages.map((message: any) => message.content)).toEqual(["The secret number is seven.", "Multiply it by six."]);
      const stored = ctx.app.services.db.getMessages(conversationId, 20);
      expect(stored.filter((message) => message.role === "user").length).toBe(2);
      expect(stored.filter((message) => message.role === "assistant").length).toBe(2);
    } finally {
      await ctx.cleanup();
    }
  });
});

describe("conversation service commands and persistence", () => {
  test("local stop commands respond without a model and return to standby", async () => {
    const mock = (await import("./helpers")).chatFetch();
    const ctx = await makeConvApp(mock.fetchImpl);
    try {
      const conversation = ctx.app.services.conversation;
      for (const [text, expected] of [
        ["stop listening", "Listening stopped"],
        ["Cancel", "Cancelled"],
        ["goodbye", "Goodbye"],
      ] as const) {
        const turn = await conversation.handleText({ text });
        expect(turn.status).toBe("complete");
        expect(turn.model).toBe("local");
        expect(turn.text).toContain(expected);
        expect(turn.toolsUsed).toEqual([]);
        expect(ctx.app.services.machine.state).toBe("standby");
      }
      expect(mock.calls.filter((call) => call.url.endsWith("/chat/completions")).length).toBe(0);
    } finally {
      await ctx.cleanup();
    }
  });

  test("memory commands are handled locally and are not persisted to the transcript", async () => {
    const mock = (await import("./helpers")).chatFetch();
    const ctx = await makeConvApp(mock.fetchImpl);
    try {
      const conversation = ctx.app.services.conversation;
      const saved = await conversation.handleText({ text: "Remember that I prefer oat milk in coffee" });
      expect(saved.status).toBe("complete");
      expect(saved.model).toBe("local");
      expect(saved.text).toContain("Saved to memory (preference)");
      expect(ctx.app.services.memory.list().length).toBe(1);
      const conversationId = ctx.app.services.machine.id!;
      expect(ctx.app.services.db.getMessages(conversationId, 50)).toEqual([]);

      const listed = await conversation.handleText({ text: "What do you remember about me?" });
      expect(listed.model).toBe("local");
      expect(listed.text).toContain("oat milk");
      expect(ctx.app.services.db.getMessages(conversationId, 50)).toEqual([]);
      expect(mock.calls.filter((call) => call.url.endsWith("/chat/completions")).length).toBe(0);

      const forgotten = await conversation.handleText({ text: "Forget oat milk" });
      expect(forgotten.text).toContain("Forgotten");
      expect(ctx.app.services.memory.list().length).toBe(0);

      const ignored = await conversation.handleText({ text: "Do not remember: my birthday is May 5" });
      expect(ignored.status).toBe("complete");
      expect(ignored.model).toBe("local");
      expect(ctx.app.services.memory.list().length).toBe(0);
    } finally {
      await ctx.cleanup();
    }
  });

  test("with persistent memory disabled, conversations stay ephemeral and memory tools refuse to save", async () => {
    const mock = (await import("./helpers")).chatFetch();
    const ctx = await makeConvApp(mock.fetchImpl);
    try {
      ctx.app.services.settings.update({ memoryEnabled: false });
      const conversation = ctx.app.services.conversation;
      const first = await conversation.handleText({ text: "Hello EDITH" });
      expect(first.status).toBe("complete");
      const conversationId = ctx.app.services.machine.id!;
      expect(ctx.app.services.db.getMessages(conversationId, 50)).toEqual([]);
      await conversation.handleText({ text: "Second message", conversationId });
      expect(ctx.app.services.db.getMessages(conversationId, 50)).toEqual([]);
      // Ephemeral history is still passed to the model for continuity.
      const calls = mock.calls.filter((call) => call.url.endsWith("/chat/completions"));
      expect(calls.length).toBe(2);
      const secondUserMessages = calls[1]!.body.messages.filter((message: any) => message.role === "user").map((message: any) => message.content);
      expect(secondUserMessages).toEqual(["Hello EDITH", "Second message"]);

      const refused = await conversation.handleText({ text: "Remember that I like tea" });
      expect(refused.model).toBe("local");
      expect(refused.text).toContain("disabled");
      expect(ctx.app.services.memory.list().length).toBe(0);
    } finally {
      await ctx.cleanup();
    }
  });

  test("empty messages are rejected and a concurrent turn returns turn_in_progress", async () => {
    let release: (() => void) | null = null;
    const helpers = await import("./helpers");
    const mock = helpers.mockFetch((call) => {
      if (call.url.endsWith("/api/health")) return helpers.jsonResponse({ status: "ok" });
      if (call.url.endsWith("/models")) return helpers.jsonResponse({ data: [{ id: "edith-free" }, { id: "ultron-free" }] });
      if (call.url.endsWith("/chat/completions")) {
        return new Promise<Response>((resolve) => {
          release = () => resolve(helpers.chatTextResponse(["Slow reply."]));
        });
      }
      return helpers.jsonResponse({ error: { message: "unexpected" } }, 404);
    });
    const ctx = await makeConvApp(mock.fetchImpl);
    try {
      const conversation = ctx.app.services.conversation;
      expectAppError(await catchError(() => conversation.handleText({ text: "   " })), "empty_message", 422);
      expectAppError(await catchError(() => conversation.handleText({ text: "x".repeat(12_001) })), "message_too_long", 422);

      const first = conversation.handleText({ text: "First slow request" });
      const started = Date.now();
      while (release === null && Date.now() - started < 2000) {
        await new Promise((resolve) => setTimeout(resolve, 2));
      }
      expect(release).not.toBeNull();
      expect(conversation.isTurnActive()).toBe(true);
      const conflict = await catchError(() => conversation.handleText({ text: "Second request" }));
      expectAppError(conflict, "turn_in_progress", 409);
      release!();
      const outcome = await first;
      expect(outcome.status).toBe("complete");
      expect(outcome.text).toBe("Slow reply.");
      expect(conversation.isTurnActive()).toBe(false);
    } finally {
      await ctx.cleanup();
    }
  });

  test("cancelActive aborts an in-flight turn and returns to standby with a cancelled outcome", async () => {
    let started = false;
    const helpers = await import("./helpers");
    const mock = helpers.mockFetch((call) => {
      if (call.url.endsWith("/api/health")) return helpers.jsonResponse({ status: "ok" });
      if (call.url.endsWith("/models")) return helpers.jsonResponse({ data: [{ id: "edith-free" }, { id: "ultron-free" }] });
      if (call.url.endsWith("/chat/completions")) {
        started = true;
        return new Promise<Response>((_resolve, reject) => {
          call.init?.signal?.addEventListener("abort", () => reject(new Error("aborted by cancel")), { once: true });
        });
      }
      return helpers.jsonResponse({ error: { message: "unexpected" } }, 404);
    });
    const ctx = await makeConvApp(mock.fetchImpl);
    try {
      const conversation = ctx.app.services.conversation;
      const pending = conversation.handleText({ text: "A request I will cancel" });
      const startedAt = Date.now();
      while (!started && Date.now() - startedAt < 2000) await new Promise((resolve) => setTimeout(resolve, 2));
      expect(started).toBe(true);
      expect(conversation.isTurnActive()).toBe(true);
      const snapshot = conversation.cancelActive();
      expect(snapshot.state).toBe("standby");
      const outcome = await pending;
      expect(outcome.status).toBe("failed");
      expect(outcome.error?.code).toBe("cancelled");
      expect(outcome.text).toBe("Request cancelled.");
      expect(conversation.isTurnActive()).toBe(false);
      expect(ctx.app.services.machine.state).toBe("standby");
    } finally {
      await ctx.cleanup();
    }
  });

  test("a user message is not persisted when it starts with do not remember, and newConversation resets state", async () => {
    const mock = (await import("./helpers")).chatFetch();
    const ctx = await makeConvApp(mock.fetchImpl);
    try {
      const conversation = ctx.app.services.conversation;
      const turn = await conversation.handleText({ text: "Do not remember this: my locker code is 1234" });
      expect(turn.status).toBe("complete");
      expect(turn.model).toBe("local");
      expect(turn.text).toContain("will not remember");
      const conversationId = ctx.app.services.machine.id!;
      const stored = ctx.app.services.db.getMessages(conversationId, 50);
      expect(stored).toEqual([]);
      expect(ctx.app.services.memory.list().length).toBe(0);
      // The command is not kept in the model request history either.
      const next = await conversation.handleText({ text: "Hello again", conversationId });
      expect(next.status).toBe("complete");
      const calls = mock.calls.filter((call) => call.url.endsWith("/chat/completions"));
      expect(calls.length).toBe(1);
      const userMessages = calls[0]!.body.messages.filter((message: any) => message.role === "user").map((message: any) => message.content);
      expect(userMessages).toEqual(["Hello again"]);

      const created = conversation.newConversation();
      expect(created.conversationId).not.toBe(conversationId);
      expect(ctx.app.services.machine.id).toBe(created.conversationId);
      expect(ctx.app.services.machine.state).toBe("standby");
    } finally {
      await ctx.cleanup();
    }
  });

  test("speechStart rejects a new speech turn while speaking unless barge-in is enabled", async () => {
    const ctx = await makeConvApp();
    try {
      const conversation = ctx.app.services.conversation;
      ctx.app.services.machine.transition("speaking", "test");
      expectAppError(await catchError(() => conversation.speechStart("command")), "speaking_active", 409);
      ctx.app.services.settings.update({ bargeIn: true });
      const snapshot = conversation.speechStart("command");
      expect(snapshot.state).toBe("standby");
    } finally {
      await ctx.cleanup();
    }
  });
});

describe("conversation machine direct clock checks", () => {
  test("FakeClock timers are cleared when the machine is disposed", async () => {
    const ctx = await makeConvApp();
    try {
      ctx.app.services.machine.dispose();
      expect(ctx.clock.pendingCount()).toBe(0);
      ctx.app.services.machine.onResponseComplete();
      expect(ctx.clock.pendingCount()).toBe(1);
      ctx.app.services.machine.dispose();
      expect(ctx.clock.pendingCount()).toBe(0);
    } finally {
      await ctx.cleanup();
    }
  });
});

describe("Phase 2 conversation timing and speech completion", () => {
  test("speech that arrives just after follow-up expiry is still accepted during a short grace window", async () => {
    const ctx = await makeConvApp();
    try {
      const machine = ctx.app.services.machine;
      machine.onResponseComplete();
      ctx.clock.advance(30_001);
      expect(machine.state).toBe("standby");
      // One millisecond past expiry: speech that began before expiry is allowed to finish.
      const accepted = machine.onSpeechStarted("command");
      expect(accepted.state).toBe("listening");
      expect(ctx.clock.pendingCount()).toBe(0);
      ctx.clock.advance(15_000);
      expect(machine.state).toBe("listening");

      // Outside the grace window a bare utterance does not reopen listening without a wake phrase.
      machine.onResponseComplete();
      ctx.clock.advance(30_000 + 5_001);
      expect(machine.state).toBe("standby");
      expect(machine.onSpeechStarted("command").state).toBe("standby");
      expect(machine.onSpeechStarted(undefined).state).toBe("standby");

      // During the grace window a wake-path call never bypasses the wake requirement.
      machine.onResponseComplete();
      ctx.clock.advance(30_001);
      expect(machine.onSpeechStarted("wake").state).toBe("standby");
      // A command-path speech-start within the grace window still succeeds after that wake-path call.
      expect(machine.onSpeechStarted("command").state).toBe("listening");
    } finally {
      await ctx.cleanup();
    }
  });

  test("a failed turn enters recovering_error and returns to standby after the recovery delay", async () => {
    const helpers = await import("./helpers");
    const mock = helpers.chatFetch({ onChat: () => helpers.jsonResponse({ error: { message: "upstream unavailable" } }, 503) });
    const ctx = await makeConvApp(mock.fetchImpl);
    try {
      const outcome = await ctx.app.services.conversation.handleText({ text: "hello" });
      expect(outcome.status).toBe("failed");
      expect(ctx.app.services.machine.state).toBe("recovering_error");
      expect(ctx.app.services.machine.snapshot().followUpDeadline).toBeUndefined();
      expect(ctx.clock.pendingCount()).toBe(1);
      ctx.clock.advance(1499);
      expect(ctx.app.services.machine.state).toBe("recovering_error");
      ctx.clock.advance(1);
      expect(ctx.app.services.machine.state).toBe("standby");
      expect(ctx.clock.pendingCount()).toBe(0);
    } finally {
      await ctx.cleanup();
    }
  });

  test("cancelling a failed or active turn clears recovery timers and returns to standby", async () => {
    const helpers = await import("./helpers");
    const mock = helpers.chatFetch({ onChat: () => helpers.jsonResponse({ error: { message: "upstream unavailable" } }, 503) });
    const ctx = await makeConvApp(mock.fetchImpl);
    try {
      await ctx.app.services.conversation.handleText({ text: "hello" });
      expect(ctx.clock.pendingCount()).toBe(1);
      const snapshot = ctx.app.services.conversation.cancelActive();
      expect(snapshot.state).toBe("standby");
      expect(ctx.clock.pendingCount()).toBe(0);
      ctx.clock.advance(5_000);
      expect(ctx.app.services.machine.state).toBe("standby");
    } finally {
      await ctx.cleanup();
    }
  });

  test("a long request measures the follow-up window from completion, not from when it started", async () => {
    const helpers = await import("./helpers");
    let release: (() => void) | null = null;
    const mock = helpers.mockFetch((call) => {
      if (call.url.endsWith("/api/health")) return helpers.jsonResponse({ status: "ok" });
      if (call.url.endsWith("/models")) return helpers.jsonResponse({ data: [{ id: "edith-free" }, { id: "ultron-free" }] });
      if (call.url.endsWith("/chat/completions")) {
        return new Promise<Response>((resolve) => {
          release = () => resolve(helpers.chatTextResponse(["A long reply."]));
        });
      }
      return helpers.jsonResponse({ error: { message: "unexpected" } }, 404);
    });
    const ctx = await makeConvApp(mock.fetchImpl);
    try {
      const pending = ctx.app.services.conversation.handleText({ text: "A slow request" });
      for (let i = 0; i < 200 && release === null; i++) await new Promise((resolve) => setTimeout(resolve, 2));
      expect(release).not.toBeNull();
      ctx.clock.advance(120_000);
      expect(ctx.app.services.machine.state).toBe("thinking");
      expect(ctx.clock.pendingCount()).toBe(0);
      const completedAt = ctx.clock.now();
      release!();
      const outcome = await pending;
      expect(outcome.status).toBe("complete");
      const snapshot = ctx.app.services.machine.snapshot();
      expect(snapshot.state).toBe("followup_listening");
      expect(Date.parse(snapshot.followUpDeadline!)).toBe(completedAt + 30_000);
      expect(ctx.clock.pendingCount()).toBe(1);
      ctx.clock.advance(29_999);
      expect(ctx.app.services.machine.state).toBe("followup_listening");
      ctx.clock.advance(1);
      expect(ctx.app.services.machine.state).toBe("standby");
    } finally {
      await ctx.cleanup();
    }
  });

  test("text completion triggers follow-up when the development guard blocks audible output", async () => {
    const mock = (await import("./helpers")).chatFetch();
    const ctx = await makeConvApp(mock.fetchImpl);
    try {
      ctx.app.services.settings.update({ voiceOutputEnabled: true });
      const outcome = await ctx.app.services.conversation.handleText({ text: "Hello" });
      expect(outcome.status).toBe("complete");
      // Guard is active in development, so text completion is the equivalent trigger.
      expect(ctx.app.services.machine.state).toBe("followup_listening");
      expect(ctx.app.services.machine.snapshot().followUpDeadline).toBe(new Date(ctx.clock.now() + 30_000).toISOString());
    } finally {
      await ctx.cleanup();
    }
  });

  test("with a release guard, follow-up starts after speech completes (or is blocked), not at text completion", async () => {
    const helpers = await import("./helpers");
    const mock = helpers.chatFetch();
    const ctx = await makeConvApp(mock.fetchImpl);
    try {
      const s = ctx.app.services;
      const guard = new (await import("../src/voice/guard")).AudioOutputGuard(false, true);
      const { ConversationService } = await import("../src/conversation/service");
      const conversation = new ConversationService({
        machine: s.machine,
        db: s.db,
        settings: s.settings,
        memory: s.memory,
        runtime: s.runtime,
        approvals: s.approvals,
        stt: s.stt,
        wakeDetector: s.wakeDetector,
        events: s.events,
        clock: ctx.clock,
        logger: ctx.logger,
        guard,
      });
      conversation.init();
      s.settings.update({ voiceOutputEnabled: true });
      const events: Array<{ event: string; data: Record<string, any> }> = [];
      const outcome = await conversation.handleText({ text: "Hello", emit: (event, data) => events.push({ event, data }) });
      expect(outcome.status).toBe("complete");
      expect(s.machine.state).toBe("speaking");
      expect(s.machine.snapshot().followUpDeadline).toBeUndefined();
      const turnComplete = events.find((item) => item.event === "turn_complete");
      expect(turnComplete?.data.state).toBe("speaking");
      expect(ctx.clock.pendingCount()).toBe(1); // speech watchdog only; no follow-up timer yet
      ctx.clock.advance(5_000);
      expect(s.machine.state).toBe("speaking");
      expect(s.machine.snapshot().followUpDeadline).toBeUndefined();

      // Playback completion event starts the follow-up countdown from that moment.
      s.events.emit("speech.completed", { artifactId: "a1", status: "played", detail: "done" });
      expect(s.machine.state).toBe("followup_listening");
      expect(Date.parse(s.machine.snapshot().followUpDeadline!)).toBe(ctx.clock.now() + 30_000);
      ctx.clock.advance(30_000);
      expect(s.machine.state).toBe("standby");

      // Blocked or failed speech output also releases the conversation to follow-up.
      await conversation.handleText({ text: "Hello again" });
      expect(s.machine.state).toBe("speaking");
      s.events.emit("speech.blocked", { artifactId: "a2", reason: "blocked in test" });
      expect(s.machine.state).toBe("followup_listening");

      // The watchdog resumes follow-up listening if speech output never reports completion.
      await conversation.handleText({ text: "Third request" });
      expect(s.machine.state).toBe("speaking");
      ctx.clock.advance(45_000);
      expect(s.machine.state).toBe("followup_listening");
      expect(Date.parse(s.machine.snapshot().followUpDeadline!)).toBe(ctx.clock.now() + 30_000);
      conversation.dispose();
    } finally {
      await ctx.cleanup();
    }
  });

  test("settings control the follow-up window boundaries (5 s minimum, 300 s maximum)", async () => {
    const ctx = await makeConvApp();
    try {
      const { settings, machine } = ctx.app.services;
      settings.update({ followUpSeconds: 5 });
      machine.onResponseComplete();
      ctx.clock.advance(4_999);
      expect(machine.state).toBe("followup_listening");
      ctx.clock.advance(1);
      expect(machine.state).toBe("standby");

      settings.update({ followUpSeconds: 300 });
      machine.onResponseComplete();
      ctx.clock.advance(299_999);
      expect(machine.state).toBe("followup_listening");
      ctx.clock.advance(1);
      expect(machine.state).toBe("standby");
      expect(() => settings.update({ followUpSeconds: 4 })).toThrow(AppError);
      expect(() => settings.update({ followUpSeconds: 301 })).toThrow(AppError);
    } finally {
      await ctx.cleanup();
    }
  });
});
