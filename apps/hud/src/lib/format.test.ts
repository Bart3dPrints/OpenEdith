import { describe, expect, it } from "vitest";
import { CONVERSATION_STATES } from "@openedith/contracts";
import {
  STATE_META,
  displayModelName,
  followUpRemainingMs,
  formatCountdown,
  humanizeToken,
  isBusyState,
  isListeningState,
  stateMeta,
  toolStatusLabel,
} from "./format";

describe("conversation state formatting", () => {
  it("defines a distinct label and description for every conversation state", () => {
    const labels = new Set<string>();
    for (const state of CONVERSATION_STATES) {
      const meta = STATE_META[state];
      expect(meta).toBeDefined();
      expect(meta.label.length).toBeGreaterThan(2);
      expect(meta.description.length).toBeGreaterThan(10);
      labels.add(meta.label);
    }
    expect(labels.size).toBe(CONVERSATION_STATES.length);
  });

  it("falls back safely and classifies listening and busy states", () => {
    expect(stateMeta("standby").label).toBe("Standby");
    expect(isListeningState("listening")).toBe(true);
    expect(isListeningState("followup_listening")).toBe(true);
    expect(isListeningState("thinking")).toBe(false);
    expect(isBusyState("thinking")).toBe(true);
    expect(isBusyState("executing_tools")).toBe(true);
    expect(isBusyState("followup_listening")).toBe(false);
  });
});

describe("follow-up timer helpers", () => {
  const now = Date.parse("2026-12-16T12:00:00.000Z");

  it("computes remaining time from an ISO deadline", () => {
    expect(followUpRemainingMs(new Date(now + 29_000).toISOString(), now)).toBe(29_000);
    expect(followUpRemainingMs(new Date(now - 1_000).toISOString(), now)).toBe(0);
    expect(followUpRemainingMs(null, now)).toBe(0);
    expect(followUpRemainingMs("not-a-date", now)).toBe(0);
  });

  it("formats countdowns with ceiling semantics so 29.2 seconds reads 00:30", () => {
    expect(formatCountdown(29_000)).toBe("00:29");
    expect(formatCountdown(29_200)).toBe("00:30");
    expect(formatCountdown(300_000)).toBe("05:00");
    expect(formatCountdown(-4)).toBe("00:00");
  });
});

describe("label helpers", () => {
  it("hides internal upstream combo ids behind EDITH Free aliases", () => {
    expect(displayModelName("omniroute:ultron-free")).toBe("EDITH Free · Gateway");
    expect(displayModelName("omniroute:edith-free")).toBe("EDITH Free");
    expect(displayModelName("nvidia:meta/llama-3.1-8b-instruct")).toBe("nvidia:meta/llama-3.1-8b-instruct");
    expect(displayModelName(null)).toBe("None");
    const alias = displayModelName("omniroute:ultron-free");
    expect(alias.toLowerCase()).not.toContain("ultron");
  });

  it("humanizes routing and status tokens", () => {
    expect(humanizeToken("followup_listening")).toBe("Followup Listening");
    expect(humanizeToken("enrolled_only")).toBe("Enrolled speakers only");
    expect(humanizeToken("auto")).toBe("Auto");
    expect(toolStatusLabel("blocked")).toBe("Blocked");
  });
});
