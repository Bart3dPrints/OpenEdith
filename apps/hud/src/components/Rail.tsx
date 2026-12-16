import {
  Activity as ActivityIcon,
  Brain,
  Gauge,
  Maximize2,
  MessageSquare,
  Minimize2,
  Plug,
  Settings,
  ShieldAlert,
  ShieldCheck,
} from "lucide-react";
import type { ConversationState } from "@openedith/contracts";
import { stateMeta } from "../lib/format";
import type { ViewId } from "../lib/ui";

interface RailProps {
  view: ViewId;
  onNavigate: (view: ViewId) => void;
  state: ConversationState;
  compact: boolean;
  onToggleCompact: () => void;
  guardBlocked: boolean;
  pendingApprovals: number;
}

const NAV_ITEMS: Array<{ id: ViewId; label: string; icon: typeof MessageSquare }> = [
  { id: "assistant", label: "Assistant", icon: MessageSquare },
  { id: "activity", label: "Activity", icon: ActivityIcon },
  { id: "memory", label: "Memory", icon: Brain },
  { id: "connections", label: "Connections", icon: Plug },
  { id: "capabilities", label: "Capabilities", icon: Gauge },
  { id: "settings", label: "Settings", icon: Settings },
  { id: "diagnostics", label: "Diagnostics", icon: ShieldCheck },
];

export function Rail({ view, onNavigate, state, compact, onToggleCompact, guardBlocked, pendingApprovals }: RailProps) {
  const meta = stateMeta(state);
  return (
    <nav className="hud-rail" aria-label="Primary navigation">
      <div className="hud-rail-mark" title={`OpenEdith · ${meta.label}`} aria-label={`OpenEdith, state ${meta.label}`}>
        <svg viewBox="0 0 40 40" role="presentation" aria-hidden="true">
          <polygon points="20,2.5 35.2,11.25 35.2,28.75 20,37.5 4.8,28.75 4.8,11.25" fill="none" stroke="currentColor" strokeWidth="1.3" />
          <polygon points="20,8 30.4,14 30.4,26 20,32 9.6,26 9.6,14" fill="none" stroke="currentColor" strokeWidth="0.8" opacity="0.5" />
          <path d="M14.5 12.8 H25.5 M14.5 20 H23.5 M14.5 27.2 H25.5 M14.5 12.8 V27.2" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="square" />
          <circle cx="20" cy="20" r="1.6" fill="currentColor" />
        </svg>
        <span className={`hud-rail-state-dot dot--state-${state}`} aria-hidden="true" />
      </div>

      <ul className="hud-nav">
        {NAV_ITEMS.map((item) => {
          const Icon = item.icon;
          const active = view === item.id;
          const showApprovalDot = item.id === "activity" && pendingApprovals > 0;
          return (
            <li key={item.id}>
              <button
                type="button"
                className={`hud-nav-item${active ? " hud-nav-item--active" : ""}`}
                onClick={() => onNavigate(item.id)}
                aria-current={active ? "page" : undefined}
                aria-label={item.label}
                title={item.label}
              >
                <Icon size={18} strokeWidth={1.7} aria-hidden="true" />
                <span className="hud-nav-label">{item.label}</span>
                {showApprovalDot && (
                  <span className="hud-nav-badge" aria-label={`${pendingApprovals} pending approvals`}>
                    {pendingApprovals}
                  </span>
                )}
              </button>
            </li>
          );
        })}
      </ul>

      <div className="hud-rail-foot">
        <button
          type="button"
          className="hud-nav-item hud-rail-toggle"
          onClick={onToggleCompact}
          aria-pressed={compact}
          aria-label={compact ? "Exit compact mode" : "Enter compact mode"}
          title={compact ? "Exit compact mode" : "Enter compact mode"}
        >
          {compact ? <Maximize2 size={17} strokeWidth={1.7} aria-hidden="true" /> : <Minimize2 size={17} strokeWidth={1.7} aria-hidden="true" />}
          <span className="hud-nav-label">{compact ? "Full" : "Compact"}</span>
        </button>
        <div
          className={`hud-rail-guard${guardBlocked ? "" : " hud-rail-guard--released"}`}
          title={guardBlocked ? "Audio output guard active: no sound can be played" : "Backend reports output allowed; this HUD still never plays audio"}
          aria-label={guardBlocked ? "Audio guard blocked" : "Audio guard released by backend"}
        >
          {guardBlocked ? <ShieldCheck size={17} strokeWidth={1.7} aria-hidden="true" /> : <ShieldAlert size={17} strokeWidth={1.7} aria-hidden="true" />}
          <span className="hud-nav-label">{guardBlocked ? "Silent" : "Guard off"}</span>
        </div>
      </div>
    </nav>
  );
}
