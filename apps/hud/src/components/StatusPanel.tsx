import { useCallback, useEffect, useState } from "react";
import { Bell, Check, Cpu, Gauge, ShieldAlert, ShieldCheck, Timer, Wrench } from "lucide-react";
import type { ConversationState, NotificationRecord, Settings, StatusSnapshot } from "@openedith/contracts";
import { apiRequest, describeError } from "../lib/api";
import { formatClock, formatCountdown, followUpRemainingMs, humanizeToken, stateMeta } from "../lib/format";
import type { ToastItem, ViewId } from "../lib/ui";
import type { VoiceController } from "../hooks/useVoice";
import { microphoneHealthForDisplay } from "./voiceUi";

interface StatusPanelProps {
  status: StatusSnapshot | null;
  state: ConversationState;
  now: number;
  followUpDeadline: string | null;
  settings: Settings | null;
  voice: VoiceController;
  version: number;
  onNavigate: (view: ViewId) => void;
  onToast: (toast: Omit<ToastItem, "id">) => void;
}

type DotTone = "ok" | "warn" | "danger" | "muted";

function gatewayTone(value: StatusSnapshot["connections"]["aiGateway"] | undefined): DotTone {
  if (value === "online") return "ok";
  if (value === "degraded") return "warn";
  if (value === "unconfigured") return "muted";
  return value === "offline" ? "danger" : "muted";
}

function speechTone(value: StatusSnapshot["connections"]["speechProvider"] | undefined): DotTone {
  if (value === "ready") return "ok";
  if (value === "unconfigured") return "muted";
  return value === "error" ? "danger" : "muted";
}

export function StatusPanel({ status, state, now, followUpDeadline, settings, voice, version, onNavigate, onToast }: StatusPanelProps) {
  const [notifications, setNotifications] = useState<NotificationRecord[]>([]);
  const [noteError, setNoteError] = useState<string | null>(null);
  const [markingId, setMarkingId] = useState<string | null>(null);

  const loadNotifications = useCallback(async () => {
    setNoteError(null);
    try {
      const data = await apiRequest<{ notifications: NotificationRecord[] }>("/api/notifications");
      setNotifications(data.notifications);
    } catch (caught) {
      setNoteError(describeError(caught));
    }
  }, []);

  useEffect(() => {
    void loadNotifications();
  }, [loadNotifications, version]);

  async function markRead(id: string) {
    setMarkingId(id);
    try {
      await apiRequest<{ ok: boolean }>(`/api/notifications/${encodeURIComponent(id)}/read`, { method: "POST" });
      setNotifications((current) => current.map((note) => (note.id === id ? { ...note, read: true } : note)));
    } catch (caught) {
      onToast({ kind: "error", title: "Could not mark notification read", message: describeError(caught) });
    } finally {
      setMarkingId(null);
    }
  }

  const meta = stateMeta(state);
  const remainingMs = followUpRemainingMs(followUpDeadline, now);
  const totalMs = (settings?.followUpSeconds ?? 30) * 1000;
  const remainingPercent = followUpDeadline ? Math.max(0, Math.min(1, remainingMs / totalMs)) : 0;
  const micHealth = microphoneHealthForDisplay(voice.micEnabled, voice.state, status?.connections.microphone ?? "off", voice.error?.code);
  const guardBlocked = !(status?.audioGuard.audibleAllowed ?? false);
  const activeTools = status?.activeTools ?? [];
  const unreadCount = notifications.filter((note) => !note.read).length;
  const pendingApprovals = status?.pendingApprovals ?? 0;

  return (
    <aside className="telemetry-panel" aria-label="System telemetry">
      <div className="telemetry-head">
        <div>
          <p className="eyebrow">SYSTEM TELEMETRY</p>
          <h2>Live state</h2>
        </div>
        <span className="live-indicator">
          <span className="dot dot--live" aria-hidden="true" /> LIVE
        </span>
      </div>

      <section className="telemetry-card" aria-labelledby="telemetry-model-title">
        <h3 id="telemetry-model-title">
          <Cpu size={14} aria-hidden="true" /> Intelligence
        </h3>
        <dl className="telemetry-kv">
          <div>
            <dt>Active model</dt>
            <dd>
              <code>{status?.activeModel ?? "None"}</code>
            </dd>
          </div>
          <div>
            <dt>Routing mode</dt>
            <dd>{humanizeToken(settings?.aiRoutingMode ?? "auto")}</dd>
          </div>
          <div>
            <dt>Reasoning effort</dt>
            <dd>{humanizeToken(settings?.reasoningEffort ?? "auto")}</dd>
          </div>
          <div>
            <dt>Collaboration</dt>
            <dd>{settings?.multiModelCollaboration ? "Planner + verifier passes" : "Off"}</dd>
          </div>
          <div>
            <dt>Conversation</dt>
            <dd>{meta.label}</dd>
          </div>
        </dl>
      </section>

      <section className="telemetry-card" aria-labelledby="telemetry-timer-title">
        <h3 id="telemetry-timer-title">
          <Timer size={14} aria-hidden="true" /> Follow-up window
        </h3>
        {followUpDeadline && remainingMs > 0 ? (
          <>
            <div className="followup-readout">
              <strong>{formatCountdown(remainingMs)}</strong>
              <span>remaining · deadline {formatClock(followUpDeadline)}</span>
            </div>
            <div className="followup-bar" role="progressbar" aria-label="Follow-up time remaining" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(remainingPercent * 100)}>
              <span style={{ width: `${remainingPercent * 100}%` }} />
            </div>
            <p className="telemetry-note">The timer starts when a reply finishes. Speaking before it expires keeps the window open.</p>
          </>
        ) : state === "followup_listening" ? (
          <>
            <div className="followup-readout">
              <strong>{settings?.unlimitedConversation ? "∞" : "Active"}</strong>
              <span>{settings?.unlimitedConversation ? "unlimited conversation until you stop it" : "listening for a follow-up"}</span>
            </div>
            <p className="telemetry-note">Follow-up duration setting: {settings?.followUpSeconds ?? 30}s. End-of-speech pause: {settings?.endOfSpeechMs ?? 1200}ms.</p>
          </>
        ) : (
          <>
            <div className="followup-readout followup-readout--idle">
              <strong>—</strong>
              <span>not active</span>
            </div>
            <p className="telemetry-note">Configured follow-up duration: {settings?.followUpSeconds ?? 30}s. End-of-speech pause: {settings?.endOfSpeechMs ?? 1200}ms.</p>
          </>
        )}
      </section>

      <section className="telemetry-card" aria-labelledby="telemetry-connections-title">
        <h3 id="telemetry-connections-title">
          <Gauge size={14} aria-hidden="true" /> Connections
        </h3>
        <ul className="connection-list">
          <li>
            <span className={`dot dot--${status?.connections.backend === "online" ? "ok" : "danger"}`} />
            <span>Backend</span>
            <strong>{status?.connections.backend === "online" ? "Online" : "Offline"}</strong>
          </li>
          <li>
            <span className={`dot dot--${gatewayTone(status?.connections.aiGateway)}`} />
            <span>AI gateway</span>
            <strong>{humanizeToken(status?.connections.aiGateway ?? "offline")}</strong>
          </li>
          <li>
            <span className={`dot dot--${speechTone(status?.connections.speechProvider)}`} />
            <span>Speech (STT)</span>
            <strong>{humanizeToken(status?.connections.speechProvider ?? "unconfigured")}</strong>
          </li>
          <li>
            <span className={`dot dot--${micHealth.tone}`} />
            <span>Microphone</span>
            <strong>{micHealth.value}</strong>
          </li>
          <li>
            <span className={`dot dot--${activeTools.length > 0 ? "warn" : "muted"}`} />
            <span>Active tools</span>
            <strong>{activeTools.length > 0 ? activeTools.join(", ") : "None"}</strong>
          </li>
        </ul>
        <button className="link-btn" type="button" onClick={() => onNavigate("diagnostics")}>
          Open diagnostics
        </button>
      </section>

      <section className={`telemetry-card guard-card ${guardBlocked ? "" : "guard-card--released"}`} aria-labelledby="telemetry-guard-title">
        <h3 id="telemetry-guard-title">
          {guardBlocked ? <ShieldCheck size={14} aria-hidden="true" /> : <ShieldAlert size={14} aria-hidden="true" />} Audio output guard
        </h3>
        <span className={`guard-badge ${guardBlocked ? "guard-badge--blocked" : "guard-badge--released"}`}>
          {guardBlocked ? "BLOCKED (DEV)" : "RELEASED BY BACKEND"}
        </span>
        <p className="telemetry-note">{status?.audioGuard.reason ?? "Waiting for backend guard status."}</p>
      </section>

      <section className="telemetry-card" aria-labelledby="telemetry-approvals-title">
        <h3 id="telemetry-approvals-title">
          <Wrench size={14} aria-hidden="true" /> Approvals &amp; tasks
        </h3>
        <div className={`approval-count ${pendingApprovals > 0 ? "approval-count--pending" : ""}`}>
          <span>{pendingApprovals} pending approval{pendingApprovals === 1 ? "" : "s"}</span>
          {pendingApprovals > 0 && <span className="mini-tag mini-tag--warn">Action required</span>}
        </div>
        <button className="link-btn" type="button" onClick={() => onNavigate("activity")}>
          View tasks &amp; rules
        </button>
      </section>

      <section className="telemetry-card" aria-labelledby="telemetry-notes-title">
        <h3 id="telemetry-notes-title">
          <Bell size={14} aria-hidden="true" /> Notifications
          {unreadCount > 0 && <span className="count-badge">{unreadCount}</span>}
        </h3>
        {noteError ? (
          <p className="inline-error">{noteError}</p>
        ) : notifications.length === 0 ? (
          <p className="telemetry-note">No notifications. Reminders and rule matches appear here silently.</p>
        ) : (
          <ul className="mini-notifications">
            {notifications.slice(0, 3).map((note) => (
              <li key={note.id} className={note.read ? "mini-note mini-note--read" : "mini-note"}>
                <div>
                  <strong>{note.title}</strong>
                  <span>{note.body}</span>
                  <time>{formatClock(note.createdAt)} · silent</time>
                </div>
                {!note.read && (
                  <button
                    className="icon-btn icon-btn--small"
                    type="button"
                    aria-label={`Mark ${note.title} read`}
                    onClick={() => void markRead(note.id)}
                    disabled={markingId === note.id}
                  >
                    <Check size={13} aria-hidden="true" />
                  </button>
                )}
              </li>
            ))}
          </ul>
        )}
        <button className="link-btn" type="button" onClick={() => onNavigate("activity")}>
          Open activity
        </button>
      </section>
    </aside>
  );
}
