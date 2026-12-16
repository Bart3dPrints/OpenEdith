import { useEffect, useRef, type PointerEvent } from "react";
import type { ConversationState } from "@openedith/contracts";
import { ParticleFieldRenderer, OrbRenderer, resolveOrbPalette } from "../lib/orbEngine";
import { stateMeta } from "../lib/format";

interface NeuralOrbProps {
  state: ConversationState;
  micLevel?: number;
  micActive?: boolean;
  reducedMotion?: boolean;
  theme?: string;
  size?: "stage" | "md" | "sm";
  className?: string;
}

/**
 * Live particle orb for the EDITH HUD. Rendering is done on a Canvas2D layer
 * (GPU-composited by the webview) with adaptive particle counts, DPR caps,
 * hidden-tab pause and a static frame under reduced motion.
 */
export function NeuralOrb({
  state,
  micLevel = 0,
  micActive = false,
  reducedMotion = false,
  theme,
  size = "stage",
  className,
}: NeuralOrbProps) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const rendererRef = useRef<OrbRenderer | null>(null);
  const reducedRef = useRef(reducedMotion);
  reducedRef.current = reducedMotion;

  useEffect(() => {
    const canvas = canvasRef.current;
    const wrap = wrapRef.current;
    if (!canvas || !wrap) return;
    let renderer: OrbRenderer;
    try {
      renderer = new OrbRenderer(canvas, { palette: resolveOrbPalette() });
    } catch {
      return;
    }
    rendererRef.current = renderer;
    const resize = () => {
      const rect = wrap.getBoundingClientRect();
      renderer.resize(rect.width || 1, rect.height || 1, window.devicePixelRatio || 1);
    };
    resize();
    const resizeObserver = typeof ResizeObserver !== "undefined" ? new ResizeObserver(resize) : null;
    resizeObserver?.observe(wrap);
    window.addEventListener("resize", resize);

    renderer.setPaused(document.hidden);
    renderer.setReducedMotion(reducedRef.current);
    if (!reducedRef.current && !document.hidden) renderer.start();

    const onVisibility = () => {
      renderer.setPaused(document.hidden);
    };
    document.addEventListener("visibilitychange", onVisibility);

    const themeObserver =
      typeof MutationObserver !== "undefined"
        ? new MutationObserver(() => renderer.setPalette(resolveOrbPalette()))
        : null;
    themeObserver?.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });

    return () => {
      resizeObserver?.disconnect();
      window.removeEventListener("resize", resize);
      document.removeEventListener("visibilitychange", onVisibility);
      themeObserver?.disconnect();
      renderer.dispose();
      rendererRef.current = null;
    };
  }, []);

  useEffect(() => {
    rendererRef.current?.setState({ state, micLevel, micActive });
  }, [state, micLevel, micActive]);

  useEffect(() => {
    rendererRef.current?.setReducedMotion(reducedMotion);
  }, [reducedMotion]);

  useEffect(() => {
    rendererRef.current?.setPalette(resolveOrbPalette());
  }, [theme]);

  function handlePointerMove(event: PointerEvent<HTMLDivElement>) {
    const rect = wrapRef.current?.getBoundingClientRect();
    if (!rect || rect.width === 0 || rect.height === 0) return;
    rendererRef.current?.setPointer(((event.clientX - rect.left) / rect.width) * 2 - 1, ((event.clientY - rect.top) / rect.height) * 2 - 1);
  }

  const meta = stateMeta(state);
  return (
    <div
      ref={wrapRef}
      className={`neural-orb neural-orb--${size}${className ? ` ${className}` : ""}`}
      data-state={state}
      role="img"
      aria-label={`EDITH state: ${meta.label}. ${meta.description}`}
      onPointerMove={handlePointerMove}
      onPointerLeave={() => rendererRef.current?.setPointer(0, 0)}
    >
      <canvas ref={canvasRef} aria-hidden="true" />
    </div>
  );
}

interface ParticleFieldProps {
  state: ConversationState;
  micLevel?: number;
  micActive?: boolean;
  reducedMotion?: boolean;
  theme?: string;
}

/** Full-bleed ambient particle field that sits behind the assistant stage. */
export function ParticleField({ state, micLevel = 0, micActive = false, reducedMotion = false, theme }: ParticleFieldProps) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const rendererRef = useRef<ParticleFieldRenderer | null>(null);
  const reducedRef = useRef(reducedMotion);
  reducedRef.current = reducedMotion;

  useEffect(() => {
    const canvas = canvasRef.current;
    const wrap = wrapRef.current;
    if (!canvas || !wrap) return;
    let renderer: ParticleFieldRenderer;
    try {
      renderer = new ParticleFieldRenderer(canvas, { reducedMotion: reducedRef.current });
    } catch {
      return;
    }
    rendererRef.current = renderer;
    renderer.setPalette(resolveOrbPalette());
    const resize = () => {
      const rect = wrap.getBoundingClientRect();
      renderer.resize(rect.width || 1, rect.height || 1, window.devicePixelRatio || 1);
    };
    resize();
    const resizeObserver = typeof ResizeObserver !== "undefined" ? new ResizeObserver(resize) : null;
    resizeObserver?.observe(wrap);
    window.addEventListener("resize", resize);

    renderer.setPaused(document.hidden);
    if (reducedRef.current || document.hidden) renderer.setReducedMotion(true);
    else renderer.start();

    const onVisibility = () => renderer.setPaused(document.hidden);
    document.addEventListener("visibilitychange", onVisibility);
    const themeObserver =
      typeof MutationObserver !== "undefined"
        ? new MutationObserver(() => renderer.setPalette(resolveOrbPalette()))
        : null;
    themeObserver?.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });

    return () => {
      resizeObserver?.disconnect();
      window.removeEventListener("resize", resize);
      document.removeEventListener("visibilitychange", onVisibility);
      themeObserver?.disconnect();
      renderer.dispose();
      rendererRef.current = null;
    };
  }, []);

  useEffect(() => {
    rendererRef.current?.setState(state, micLevel, micActive);
  }, [state, micLevel, micActive]);

  useEffect(() => {
    rendererRef.current?.setReducedMotion(reducedMotion);
  }, [reducedMotion]);

  useEffect(() => {
    rendererRef.current?.setPalette(resolveOrbPalette());
  }, [theme]);

  return (
    <div ref={wrapRef} className="particle-field" aria-hidden="true">
      <canvas ref={canvasRef} />
    </div>
  );
}
