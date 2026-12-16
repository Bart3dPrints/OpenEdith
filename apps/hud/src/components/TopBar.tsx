import { Bell, Cpu, Mic, Server } from "lucide-react";
import type { ConversationState, StatusSnapshot } from "@openedith/contracts";
import { displayModelName, truncate } from "../lib/format";
import type { ViewId } from "../lib/ui";
import type { VoiceController } from "../hooks/useVoice";
import { microphoneHealthForDisplay } from "./voiceUi";

interface TopBarProps {
  view: ViewId;
  status: StatusSnapshot | null;
  conversationState: ConversationState;
  voice: VoiceController;
  eventStreamConnected: boolean;
  pendingApprovals: number;
  onNavigate: (view: ViewId) => void;
  now?: number;
}

const VIEW_TAGS: Record<ViewId, string> = {
  assistant: "Command deck",
  memory: "Memory",
  activity: "Activity",
  connections: "Connections",
  capabilities: "Capabilities",
  settings: "Settings",
  diagnostics: "Diagnostics",
};

function toneForGateway(value: StatusSnapshot["connections"]["aiGateway"] | undefined): string {
  if (value === "online") return "ok";
  if (value === "degraded") return "warn";
  if (value === "unconfigured") return "muted";
  return value === "offline" ? "danger" : "muted";
}

export function TopBar({ view, status, voice, eventStreamConnected, pendingApprovals, onNavigate, now }: TopBarProps) {
  const backendOnline = status?.connections.backend === "online";
  const gateway = status?.connections.aiGateway ?? "offline";
  const mic = microphoneHealthForDisplay(voice.micEnabled, voice.state, status?.connections.microphone ?? "off", voice.error?.code);
  const date = new Date(now ?? Date.now());
  const clock = date.toLocaleTimeString([], { hour12: false, hour: "2-digit", minute: "2-digit", second: "2-digit" });
  const dateLabel = date.toLocaleDateString([], { weekday: "short", month: "short", day: "numeric" }).toUpperCase();
  const model = status?.activeModel ? truncate(displayModelName(status.activeModel), 30) : "No model yet";

  return (
    <header className="hud-header">
      <div className="hud-brand">
        <div className="hud-brand-copy">
          <span className="hud-brand-name">EDITH</span>
          <span className="hud-brand-sub">
            OPENEDITH <i aria-hidden="true">//</i> {VIEW_TAGS[view].toUpperCase()}
          </span>
        </div>
      </div>

      <div className="hud-clock" aria-label={`Local time ${clock}, ${dateLabel}`}>
        <strong>{clock}</strong>
        <span>{dateLabel}</span>
      </div>

      <div className="hud-header-status" aria-label="Connection health">
        <button
          type="button"
          className="hud-status-btn"
          onClick={() => onNavigate("diagnostics")}
          title={`Backend ${backendOnline ? "online" : "offline"} · event stream ${eventStreamConnected ? "connected" : "reconnecting"}`}
        >
          <Server size={13} aria-hidden="true" />
          <span className={`dot dot--${backendOnline ? "ok" : "danger"}`} aria-hidden="true" />
          <span className="hud-status-text">{backendOnline ? "LINKED" : "OFFLINE"}</span>
          <span className={`event-pip${eventStreamConnected ? " event-pip--on" : ""}`} aria-hidden="true" />
        </button>
        <button
          type="button"
          className="hud-status-btn hud-status-btn--model"
          onClick={() => onNavigate("connections")}
          title={`AI gateway: ${gateway}. Active model: ${displayModelName(status?.activeModel)}. ${status?.diagnostics.stt.detail ?? ""}`}
        >
          <Cpu size={13} aria-hidden="true" />
          <span className={`dot dot--${toneForGateway(gateway)}`} aria-hidden="true" />
          <strong>{model}</strong>
        </button>
        <button
          type="button"
          className="hud-status-btn"
          onClick={() => onNavigate("assistant")}
          title={voice.error ? `${voice.error.code}: ${voice.error.message}` : `Microphone ${mic.value}`}
        >
          <Mic size={13} aria-hidden="true" />
          <span className={`dot dot--${mic.tone}`} aria-hidden="true" />
          <span className="hud-status-text">{mic.value.toUpperCase()}</span>
        </button>
        <button
          type="button"
          className={`hud-status-btn${pendingApprovals > 0 ? " hud-status-btn--alert" : ""}`}
          onClick={() => onNavigate("activity")}
          title={pendingApprovals > 0 ? `${pendingApprovals} approval request(s) waiting` : "No pending approvals"}
        >
          <Bell size={13} aria-hidden="true" />
          <strong>{pendingApprovals > 0 ? `${pendingApprovals} APPROVAL${pendingApprovals === 1 ? "" : "S"}` : "NO APPROVALS"}</strong>
        </button>
      </div>
    </header>
  );
}
