import { useCallback, useEffect, useState } from "react";
import { Bell, Check, Cpu, Gauge, ShieldAlert, ShieldCheck, Timer, Wrench } from "lucide-react";
import type { ConversationState, NotificationRecord, Settings, StatusSnapshot } from "@openedith/contracts";
import { apiRequest, describeError } from "../lib/api";
import { displayModelName, formatClock, formatCountdown, followUpRemainingMs, humanizeToken, stateMeta } from "../lib/format";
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

type Tint = "ok" | "warn" | "danger" | "muted";

function gatewayTone(value: StatusSnapshot["connections"]["aiGateway"] | undefined): Tint {
  if (value === "online") return "ok";
  if (value === "degraded") return "warn";
  if (value === "unconfigured") return "muted";
  return value === "offline" ? "danger" : "muted";
}

function speechTone(value: StatusSnapshot["connections"]["speechProvider"] | undefined): Tint {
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
  const followUpActive = Boolean(followUpDeadline && remainingMs > 0);

  return (
    <aside className="sys-panel" aria-label="System telemetry">
      <div className="sys-head">
        <p className="sys-kicker">SYSTEM</p>
        <span className="sys-live">
          <span className="dot dot--live" aria-hidden="true" /> LIVE
        </span>
      </div>

      <section className="sys-section" aria-labelledby="sys-state-title">
        <h3 id="sys-state-title">State</h3>
        <div className="sys-state-row">
          <span className={`dot dot--state-${state}`} aria-hidden="true" />
          <strong>{meta.label}</strong>
        </div>
        {followUpActive ? (
          <>
            <div className="sys-timer-row">
              <span>
                <Timer size={12} aria-hidden="true" /> Follow-up
              </span>
              <strong>{formatCountdown(remainingMs)}</strong>
            </div>
            <div
              className="sys-progress"
              role="progressbar"
              aria-label="Follow-up time remaining"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={Math.round(remainingPercent * 100)}
            >
              <span style={{ width: `${remainingPercent * 100}%` }} />
            </div>
            <p className="sys-note">Timer starts when a reply finishes. Speech begun before it expires keeps the window open.</p>
          </>
        ) : (
          <p className="sys-note">
            Follow-up {settings?.unlimitedConversation ? "unlimited" : `${settings?.followUpSeconds ?? 30}s`} · pause {settings?.endOfSpeechMs ?? 1200}ms
          </p>
        )}
      </section>

      <section className="sys-section" aria-labelledby="sys-model-title">
        <h3 id="sys-model-title">
          <Cpu size={12} aria-hidden="true" /> Intelligence
        </h3>
        <dl className="sys-kv">
          <div>
            <dt>Model</dt>
            <dd>
              <code>{displayModelName(status?.activeModel)}</code>
            </dd>
          </div>
          <div>
            <dt>Routing</dt>
            <dd>{humanizeToken(settings?.aiRoutingMode ?? "auto")}</dd>
          </div>
          <div>
            <dt>Reasoning</dt>
            <dd>{humanizeToken(settings?.reasoningEffort ?? "auto")}</dd>
          </div>
          <div>
            <dt>Collaboration</dt>
            <dd>{settings?.multiModelCollaboration ? "Planner + verifier" : "Off"}</dd>
          </div>
        </dl>
      </section>

      <section className="sys-section" aria-labelledby="sys-links-title">
        <h3 id="sys-links-title">
          <Gauge size={12} aria-hidden="true" /> Links
        </h3>
        <ul className="sys-list">
          <li>
            <span className={`dot dot--${status?.connections.backend === "online" ? "ok" : "danger"}`} aria-hidden="true" />
            <span>Backend</span>
            <strong>{status?.connections.backend === "online" ? "Online" : "Offline"}</strong>
          </li>
          <li>
            <span className={`dot dot--${gatewayTone(status?.connections.aiGateway)}`} aria-hidden="true" />
            <span>AI gateway</span>
            <strong>{humanizeToken(status?.connections.aiGateway ?? "offline")}</strong>
          </li>
          <li>
            <span className={`dot dot--${speechTone(status?.connections.speechProvider)}`} aria-hidden="true" />
            <span>Speech input</span>
            <strong>{humanizeToken(status?.connections.speechProvider ?? "unconfigured")}</strong>
          </li>
          <li>
            <span className={`dot dot--${micHealth.tone}`} aria-hidden="true" />
            <span>Microphone</span>
            <strong>{micHealth.value}</strong>
          </li>
          <li>
            <span className={`dot dot--${activeTools.length > 0 ? "warn" : "muted"}`} aria-hidden="true" />
            <span>Tools</span>
            <strong>{activeTools.length > 0 ? activeTools.join(", ") : "Idle"}</strong>
          </li>
        </ul>
        <button className="sys-link" type="button" onClick={() => onNavigate("diagnostics")}>
          Diagnostics →
        </button>
      </section>

      <section className={`sys-section sys-section--guard${guardBlocked ? "" : " sys-section--released"}`} aria-labelledby="sys-guard-title">
        <h3 id="sys-guard-title">
          {guardBlocked ? <ShieldCheck size={12} aria-hidden="true" /> : <ShieldAlert size={12} aria-hidden="true" />} Audio guard
        </h3>
        <span className={`sys-guard-tag${guardBlocked ? "" : " sys-guard-tag--released"}`}>{guardBlocked ? "BLOCKED · DEV" : "RELEASED BY BACKEND"}</span>
        <p className="sys-note">{status?.audioGuard.reason ?? "Waiting for backend guard status."}</p>
      </section>

      <section className="sys-section" aria-labelledby="sys-approvals-title">
        <h3 id="sys-approvals-title">
          <Wrench size={12} aria-hidden="true" /> Approvals
        </h3>
        <div className={`sys-approval${pendingApprovals > 0 ? " sys-approval--pending" : ""}`}>
          <span>
            {pendingApprovals} pending approval{pendingApprovals === 1 ? "" : "s"}
          </span>
          <button className="sys-link sys-link--inline" type="button" onClick={() => onNavigate("activity")}>
            Tasks &amp; rules →
          </button>
        </div>
      </section>

      <section className="sys-section" aria-labelledby="sys-notes-title">
        <h3 id="sys-notes-title">
          <Bell size={12} aria-hidden="true" /> Notifications
          {unreadCount > 0 && <span className="sys-count">{unreadCount}</span>}
        </h3>
        {noteError ? (
          <p className="inline-error">{noteError}</p>
        ) : notifications.length === 0 ? (
          <p className="sys-note">No notifications. Reminders and rule matches appear here silently.</p>
        ) : (
          <ul className="sys-notes">
            {notifications.slice(0, 3).map((note) => (
              <li key={note.id} className={note.read ? "sys-note-item sys-note-item--read" : "sys-note-item"}>
                <div>
                  <strong>{note.title}</strong>
                  <span>{note.body}</span>
                  <time>
                    {formatClock(note.createdAt)} · silent
                  </time>
                </div>
                {!note.read && (
                  <button
                    className="icon-btn icon-btn--small"
                    type="button"
                    aria-label={`Mark ${note.title} read`}
                    onClick={() => void markRead(note.id)}
                    disabled={markingId === note.id}
                  >
                    <Check size={12} aria-hidden="true" />
                  </button>
                )}
              </li>
            ))}
          </ul>
        )}
        <button className="sys-link" type="button" onClick={() => onNavigate("activity")}>
          Activity →
        </button>
      </section>
    </aside>
  );
}
