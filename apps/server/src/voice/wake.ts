import { randomUUID } from "node:crypto";
import type { WakeEvent } from "@openedith/contracts";
import type { EventBus } from "../core/events";
import { normalizeTranscript } from "./text";

export interface WakeMatch {
  detected: boolean;
  matchedPhrase?: string;
  confidence: number;
  remainder: string;
}

function levenshtein(a: string, b: string): number {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  let previous = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const current = [i];
    for (let j = 1; j <= b.length; j++) {
      const substitution = previous[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1);
      const insertion = current[j - 1]! + 1;
      const deletion = previous[j]! + 1;
      current.push(Math.min(substitution, insertion, deletion));
    }
    previous = current;
  }
  return previous[b.length]!;
}

function similarity(a: string, b: string): number {
  if (!a && !b) return 1;
  const max = Math.max(a.length, b.length);
  if (max === 0) return 1;
  return Math.max(0, 1 - levenshtein(a, b) / max);
}

/**
 * Sensitivity 0.5 maps to a 0.70 acceptance threshold. Higher sensitivity accepts
 * looser transcript variants; lower sensitivity requires a closer match.
 */
export function thresholdForSensitivity(sensitivity: number): number {
  const clamped = Math.max(0, Math.min(1, sensitivity));
  return Math.max(0.5, Math.min(0.92, 0.82 - (clamped - 0.5) * 0.24));
}

export function matchWakePhrase(transcript: string, phrases: string[], sensitivity = 0.65): WakeMatch {
  const originalTokens = normalizeTranscript(transcript).split(" ").filter(Boolean);
  // Preserve display tokens for the remainder, while comparing normalized tokens.
  const displayTokens = transcript
    .trim()
    .replace(/[“”„«»]/g, '"')
    .replace(/[ \t]+/g, " ")
    .split(" ")
    .filter(Boolean);
  if (originalTokens.length === 0) return { detected: false, confidence: 0, remainder: "" };

  const threshold = thresholdForSensitivity(sensitivity);
  const sortedPhrases = [...phrases]
    .map((phrase) => ({ phrase, normalized: normalizeTranscript(phrase) }))
    .filter((item) => item.normalized.length > 0)
    .sort((a, b) => b.normalized.split(" ").length - a.normalized.split(" ").length || b.normalized.length - a.normalized.length);

  let best: WakeMatch = { detected: false, confidence: 0, remainder: "" };
  let bestAnyConfidence = 0;

  for (const { phrase, normalized } of sortedPhrases) {
    const phraseTokens = normalized.split(" ").filter(Boolean);
    if (phraseTokens.length === 0) continue;
    const maxStart = Math.min(4, originalTokens.length - phraseTokens.length);
    for (let start = 0; start <= maxStart; start++) {
      const windowTokens = originalTokens.slice(start, start + phraseTokens.length);
      if (windowTokens.length < phraseTokens.length) continue;
      let tokenScore = 0;
      for (let i = 0; i < phraseTokens.length; i++) tokenScore += similarity(windowTokens[i]!, phraseTokens[i]!);
      tokenScore /= phraseTokens.length;
      const wholeScore = similarity(windowTokens.join(" "), phraseTokens.join(" "));
      const confidence = Math.max(0, Math.min(1, tokenScore * 0.55 + wholeScore * 0.45));
      bestAnyConfidence = Math.max(bestAnyConfidence, confidence);
      if (confidence >= threshold && confidence > best.confidence) {
        const remainderTokens = displayTokens.slice(start + phraseTokens.length);
        const remainder = remainderTokens.join(" ").replace(/^[\s,.:;!?–—-]+/, "").trim();
        best = { detected: true, matchedPhrase: phrase, confidence: Number(confidence.toFixed(3)), remainder };
      }
    }
  }

  if (best.detected) return best;
  return { detected: false, confidence: Number(bestAnyConfidence.toFixed(3)), remainder: "" };
}

export class WakeDetector {
  private history: WakeEvent[] = [];

  constructor(
    private readonly events: EventBus,
    private readonly maxHistory = 50,
  ) {}

  detect(transcript: string, phrases: string[], sensitivity: number): WakeMatch {
    return matchWakePhrase(transcript, phrases, sensitivity);
  }

  record(input: { transcript: string; match: WakeMatch; accepted: boolean; reason: string }): WakeEvent {
    const event: WakeEvent = {
      id: randomUUID(),
      at: new Date().toISOString(),
      transcript: input.transcript.slice(0, 500),
      matchedPhrase: input.match.matchedPhrase,
      confidence: input.match.confidence,
      accepted: input.accepted,
      reason: input.reason,
    };
    this.history.push(event);
    if (this.history.length > this.maxHistory) this.history.shift();
    this.events.emit("wake.detected", { ...event });
    return event;
  }

  recent(): WakeEvent[] {
    return [...this.history];
  }
}
