import { describe, expect, test } from "bun:test";
import { analyzeNoise, computeRms, speechThreshold, updateNoiseFloor } from "../src/voice/noise";

describe("noise signal processing", () => {
  test("computeRms handles empty, steady, and alternating signals", () => {
    expect(computeRms([])).toBe(0);
    expect(computeRms([1, 1, 1, 1])).toBeCloseTo(1, 6);
    expect(computeRms([0.5, -0.5, 0.5, -0.5])).toBeCloseTo(0.5, 6);
    expect(computeRms([0, 0, 0])).toBe(0);
  });

  test("updateNoiseFloor adapts only while no speech is active", () => {
    expect(updateNoiseFloor(0.004, 0.02, true)).toBe(0.004);
    expect(updateNoiseFloor(0.004, 0.02, false, 0.05)).toBeCloseTo(0.004 * 0.95 + 0.02 * 0.05, 8);
    // Invalid samples leave the floor unchanged.
    expect(updateNoiseFloor(0.004, Number.NaN, false)).toBe(0.004);
    expect(updateNoiseFloor(0.004, -1, false)).toBe(0.004);
    // Adaptation is clamped to 0.5.
    expect(updateNoiseFloor(0.004, 0.02, false, 5)).toBeCloseTo(0.012, 8);
  });

  test("speechThreshold responds to mode, sensitivity, and gain", () => {
    const auto = speechThreshold(0.004, { mode: "auto" });
    expect(auto).toBeCloseTo(0.0103, 6);
    const off = speechThreshold(0.004, { mode: "off" });
    expect(off).toBeCloseTo(0.009, 6);
    const manualMid = speechThreshold(0.004, { mode: "manual", sensitivity: 0.5 });
    const manualHigh = speechThreshold(0.004, { mode: "manual", sensitivity: 1 });
    const manualLow = speechThreshold(0.004, { mode: "manual", sensitivity: 0 });
    expect(manualMid).toBeCloseTo(0.0086, 6);
    expect(manualHigh).toBeCloseTo(0.005, 6);
    expect(manualLow).toBeCloseTo(0.0122, 6);
    expect(manualHigh).toBeLessThan(manualMid);
    expect(manualMid).toBeLessThan(manualLow);
    expect(speechThreshold(0.004, { mode: "auto", gain: 2 })).toBeGreaterThan(auto);
    // The threshold never drops below a usable floor in a silent room.
    expect(speechThreshold(0, { mode: "manual", sensitivity: 1, gain: 0.5 })).toBeGreaterThanOrEqual(0.005);
  });

  test("analyzeNoise classifies quiet, keyboard, fan, ordinary, and noisy conditions", () => {
    const quiet = analyzeNoise({ rms: 0.001, zcr: 0.02, noiseFloor: 0.004 });
    expect(quiet.condition).toBe("quiet");
    expect(quiet.detail.length).toBeGreaterThan(0);

    const keyboard = analyzeNoise({ rms: 0.02, zcr: 0.3, noiseFloor: 0.004 });
    expect(keyboard.condition).toBe("keyboard");

    const fan = analyzeNoise({ rms: 0.02, zcr: 0.03, noiseFloor: 0.004 });
    expect(fan.condition).toBe("fan");

    const ordinary = analyzeNoise({ rms: 0.02, zcr: 0.12, noiseFloor: 0.004 });
    expect(ordinary.condition).toBe("ordinary");

    const loudFan = analyzeNoise({ rms: 0.06, zcr: 0.05, noiseFloor: 0.004 });
    expect(loudFan.condition).toBe("fan");

    const loudRoom = analyzeNoise({ rms: 0.06, zcr: 0.3, noiseFloor: 0.004 });
    expect(loudRoom.condition).toBe("ordinary");

    const noisy = analyzeNoise({ rms: 0.2, zcr: 0.1, noiseFloor: 0.004 });
    expect(noisy.condition).toBe("noisy");
  });

  test("analyzeNoise tolerates missing or invalid values", () => {
    const empty = analyzeNoise({ rms: Number.NaN, zcr: Number.NaN, noiseFloor: Number.NaN });
    expect(empty.rms).toBe(0);
    expect(empty.noiseFloor).toBe(0.004);
    expect(empty.condition).toBe("quiet");
    expect(Number.isFinite(empty.speechThreshold)).toBe(true);
    const negative = analyzeNoise({ rms: -3, zcr: 0, noiseFloor: 0 });
    expect(negative.rms).toBe(0);
    expect(negative.noiseFloor).toBeGreaterThan(0);
  });
});
