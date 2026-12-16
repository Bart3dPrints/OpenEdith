import { randomUUID } from "node:crypto";
import type {
  ChatMessage,
  ConversationState,
  StoredMessage,
  TurnOutcome,
  VoiceUtteranceResult,
  WakeEvent,
} from "@openedith/contracts";
import type { AgentRuntime } from "../agent/runtime";
import type { Clock } from "../core/clock";
import { AppError, errorCode, errorMessage } from "../core/errors";
import type { EventBus } from "../core/events";
import type { Logger } from "../core/logger";
import { redactString } from "../core/redact";
import type { MemoryService } from "../memory/service";
import type { ApprovalManager } from "../security/permissions";
import type { SettingsService } from "../settings/service";
import type { AppDatabase } from "../storage/database";
import type { AudioOutputGuard } from "../voice/guard";
import { analyzeNoise, type NoiseAnalysis } from "../voice/noise";
import type { SpeechToTextService } from "../voice/stt";
import { extractBase64 } from "../voice/text";
import type { WakeDetector } from "../voice/wake";
import type { ConversationMachine, ConversationSnapshot } from "./machine";

export type EmitStream = (event: string, data: Record<string, unknown>) => void;

export interface ConversationServiceDeps {
  machine: ConversationMachine;
  db: AppDatabase;
  settings: SettingsService;
  memory: MemoryService;
  runtime: AgentRuntime;
  approvals: ApprovalManager;
  stt: SpeechToTextService;
  wakeDetector: WakeDetector;
  events: EventBus;
  clock: Clock;
  logger?: Logger;
  /** Optional guard: when audible output is actually possible, the follow-up timer waits for speech completion. */
  guard?: AudioOutputGuard;
}

/** Delay before a failed turn leaves the recovering_error state and returns to standby. */
const ERROR_RECOVERY_MS = 1500;
/** Upper bound for waiting on speech synthesis/playback completion before resuming follow-up listening. */
const SPEECH_OUTPUT_WATCHDOG_MS = 45_000;

export interface HandleTextInput {
  text: string;
  conversationId?: string;
  source?: "text" | "voice" | "followup";
  emit?: EmitStream;
  signal?: AbortSignal;
}

interface ActiveTurn {
  turnId: string;
  conversationId: string;
  controller: AbortController;
}

interface LocalCommand {
  response: string;
  stop: boolean;
}

const STOP_COMMANDS = /\b(stop listening|stop speaking|cancel|goodbye|end conversation)\b/i;
const PERSIST_SKIP_PATTERN = /^(?:please\s+)?(?:do not|don't|never)\s+remember\b/i;

function noopEmit(): void {
  // Non-streaming callers do not need incremental events.
}

export class ConversationService {
  private activeTurn: ActiveTurn | null = null;
  private ephemeralHistory = new Map<string, ChatMessage[]>();
  private lastModel: string | null = null;
  private lastNoise: NoiseAnalysis = analyzeNoise({ rms: 0, noiseFloor: 0.004, mode: "auto" });
  private readonly noop: EmitStream = noopEmit;
  private recoveryTimer: ReturnType<Clock["setTimeout"]> | null = null;
  private speechWatchdog: ReturnType<Clock["setTimeout"]> | null = null;
  private unsubscribeSpeech: (() => void) | null = null;
  private initialized = false;

  constructor(private readonly deps: ConversationServiceDeps) {}

  init(): void {
    const settings = this.deps.settings.get();
    if (settings.memoryEnabled) {
      const latest = this.deps.db.listConversations(1)[0];
      if (latest) this.deps.machine.setConversationId(latest.id);
    }
    if (!this.initialized) {
      this.initialized = true;
      // When audible output is enabled in a release configuration, follow-up timing starts
      // after playback actually completes (or is cancelled/blocked/skipped), never mid-reply.
      const offCompleted = this.deps.events.on("speech.completed", () => {
        this.completeSpeech();
      });
      const offBlocked = this.deps.events.on("speech.blocked", () => {
        this.completeSpeech();
      });
      this.unsubscribeSpeech = () => {
        offCompleted();
        offBlocked();
      };
    }
  }

  dispose(): void {
    this.unsubscribeSpeech?.();
    this.unsubscribeSpeech = null;
    this.initialized = false;
    this.clearRecoveryTimer();
    this.clearSpeechWatchdog();
  }

  private unrefTimer(timer: ReturnType<Clock["setTimeout"]>): void {
    if (typeof timer === "object" && timer && "unref" in timer && typeof (timer as { unref?: () => void }).unref === "function") {
      (timer as { unref: () => void }).unref();
    }
  }

  private clearRecoveryTimer(): void {
    if (this.recoveryTimer !== null) {
      this.deps.clock.clearTimeout(this.recoveryTimer);
      this.recoveryTimer = null;
    }
  }

  private clearSpeechWatchdog(): void {
    if (this.speechWatchdog !== null) {
      this.deps.clock.clearTimeout(this.speechWatchdog);
      this.speechWatchdog = null;
    }
  }

  private scheduleRecovery(): void {
    this.clearRecoveryTimer();
    const timer = this.deps.clock.setTimeout(() => {
      this.recoveryTimer = null;
      if (this.deps.machine.state === "recovering_error") {
        this.deps.machine.transition("standby", "error_recovered");
      }
    }, ERROR_RECOVERY_MS);
    this.unrefTimer(timer);
    this.recoveryTimer = timer;
  }

  private scheduleSpeechWatchdog(): void {
    this.clearSpeechWatchdog();
    const timer = this.deps.clock.setTimeout(() => {
      this.speechWatchdog = null;
      if (this.deps.machine.state === "speaking") {
        this.completeSpeech("speech_output_timeout");
      }
    }, SPEECH_OUTPUT_WATCHDOG_MS);
    this.unrefTimer(timer);
    this.speechWatchdog = timer;
  }

  /**
   * Called when speech synthesis/playback signals completion (or by the watchdog).
   * Starts the follow-up window only if the conversation is actually waiting on speech.
   */
  completeSpeech(reason = "speech_output_complete"): ConversationSnapshot {
    this.clearSpeechWatchdog();
    if (this.deps.machine.state === "speaking") {
      const snapshot = this.deps.machine.onResponseComplete();
      this.deps.logger?.debug("speech output finished; follow-up listening starts", { reason });
      return snapshot;
    }
    return this.deps.machine.snapshot();
  }

  getSnapshot(): ConversationSnapshot {
    return this.deps.machine.snapshot();
  }

  getActiveModel(): string | null {
    return this.lastModel;
  }

  getNoise(): NoiseAnalysis {
    return this.lastNoise;
  }

  isTurnActive(): boolean {
    return this.activeTurn !== null;
  }

  getWakeHistory(): WakeEvent[] {
    return this.deps.wakeDetector.recent();
  }

  private ensureConversation(conversationId: string | undefined, titleHint: string): string {
    if (conversationId) {
      const existing = this.deps.db.getConversation(conversationId);
      if (existing) return existing.id;
    }
    const title = titleHint.trim().replace(/\s+/g, " ").slice(0, 60) || "New conversation";
    const created = this.deps.db.createConversation(title);
    return created.id;
  }

  private history(conversationId: string): ChatMessage[] {
    const settings = this.deps.settings.get();
    if (!settings.memoryEnabled) {
      return [...(this.ephemeralHistory.get(conversationId) ?? [])].slice(-30);
    }
    const stored = this.deps.db.getMessages(conversationId, 30);
    return stored
      .filter((message) => message.role === "user" || message.role === "assistant")
      .map((message) => ({ role: message.role as "user" | "assistant", content: message.content }));
  }

  private appendMessage(conversationId: string, role: "user" | "assistant", content: string, metadata?: Record<string, unknown>, persist = true): void {
    const settings = this.deps.settings.get();
    if (settings.memoryEnabled && persist) {
      this.deps.db.addMessage({ conversationId, role, content, metadata });
      return;
    }
    // Memory disabled (or a forget/remember command): keep only a short-lived in-memory history.
    const list = this.ephemeralHistory.get(conversationId) ?? [];
    list.push({ role, content });
    this.ephemeralHistory.set(conversationId, list.slice(-40));
    if (settings.memoryEnabled && persist) {
      this.deps.db.addMessage({ conversationId, role, content, metadata });
    }
  }

  private handleLocalCommand(text: string): LocalCommand | null {
    const normalized = text.trim().toLowerCase().replace(/[.!?]+$/g, "").trim();
    if (!STOP_COMMANDS.test(normalized) && !/^(?:stop listening|stop speaking|cancel|goodbye|end conversation)$/.test(normalized)) return null;
    if (/^(?:stop listening)$/.test(normalized)) return { response: "Listening stopped. I am in standby.", stop: true };
    if (/^(?:stop speaking|cancel)$/.test(normalized)) return { response: "Cancelled. Nothing is running and no audio is playing.", stop: true };
    if (/^(?:goodbye|end conversation)$/.test(normalized)) return { response: "Goodbye. Use your wake phrase when you need me again.", stop: true };
    return null;
  }

  async handleText(input: HandleTextInput): Promise<TurnOutcome> {
    const raw = typeof input.text === "string" ? input.text.trim() : "";
    if (!raw) throw new AppError("empty_message", "Enter a message for EDITH.", 422);
    if (raw.length > 12_000) throw new AppError("message_too_long", "Messages must be 12,000 characters or fewer.", 422);
    if (this.activeTurn) throw new AppError("turn_in_progress", "A request is already running. Wait for it to finish or cancel it first.", 409);
    if (input.signal?.aborted) {
      return { turnId: randomUUID(), status: "failed", text: "Request cancelled.", toolsUsed: [], steps: 0, error: { code: "cancelled", message: "Request cancelled." } };
    }

    const emit = input.emit ?? this.noop;
    const source = input.source ?? "text";
    const settings = this.deps.settings.get();
    this.clearRecoveryTimer();
    this.clearSpeechWatchdog();
    const conversationId = this.ensureConversation(input.conversationId, raw);
    const machine = this.deps.machine;
    machine.setConversationId(conversationId);
    const turnId = randomUUID();

    const localCommand = this.handleLocalCommand(raw);
    const memoryCommand = this.deps.memory.handleCommand(raw);
    if (localCommand || memoryCommand.handled) {
      const response = localCommand?.response ?? memoryCommand.response;
      const stop = localCommand?.stop ?? false;
      machine.transition("thinking", "local_command");
      emit("state", machine.snapshot());
      // Do not persist memory-forget commands or stop commands in the transcript store; respect deletion immediately.
      if (!this.isEphemeralCommand(raw)) {
        this.appendMessage(conversationId, "user", raw, { source, local: true });
        this.appendMessage(conversationId, "assistant", response, { model: "local", local: true });
      }
      emit("delta", { text: response });
      const outcome: TurnOutcome = { turnId, status: "complete", text: response, model: "local", toolsUsed: [], steps: 0 };
      if (stop) machine.stopListening("user_command");
      else machine.onResponseComplete();
      const snapshot = machine.snapshot();
      emit("state", snapshot);
      emit("turn_complete", { outcome, conversationId, activeModel: "local", state: snapshot.state });
      this.deps.events.emit("conversation.turn", { turnId, conversationId, status: outcome.status, model: "local", toolsUsed: [], steps: 0 });
      return outcome;
    }

    const active: ActiveTurn = { turnId, conversationId, controller: new AbortController() };
    this.activeTurn = active;
    const onExternalAbort = () => active.controller.abort();
    input.signal?.addEventListener("abort", onExternalAbort, { once: true });

    try {
      machine.transition("thinking", "user_message");
      emit("state", machine.snapshot());
      if (!PERSIST_SKIP_PATTERN.test(raw)) this.appendMessage(conversationId, "user", raw, { source });
      else this.appendMessage(conversationId, "user", raw, { source }, false);

      const history = this.history(conversationId);
      const outcome = await this.deps.runtime.runTurn({
        turnId,
        conversationId,
        text: raw,
        history,
        signal: active.controller.signal,
        emit,
        onState: (state: ConversationState) => {
          machine.transition(state, "agent");
          emit("state", machine.snapshot());
        },
        onModelSelected: (modelKey) => {
          this.lastModel = modelKey;
        },
      });

      if (outcome.text) {
        const shouldPersist = !PERSIST_SKIP_PATTERN.test(raw);
        this.appendMessage(conversationId, "assistant", outcome.text, { model: outcome.model, toolsUsed: outcome.toolsUsed, status: outcome.status }, shouldPersist);
      }
      this.deps.events.emit("conversation.turn", {
        turnId,
        conversationId,
        status: outcome.status,
        model: outcome.model,
        toolsUsed: outcome.toolsUsed,
        steps: outcome.steps,
      });
      if (outcome.status === "failed" || outcome.status === "blocked") {
        machine.transition("recovering_error", "turn_failed");
        this.scheduleRecovery();
      } else if (this.shouldAwaitSpeechCompletion(this.deps.settings.get())) {
        // Audible output is possible in this configuration: keep the follow-up timer idle
        // and enter `speaking` until speech.completed (or the watchdog) fires.
        machine.transition("speaking", "awaiting_speech_output");
        this.scheduleSpeechWatchdog();
      } else {
        machine.onResponseComplete();
      }
      const snapshot = machine.snapshot();
      emit("state", snapshot);
      // HUD expects data.outcome / data.conversationId / data.activeModel; state is informational.
      emit("turn_complete", { outcome, conversationId, activeModel: outcome.model ?? this.lastModel, state: snapshot.state });
      return outcome;
    } catch (error) {
      if (error instanceof AppError && error.code === "turn_in_progress") throw error;
      const code = errorCode(error, "turn_failed");
      const cancelled = code === "cancelled" || active.controller.signal.aborted;
      const message = cancelled ? "Request cancelled." : redactString(errorMessage(error)).slice(0, 500);
      const outcome: TurnOutcome = {
        turnId,
        status: "failed",
        text: cancelled ? "Request cancelled." : `I could not complete that request: ${message}`,
        model: this.lastModel ?? undefined,
        toolsUsed: [],
        steps: 0,
        error: { code: cancelled ? "cancelled" : code, message },
      };
      this.deps.events.emit("conversation.turn", { turnId, conversationId, status: "failed", errorCode: outcome.error?.code });
      this.clearSpeechWatchdog();
      if (cancelled) {
        this.clearRecoveryTimer();
        machine.stopListening("cancelled");
      } else {
        machine.transition("recovering_error", "turn_error");
        this.scheduleRecovery();
      }
      const snapshot = machine.snapshot();
      emit("state", snapshot);
      emit("turn_complete", { outcome, conversationId, activeModel: this.lastModel, state: snapshot.state });
      this.deps.logger?.warn("turn failed", { code, turnId });
      return outcome;
    } finally {
      input.signal?.removeEventListener("abort", onExternalAbort);
      if (this.activeTurn === active) this.activeTurn = null;
    }
  }

  private shouldAwaitSpeechCompletion(settings: ReturnType<SettingsService["get"]>): boolean {
    if (!settings.voiceOutputEnabled) return false;
    try {
      return this.deps.guard?.canPlay() === true;
    } catch {
      return false;
    }
  }

  private isEphemeralCommand(raw: string): boolean {
    return /^(?:please\s+)?(?:remember|forget|delete|do not remember|don't remember|never remember|what do you remember|what have you remembered|list (?:my )?memories|memory status|stop listening|stop speaking|cancel|goodbye|end conversation)\b/i.test(raw.trim());
  }

  cancelActive(): ConversationSnapshot {
    const active = this.activeTurn;
    if (active) {
      this.deps.approvals.cancelForTurn(active.turnId);
      active.controller.abort();
    }
    this.clearRecoveryTimer();
    this.clearSpeechWatchdog();
    const snapshot = this.deps.machine.stopListening("cancelled");
    return snapshot;
  }

  stopListening(): ConversationSnapshot {
    const active = this.activeTurn;
    if (active) {
      this.deps.approvals.cancelForTurn(active.turnId);
      active.controller.abort();
    }
    this.clearRecoveryTimer();
    this.clearSpeechWatchdog();
    return this.deps.machine.stopListening("stop_listening");
  }

  newConversation(): { conversationId: string } {
    if (this.activeTurn) this.cancelActive();
    this.clearRecoveryTimer();
    this.clearSpeechWatchdog();
    const created = this.deps.db.createConversation("New conversation");
    this.deps.machine.setConversationId(created.id);
    this.deps.machine.stopListening("new_conversation");
    return { conversationId: created.id };
  }

  speechStart(mode?: "wake" | "command"): ConversationSnapshot {
    const machine = this.deps.machine;
    if (machine.state === "speaking") {
      const settings = this.deps.settings.get();
      if (settings.bargeIn) {
        return this.cancelActive();
      }
      throw new AppError("speaking_active", "EDITH is speaking. Wait for the response to finish or cancel it first.", 409);
    }
    return machine.onSpeechStarted(mode);
  }

  private assertWakeAllowed(settings: ReturnType<SettingsService["get"]>): void {
    if (settings.speakerMode === "enrolled_only" && !settings.guestMode) {
      throw new AppError(
        "speaker_verification_unavailable",
        "Enrolled-speaker-only activation is enabled, but no cloud voice-enrollment verifier is configured. Switch Speaker recognition to “Anyone” or enable Guest mode. Speaker recognition is never used to authorize sensitive actions.",
        409,
      );
    }
  }

  async handleVoiceUtterance(input: {
    audioBase64: string;
    mimeType: string;
    durationMs?: number;
    mode?: "auto" | "wake" | "command";
    clientNoise?: { condition?: string; rms?: number; noiseFloor?: number };
  }): Promise<VoiceUtteranceResult> {
    const settings = this.deps.settings.get();
    if (typeof input.audioBase64 !== "string" || !input.audioBase64) throw new AppError("invalid_audio", "Audio data is required.", 422);
    try {
      extractBase64(input.audioBase64);
    } catch (error) {
      throw new AppError("invalid_audio", (error as Error).message, 422);
    }
    if (input.clientNoise && Number.isFinite(input.clientNoise.rms)) {
      this.lastNoise = analyzeNoise({
        rms: Number(input.clientNoise.rms),
        noiseFloor: Number(input.clientNoise.noiseFloor ?? 0.004),
        mode: settings.noiseHandling,
        sensitivity: settings.noiseSensitivity,
      });
    }

    const machine = this.deps.machine;
    const stateBefore = machine.state;
    const wakePath = input.mode === "wake" || stateBefore === "standby" || stateBefore === "disabled" || stateBefore === "wake_detected";
    if (wakePath) this.assertWakeAllowed(settings);

    let transcript: { text: string; provider: string; language?: string };
    try {
      transcript = await this.deps.stt.transcribe({ audioBase64: input.audioBase64, mimeType: input.mimeType, language: settings.sttLanguage });
    } catch (error) {
      this.deps.events.emit("voice.error", { code: errorCode(error, "stt_error"), message: redactString(errorMessage(error)).slice(0, 300) });
      throw error;
    }
    const text = transcript.text.trim();
    const emptyWake = { detected: false, confidence: 0, remainder: "" };

    if (wakePath) {
      if (!text) {
        return { text: "", provider: transcript.provider, language: transcript.language, wake: emptyWake, conversationState: machine.state };
      }
      const match = this.deps.wakeDetector.detect(text, settings.wakePhrases, settings.wakeSensitivity);
      if (!match.detected) {
        this.deps.wakeDetector.record({ transcript: text, match, accepted: false, reason: "no_wake_phrase" });
        return { text, provider: transcript.provider, language: transcript.language, wake: { detected: false, confidence: match.confidence, remainder: "" }, conversationState: machine.state };
      }
      this.deps.wakeDetector.record({ transcript: text, match, accepted: true, reason: "matched_wake_phrase" });
      machine.onWakeDetected();
      const remainder = match.remainder.trim();
      if (remainder.length > 0) {
        const turn = await this.handleText({ text: remainder, conversationId: machine.id ?? undefined, source: "voice" });
        return {
          text: remainder,
          provider: transcript.provider,
          language: transcript.language,
          wake: { detected: true, matchedPhrase: match.matchedPhrase, confidence: match.confidence, remainder },
          conversationState: machine.state,
          turn,
        };
      }
      return {
        text,
        provider: transcript.provider,
        language: transcript.language,
        wake: { detected: true, matchedPhrase: match.matchedPhrase, confidence: match.confidence, remainder: "" },
        conversationState: machine.state,
      };
    }

    // Command path: listening / followup_listening / recovering_error / speaking (barge-in).
    if (!text) {
      return { text: "", provider: transcript.provider, language: transcript.language, wake: emptyWake, conversationState: machine.state };
    }
    if (stateBefore === "speaking") {
      if (!settings.bargeIn) throw new AppError("speaking_active", "EDITH is speaking. Wait for the response to finish or cancel it first.", 409);
      this.cancelActive();
    }
    if (machine.state === "followup_listening" || machine.state === "wake_detected") machine.onSpeechStarted("command");
    machine.transition("transcribing", "voice_utterance_transcribed");
    const turn = await this.handleText({ text, conversationId: machine.id ?? undefined, source: "voice" });
    return {
      text,
      provider: transcript.provider,
      language: transcript.language,
      wake: emptyWake,
      conversationState: machine.state,
      turn,
    };
  }

  /** All messages for the active conversation, for HUD speech flow fallback. */
  conversationMessages(conversationId: string): StoredMessage[] {
    return this.deps.db.getMessages(conversationId, 200);
  }
}
