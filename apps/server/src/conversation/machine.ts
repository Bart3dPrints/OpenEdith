import type { ConversationState, Settings } from "@openedith/contracts";
import type { Clock, TimerHandle } from "../core/clock";
import type { EventBus } from "../core/events";
import type { Logger } from "../core/logger";
import type { SettingsService } from "../settings/service";

export interface ConversationSnapshot {
  [key: string]: unknown;
  state: ConversationState;
  conversationId: string | null;
  followUpDeadline?: string;
  followUpMs: number;
  endOfSpeechMs: number;
  unlimitedConversation: boolean;
}

export type MessageSource = "text" | "voice" | "followup" | "system";

/**
 * After the follow-up window expires, speech that was already under way can still be
 * delivered as a command for this short grace period. This prevents clipping a sentence
 * that starts just before the countdown ends.
 */
export const FOLLOWUP_SPEECH_GRACE_MS = 5000;

/**
 * Authoritative finite-state machine. The HUD only renders state from this
 * machine; timers are injectable (FakeClock in tests, SystemClock in runtime).
 */
export class ConversationMachine {
  private currentState: ConversationState = "standby";
  private conversationId: string | null = null;
  private followUpTimer: TimerHandle | null = null;
  private followUpDeadlineMs: number | null = null;
  private lastFollowUpExpiredAt: number | null = null;

  constructor(
    private readonly clock: Clock,
    private readonly events: EventBus,
    private readonly settings: SettingsService,
    private readonly logger?: Logger,
  ) {}

  get state(): ConversationState {
    return this.currentState;
  }

  get id(): string | null {
    return this.conversationId;
  }

  setConversationId(id: string | null): void {
    this.conversationId = id;
  }

  private settingsValue(): Settings {
    return this.settings.get();
  }

  snapshot(): ConversationSnapshot {
    const current = this.settingsValue();
    return {
      state: this.currentState,
      conversationId: this.conversationId,
      followUpDeadline: this.followUpDeadlineMs !== null ? new Date(this.followUpDeadlineMs).toISOString() : undefined,
      followUpMs: current.followUpSeconds * 1000,
      endOfSpeechMs: current.endOfSpeechMs,
      unlimitedConversation: current.unlimitedConversation,
    };
  }

  private clearFollowUpTimer(): void {
    if (this.followUpTimer !== null) {
      this.clock.clearTimeout(this.followUpTimer);
      this.followUpTimer = null;
    }
    this.followUpDeadlineMs = null;
  }

  transition(next: ConversationState, reason = "transition"): ConversationSnapshot {
    if (next !== "followup_listening") this.clearFollowUpTimer();
    if (next === "standby" || next === "disabled") this.clearFollowUpTimer();
    // Keep the late-speech grace marker only for the transition that created it.
    if (!(next === "standby" && reason === "followup_timeout")) this.lastFollowUpExpiredAt = null;
    const changed = next !== this.currentState;
    this.currentState = next;
    const snapshot = this.snapshot();
    this.events.emit("conversation.state", { ...snapshot, reason, changed });
    this.logger?.debug("conversation state", { state: next, reason });
    return snapshot;
  }

  onWakeDetected(): ConversationSnapshot {
    this.clearFollowUpTimer();
    this.currentState = "wake_detected";
    this.events.emit("conversation.state", { ...this.snapshot(), reason: "wake_phrase_matched", changed: true });
    return this.transition("listening", "listening_for_request");
  }

  /** Speech started while waiting for a follow-up; cancel the inactivity timer and allow the user to finish. */
  onSpeechStarted(mode?: "wake" | "command"): ConversationSnapshot {
    if (this.currentState === "followup_listening") {
      return this.transition("listening", "speech_started_during_followup");
    }
    if (this.currentState === "wake_detected") return this.transition("listening", "speech_started");
    // Speech detected just before expiry may arrive after the timer already fired.
    if (
      mode !== "wake" &&
      this.currentState === "standby" &&
      this.lastFollowUpExpiredAt !== null &&
      this.clock.now() - this.lastFollowUpExpiredAt <= FOLLOWUP_SPEECH_GRACE_MS
    ) {
      return this.transition("listening", "speech_started_after_followup_expiry");
    }
    return this.snapshot();
  }

  /**
   * Called only after a reply has fully completed (or when text output completed
   * with voice output disabled). Starts the follow-up inactivity timer here.
   */
  onResponseComplete(): ConversationSnapshot {
    const current = this.settingsValue();
    if (this.currentState === "disabled") return this.snapshot();
    this.clearFollowUpTimer();
    this.lastFollowUpExpiredAt = null;
    this.currentState = "followup_listening";
    if (!current.unlimitedConversation) {
      const ms = Math.max(1000, current.followUpSeconds * 1000);
      this.followUpDeadlineMs = this.clock.now() + ms;
      const timer = this.clock.setTimeout(() => {
        if (this.currentState === "followup_listening") {
          this.followUpTimer = null;
          this.followUpDeadlineMs = null;
          this.lastFollowUpExpiredAt = this.clock.now();
          this.transition("standby", "followup_timeout");
        }
      }, ms);
      // Node timers should not keep a test/CLI process alive on their own.
      if (typeof timer === "object" && timer && "unref" in timer && typeof timer.unref === "function") timer.unref();
      this.followUpTimer = timer;
    }
    const snapshot = this.snapshot();
    this.events.emit("conversation.state", { ...snapshot, reason: "response_complete", changed: true });
    this.logger?.debug("conversation state", { state: this.currentState, reason: "response_complete" });
    return snapshot;
  }

  stopListening(reason = "user_stop"): ConversationSnapshot {
    return this.transition("standby", reason);
  }

  cancel(reason = "cancelled"): ConversationSnapshot {
    return this.transition("standby", reason);
  }

  disable(): ConversationSnapshot {
    return this.transition("disabled", "disabled");
  }

  enable(): ConversationSnapshot {
    if (this.currentState === "disabled") return this.transition("standby", "enabled");
    return this.snapshot();
  }

  dispose(): void {
    this.clearFollowUpTimer();
    this.lastFollowUpExpiredAt = null;
  }
}
