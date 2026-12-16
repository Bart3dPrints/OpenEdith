import {
  Activity as ActivityIcon,
  Brain,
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
  { id: "memory", label: "Memory", icon: Brain },
  { id: "activity", label: "Activity", icon: ActivityIcon },
  { id: "connections", label: "Connections", icon: Plug },
  { id: "settings", label: "Settings", icon: Settings },
  { id: "diagnostics", label: "Diagnostics", icon: ShieldCheck },
];

export function Rail({ view, onNavigate, state, compact, onToggleCompact, guardBlocked, pendingApprovals }: RailProps) {
  const meta = stateMeta(state);
  return (
    <nav className="rail" aria-label="Primary navigation">
      <div className="rail-brand">
        <div className="brand-mark" aria-hidden="true">
          <svg viewBox="0 0 40 40" role="presentation">
            <polygon points="20,2 36,11 36,29 20,38 4,29 4,11" fill="none" stroke="currentColor" strokeWidth="1.4" />
            <polygon points="20,7 31.5,13.5 31.5,26.5 20,33 8.5,26.5 8.5,13.5" fill="none" stroke="currentColor" strokeWidth="0.8" opacity="0.55" />
            <path d="M14 12.5 H26 M14 20 H24 M14 27.5 H26 M14 12.5 V27.5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="square" />
            <circle cx="20" cy="20" r="1.7" fill="currentColor" />
          </svg>
        </div>
        <div className="brand-copy">
          <span className="brand-overline">OPENEDITH</span>
          <strong className="brand-name">EDITH</strong>
        </div>
      </div>

      <div className="rail-state">
        <span className={`dot dot--state-${state}`} aria-hidden="true" />
        <div className="rail-state-copy">
          <span className="rail-state-label">{meta.short}</span>
          <span className="rail-state-sub">assistant state</span>
        </div>
      </div>

      <ul className="rail-nav">
        {NAV_ITEMS.map((item) => {
          const Icon = item.icon;
          const active = view === item.id;
          const showApprovalDot = item.id === "activity" && pendingApprovals > 0;
          return (
            <li key={item.id}>
              <button
                type="button"
                className={`rail-link ${active ? "rail-link--active" : ""}`}
                onClick={() => onNavigate(item.id)}
                aria-current={active ? "page" : undefined}
                aria-label={item.label}
                title={item.label}
              >
                <Icon size={18} aria-hidden="true" />
                <span className="rail-link-label">{item.label}</span>
                {showApprovalDot && (
                  <span className="rail-badge" aria-label={`${pendingApprovals} pending approvals`}>
                    {pendingApprovals}
                  </span>
                )}
              </button>
            </li>
          );
        })}
      </ul>

      <div className="rail-foot">
        <button
          type="button"
          className="rail-link rail-compact-toggle"
          onClick={onToggleCompact}
          aria-pressed={compact}
          aria-label={compact ? "Exit compact mode" : "Enter compact mode"}
          title={compact ? "Exit compact mode" : "Enter compact mode"}
        >
          {compact ? <Maximize2 size={17} aria-hidden="true" /> : <Minimize2 size={17} aria-hidden="true" />}
          <span className="rail-link-label">{compact ? "Full HUD" : "Compact mode"}</span>
        </button>
        <div className={`rail-guard ${guardBlocked ? "" : "rail-guard--released"}`} title={guardBlocked ? "Hard development guard blocks all audible playback" : "Backend reports audible output is allowed; HUD still never plays audio"}>
          {guardBlocked ? <ShieldCheck size={16} aria-hidden="true" /> : <ShieldAlert size={16} aria-hidden="true" />}
          <div className="rail-guard-copy">
            <span className="rail-guard-title">AUDIO GUARD</span>
            <span className="rail-guard-state">{guardBlocked ? "BLOCKED · DEV" : "RELEASED"}</span>
          </div>
        </div>
        <p className="rail-version">v0.1.0 · LOOPBACK</p>
      </div>
    </nav>
  );
}
