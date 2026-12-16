export interface NoiseSample {
  rms: number;
  zcr?: number;
  noiseFloor?: number;
  sensitivity?: number;
  mode?: "auto" | "manual" | "off";
}

export interface NoiseAnalysis {
  condition: "quiet" | "ordinary" | "keyboard" | "fan" | "noisy" | "unknown";
  rms: number;
  noiseFloor: number;
  speechThreshold: number;
  detail: string;
}

export function computeRms(samples: ArrayLike<number>): number {
  if (!samples || samples.length === 0) return 0;
  let sum = 0;
  for (let i = 0; i < samples.length; i++) {
    const value = samples[i] ?? 0;
    sum += value * value;
  }
  return Math.sqrt(sum / samples.length);
}

export function updateNoiseFloor(currentFloor: number, rms: number, speechActive: boolean, adaptation = 0.05): number {
  if (!Number.isFinite(rms) || rms < 0) return currentFloor;
  if (speechActive) return currentFloor;
  const alpha = Math.max(0.001, Math.min(0.5, adaptation));
  return currentFloor * (1 - alpha) + rms * alpha;
}

export function speechThreshold(noiseFloor: number, options: { mode?: "auto" | "manual" | "off"; sensitivity?: number; gain?: number } = {}): number {
  const mode = options.mode ?? "auto";
  const gain = Math.max(0.5, Math.min(2, options.gain ?? 1));
  const base = Math.max(0.004, noiseFloor * gain);
  if (mode === "off") return Math.max(0.009, base * 2.2);
  const sensitivity = Math.max(0, Math.min(1, options.sensitivity ?? 0.5));
  // Manual sensitivity: high sensitivity lowers the threshold, low raises it.
  const manualMultiplier = 2.8 - sensitivity * 1.8;
  if (mode === "manual") return Math.max(0.005, base * manualMultiplier + 0.001);
  return Math.max(0.006, base * 2.2 + 0.0015);
}

/**
 * Coarse, explainable classification from energy and zero-crossing rate. It is a
 * signal-processing heuristic for UI guidance, not an AI classifier.
 */
export function analyzeNoise(sample: NoiseSample): NoiseAnalysis {
  const rms = Number.isFinite(sample.rms) ? Math.max(0, sample.rms) : 0;
  const noiseFloor = Number.isFinite(sample.noiseFloor) ? Math.max(0.0001, sample.noiseFloor!) : 0.004;
  const zcr = Number.isFinite(sample.zcr) ? Math.max(0, sample.zcr!) : 0;
  const threshold = speechThreshold(noiseFloor, { mode: sample.mode, sensitivity: sample.sensitivity });
  let condition: NoiseAnalysis["condition"] = "unknown";
  let detail = "Insufficient signal information.";

  if (rms < Math.max(0.0045, noiseFloor * 1.4)) {
    condition = "quiet";
    detail = "Quiet room or low background level.";
  } else if (rms < 0.035) {
    if (zcr > 0.22) {
      condition = "keyboard";
      detail = "Short, high-frequency transients consistent with keyboard typing.";
    } else if (zcr < 0.08) {
      condition = "fan";
      detail = "Steady low-frequency background consistent with a fan or computer hum.";
    } else {
      condition = "ordinary";
      detail = "Ordinary room background.";
    }
  } else if (rms < 0.12) {
    condition = zcr > 0.16 ? "ordinary" : "fan";
    detail = condition === "fan" ? "Noticeable steady background noise." : "Ordinary conversation-level background.";
  } else {
    condition = "noisy";
    detail = "High background energy; move closer to the microphone or reduce noise.";
  }
  return { condition, rms, noiseFloor, speechThreshold: threshold, detail };
}
