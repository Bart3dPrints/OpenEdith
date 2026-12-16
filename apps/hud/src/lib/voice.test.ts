import { describe, expect, it } from "vitest";
import { DEFAULT_SETTINGS, type Settings } from "@openedith/contracts";
import { NoiseTracker, clamp, computeRms, computeZeroCrossingRate } from "./voice";

function settings(overrides: Partial<Settings>): Settings {
  return { ...DEFAULT_SETTINGS, ...overrides };
}

describe("audio level helpers", () => {
  it("computes root-mean-square amplitude", () => {
    expect(computeRms(new Float32Array([]))).toBe(0);
    expect(computeRms(new Float32Array([0.5, -0.5, 0.5, -0.5]))).toBeCloseTo(0.5, 6);
    expect(computeRms(new Float32Array([0.25, 0.25, 0.25, 0.25]))).toBeCloseTo(0.25, 6);
  });

  it("computes zero-crossing rate", () => {
    expect(computeZeroCrossingRate(new Float32Array([0.2, 0.3, 0.4, 0.5]))).toBe(0);
    expect(computeZeroCrossingRate(new Float32Array([0.2, -0.2, 0.2, -0.2]))).toBe(1);
    expect(computeZeroCrossingRate(new Float32Array([0.2]))).toBe(0);
  });

  it("clamps values into range", () => {
    expect(clamp(2, 0, 1)).toBe(1);
    expect(clamp(-1, 0, 1)).toBe(0);
    expect(clamp(0.4, 0, 1)).toBe(0.4);
  });
});

describe("NoiseTracker", () => {
  it("reports a quiet room for a very low noise floor and produces a safe threshold", () => {
    const tracker = new NoiseTracker(() => settings({ noiseHandling: "auto" }));
    let result = tracker.update(0.0008, 0.02, false);
    for (let i = 0; i < 30; i++) result = tracker.update(0.0008, 0.02, false);
    expect(result.condition).toBe("quiet");
    expect(result.noiseFloor).toBeGreaterThanOrEqual(0.001);
    expect(result.threshold).toBeGreaterThan(0.009);
    expect(result.threshold).toBeLessThan(0.2);
    expect(result.meter).toBeGreaterThanOrEqual(0);
    expect(result.meter).toBeLessThanOrEqual(1);
  });

  it("adapts the noise floor upward in steady ambient noise", () => {
    const tracker = new NoiseTracker(() => settings({ noiseHandling: "auto" }));
    // Start in a quiet room long enough to finish calibration, then introduce steady ambient noise.
    for (let i = 0; i < 24; i++) tracker.update(0.0015, 0.03, false);
    const quietFloor = tracker.noiseFloor;
    const first = tracker.update(0.03, 0.05, false);
    for (let i = 0; i < 80; i++) tracker.update(0.03, 0.05, false);
    const later = tracker.update(0.03, 0.05, false);
    expect(quietFloor).toBeLessThan(0.006);
    expect(later.noiseFloor).toBeGreaterThan(quietFloor);
    expect(later.noiseFloor).toBeGreaterThan(first.noiseFloor);
    expect(later.threshold).toBeGreaterThan(later.noiseFloor);
  });

  it("uses manual sensitivity directly and raises the threshold as sensitivity increases", () => {
    const low = new NoiseTracker(() => settings({ noiseHandling: "manual", noiseSensitivity: 0.1 }));
    const high = new NoiseTracker(() => settings({ noiseHandling: "manual", noiseSensitivity: 0.9 }));
    const lowResult = low.update(0.02, 0.04, false);
    const highResult = high.update(0.02, 0.04, false);
    expect(highResult.threshold).toBeGreaterThan(lowResult.threshold);
    expect(lowResult.threshold).toBeCloseTo(0.012 + 0.1 * 0.108, 4);
    expect(highResult.threshold).toBeCloseTo(0.012 + 0.9 * 0.108, 4);
  });

  it("applies microphone gain to the analysis level without modifying system settings", () => {
    const base = new NoiseTracker(() => settings({ noiseHandling: "off", micGain: 1 }));
    const boosted = new NoiseTracker(() => settings({ noiseHandling: "off", micGain: 2 }));
    const baseResult = base.update(0.02, 0.05, false);
    const boostedResult = boosted.update(0.02, 0.05, false);
    expect(baseResult.meter).toBeLessThan(boostedResult.meter);
    expect(baseResult.threshold).toBe(boostedResult.threshold);
  });

  it("classifies keyboard-like high zero-crossing bursts separately from quiet", () => {
    const tracker = new NoiseTracker(() => settings({ noiseHandling: "auto" }));
    for (let i = 0; i < 20; i++) tracker.update(i % 2 === 0 ? 0.002 : 0.035, 0.32, false);
    const result = tracker.update(0.034, 0.34, false);
    expect(result.condition).toBe("keyboard");
  });
});
