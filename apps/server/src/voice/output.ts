import { randomUUID } from "node:crypto";
import type { Clock } from "../core/clock";
import { SystemClock } from "../core/clock";
import type { EventBus } from "../core/events";
import type { Logger } from "../core/logger";
import type { SettingsService } from "../settings/service";
import type { AudioGuardStatus, AudioOutputGuard } from "./guard";
import type { TextToSpeechService, TtsOverrides, TtsResult } from "./tts";

/**
 * Speech output pipeline, kept deliberately separate from synthesis:
 *
 *   synthesis (tts.synthesize) -> SpeechArtifact metadata
 *     -> playback authorization (development/release guard + user setting)
 *     -> OutputSink.play (no OS player is invoked by this build)
 *     -> speech.completed event (drives conversation follow-up timing)
 *
 * There is no real audio output sink in this build. The HUD never plays audio, and
 * no command-line audio player is ever spawned. A future release sink must be
 * injected explicitly and still pass the guard and the user's voiceOutputEnabled
 * setting. In development the hard guard always blocks playback.
 */

export type SpeechCompletionStatus = "played" | "blocked" | "cancelled" | "failed" | "skipped";

export interface SpeechArtifact {
  id: string;
  turnId?: string;
  conversationId?: string;
  text: string;
  filePath: string;
  mimeType: string;
  bytes: number;
  durationMsEstimate: number;
  provider: string;
  voice: string;
  model: string;
  createdAt: string;
}

export interface OutputSinkResult {
  status: "played" | "failed" | "skipped";
  detail?: string;
}

export interface OutputSink {
  readonly name: string;
  /** An audible sink is never provided by this build; tests inject a silent mock. */
  play(artifact: SpeechArtifact, signal?: AbortSignal): Promise<OutputSinkResult>;
}

/** A sink that explicitly refuses to output audio. Used when development mode is active. */
export class DevBlockedSink implements OutputSink {
  readonly name = "dev-blocked";
  async play(_artifact: SpeechArtifact, _signal?: AbortSignal): Promise<OutputSinkResult> {
    return { status: "skipped", detail: "Development audio guard is active. No audio output sink exists in this build." };
  }
}

/** A silent sink that accepts artifacts and discards them without producing sound. */
export class NoopSink implements OutputSink {
  readonly name = "noop";
  async play(_artifact: SpeechArtifact, _signal?: AbortSignal): Promise<OutputSinkResult> {
    return { status: "skipped", detail: "No audible output sink is registered. Nothing was played." };
  }
}

export interface PlaybackAuthorization {
  authorized: boolean;
  reason: string;
  guard: AudioGuardStatus;
  settingEnabled: boolean;
  sink: string | null;
}

export interface SpeechCompletion {
  artifactId: string;
  turnId?: string;
  conversationId?: string;
  status: SpeechCompletionStatus;
  detail: string;
  completedAt: string;
  audible: boolean;
}

export interface SpeechSubmission {
  artifact: SpeechArtifact;
  authorization: PlaybackAuthorization;
  completion: Promise<SpeechCompletion>;
}

export interface SpeechQueueOptions {
  guard: AudioOutputGuard;
  settings: SettingsService;
  events: EventBus;
  tts: TextToSpeechService;
  sink?: OutputSink;
  clock?: Clock;
  logger?: Logger;
  /** Maximum queued utterances (current + waiting). Older queued items are not silently dropped. */
  maxQueue?: number;
  onCompleted?: (completion: SpeechCompletion) => void;
}

interface QueueEntry {
  artifact: SpeechArtifact;
  controller: AbortController;
  resolve: (completion: SpeechCompletion) => void;
  settled: boolean;
  cancelled: boolean;
}

export class SpeechPlaybackQueue {
  private readonly clock: Clock;
  private readonly queue: QueueEntry[] = [];
  private current: QueueEntry | null = null;
  private draining = false;
  private readonly maxQueue: number;
  private readonly sink?: OutputSink;

  constructor(private readonly options: SpeechQueueOptions) {
    this.clock = options.clock ?? new SystemClock();
    this.maxQueue = Math.max(1, options.maxQueue ?? 8);
    this.sink = options.sink;
  }

  /** Pure authorization check; the guard is always evaluated first so development mode always wins. */
  authorize(): PlaybackAuthorization {
    const guard = this.options.guard.status();
    const settingEnabled = this.options.settings.get().voiceOutputEnabled;
    if (!guard.audibleAllowed) {
      return {
        authorized: false,
        reason: guard.reason,
        guard,
        settingEnabled,
        sink: this.sink?.name ?? null,
      };
    }
    if (!settingEnabled) {
      return {
        authorized: false,
        reason: "Voice output is disabled in Settings. Enable “Voice output enabled” to authorize audible playback.",
        guard,
        settingEnabled,
        sink: this.sink?.name ?? null,
      };
    }
    if (!this.sink) {
      return {
        authorized: false,
        reason: "No output sink is registered. This build does not include an audible player.",
        guard,
        settingEnabled,
        sink: null,
      };
    }
    return {
      authorized: true,
      reason: "Playback authorized by the release guard, the voice output setting, and the registered sink.",
      guard,
      settingEnabled,
      sink: this.sink.name,
    };
  }

  private emitCompleted(artifact: SpeechArtifact, status: SpeechCompletionStatus, detail: string): SpeechCompletion {
    const completion: SpeechCompletion = {
      artifactId: artifact.id,
      turnId: artifact.turnId,
      conversationId: artifact.conversationId,
      status,
      detail,
      completedAt: new Date(this.clock.now()).toISOString(),
      audible: status === "played",
    };
    this.options.events.emit("speech.completed", { ...completion });
    try {
      this.options.onCompleted?.(completion);
    } catch {
      // Completion callbacks must never break the queue.
    }
    return completion;
  }

  /** Queue a synthesized artifact. Resolves with a completion record; never throws for blocked items. */
  submit(artifact: SpeechArtifact): { authorization: PlaybackAuthorization; completion: Promise<SpeechCompletion> } {
    const authorization = this.authorize();
    if (!authorization.authorized) {
      this.options.events.emit("speech.blocked", {
        artifactId: artifact.id,
        turnId: artifact.turnId,
        conversationId: artifact.conversationId,
        reason: authorization.reason,
        guard: authorization.guard,
        settingEnabled: authorization.settingEnabled,
      });
      this.options.events.emit("voice.synthesis", {
        artifactId: artifact.id,
        provider: artifact.provider,
        voice: artifact.voice,
        model: artifact.model,
        mimeType: artifact.mimeType,
        bytes: artifact.bytes,
        durationMsEstimate: artifact.durationMsEstimate,
        playbackRequested: authorization.settingEnabled,
        playable: false,
      });
      const completion = Promise.resolve(this.emitCompleted(artifact, "blocked", authorization.reason));
      return { authorization, completion };
    }

    if (this.queue.length + (this.current ? 1 : 0) >= this.maxQueue) {
      const completion = Promise.resolve(this.emitCompleted(artifact, "failed", "Speech playback queue is full; the utterance was not queued."));
      return { authorization, completion };
    }

    this.options.events.emit("voice.synthesis", {
      artifactId: artifact.id,
      provider: artifact.provider,
      voice: artifact.voice,
      model: artifact.model,
      mimeType: artifact.mimeType,
      bytes: artifact.bytes,
      durationMsEstimate: artifact.durationMsEstimate,
      playbackRequested: true,
      playable: true,
    });

    let resolveCompletion!: (completion: SpeechCompletion) => void;
    const completion = new Promise<SpeechCompletion>((resolve) => {
      resolveCompletion = resolve;
    });
    const entry: QueueEntry = { artifact, controller: new AbortController(), resolve: resolveCompletion, settled: false, cancelled: false };
    this.queue.push(entry);
    void this.drain();
    return { authorization, completion };
  }

  private async drain(): Promise<void> {
    if (this.draining) return;
    this.draining = true;
    try {
      while (this.queue.length > 0) {
        const entry = this.queue.shift()!;
        if (entry.cancelled) continue;
        this.current = entry;
        // Re-check authorization at play time so a settings change or dev guard cannot be bypassed.
        const authorization = this.authorize();
        if (!authorization.authorized || !this.sink) {
          this.options.events.emit("speech.blocked", {
            artifactId: entry.artifact.id,
            turnId: entry.artifact.turnId,
            conversationId: entry.artifact.conversationId,
            reason: authorization.reason,
            guard: authorization.guard,
            settingEnabled: authorization.settingEnabled,
          });
          this.finish(entry, "blocked", authorization.reason);
          this.current = null;
          continue;
        }
        let result: OutputSinkResult;
        try {
          this.options.guard.assertPlaybackAllowed();
          const abortPromise = new Promise<OutputSinkResult>((resolve) => {
            if (entry.controller.signal.aborted) {
              resolve({ status: "skipped", detail: "Playback cancelled." });
              return;
            }
            entry.controller.signal.addEventListener("abort", () => resolve({ status: "skipped", detail: "Playback cancelled." }), { once: true });
          });
          result = await Promise.race([this.sink.play(entry.artifact, entry.controller.signal), abortPromise]);
        } catch (error) {
          result = { status: "failed", detail: (error as Error).message || "The output sink failed." };
        }
        this.current = null;
        if (entry.cancelled || entry.controller.signal.aborted) {
          this.finish(entry, "cancelled", "Speech playback was cancelled.");
        } else if (result.status === "played") {
          this.finish(entry, "played", result.detail ?? "Playback completed.");
        } else if (result.status === "failed") {
          this.finish(entry, "failed", result.detail ?? "Playback failed.");
        } else {
          this.finish(entry, "skipped", result.detail ?? "Playback was skipped.");
        }
      }
    } finally {
      this.draining = false;
      if (this.queue.length > 0 && !this.current) void this.drain();
    }
  }

  private finish(entry: QueueEntry, status: SpeechCompletionStatus, detail: string): void {
    if (entry.settled) return;
    entry.settled = true;
    const completion = this.emitCompleted(entry.artifact, status, detail);
    entry.resolve(completion);
  }

  /** Cancel one queued/current utterance, or all of them when no id is given. */
  cancel(artifactId?: string): number {
    let cancelled = 0;
    const matches = (entry: QueueEntry) => artifactId === undefined || entry.artifact.id === artifactId;
    const remaining: QueueEntry[] = [];
    for (const entry of this.queue) {
      if (matches(entry)) {
        entry.cancelled = true;
        this.finish(entry, "cancelled", "Speech playback was cancelled before it started.");
        cancelled++;
      } else {
        remaining.push(entry);
      }
    }
    this.queue.splice(0, this.queue.length, ...remaining);
    if (this.current && matches(this.current)) {
      this.current.cancelled = true;
      try {
        this.current.controller.abort();
      } catch {
        // Ignore abort handler failures.
      }
      cancelled++;
    }
    return cancelled;
  }

  /** Number of utterances waiting plus the one currently being played. */
  size(): number {
    return this.queue.length + (this.current ? 1 : 0);
  }

  isActive(): boolean {
    return this.current !== null;
  }
}

export interface SpeechOutputServiceOptions extends SpeechQueueOptions {}

/**
 * High-level orchestrator used by routes and ConversationService: synthesizes text to a
 * silent file, records artifact metadata, and submits it to the guarded playback queue.
 */
export class SpeechOutputService {
  readonly queue: SpeechPlaybackQueue;
  private readonly clock: Clock;

  constructor(private readonly options: SpeechOutputServiceOptions) {
    this.queue = new SpeechPlaybackQueue(options);
    this.clock = options.clock ?? new SystemClock();
  }

  /** Builds artifact metadata from an existing synthesis result and submits it to the guarded queue. */
  submitSynthesized(result: TtsResult, text: string, meta: { turnId?: string; conversationId?: string } = {}): SpeechSubmission {
    const artifact: SpeechArtifact = {
      id: randomUUID(),
      turnId: meta.turnId,
      conversationId: meta.conversationId,
      text: text.trim(),
      filePath: result.filePath,
      mimeType: result.mimeType,
      bytes: result.bytes,
      durationMsEstimate: result.durationMsEstimate,
      provider: result.provider,
      voice: result.voice,
      model: result.model,
      createdAt: new Date(this.clock.now()).toISOString(),
    };
    const { authorization, completion } = this.queue.submit(artifact);
    return { artifact, authorization, completion };
  }

  async synthesizeAndSubmit(
    text: string,
    overrides: TtsOverrides = {},
    meta: { turnId?: string; conversationId?: string } = {},
  ): Promise<SpeechSubmission> {
    const result = await this.options.tts.synthesize(text, overrides);
    return this.submitSynthesized(result, text, meta);
  }

  cancel(artifactId?: string): number {
    return this.queue.cancel(artifactId);
  }
}
