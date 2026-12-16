import { describe, expect, it } from "vitest";
import { CONVERSATION_STATES } from "@openedith/contracts";
import {
  ORB_DEFAULT_PALETTE,
  ORB_STATE_PARAMS,
  orbStateEnergy,
  orbTintForState,
  parseCssColor,
  qualityForEnvironment,
  stepOrbParams,
} from "./orbEngine";

describe("orb state parameters", () => {
  it("defines a complete, finite parameter row for every conversation state", () => {
    for (const state of CONVERSATION_STATES) {
      const params = ORB_STATE_PARAMS[state];
      expect(params, state).toBeDefined();
      for (const value of Object.values(params)) {
        expect(Number.isFinite(value), `${state} ${String(value)}`).toBe(true);
        expect(value).toBeGreaterThanOrEqual(0);
        expect(value).toBeLessThanOrEqual(1.5);
      }
      expect(orbStateEnergy(state)).toBeGreaterThanOrEqual(0);
      expect(orbStateEnergy(state)).toBeLessThanOrEqual(1);
    }
  });

  it("gives distinct visual states for listening, thinking, tools and errors", () => {
    const listening = ORB_STATE_PARAMS.listening;
    const thinking = ORB_STATE_PARAMS.thinking;
    const tools = ORB_STATE_PARAMS.executing_tools;
    const error = ORB_STATE_PARAMS.recovering_error;
    expect(listening.ripple).toBeGreaterThan(0.5);
    expect(thinking.morph).toBeGreaterThan(listening.morph);
    expect(thinking.core).toBeGreaterThan(listening.core);
    expect(tools.ring).toBeGreaterThan(0.8);
    expect(error.glitch).toBeGreaterThan(0.8);
    expect(error.scatter).toBeGreaterThan(0.8);
    expect(ORB_STATE_PARAMS.awaiting_confirmation.pulse).toBeLessThan(thinking.pulse);
  });

  it("eases live parameters toward the target without overshooting", () => {
    const live = { ...ORB_STATE_PARAMS.standby };
    const target = ORB_STATE_PARAMS.thinking;
    stepOrbParams(live, target, 0.016);
    expect(live.morph).toBeGreaterThan(ORB_STATE_PARAMS.standby.morph);
    expect(live.morph).toBeLessThan(target.morph);
    for (let i = 0; i < 600; i++) stepOrbParams(live, target, 0.016);
    expect(live.morph).toBeCloseTo(target.morph, 2);
    expect(live.core).toBeCloseTo(target.core, 2);
  });

  it("maps semantic states to palette accents", () => {
    expect(orbTintForState("thinking")).toEqual(ORB_DEFAULT_PALETTE.primary);
    expect(orbTintForState("awaiting_confirmation")).toEqual(ORB_DEFAULT_PALETTE.warn);
    expect(orbTintForState("recovering_error")).toEqual(ORB_DEFAULT_PALETTE.danger);
  });

  it("parses hex and rgb CSS colors with a safe fallback", () => {
    expect(parseCssColor("#38f0ad", ORB_DEFAULT_PALETTE.primary)).toEqual({ r: 56, g: 240, b: 173 });
    expect(parseCssColor("#3fa", ORB_DEFAULT_PALETTE.primary)).toEqual({ r: 51, g: 255, b: 170 });
    expect(parseCssColor("rgb(10, 20, 30)", ORB_DEFAULT_PALETTE.primary)).toEqual({ r: 10, g: 20, b: 30 });
    expect(parseCssColor("", ORB_DEFAULT_PALETTE.primary)).toEqual(ORB_DEFAULT_PALETTE.primary);
    expect(parseCssColor("not-a-color", ORB_DEFAULT_PALETTE.danger)).toEqual(ORB_DEFAULT_PALETTE.danger);
  });

  it("selects a valid quality tier", () => {
    expect(["high", "medium", "low"]).toContain(qualityForEnvironment());
  });
});
