/**
 * EDITH neural orb renderer.
 *
 * Original Canvas2D implementation for OpenEdith. The idea of easing a small
 * parameter row per conversation state is inspired by OpenUltron's neural orb
 * (Apache-2.0); no upstream code, colors, imagery or branding are used here.
 * No audio output is involved: microphone loudness only drives real-time visual
 * intensity while capture is active.
 */
import type { ConversationState } from "@openedith/contracts";

export interface Rgb {
  r: number;
  g: number;
  b: number;
}

export interface OrbPalette {
  primary: Rgb;
  bright: Rgb;
  danger: Rgb;
  warn: Rgb;
}

export interface OrbParams {
  /** 0 = organic cloud, 1 = structured latitude rings. */
  morph: number;
  /** Gyroscope ring lock intensity (tools). */
  ring: number;
  /** Rotation speed. */
  spin: number;
  /** Internal flow / swirl speed. */
  flow: number;
  /** Synapse firing rate and brightness. */
  fire: number;
  /** Breathing pulse rate. */
  pulse: number;
  /** Core heat. */
  core: number;
  /** Acoustic ripple strength (listening). */
  ripple: number;
  /** Error glitch and scatter. */
  glitch: number;
  /** Overall brightness. */
  bright: number;
  /** Overall energy. */
  energy: number;
  /** Radial scatter amount. */
  scatter: number;
  /** Apparent diameter multiplier. */
  scale: number;
}

const TAU = Math.PI * 2;

export const ORB_DEFAULT_PALETTE: OrbPalette = {
  primary: { r: 56, g: 240, b: 173 },
  bright: { r: 166, g: 255, b: 222 },
  danger: { r: 255, g: 107, b: 114 },
  warn: { r: 240, g: 180, b: 90 },
};

const PARAM_KEYS: Array<keyof OrbParams> = [
  "morph",
  "ring",
  "spin",
  "flow",
  "fire",
  "pulse",
  "core",
  "ripple",
  "glitch",
  "bright",
  "energy",
  "scatter",
  "scale",
];

function p(
  morph: number,
  ring: number,
  spin: number,
  flow: number,
  fire: number,
  pulse: number,
  core: number,
  ripple: number,
  glitch: number,
  bright: number,
  energy: number,
  scatter: number,
  scale: number,
): OrbParams {
  return { morph, ring, spin, flow, fire, pulse, core, ripple, glitch, bright, energy, scatter, scale };
}

/** Per-state target rows. All values are real state parameters, never random activity. */
export const ORB_STATE_PARAMS: Record<ConversationState, OrbParams> = {
  disabled: p(0.02, 0.0, 0.06, 0.04, 0.02, 0.22, 0.03, 0.0, 0.0, 0.34, 0.06, 0.06, 0.9),
  standby: p(0.1, 0.0, 0.16, 0.1, 0.07, 0.4, 0.13, 0.04, 0.0, 0.82, 0.16, 0.08, 0.94),
  wake_detected: p(0.18, 0.1, 0.55, 0.3, 0.42, 1.05, 0.46, 0.62, 0.0, 1.25, 0.6, 0.05, 1.04),
  listening: p(0.2, 0.05, 0.3, 0.22, 0.24, 0.85, 0.3, 0.95, 0.0, 1.02, 0.34, 0.1, 1.0),
  transcribing: p(0.36, 0.32, 0.62, 0.44, 0.34, 1.0, 0.36, 0.14, 0.04, 1.0, 0.42, 0.06, 0.98),
  thinking: p(0.72, 0.0, 0.52, 0.72, 0.72, 1.2, 0.78, 0.0, 0.0, 1.1, 0.62, 0.1, 0.97),
  executing_tools: p(0.4, 0.95, 1.15, 0.85, 0.6, 1.45, 0.55, 0.0, 0.0, 1.12, 0.7, 0.04, 1.0),
  awaiting_confirmation: p(0.3, 0.55, 0.2, 0.2, 0.2, 0.68, 0.32, 0.2, 0.0, 0.94, 0.3, 0.06, 0.97),
  speaking: p(0.45, 0.1, 0.42, 0.5, 0.54, 1.3, 0.55, 0.6, 0.0, 1.16, 0.58, 0.08, 1.02),
  followup_listening: p(0.16, 0.06, 0.24, 0.16, 0.15, 0.54, 0.19, 0.55, 0.0, 0.9, 0.25, 0.1, 0.98),
  recovering_error: p(0.14, 0.0, 0.1, 0.12, 0.05, 0.2, 0.08, 0.08, 1.0, 0.7, 0.12, 1.0, 0.9),
};

/** 0..1 scalar used to tint background particles and HUD accents from the real state. */
export function orbStateEnergy(state: ConversationState): number {
  return ORB_STATE_PARAMS[state]?.energy ?? 0.16;
}

export function orbTintForState(state: ConversationState, palette: OrbPalette = ORB_DEFAULT_PALETTE): Rgb {
  if (state === "recovering_error") return palette.danger;
  if (state === "awaiting_confirmation") return palette.warn;
  return palette.primary;
}

export function stepOrbParams(live: OrbParams, target: OrbParams, dt: number, tau = 0.26): OrbParams {
  const k = 1 - Math.exp(-Math.max(0, Math.min(dt, 0.25)) / tau);
  for (const key of PARAM_KEYS) live[key] += (target[key] - live[key]) * k;
  return live;
}

export function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(1, Math.max(0, value));
}

export function parseCssColor(input: string | null | undefined, fallback: Rgb): Rgb {
  if (!input) return fallback;
  const value = input.trim().toLowerCase();
  const hex = value.match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/);
  if (hex) {
    const raw = hex[1]!;
    if (raw.length === 3) {
      return {
        r: Number.parseInt(raw[0]! + raw[0]!, 16),
        g: Number.parseInt(raw[1]! + raw[1]!, 16),
        b: Number.parseInt(raw[2]! + raw[2]!, 16),
      };
    }
    return {
      r: Number.parseInt(raw.slice(0, 2), 16),
      g: Number.parseInt(raw.slice(2, 4), 16),
      b: Number.parseInt(raw.slice(4, 6), 16),
    };
  }
  const rgb = value.match(/^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)/);
  if (rgb) {
    return {
      r: Math.max(0, Math.min(255, Math.round(Number(rgb[1])))),
      g: Math.max(0, Math.min(255, Math.round(Number(rgb[2])))),
      b: Math.max(0, Math.min(255, Math.round(Number(rgb[3])))),
    };
  }
  return fallback;
}

export function resolveOrbPalette(): OrbPalette {
  if (typeof window === "undefined" || typeof document === "undefined") return ORB_DEFAULT_PALETTE;
  const style = getComputedStyle(document.documentElement);
  return {
    primary: parseCssColor(style.getPropertyValue("--accent"), ORB_DEFAULT_PALETTE.primary),
    bright: parseCssColor(style.getPropertyValue("--accent-strong"), ORB_DEFAULT_PALETTE.bright),
    danger: parseCssColor(style.getPropertyValue("--danger"), ORB_DEFAULT_PALETTE.danger),
    warn: parseCssColor(style.getPropertyValue("--warn"), ORB_DEFAULT_PALETTE.warn),
  };
}

export type OrbQuality = "high" | "medium" | "low";

interface QualitySpec {
  shell: number;
  inner: number;
  dust: number;
  links: number;
  innerLinks: number;
  sparks: number;
}

const QUALITY: Record<OrbQuality, QualitySpec> = {
  high: { shell: 680, inner: 180, dust: 230, links: 3, innerLinks: 2, sparks: 110 },
  medium: { shell: 400, inner: 110, dust: 140, links: 3, innerLinks: 2, sparks: 70 },
  low: { shell: 230, inner: 64, dust: 70, links: 2, innerLinks: 1, sparks: 36 },
};

export function qualityForEnvironment(): OrbQuality {
  if (typeof navigator !== "undefined" && typeof navigator.hardwareConcurrency === "number" && navigator.hardwareConcurrency <= 4) {
    return "medium";
  }
  return "high";
}

interface Mesh {
  count: number;
  base: Float32Array;
  alt: Float32Array;
  scatter: Float32Array;
  seed: Float32Array;
  edges: Int32Array;
  edgeCount: number;
  adjEdges: number[][];
  dust: Float32Array;
  dustSeed: Float32Array;
  dustCount: number;
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function randomUnit(rnd: () => number): [number, number, number] {
  const u = rnd() * 2 - 1;
  const angle = rnd() * TAU;
  const ring = Math.sqrt(Math.max(0, 1 - u * u));
  return [Math.cos(angle) * ring, u, Math.sin(angle) * ring];
}

function buildMesh(quality: OrbQuality): Mesh {
  const spec = QUALITY[quality];
  const shell = spec.shell;
  const inner = spec.inner;
  const count = shell + inner;
  const base = new Float32Array(count * 3);
  const alt = new Float32Array(count * 3);
  const scatter = new Float32Array(count * 3);
  const seed = new Float32Array(count);
  const rnd = mulberry32(0x0ed17);
  const golden = Math.PI * (3 - Math.sqrt(5));

  for (let i = 0; i < count; i++) {
    let x: number;
    let y: number;
    let z: number;
    if (i < shell) {
      y = 1 - (i / Math.max(1, shell - 1)) * 2;
      const ring = Math.sqrt(Math.max(0, 1 - y * y));
      x = Math.cos(golden * i) * ring;
      z = Math.sin(golden * i) * ring;
      // Lumpy organic surface, slightly taller than wide.
      const lobe = 0.82 + 0.12 * Math.sin(3.1 * x + 1.2 * y) * Math.cos(2.6 * z + 0.7) + (rnd() - 0.5) * 0.09;
      base[i * 3] = x * lobe;
      base[i * 3 + 1] = y * lobe * 0.98;
      base[i * 3 + 2] = z * lobe;
      // Structured alternative: quantized latitude rings.
      const bandIndex = Math.round(y * 4.5);
      const bandY = Math.max(-1, Math.min(1, bandIndex / 4.5)) * 0.92;
      const bandRing = Math.sqrt(Math.max(0, 1 - bandY * bandY));
      const angle = Math.atan2(z, x) + bandIndex * 0.22;
      alt[i * 3] = Math.cos(angle) * bandRing * 0.96;
      alt[i * 3 + 1] = bandY;
      alt[i * 3 + 2] = Math.sin(angle) * bandRing * 0.96;
    } else {
      const dir = randomUnit(rnd);
      const radius = 0.1 + Math.pow(rnd(), 0.7) * 0.56;
      base[i * 3] = dir[0] * radius;
      base[i * 3 + 1] = dir[1] * radius;
      base[i * 3 + 2] = dir[2] * radius;
      alt[i * 3] = dir[0] * radius * 0.5;
      alt[i * 3 + 1] = dir[1] * radius * 0.5;
      alt[i * 3 + 2] = dir[2] * radius * 0.5;
    }
    const scatterDir = randomUnit(rnd);
    scatter[i * 3] = scatterDir[0];
    scatter[i * 3 + 1] = scatterDir[1];
    scatter[i * 3 + 2] = scatterDir[2];
    seed[i] = rnd() * TAU;
  }

  const edgePairs: number[] = [];
  const seenEdges = new Set<number>();
  const adjacency: number[][] = Array.from({ length: count }, () => []);
  const addEdge = (a: number, b: number) => {
    if (a === b) return;
    const key = Math.min(a, b) * count + Math.max(a, b);
    if (seenEdges.has(key)) return;
    seenEdges.add(key);
    const index = edgePairs.length / 2;
    edgePairs.push(a, b);
    adjacency[a]!.push(index);
    adjacency[b]!.push(index);
  };

  for (let i = 0; i < count; i++) {
    const linkCount = i < shell ? spec.links : spec.innerLinks;
    const bestIndex: [number, number, number] = [-1, -1, -1];
    const bestDist: [number, number, number] = [Infinity, Infinity, Infinity];
    const xi = base[i * 3]!;
    const yi = base[i * 3 + 1]!;
    const zi = base[i * 3 + 2]!;
    for (let j = 0; j < count; j++) {
      if (j === i) continue;
      const dx = xi - base[j * 3]!;
      const dy = yi - base[j * 3 + 1]!;
      const dz = zi - base[j * 3 + 2]!;
      const dist = dx * dx + dy * dy + dz * dz;
      if (dist < bestDist[2]!) {
        if (dist < bestDist[1]!) {
          if (dist < bestDist[0]!) {
            bestDist[2] = bestDist[1];
            bestIndex[2] = bestIndex[1];
            bestDist[1] = bestDist[0];
            bestIndex[1] = bestIndex[0];
            bestDist[0] = dist;
            bestIndex[0] = j;
          } else {
            bestDist[2] = bestDist[1];
            bestIndex[2] = bestIndex[1];
            bestDist[1] = dist;
            bestIndex[1] = j;
          }
        } else {
          bestDist[2] = dist;
          bestIndex[2] = j;
        }
      }
    }
    for (let k = 0; k < linkCount; k++) {
      const j = bestIndex[k]!;
      if (j >= 0) addEdge(i, j);
    }
  }

  const dustCount = spec.dust;
  const dust = new Float32Array(dustCount * 3);
  const dustSeed = new Float32Array(dustCount);
  for (let i = 0; i < dustCount; i++) {
    const dir = randomUnit(rnd);
    const radius = 1.32 + rnd() * 1.5;
    dust[i * 3] = dir[0] * radius;
    dust[i * 3 + 1] = dir[1] * radius;
    dust[i * 3 + 2] = dir[2] * radius;
    dustSeed[i] = rnd() * TAU;
  }

  return {
    count,
    base,
    alt,
    scatter,
    seed,
    edges: Int32Array.from(edgePairs),
    edgeCount: edgePairs.length / 2,
    adjEdges: adjacency,
    dust,
    dustSeed,
    dustCount,
  };
}

interface DimensionedSprite {
  canvas: HTMLCanvasElement;
  rgbKey: string;
}

function makeGlowSprite(color: Rgb, hot: boolean): HTMLCanvasElement {
  const size = 32;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");
  if (!ctx) return canvas;
  const half = size / 2;
  const gradient = ctx.createRadialGradient(half, half, 0, half, half, half);
  const { r, g, b } = color;
  const core = hot ? "rgba(255,255,255,0.98)" : `rgba(${Math.min(255, r + 70)},${Math.min(255, g + 40)},${Math.min(255, b + 50)},0.95)`;
  gradient.addColorStop(0, core);
  gradient.addColorStop(0.22, `rgba(${r},${g},${b},${hot ? 0.85 : 0.62})`);
  gradient.addColorStop(0.55, `rgba(${r},${g},${b},0.18)`);
  gradient.addColorStop(1, `rgba(${r},${g},${b},0)`);
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, size, size);
  return canvas;
}

function colorKey(color: Rgb): string {
  return `${color.r},${color.g},${color.b}`;
}

interface Spark {
  edge: number;
  u: number;
  speed: number;
  generation: number;
}

function rgbString(color: Rgb, alpha: number): string {
  return `rgba(${color.r},${color.g},${color.b},${alpha})`;
}

export interface OrbStateInput {
  state: ConversationState;
  micLevel?: number;
  micActive?: boolean;
}

export class OrbRenderer {
  private readonly ctx: CanvasRenderingContext2D;
  private quality: OrbQuality;
  private mesh: Mesh;
  private width = 1;
  private height = 1;
  private dpr = 1;
  private raf: number | null = null;
  private lastTimestamp = 0;
  private time = 0;
  private running = false;
  private paused = false;
  private reducedMotion = false;

  private state: ConversationState = "standby";
  private micLevel = 0;
  private liveLevel = 0;
  private micActive = false;
  private palette: OrbPalette = ORB_DEFAULT_PALETTE;
  private sprite: HTMLCanvasElement | null = null;
  private brightSprite: HTMLCanvasElement | null = null;
  private spriteKey = "";

  private readonly live: OrbParams = { ...ORB_STATE_PARAMS.standby };
  private yaw = 0.6;
  private pitch = 0.12;
  private pointerX = 0;
  private pointerY = 0;
  private pointerTargetX = 0;
  private pointerTargetY = 0;

  // Per-frame projected buffers.
  private sx = new Float32Array(0);
  private sy = new Float32Array(0);
  private depth = new Float32Array(0);
  private flash = new Float32Array(0);
  private sparks: Spark[] = [];
  private spawnAccumulator = 0;

  // Performance adaptation.
  private frameSeconds = 0;
  private frameSamples = 0;
  private lastDowngradeAt = 0;
  private elapsed = 0;

  constructor(
    private readonly canvas: HTMLCanvasElement,
    options: { quality?: OrbQuality; palette?: OrbPalette } = {},
  ) {
    const ctx = canvas.getContext("2d", { alpha: true });
    if (!ctx) throw new Error("Canvas 2D is not available for the neural orb.");
    this.ctx = ctx;
    this.quality = options.quality ?? qualityForEnvironment();
    this.mesh = buildMesh(this.quality);
    this.allocateBuffers();
    if (options.palette) this.setPalette(options.palette);
    else this.refreshSprites();
  }

  private allocateBuffers(): void {
    const n = this.mesh.count;
    this.sx = new Float32Array(n);
    this.sy = new Float32Array(n);
    this.depth = new Float32Array(n);
    this.flash = new Float32Array(n);
    this.sparks = [];
  }

  private refreshSprites(): void {
    const tint = orbTintForState(this.state, this.palette);
    const key = colorKey(tint);
    if (key === this.spriteKey && this.sprite && this.brightSprite) return;
    this.spriteKey = key;
    this.sprite = makeGlowSprite(tint, false);
    this.brightSprite = makeGlowSprite(tint, true);
  }

  private rebuild(quality: OrbQuality): void {
    if (quality === this.quality) return;
    this.quality = quality;
    this.mesh = buildMesh(quality);
    this.allocateBuffers();
  }

  setPalette(palette: OrbPalette): void {
    this.palette = palette;
    this.refreshSprites();
    if (this.reducedMotion) this.renderFrame(0);
  }

  setState(input: OrbStateInput): void {
    this.state = input.state;
    this.micLevel = clamp01(input.micLevel ?? 0);
    this.micActive = Boolean(input.micActive);
    this.refreshSprites();
    if (this.reducedMotion) this.renderFrame(0);
  }

  getState(): ConversationState {
    return this.state;
  }

  setReducedMotion(reduced: boolean): void {
    if (this.reducedMotion === reduced) return;
    this.reducedMotion = reduced;
    if (reduced) {
      this.stop();
      this.renderFrame(0);
    } else if (!this.paused) {
      this.start();
    }
  }

  setPaused(paused: boolean): void {
    if (this.paused === paused) return;
    this.paused = paused;
    if (paused) this.stop();
    else if (!this.reducedMotion) this.start();
  }

  setPointer(normalizedX: number, normalizedY: number): void {
    this.pointerTargetX = Math.max(-1, Math.min(1, normalizedX));
    this.pointerTargetY = Math.max(-1, Math.min(1, normalizedY));
  }

  resize(cssWidth: number, cssHeight: number, dpr: number): void {
    const safeW = Math.max(1, Math.floor(cssWidth));
    const safeH = Math.max(1, Math.floor(cssHeight));
    const safeDpr = Math.min(Math.max(1, dpr), 2);
    if (safeW === this.width && safeH === this.height && safeDpr === this.dpr) return;
    this.width = safeW;
    this.height = safeH;
    this.dpr = safeDpr;
    this.canvas.width = Math.round(safeW * safeDpr);
    this.canvas.height = Math.round(safeH * safeDpr);
    this.ctx.setTransform(safeDpr, 0, 0, safeDpr, 0, 0);
    if (this.reducedMotion || !this.running) this.renderFrame(0);
  }

  start(): void {
    if (this.running || this.reducedMotion || this.paused) return;
    if (typeof requestAnimationFrame === "undefined") {
      this.renderFrame(0);
      return;
    }
    this.running = true;
    this.lastTimestamp = 0;
    this.raf = requestAnimationFrame(this.loop);
  }

  stop(): void {
    this.running = false;
    if (this.raf !== null && typeof cancelAnimationFrame !== "undefined") cancelAnimationFrame(this.raf);
    this.raf = null;
  }

  dispose(): void {
    this.stop();
    this.sparks = [];
  }

  private loop = (timestamp: number): void => {
    if (!this.running || this.paused || this.reducedMotion) {
      this.raf = null;
      this.running = false;
      return;
    }
    const dt = this.lastTimestamp ? Math.min(0.05, Math.max(0.001, (timestamp - this.lastTimestamp) / 1000)) : 1 / 60;
    this.lastTimestamp = timestamp;
    this.elapsed += dt;
    this.renderFrame(dt);
    this.trackPerformance(dt);
    this.raf = requestAnimationFrame(this.loop);
  };

  private trackPerformance(dt: number): void {
    this.frameSeconds += dt;
    this.frameSamples++;
    if (this.frameSamples < 90) return;
    const average = this.frameSeconds / this.frameSamples;
    this.frameSeconds = 0;
    this.frameSamples = 0;
    if (this.elapsed - this.lastDowngradeAt < 6) return;
    if (average > 0.03 && this.quality === "high") {
      this.lastDowngradeAt = this.elapsed;
      this.rebuild("medium");
    } else if (average > 0.042 && this.quality === "medium") {
      this.lastDowngradeAt = this.elapsed;
      this.rebuild("low");
    }
  }

  private renderFrame(dt: number): void {
    const ctx = this.ctx;
    const w = this.width;
    const h = this.height;
    if (w < 2 || h < 2) return;
    const target = ORB_STATE_PARAMS[this.state] ?? ORB_STATE_PARAMS.standby;
    if (dt > 0) {
      stepOrbParams(this.live, target, dt, this.reducedMotion ? 0.001 : 0.26);
      this.time += dt;
      this.pointerX += (this.pointerTargetX - this.pointerX) * Math.min(1, dt * 6);
      this.pointerY += (this.pointerTargetY - this.pointerY) * Math.min(1, dt * 6);
      const targetLevel = this.micActive ? clamp01(this.micLevel) : 0;
      this.liveLevel += (targetLevel - this.liveLevel) * (1 - Math.exp(-Math.max(0.001, dt) / 0.07));
    } else {
      for (const key of PARAM_KEYS) this.live[key] = target[key];
      if (!this.micActive) this.liveLevel = 0;
    }

    const params = this.live;
    const t = this.reducedMotion ? 1.4 : this.time;
    const tint = orbTintForState(this.state, this.palette);
    const brightColor = this.state === "recovering_error" ? tint : this.palette.bright;
    const cx = w / 2;
    const cy = h / 2;
    const level = this.micActive ? this.liveLevel : 0;
    const sizeFactor = 1 + (this.micActive && params.ripple > 0.2 ? level * 0.05 * params.ripple : 0);
    const radius = Math.max(20, Math.min(w, h) * 0.325 * params.scale * sizeFactor * (1 + 0.018 * Math.sin(t * (0.6 + params.pulse))));
    // Keep the sprite geometry proportional in tiny containers (pairing and startup screens).
    const unit = Math.max(0.34, Math.min(1.2, radius / 175));

    ctx.clearRect(0, 0, w, h);
    ctx.save();
    ctx.globalCompositeOperation = "lighter";

    // 1. Core glow halo.
    const haloRadius = radius * (1.72 + params.energy * 0.14);
    const halo = ctx.createRadialGradient(cx, cy, 0, cx, cy, haloRadius);
    const haloAlpha = Math.min(0.62, (0.06 + params.core * 0.23 + params.fire * 0.05) * params.bright + level * 0.05);
    halo.addColorStop(0, rgbString(tint, haloAlpha));
    halo.addColorStop(0.42, rgbString(tint, haloAlpha * 0.32));
    halo.addColorStop(1, rgbString(tint, 0));
    ctx.fillStyle = halo;
    ctx.fillRect(cx - haloRadius, cy - haloRadius, haloRadius * 2, haloRadius * 2);

    // 2. Compute rotations.
    const pointerX = this.reducedMotion ? 0 : this.pointerX;
    const pointerY = this.reducedMotion ? 0 : this.pointerY;
    if (dt > 0) this.yaw += dt * (0.1 + params.spin * 0.6);
    const yaw = this.yaw + pointerX * 0.32;
    const pitch = Math.sin(t * 0.13) * (0.1 + params.flow * 0.08) + pointerY * 0.24 + 0.1;
    const cosYaw = Math.cos(yaw);
    const sinYaw = Math.sin(yaw);
    const cosPitch = Math.cos(pitch);
    const sinPitch = Math.sin(pitch);
    const { count, base, alt, scatter, seed, edges, edgeCount, dust, dustSeed, dustCount, adjEdges } = this.mesh;
    const sx = this.sx;
    const sy = this.sy;
    const depth = this.depth;
    const morph = params.morph;
    const scatterAmount = params.scatter * 0.42;
    const glitch = params.glitch;
    const ripple = params.ripple;
    const flow = params.flow;
    const perspective = 3.4;

    for (let i = 0; i < count; i++) {
      const i3 = i * 3;
      let x = base[i3]! + (alt[i3]! - base[i3]!) * morph;
      let y = base[i3 + 1]! + (alt[i3 + 1]! - base[i3 + 1]!) * morph;
      let z = base[i3 + 2]! + (alt[i3 + 2]! - base[i3 + 2]!) * morph;
      const seedValue = seed[i]!;
      x += scatter[i3]! * scatterAmount;
      y += scatter[i3 + 1]! * scatterAmount;
      z += scatter[i3 + 2]! * scatterAmount;
      if (flow > 0.01) {
        const swirl = Math.sin(seedValue * 1.7 + t * (0.5 + flow * 1.3)) * 0.032 * flow;
        x += Math.cos(seedValue) * swirl;
        z += Math.sin(seedValue) * swirl;
      }
      if (ripple > 0.01) {
        const wave = Math.sin(t * 3.4 - y * 5.6 + seedValue) * ripple * (0.03 + level * 0.075 * ripple);
        const k = 1 + wave;
        x *= k;
        y *= k;
        z *= k;
      }
      if (glitch > 0.01) {
        x += Math.sin(t * 31 + seedValue * 17) * 0.1 * glitch;
        y += Math.sin(t * 47 + seedValue * 7) * 0.07 * glitch;
      }
      // Rotate around Y then X.
      const x1 = x * cosYaw - z * sinYaw;
      const z1 = x * sinYaw + z * cosYaw;
      const y2 = y * cosPitch - z1 * sinPitch;
      const z2 = y * sinPitch + z1 * cosPitch;
      const persp = perspective / (perspective + z2);
      sx[i] = cx + x1 * radius * persp;
      sy[i] = cy + y2 * radius * persp;
      depth[i] = persp;
    }

    // 3. Links, grouped into four opacity buckets.
    const bucketSegments: number[][] = [[], [], [], []];
    const linkScale = params.bright * (0.55 + params.energy * 0.45) * (0.8 + level * 0.25);
    for (let e = 0; e < edgeCount; e++) {
      const a = edges[e * 2]!;
      const b = edges[e * 2 + 1]!;
      const da = depth[a]!;
      const db = depth[b]!;
      if (da < 0.45 && db < 0.45) continue;
      const avg = (da + db) * 0.5;
      const bucket = avg < 0.72 ? 0 : avg < 0.9 ? 1 : avg < 1.12 ? 2 : 3;
      const list = bucketSegments[bucket]!;
      list.push(sx[a]!, sy[a]!, sx[b]!, sy[b]!);
    }
    const bucketAlpha = [0.045, 0.085, 0.15, 0.25];
    ctx.lineWidth = Math.max(0.5, 0.7 * unit);
    for (let bucket = 0; bucket < 4; bucket++) {
      const list = bucketSegments[bucket]!;
      if (list.length === 0) continue;
      const alpha = Math.min(0.55, bucketAlpha[bucket]! * linkScale);
      if (alpha < 0.01) continue;
      ctx.strokeStyle = rgbString(tint, alpha);
      ctx.beginPath();
      for (let k = 0; k < list.length; k += 4) {
        ctx.moveTo(list[k]!, list[k + 1]!);
        ctx.lineTo(list[k + 2]!, list[k + 3]!);
      }
      ctx.stroke();
    }

    // 4. Dust motes in the orb canvas.
    const dustAlphaBase = 0.08 + params.energy * 0.1;
    const dustYaw = yaw * 0.45 + 0.7;
    const dCos = Math.cos(dustYaw);
    const dSin = Math.sin(dustYaw);
    ctx.fillStyle = rgbString(brightColor, Math.min(0.4, dustAlphaBase * params.bright));
    for (let i = 0; i < dustCount; i++) {
      const i3 = i * 3;
      const x = dust[i3]!;
      const y = dust[i3 + 1]!;
      const z = dust[i3 + 2]!;
      const x1 = x * dCos - z * dSin;
      const z1 = x * dSin + z * dCos;
      const persp = perspective / (perspective + z1);
      const px = cx + x1 * radius * 1.42 * persp;
      const py = cy + y * radius * 1.42 * persp;
      const twinkle = 0.5 + 0.5 * Math.sin(t * 0.9 + dustSeed[i]! * 3);
      const size = 0.7 + persp * 0.9 + twinkle * 0.4;
      ctx.fillRect(px, py, size, size);
    }

    // 5. Ring lock (two counter-rotating gyroscope rings).
    if (params.ring > 0.03) {
      const ringAlpha = Math.min(0.8, params.ring * 0.55 * params.bright);
      for (let ringIndex = 0; ringIndex < 2; ringIndex++) {
        const tilt = ringIndex === 0 ? -0.92 + flow * 0.2 : 1.12 - flow * 0.18;
        const ringSpin = t * (ringIndex === 0 ? 0.62 : -0.5) * (0.5 + params.spin);
        const cosSpin = Math.cos(ringSpin);
        const sinSpin = Math.sin(ringSpin);
        const cosTilt = Math.cos(tilt);
        const sinTilt = Math.sin(tilt);
        const ringRadius = ringIndex === 0 ? 1.16 : 1.32;
        ctx.strokeStyle = rgbString(brightColor, ringAlpha * (ringIndex === 0 ? 0.9 : 0.62));
        ctx.lineWidth = (ringIndex === 0 ? 1.2 : 0.9) * unit;
        ctx.beginPath();
        let started = false;
        const samples = 64;
        for (let k = 0; k <= samples; k++) {
          if (ringIndex === 1 && k % 8 > 4) {
            started = false;
            continue;
          }
          const angle = (k / samples) * TAU;
          const localX = Math.cos(angle) * ringRadius;
          const localY = Math.sin(angle) * ringRadius;
          const rX = localX * cosSpin - localY * sinSpin;
          const rY = localX * sinSpin + localY * cosSpin;
          const y2 = rY * cosTilt;
          const z1 = rY * sinTilt;
          const x1 = rX * cosYaw - z1 * sinYaw;
          const z2 = rX * sinYaw + z1 * cosYaw;
          const y3 = y2 * cosPitch - z2 * sinPitch;
          const z3 = y2 * sinPitch + z2 * cosPitch;
          const persp = perspective / (perspective + z3);
          const px = cx + x1 * radius * persp;
          const py = cy + y3 * radius * persp;
          if (!started) {
            ctx.moveTo(px, py);
            started = true;
          } else {
            ctx.lineTo(px, py);
          }
        }
        ctx.stroke();
      }
    }

    // 6. Acoustic ripples (only while listening/follow-up/wake so mic level is meaningful).
    if (ripple > 0.02) {
      for (let k = 0; k < 3; k++) {
        const frac = (t * (0.26 + params.pulse * 0.14) + k / 3) % 1;
        const ringRadius = radius * (0.58 + frac * 0.92);
        const alpha = ripple * (1 - frac) * (0.24 + level * 0.32) * params.bright;
        if (alpha < 0.012) continue;
        ctx.strokeStyle = rgbString(tint, Math.min(0.6, alpha));
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.arc(cx, cy, ringRadius, 0, TAU);
        ctx.stroke();
      }
    }

    // 7. Outer HUD arc ticks.
    const hudAlpha = (0.11 + params.energy * 0.16) * params.bright;
    ctx.strokeStyle = rgbString(tint, Math.min(0.4, hudAlpha));
    ctx.lineWidth = 1;
    const hudRadius = radius * 1.42;
    const hudRotation = t * (0.12 + params.spin * 0.22);
    for (let arc = 0; arc < 3; arc++) {
      const start = hudRotation + (arc * TAU) / 3;
      ctx.beginPath();
      ctx.arc(cx, cy, hudRadius + arc * 4, start, start + 0.62);
      ctx.stroke();
    }
    ctx.strokeStyle = rgbString(tint, Math.min(0.24, hudAlpha * 0.6));
    ctx.beginPath();
    ctx.arc(cx, cy, hudRadius - 7, 0, TAU);
    ctx.setLineDash([1, 9]);
    ctx.stroke();
    ctx.setLineDash([]);

    // 8. Nodes (glow sprites).
    if (!this.sprite || !this.brightSprite) this.refreshSprites();
    const sprite = this.sprite!;
    const brightSprite = this.brightSprite!;
    const baseNodeAlpha = 0.52 + params.bright * 0.42;
    const nodeScale = 1 + params.fire * 0.32 + level * 0.28;
    for (let i = 0; i < count; i++) {
      const persp = depth[i]!;
      if (persp < 0.36) continue;
      const px = sx[i]!;
      const py = sy[i]!;
      const seedValue = seed[i]!;
      const flicker = 0.84 + 0.16 * Math.sin(t * (2.1 + params.fire * 2.2) + seedValue * 5);
      let alpha = Math.min(1, (0.22 + persp * 0.72) * baseNodeAlpha * flicker);
      const hot = params.fire > 0.01 && Math.sin(seedValue * 91 + t * (1.5 + params.fire * 5)) > 0.965;
      const flashValue = this.flash[i] ?? 0;
      const useBright = hot || flashValue > 0.2;
      if (flashValue > 0.005) {
        alpha = Math.max(alpha, Math.min(1, flashValue));
        this.flash[i] = flashValue * 0.9;
      }
      const size = ((1.35 + persp * 1.5) * nodeScale * (useBright ? 1.3 : 1) + (this.flash[i] ?? 0) * 2) * unit;
      ctx.globalAlpha = alpha;
      const drawSize = size * 4.4;
      ctx.drawImage(useBright ? brightSprite : sprite, px - drawSize / 2, py - drawSize / 2, drawSize, drawSize);
    }
    ctx.globalAlpha = 1;

    // 9. Synapse sparks travelling along links.
    if (dt > 0) {
      const maxSparks = QUALITY[this.quality].sparks;
      this.spawnAccumulator += dt * (3 + params.fire * 70 + params.energy * 12);
      while (this.spawnAccumulator >= 1) {
        this.spawnAccumulator -= 1;
        if (this.sparks.length >= maxSparks || edgeCount === 0) break;
        this.sparks.push({
          edge: Math.floor(Math.random() * edgeCount),
          u: 0,
          speed: 0.65 + Math.random() * 1.1,
          generation: 1,
        });
      }
      const remaining: Spark[] = [];
      for (const spark of this.sparks) {
        spark.u += spark.speed * dt * (0.55 + params.flow * 0.85);
        if (spark.u >= 1) {
          const a = edges[spark.edge * 2]!;
          const b = edges[spark.edge * 2 + 1]!;
          this.flash[b] = 1;
          if (spark.generation > 0 && Math.random() < 0.5 && adjEdges[b]!.length > 0) {
            const options = adjEdges[b]!;
            const nextEdge = options[Math.floor(Math.random() * options.length)]!;
            const other = edges[nextEdge * 2] === b ? edges[nextEdge * 2 + 1]! : edges[nextEdge * 2]!;
            remaining.push({ edge: nextEdge, u: 0, speed: spark.speed * 0.9, generation: 0 });
            void a;
            void other;
          }
          continue;
        }
        remaining.push(spark);
        const a = edges[spark.edge * 2]!;
        const b = edges[spark.edge * 2 + 1]!;
        const ax = sx[a]!;
        const ay = sy[a]!;
        const bx = sx[b]!;
        const by = sy[b]!;
        const tail = Math.max(0, spark.u - 0.22);
        const hx = ax + (bx - ax) * spark.u;
        const hy = ay + (by - ay) * spark.u;
        const tx = ax + (bx - ax) * tail;
        const ty = ay + (by - ay) * tail;
        const alpha = Math.min(0.95, (0.5 + params.bright * 0.45) * (0.6 + Math.min(depth[a]!, depth[b]!) * 0.4));
        ctx.strokeStyle = rgbString(brightColor, alpha);
        ctx.lineWidth = 1.35 * unit;
        ctx.beginPath();
        ctx.moveTo(tx, ty);
        ctx.lineTo(hx, hy);
        ctx.stroke();
        const head = (6.5 + params.fire * 2) * unit;
        ctx.globalAlpha = alpha;
        ctx.drawImage(brightSprite, hx - head / 2, hy - head / 2, head, head);
        ctx.globalAlpha = 1;
      }
      this.sparks = remaining;
    }

    // 10. Error glitch bands.
    if (glitch > 0.05) {
      const glitchAlpha = Math.min(0.65, glitch * 0.5);
      ctx.fillStyle = rgbString(tint, glitchAlpha);
      for (let k = 0; k < 3; k++) {
        const gy = cy + Math.sin(t * 13 + k * 2.1) * radius * 0.58;
        const gw = radius * (0.7 + 0.45 * Math.abs(Math.sin(t * 9 + k * 1.3)));
        const gx = cx - gw / 2 + Math.sin(t * 23 + k) * radius * 0.12;
        ctx.fillRect(gx, gy, gw, 1.4);
      }
    }

    ctx.restore();
  }
}

export interface ParticleFieldOptions {
  reducedMotion?: boolean;
}

/** Full-bleed ambient emerald dust field. Ambient drift is visual only; brightness follows real state energy. */
export class ParticleFieldRenderer {
  private readonly ctx: CanvasRenderingContext2D;
  private width = 1;
  private height = 1;
  private dpr = 1;
  private raf: number | null = null;
  private last = 0;
  private running = false;
  private paused = false;
  private reducedMotion = false;
  private time = 0;
  private energy = 0.16;
  private targetEnergy = 0.16;
  private level = 0;
  private micActive = false;
  private palette: OrbPalette = ORB_DEFAULT_PALETTE;
  private particles: Array<{ x: number; y: number; size: number; speed: number; phase: number; alpha: number }> = [];

  constructor(private readonly canvas: HTMLCanvasElement, options: ParticleFieldOptions = {}) {
    const ctx = canvas.getContext("2d", { alpha: true });
    if (!ctx) throw new Error("Canvas 2D is not available for the particle field.");
    this.ctx = ctx;
    this.reducedMotion = Boolean(options.reducedMotion);
  }

  setPalette(palette: OrbPalette): void {
    this.palette = palette;
    if (this.reducedMotion) this.draw(0);
  }

  setState(state: ConversationState, micLevel = 0, micActive = false): void {
    this.targetEnergy = orbStateEnergy(state);
    this.level = this.micActive ? Math.min(1, Math.max(0, micLevel)) : 0;
    this.micActive = micActive;
    if (this.reducedMotion) this.drawStatic();
  }

  setReducedMotion(reduced: boolean): void {
    if (this.reducedMotion === reduced) return;
    this.reducedMotion = reduced;
    if (reduced) {
      this.stop();
      this.drawStatic();
    } else if (!this.paused) this.start();
  }

  setPaused(paused: boolean): void {
    if (this.paused === paused) return;
    this.paused = paused;
    if (paused) this.stop();
    else if (!this.reducedMotion) this.start();
  }

  resize(cssWidth: number, cssHeight: number, dpr: number): void {
    const w = Math.max(1, Math.floor(cssWidth));
    const h = Math.max(1, Math.floor(cssHeight));
    const safeDpr = Math.min(Math.max(1, dpr), 1.5);
    if (w === this.width && h === this.height && safeDpr === this.dpr) return;
    this.width = w;
    this.height = h;
    this.dpr = safeDpr;
    this.canvas.width = Math.round(w * safeDpr);
    this.canvas.height = Math.round(h * safeDpr);
    this.ctx.setTransform(safeDpr, 0, 0, safeDpr, 0, 0);
    this.seedParticles();
    if (this.reducedMotion || !this.running) this.drawStatic();
  }

  private seedParticles(): void {
    const desired = Math.max(36, Math.min(120, Math.round((this.width * this.height) / 19000)));
    const next: Array<{ x: number; y: number; size: number; speed: number; phase: number; alpha: number }> = [];
    for (let i = 0; i < desired; i++) {
      const existing = this.particles[i];
      if (existing) {
        next.push(existing);
        continue;
      }
      next.push({
        x: Math.random(),
        y: Math.random(),
        size: 0.7 + Math.random() * 1.5,
        speed: 0.3 + Math.random() * 1.1,
        phase: Math.random() * TAU,
        alpha: 0.16 + Math.random() * 0.34,
      });
    }
    this.particles = next;
  }

  start(): void {
    if (this.running || this.reducedMotion || this.paused || typeof requestAnimationFrame === "undefined") {
      if (this.reducedMotion || typeof requestAnimationFrame === "undefined") this.drawStatic();
      return;
    }
    this.running = true;
    this.last = 0;
    this.raf = requestAnimationFrame(this.loop);
  }

  stop(): void {
    this.running = false;
    if (this.raf !== null && typeof cancelAnimationFrame !== "undefined") cancelAnimationFrame(this.raf);
    this.raf = null;
  }

  dispose(): void {
    this.stop();
  }

  private loop = (timestamp: number): void => {
    if (!this.running || this.paused || this.reducedMotion) {
      this.raf = null;
      this.running = false;
      return;
    }
    const dt = this.last ? Math.min(0.05, Math.max(0.001, (timestamp - this.last) / 1000)) : 1 / 60;
    this.last = timestamp;
    this.draw(dt);
    this.raf = requestAnimationFrame(this.loop);
  };

  private drawStatic(): void {
    this.draw(0);
  }

  private draw(dt: number): void {
    const ctx = this.ctx;
    const { width: w, height: h } = this;
    if (w < 2 || h < 2) return;
    if (dt > 0) {
      this.time += dt;
      this.energy += (this.targetEnergy - this.energy) * Math.min(1, dt * 1.4);
    } else {
      this.energy = this.reducedMotion ? this.targetEnergy : this.energy;
    }
    ctx.clearRect(0, 0, w, h);
    ctx.globalCompositeOperation = "lighter";
    const tint = this.palette.primary;
    const bright = this.palette.bright;
    const t = this.reducedMotion ? 0.6 : this.time;
    const energy = this.energy;
    const boost = this.micActive ? this.level * 0.25 : 0;
    for (const particle of this.particles) {
      if (dt > 0) {
        particle.x += dt * 0.006 * particle.speed;
        particle.y -= dt * 0.0035 * particle.speed;
        if (particle.x > 1.02) particle.x = -0.02;
        if (particle.y < -0.02) particle.y = 1.02;
      }
      const x = particle.x * w;
      const y = particle.y * h;
      const twinkle = 0.55 + 0.45 * Math.sin(t * (0.5 + particle.speed * 0.4) + particle.phase);
      const alpha = Math.min(0.5, particle.alpha * (0.35 + energy * 0.75 + boost) * twinkle);
      ctx.fillStyle = rgbString(particle.phase % 2 > 1 ? bright : tint, alpha);
      const size = particle.size * (1 + energy * 0.3);
      ctx.fillRect(x, y, size, size);
    }
    // Sparse flecks make the field read as volumetric depth, not confetti.
    const fleckAlpha = Math.min(0.22, 0.05 + energy * 0.12);
    ctx.fillStyle = rgbString(tint, fleckAlpha);
    for (let i = 0; i < 14; i++) {
      const fx = ((i * 197.3 + t * (1.4 + (i % 3)) * 0.4) % (w + 40)) - 20;
      const fy = ((i * 131.7 + Math.sin(i * 3.1) * 60 + t * 0.6 * ((i % 4) + 1)) % (h + 40)) - 20;
      ctx.fillRect(fx, fy, 1.2, 1.2);
    }
    ctx.globalCompositeOperation = "source-over";
  }
}
