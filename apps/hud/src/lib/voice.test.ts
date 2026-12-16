import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { DEFAULT_SETTINGS, type Settings } from "@openedith/contracts";
import {
  NoiseTracker,
  PcmRingBuffer,
  VadGate,
  blobToBase64,
  clamp,
  classifyVoiceError,
  computeRms,
  computeZeroCrossingRate,
  concatSamples,
  encodePcm16Wav,
} from "./voice";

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

describe("PcmRingBuffer", () => {
  it("keeps samples in chronological order and wraps correctly", () => {
    const ring = new PcmRingBuffer(5);
    ring.push(new Float32Array([1, 2, 3]));
    expect(Array.from(ring.snapshot())).toEqual([1, 2, 3]);
    expect(ring.length).toBe(3);
    ring.push(new Float32Array([4, 5, 6]));
    expect(ring.length).toBe(5);
    expect(Array.from(ring.snapshot())).toEqual([2, 3, 4, 5, 6]);
    expect(Array.from(ring.snapshotLast(2))).toEqual([5, 6]);
    ring.push(new Float32Array([9]));
    expect(Array.from(ring.snapshot())).toEqual([3, 4, 5, 6, 9]);
    ring.clear();
    expect(ring.length).toBe(0);
    expect(ring.snapshot().length).toBe(0);
  });

  it("handles pushes larger than the capacity and returns the newest samples", () => {
    const ring = new PcmRingBuffer(4);
    ring.push(new Float32Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]));
    expect(Array.from(ring.snapshot())).toEqual([7, 8, 9, 10]);
    expect(Array.from(ring.snapshotLast(3))).toEqual([8, 9, 10]);
    expect(ring.snapshotLast(0).length).toBe(0);
  });

  it("preserves the pre-roll across many small audio frames", () => {
    const ring = new PcmRingBuffer(750);
    // 46 ms frames at 16 kHz (736 samples) for 1 second: only the last 750 samples survive.
    const frame = new Float32Array(736);
    for (let f = 0; f < 22; f++) {
      frame.fill(f);
      ring.push(frame);
    }
    const snapshot = ring.snapshot();
    expect(snapshot.length).toBe(750);
    // The newest 736 samples are frame 21 and the remaining 14 samples come from frame 20.
    expect(snapshot[0]).toBe(20);
    expect(snapshot[13]).toBe(20);
    expect(snapshot[14]).toBe(21);
    expect(snapshot[snapshot.length - 1]).toBe(21);
  });
});

describe("encodePcm16Wav", () => {
  it("writes a valid 16-bit mono PCM WAV header and data", () => {
    const samples = new Float32Array([0, 0.5, -0.5, 1.5, -1.5]);
    const wav = encodePcm16Wav(samples, 16_000, 1);
    const text = (start: number, end: number) => String.fromCharCode(...wav.subarray(start, end));
    expect(text(0, 4)).toBe("RIFF");
    expect(text(8, 12)).toBe("WAVE");
    expect(text(12, 16)).toBe("fmt ");
    expect(text(36, 40)).toBe("data");
    const view = new DataView(wav.buffer);
    expect(view.getUint32(4, true)).toBe(36 + samples.length * 2);
    expect(view.getUint16(20, true)).toBe(1);
    expect(view.getUint16(22, true)).toBe(1);
    expect(view.getUint32(24, true)).toBe(16_000);
    expect(view.getUint32(28, true)).toBe(16_000 * 2);
    expect(view.getUint16(32, true)).toBe(2);
    expect(view.getUint16(34, true)).toBe(16);
    expect(view.getUint32(40, true)).toBe(samples.length * 2);
    expect(wav.length).toBe(44 + samples.length * 2);
    expect(view.getInt16(44, true)).toBe(0);
    expect(view.getInt16(46, true)).toBe(Math.round(0.5 * 32767));
    expect(view.getInt16(48, true)).toBe(Math.round(-0.5 * 32768));
    expect(view.getInt16(50, true)).toBe(32767);
    expect(view.getInt16(52, true)).toBe(-32768);
  });

  it("encodes an empty sample set as a valid empty WAV", () => {
    const wav = encodePcm16Wav(new Float32Array([]), 48_000);
    expect(wav.length).toBe(44);
    const view = new DataView(wav.buffer);
    expect(view.getUint32(4, true)).toBe(36);
    expect(view.getUint32(40, true)).toBe(0);
    expect(view.getUint32(24, true)).toBe(48_000);
  });

  it("concatenates chunks in order", () => {
    const joined = concatSamples([new Float32Array([1, 2]), new Float32Array([]), new Float32Array([3, 4, 5])]);
    expect(Array.from(joined)).toEqual([1, 2, 3, 4, 5]);
  });
});

describe("VadGate", () => {
  const base = { startThreshold: 0.02, continueThreshold: 0.01, endOfSpeechMs: 1200 };

  it("starts after three above-threshold frames and ignores brief bursts", () => {
    const gate = new VadGate();
    expect(gate.update({ ...base, gatedRms: 0.05, now: 0 })).toBeNull();
    expect(gate.update({ ...base, gatedRms: 0.05, now: 42 })).toBeNull();
    // A drop below threshold resets the consecutive counter.
    expect(gate.update({ ...base, gatedRms: 0.001, now: 84 })).toBeNull();
    expect(gate.isSpeaking).toBe(false);
    expect(gate.update({ ...base, gatedRms: 0.05, now: 126 })).toBeNull();
    // The single low frame decayed the counter by one, so two more high frames reach three.
    expect(gate.update({ ...base, gatedRms: 0.05, now: 168 })).toBe("start");
    expect(gate.isSpeaking).toBe(true);
    expect(gate.speechStartedAtMs).toBe(168);
  });

  it("uses hysteresis while speaking and ends after the configured silence", () => {
    const gate = new VadGate();
    for (let i = 0; i < 3; i++) gate.update({ ...base, gatedRms: 0.05, now: i * 42 });
    expect(gate.isSpeaking).toBe(true);
    // Between start and continue thresholds: keeps the utterance open without resetting silence timer.
    expect(gate.update({ ...base, gatedRms: 0.015, now: 500 })).toBeNull();
    expect(gate.update({ ...base, gatedRms: 0.005, now: 600 })).toBeNull();
    expect(gate.update({ ...base, gatedRms: 0.015, now: 900 })).toBeNull();
    // Dropping below continue threshold starts a new silence window at 1000.
    expect(gate.update({ ...base, gatedRms: 0.005, now: 1000 })).toBeNull();
    expect(gate.update({ ...base, gatedRms: 0.005, now: 2199 })).toBeNull();
    expect(gate.update({ ...base, gatedRms: 0.005, now: 2200 })).toBe("end");
    expect(gate.isSpeaking).toBe(false);
  });

  it("resets the silence timer when speech resumes before the pause elapses", () => {
    const gate = new VadGate();
    for (let i = 0; i < 3; i++) gate.update({ ...base, gatedRms: 0.05, now: i * 42 });
    gate.update({ ...base, gatedRms: 0.005, now: 500 });
    gate.update({ ...base, gatedRms: 0.05, now: 1000 });
    expect(gate.update({ ...base, gatedRms: 0.005, now: 1600 })).toBeNull();
    expect(gate.update({ ...base, gatedRms: 0.005, now: 2500 })).toBeNull();
    expect(gate.update({ ...base, gatedRms: 0.005, now: 2800 })).toBe("end");
  });

  it("ends long utterances at the maximum utterance guard", () => {
    const gate = new VadGate();
    for (let i = 0; i < 3; i++) gate.update({ ...base, gatedRms: 0.05, now: i * 42 });
    const start = gate.speechStartedAtMs;
    expect(gate.update({ ...base, gatedRms: 0.05, now: start + 29_000, maxUtteranceMs: 30_000 })).toBeNull();
    expect(gate.update({ ...base, gatedRms: 0.05, now: start + 30_000, maxUtteranceMs: 30_000 })).toBe("end");
  });

  it("clears state on reset", () => {
    const gate = new VadGate();
    for (let i = 0; i < 3; i++) gate.update({ ...base, gatedRms: 0.05, now: i * 42 });
    gate.reset();
    expect(gate.isSpeaking).toBe(false);
    expect(gate.speechStartedAtMs).toBe(0);
    expect(gate.update({ ...base, gatedRms: 0.05, now: 1000 })).toBeNull();
  });
});

describe("classifyVoiceError", () => {
  it("separates microphone permission, microphone hardware, STT, cloud AI, task and network failures", () => {
    const cases: Array<[string, string]> = [
      ["microphone_permission_denied", "mic_permission"],
      ["microphone_disconnected", "mic_unavailable"],
      ["microphone_not_found", "mic_unavailable"],
      ["microphone_in_use", "mic_unavailable"],
      ["stt_unconfigured", "transcription"],
      ["stt_auth_error", "transcription"],
      ["stt_rate_limited", "transcription"],
      ["stt_timeout", "transcription"],
      ["stt_network_error", "transcription"],
      ["provider_not_configured", "cloud_ai"],
      ["all_providers_failed", "cloud_ai"],
      ["no_free_models", "cloud_ai"],
      ["tool_failed", "task"],
      ["task_failed", "task"],
      ["network_error", "network"],
      ["unauthorized", "session"],
      ["speaking_active", "conversation"],
      ["speaker_verification_unavailable", "speaker"],
      ["something_unknown", "unknown"],
    ];
    for (const [code, expected] of cases) {
      expect(classifyVoiceError(code).category, code).toBe(expected);
    }
    expect(classifyVoiceError("stt_unconfigured").title).toContain("not configured");
    expect(classifyVoiceError("stt_unconfigured").hint).toContain("Connections");
    expect(classifyVoiceError("microphone_permission_denied").title).toContain("permission");
    expect(classifyVoiceError("provider_not_configured").title).toBe("Cloud AI unavailable");
    expect(classifyVoiceError("stt_auth_error").title).not.toBe(classifyVoiceError("stt_unconfigured").title);
    expect(classifyVoiceError("task_failed").title).toBe("Task execution failed");
  });

  it("keeps the server-provided detail message while adding a classified title and hint", () => {
    const info = classifyVoiceError("stt_timeout", "groq speech recognition timed out.");
    expect(info.message).toBe("groq speech recognition timed out.");
    expect(info.title).toBe("Speech recognition timed out");
    expect(info.hint).toBeTruthy();
    // A known code without a server message falls back to the hint text instead of an empty string.
    const bare = classifyVoiceError("stt_unconfigured");
    expect(bare.message.length).toBeGreaterThan(10);
  });
});

describe("voice capture security invariants", () => {
  const voiceSource = readFileSync(new URL("./voice.ts", import.meta.url), "utf8");
  const hookSource = readFileSync(new URL("../hooks/useVoice.ts", import.meta.url), "utf8");
  const panelSource = readFileSync(new URL("../components/VoicePanel.tsx", import.meta.url), "utf8");

  it("contains no audible playback or speech synthesis APIs", () => {
    const forbidden = [
      /new\s+Audio\s*\(/,
      /\.play\s*\(/,
      /<audio\b/i,
      /createOscillator\s*\(/,
      /createMediaStreamDestination\s*\(/,
      /speechSynthesis\b/,
      /SpeechSynthesisUtterance/,
    ];
    for (const source of [voiceSource, hookSource, panelSource]) {
      for (const pattern of forbidden) expect(pattern.test(source)).toBe(false);
    }
  });

  it("routes the graph through a zero-gain sink and keeps the pre-roll constant", () => {
    expect(voiceSource).toContain("PRE_ROLL_SECONDS = 0.75");
    expect(voiceSource).toContain("zeroGain.gain.value = 0");
    expect(voiceSource).toContain("encodePcm16Wav");
    expect(hookSource).toContain("audio/wav");
  });

  it("does not auto-disable the microphone after a successful voice turn", () => {
    // The success path resumes capture state based on the state returned with the utterance.
    expect(hookSource).toContain("shouldPauseCapture(result.conversationState");
    expect(hookSource).not.toContain("setEnabledBoth(false);\n            setState(\"idle\")");
  });
});

describe("blobToBase64", () => {
  it("encodes binary audio blobs without corruption", async () => {
    const encoded = await blobToBase64(new Blob([new Uint8Array([0, 1, 2, 253, 254, 255])], { type: "audio/wav" }));
    expect(encoded).toBe("AAEC/f7/");
  });
});
