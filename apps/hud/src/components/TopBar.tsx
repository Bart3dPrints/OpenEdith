import { Activity, Bell, Cpu, Mic, Server, Wrench } from "lucide-react";
import type { ConversationState, StatusSnapshot } from "@openedith/contracts";
import { humanizeToken } from "../lib/format";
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
}

const TITLES: Record<ViewId, { title: string; sub: string }> = {
  assistant: { title: "Command deck", sub: "Conversation, voice, and verified actions" },
  memory: { title: "Memory", sub: "Saved context and retrieval controls" },
  activity: { title: "Activity", sub: "Reminders, rules, and silent notifications" },
  connections: { title: "Connections", sub: "Free cloud providers, speech, and email" },
  settings: { title: "Settings", sub: "One authoritative, versioned configuration" },
  diagnostics: { title: "Diagnostics", sub: "Service health, pairing, and event trace" },
};

function toneForGateway(value: StatusSnapshot["connections"]["aiGateway"] | undefined): string {
  if (value === "online") return "ok";
  if (value === "degraded") return "warn";
  if (value === "unconfigured") return "muted";
  return value === "offline" ? "danger" : "muted";
}

export function TopBar({ view, status, conversationState, voice, eventStreamConnected, pendingApprovals, onNavigate }: TopBarProps) {
  const info = TITLES[view];
  const backendOnline = status?.connections.backend === "online";
  const gateway = status?.connections.aiGateway ?? "offline";
  const mic = microphoneHealthForDisplay(voice.micEnabled, voice.state, status?.connections.microphone ?? "off", voice.error?.code);
  const activeTools = status?.activeTools ?? [];
  return (
    <header className="topbar">
      <div className="topbar-title">
        <p className="eyebrow">OPENEDITH / {view.toUpperCase()}</p>
        <h1>{info.title}</h1>
        <span>{info.sub}</span>
      </div>
      <div className="topbar-chips" aria-label="Connection health">
        <button
          type="button"
          className="conn-chip"
          onClick={() => onNavigate("diagnostics")}
          title={`Backend ${backendOnline ? "online" : "offline"} · event stream ${eventStreamConnected ? "connected" : "reconnecting"}`}
        >
          <Server size={14} aria-hidden="true" />
          <span className="chip-label">Backend</span>
          <span className={`dot dot--${backendOnline ? "ok" : "danger"}`} aria-hidden="true" />
          <strong>{backendOnline ? "Online" : "Offline"}</strong>
          <span className={`event-pip ${eventStreamConnected ? "event-pip--on" : ""}`} aria-hidden="true" />
        </button>
        <button
          type="button"
          className="conn-chip"
          onClick={() => onNavigate("connections")}
          title={status?.diagnostics.stt.detail ?? "AI gateway status"}
        >
          <Activity size={14} aria-hidden="true" />
          <span className="chip-label">AI gateway</span>
          <span className={`dot dot--${toneForGateway(gateway)}`} aria-hidden="true" />
          <strong>{humanizeToken(gateway)}</strong>
        </button>
        <button
          type="button"
          className="conn-chip"
          onClick={() => onNavigate("assistant")}
          title={voice.error ? `${voice.error.code}: ${voice.error.message}` : `Microphone ${mic.value}`}
        >
          <Mic size={14} aria-hidden="true" />
          <span className="chip-label">Mic</span>
          <span className={`dot dot--${mic.tone}`} aria-hidden="true" />
          <strong>{mic.value}</strong>
        </button>
        <button type="button" className="conn-chip" onClick={() => onNavigate("connections")} title="Open model and provider connections">
          <Cpu size={14} aria-hidden="true" />
          <span className="chip-label">Model</span>
          <strong className="chip-model">{status?.activeModel ?? "None"}</strong>
        </button>
        <button
          type="button"
          className={`conn-chip ${activeTools.length > 0 ? "conn-chip--active" : ""}`}
          onClick={() => onNavigate("assistant")}
          title={activeTools.length > 0 ? `Active tools: ${activeTools.join(", ")}` : "No tools running"}
        >
          <Wrench size={14} aria-hidden="true" />
          <span className="chip-label">Tools</span>
          <strong>{activeTools.length > 0 ? activeTools.length : "Idle"}</strong>
        </button>
        <button
          type="button"
          className={`conn-chip ${pendingApprovals > 0 ? "conn-chip--alert" : ""}`}
          onClick={() => onNavigate("activity")}
          title={pendingApprovals > 0 ? `${pendingApprovals} approval request(s) waiting` : "No pending approvals"}
        >
          <Bell size={14} aria-hidden="true" />
          <span className="chip-label">Approvals</span>
          <strong>{pendingApprovals}</strong>
        </button>
      </div>
    </header>
  );
}
