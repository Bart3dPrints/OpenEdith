import { useId } from "react";
import type { ConversationState } from "@openedith/contracts";
import { stateMeta } from "../lib/format";

interface StateOrbProps {
  state: ConversationState;
  size?: "sm" | "md" | "lg";
  reducedMotion?: boolean;
}

const TICKS = Array.from({ length: 48 }, (_, index) => {
  const angle = (index / 48) * Math.PI * 2;
  const inner = index % 4 === 0 ? 78 : 83;
  const outer = 90;
  return {
    x1: 100 + Math.cos(angle) * inner,
    y1: 100 + Math.sin(angle) * inner,
    x2: 100 + Math.cos(angle) * outer,
    y2: 100 + Math.sin(angle) * outer,
    major: index % 4 === 0,
  };
});

const WAVE_BARS = [
  { x: 76, height: 18, delay: 0 },
  { x: 88, height: 34, delay: 0.12 },
  { x: 100, height: 48, delay: 0.24 },
  { x: 112, height: 30, delay: 0.36 },
  { x: 124, height: 16, delay: 0.48 },
];

export function StateOrb({ state, size = "lg", reducedMotion = false }: StateOrbProps) {
  const uid = useId().replace(/:/g, "");
  const meta = stateMeta(state);
  const haloId = `orb-halo-${uid}`;
  const coreId = `orb-core-${uid}`;
  return (
    <div
      className={`orb orb--${size} orb--${state}`}
      data-state={state}
      data-reduced-motion={reducedMotion ? "true" : "false"}
      role="img"
      aria-label={`EDITH state: ${meta.label}. ${meta.description}`}
    >
      <div className="orb-glow" aria-hidden="true" />
      <svg className="orb-svg" viewBox="0 0 200 200" aria-hidden="true">
        <defs>
          <radialGradient id={haloId} cx="50%" cy="50%" r="50%">
            <stop offset="0%" stopColor="var(--accent)" stopOpacity="0.34" />
            <stop offset="55%" stopColor="var(--accent)" stopOpacity="0.08" />
            <stop offset="100%" stopColor="var(--accent)" stopOpacity="0" />
          </radialGradient>
          <linearGradient id={coreId} x1="0%" y1="0%" x2="100%" y2="100%">
            <stop offset="0%" stopColor="var(--accent-strong)" />
            <stop offset="52%" stopColor="var(--accent)" />
            <stop offset="100%" stopColor="var(--accent-deep, #0a6b4f)" />
          </linearGradient>
        </defs>

        <circle cx="100" cy="100" r="96" fill={`url(#${haloId})`} className="orb-halo" />

        <g className="orb-ticks">
          {TICKS.map((tick, index) => (
            <line
              key={index}
              x1={tick.x1}
              y1={tick.y1}
              x2={tick.x2}
              y2={tick.y2}
              className={tick.major ? "orb-tick orb-tick--major" : "orb-tick"}
            />
          ))}
        </g>

        <g className="orb-ring orb-ring--outer">
          <circle cx="100" cy="100" r="74" fill="none" className="orb-ring-stroke" strokeDasharray="96 22 150 34" />
          <circle cx="174" cy="100" r="3.2" className="orb-satellite" />
        </g>

        <g className="orb-ring orb-ring--mid">
          <circle cx="100" cy="100" r="61" fill="none" className="orb-ring-stroke orb-ring-stroke--mid" strokeDasharray="22 12 72 18" />
          <circle cx="39" cy="100" r="2.4" className="orb-satellite orb-satellite--alt" />
        </g>

        <g className="orb-ring orb-ring--inner">
          <circle cx="100" cy="100" r="49" fill="none" className="orb-ring-stroke orb-ring-stroke--inner" strokeDasharray="4 9" />
        </g>

        <g className="orb-axes">
          <line x1="100" y1="16" x2="100" y2="36" />
          <line x1="100" y1="164" x2="100" y2="184" />
          <line x1="16" y1="100" x2="36" y2="100" />
          <line x1="164" y1="100" x2="184" y2="100" />
        </g>

        <g className="orb-core-group">
          <polygon points="100,42 142,100 100,158 58,100" className="orb-core-outer" />
          <polygon points="100,55 131,100 100,145 69,100" className="orb-core-mid" />
          <polygon points="100,69 119,100 100,131 81,100" fill={`url(#${coreId})`} className="orb-core" />
          <line x1="100" y1="69" x2="100" y2="131" className="orb-core-seam" />
          <line x1="81" y1="100" x2="119" y2="100" className="orb-core-seam" />
          {state === "speaking" && (
            <g className="orb-wave">
              {WAVE_BARS.map((bar, index) => (
                <rect
                  key={index}
                  x={bar.x - 2.6}
                  y={100 - bar.height / 2}
                  width="5.2"
                  height={bar.height}
                  rx="2.4"
                  className="orb-wave-bar"
                  style={{ animationDelay: `${bar.delay}s` }}
                />
              ))}
            </g>
          )}
        </g>
      </svg>
      <span className="orb-crosshair orb-crosshair--tl" aria-hidden="true" />
      <span className="orb-crosshair orb-crosshair--br" aria-hidden="true" />
    </div>
  );
}
