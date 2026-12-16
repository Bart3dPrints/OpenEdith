import { describe, expect, test } from "bun:test";
import { EventBus } from "../src/core/events";
import { WakeDetector, matchWakePhrase, thresholdForSensitivity } from "../src/voice/wake";

describe("wake phrase matching", () => {
  test("sensitivity maps to a bounded threshold", () => {
    expect(thresholdForSensitivity(0.5)).toBeCloseTo(0.82, 5);
    expect(thresholdForSensitivity(0.9)).toBeCloseTo(0.724, 5);
    expect(thresholdForSensitivity(0.1)).toBeCloseTo(0.916, 5);
    expect(thresholdForSensitivity(0)).toBeCloseTo(0.92, 5);
    expect(thresholdForSensitivity(1)).toBeCloseTo(0.7, 5);
    expect(thresholdForSensitivity(-5)).toBeCloseTo(0.92, 5);
    expect(thresholdForSensitivity(5)).toBeCloseTo(0.7, 5);
  });

  test("exact wake phrase splits off the request remainder", () => {
    const match = matchWakePhrase("Hey Edith, open the calendar", ["Hey Edith", "Edith"]);
    expect(match.detected).toBe(true);
    expect(match.matchedPhrase).toBe("Hey Edith");
    expect(match.remainder).toBe("open the calendar");
    expect(match.confidence).toBe(1);
  });

  test("short wake phrase works at the start of an utterance", () => {
    const match = matchWakePhrase("Edith what time is it", ["Hey Edith", "Edith"]);
    expect(match.detected).toBe(true);
    expect(match.matchedPhrase).toBe("Edith");
    expect(match.remainder).toBe("what time is it");
  });

  test("longest matching phrase wins", () => {
    const match = matchWakePhrase("Hey Edith, what's up", ["Edith", "Hey Edith"]);
    expect(match.detected).toBe(true);
    expect(match.matchedPhrase).toBe("Hey Edith");
    expect(match.remainder).toBe("what's up");
  });

  test("a minor transcription typo is accepted and punctuation is stripped", () => {
    const match = matchWakePhrase("Hey Edithh, open the calendar", ["Hey Edith", "Edith"]);
    expect(match.detected).toBe(true);
    expect(match.matchedPhrase).toBe("Hey Edith");
    expect(match.remainder).toBe("open the calendar");
    expect(match.confidence).toBeGreaterThan(0.8);
  });

  test("unrelated speech does not wake the assistant", () => {
    const match = matchWakePhrase("please open the calendar", ["Hey Edith", "Edith"]);
    expect(match.detected).toBe(false);
    expect(match.remainder).toBe("");
  });

  test("empty transcript never matches", () => {
    const match = matchWakePhrase("   ", ["Hey Edith", "Edith"]);
    expect(match.detected).toBe(false);
    expect(match.confidence).toBe(0);
  });

  test("sensitivity changes acceptance for borderline variants", () => {
    expect(matchWakePhrase("Edit", ["Edith"], 0.1).detected).toBe(false);
    expect(matchWakePhrase("Edit", ["Edith"], 0.5).detected).toBe(false);
    expect(matchWakePhrase("Edit", ["Edith"], 0.65).detected).toBe(true);
    expect(matchWakePhrase("Edit", ["Edith"], 0.9).detected).toBe(true);
  });

  test("wake phrase inside a sentence is not accepted beyond the small start window", () => {
    const match = matchWakePhrase("one two three four five six Edith open the calendar", ["Edith"]);
    expect(match.detected).toBe(false);
  });

  test("wake phrase without a remainder returns an empty remainder", () => {
    const match = matchWakePhrase("Hey Edith!", ["Hey Edith"]);
    expect(match.detected).toBe(true);
    expect(match.remainder).toBe("");
  });
});

describe("WakeDetector", () => {
  test("records bounded history and emits wake events", () => {
    const events = new EventBus();
    const seen: string[] = [];
    events.on("wake.detected", (event) => seen.push(event.type));
    const detector = new WakeDetector(events, 3);
    const match = { detected: true, matchedPhrase: "Hey Edith", confidence: 1, remainder: "" };
    for (let i = 0; i < 5; i++) {
      detector.record({ transcript: `Hey Edith ${i}`, match, accepted: true, reason: "matched_wake_phrase" });
    }
    expect(detector.recent().length).toBe(3);
    expect(detector.recent()[0]!.transcript).toBe("Hey Edith 2");
    expect(detector.recent()[2]!.transcript).toBe("Hey Edith 4");
    expect(seen.length).toBe(5);
  });

  test("detect delegates to the matcher", () => {
    const detector = new WakeDetector(new EventBus());
    const match = detector.detect("Edith, hello", ["Edith"], 0.65);
    expect(match.detected).toBe(true);
    expect(match.remainder).toBe("hello");
  });
});
