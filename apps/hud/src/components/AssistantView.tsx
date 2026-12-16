import { useEffect, useRef, type FormEvent, type KeyboardEvent, type ReactNode } from "react";
import { Cpu, Ear, Info, Plus, Send, ShieldCheck, Square, Timer, Wrench } from "lucide-react";
import type { ConversationState, Settings, StatusSnapshot, WakeEvent } from "@openedith/contracts";
import { NeuralOrb, ParticleField } from "./NeuralOrb";
import { StatusPanel } from "./StatusPanel";
import { VoicePanel } from "./VoicePanel";
import {
  displayModelName,
  formatClock,
  formatCountdown,
  followUpRemainingMs,
  humanizeToken,
  isListeningState,
  pretty,
  stateMeta,
  toolStatusLabel,
  truncate,
} from "../lib/format";
import type { ChatItem, ToastItem, ViewId } from "../lib/ui";
import type { VoiceController } from "../hooks/useVoice";

interface AssistantViewProps {
  status: StatusSnapshot | null;
  state: ConversationState;
  messages: ChatItem[];
  pending: boolean;
  draft: string;
  now: number;
  followUpDeadline: string | null;
  settings: Settings | null;
  voice: VoiceController;
  wakeEvents: WakeEvent[];
  activityVersion: number;
  showTelemetry: boolean;
  onDraftChange: (value: string) => void;
  onSend: (text: string) => Promise<void>;
  onCancel: () => void;
  onStopListening: () => void;
  onNewChat: () => void;
  patchSettings: (patch: Partial<Settings>) => Promise<unknown>;
  onToast: (toast: Omit<ToastItem, "id">) => void;
  onNavigate: (view: ViewId) => void;
}

const STARTER_PROMPTS = [
  "Summarize what you can do and which tools are available.",
  "Check system status and explain any connection problems.",
  "Remember that I prefer concise, evidence-based answers.",
];

function ToolActivityCard({ tool }: { tool: NonNullable<ChatItem["tools"]>[number] }) {
  const isProblem = tool.status === "failed" || tool.status === "blocked" || tool.status === "unverified";
  return (
    <details className={`tool-chip tool-chip--${tool.status}`} open={tool.status === "running" || isProblem}>
      <summary>
        <span className={`tool-dot tool-dot--${tool.status}`} aria-hidden="true" />
        <strong>{tool.title || tool.tool}</strong>
        <code>{tool.tool}</code>
        <span className={`status-badge status-badge--${tool.status}`}>{toolStatusLabel(tool.status)}</span>
      </summary>
      <div className="tool-detail">
        {tool.summary && <p>{tool.summary}</p>}
        {tool.error && (
          <p className="inline-error">
            {tool.error.code}: {tool.error.message}
          </p>
        )}
        {tool.argsPreview && (
          <div>
            <span className="meta-label">Arguments preview</span>
            <code className="tool-args">{tool.argsPreview}</code>
          </div>
        )}
        {tool.data !== undefined && (
          <div>
            <span className="meta-label">Verified result data</span>
            <pre className="code-block code-block--small">{truncate(pretty(tool.data), 2600)}</pre>
          </div>
        )}
        {tool.status === "running" && <p className="field-hint">Waiting for the tool to finish and verify its result.</p>}
      </div>
    </details>
  );
}

function renderInline(text: string): ReactNode[] {
  const parts = text.split(/(\*\*[^*]+\*\*|`[^`]+`)/g).filter((part) => part.length > 0);
  return parts.map((part, index) => {
    if (part.startsWith("**") && part.endsWith("**")) return <strong key={index}>{part.slice(2, -2)}</strong>;
    if (part.startsWith("`") && part.endsWith("`")) {
      return (
        <code key={index} className="md-code">
          {part.slice(1, -1)}
        </code>
      );
    }
    return <span key={index}>{part}</span>;
  });
}

/** Lightweight, dependency-free formatting for plain-text model replies. */
function FormattedAssistantText({ content }: { content: string }) {
  const lines = content.replace(/\r/g, "").split("\n");
  return (
    <div className="message-text md-text">
      {lines.map((line, index) => {
        const trimmed = line.trim();
        if (!trimmed) return <div key={index} className="md-gap" />;
        if (/^\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)+\|?$/.test(trimmed)) return null;
        if (trimmed.startsWith("|") && trimmed.endsWith("|") && trimmed.length > 2) {
          const cells = trimmed
            .slice(1, -1)
            .split("|")
            .map((cell) => cell.trim())
            .filter((cell) => cell.length > 0);
          return (
            <div key={index} className="md-table-row">
              {cells.map((cell, cellIndex) => (
                <span key={cellIndex}>{renderInline(cell)}</span>
              ))}
            </div>
          );
        }
        const heading = trimmed.match(/^#{1,4}\s+(.*)$/);
        if (heading) {
          return (
            <div key={index} className="md-heading">
              {renderInline(heading[1] ?? "")}
            </div>
          );
        }
        const bullet = trimmed.match(/^[-*]\s+(.*)$/);
        if (bullet) {
          return (
            <div key={index} className="md-list-item">
              <span className="md-bullet" aria-hidden="true">
                —
              </span>
              <span>{renderInline(bullet[1] ?? "")}</span>
            </div>
          );
        }
        return (
          <div key={index} className="md-line">
            {renderInline(line)}
          </div>
        );
      })}
    </div>
  );
}

function TranscriptItem({ item }: { item: ChatItem }) {
  if (item.role === "system") {
    return (
      <div className="message-system" role="status">
        <Info size={13} aria-hidden="true" />
        <span>{item.content}</span>
        <time>{formatClock(item.createdAt)}</time>
      </div>
    );
  }
  if (item.role === "user") {
    return (
      <article className="message message--user" aria-label="Your message">
        <header className="message-head">
          <span className="speaker-tag">YOU</span>
          <time>{formatClock(item.createdAt)}</time>
        </header>
        <div className="message-text">{item.content}</div>
      </article>
    );
  }
  const empty = !item.content && !item.pending;
  return (
    <article className={`message message--assistant ${item.error ? "message--error" : ""}`} aria-label="EDITH response">
      <header className="message-head">
        <span className="speaker-tag speaker-tag--assistant">
          <span className="edith-mark" aria-hidden="true" /> EDITH
        </span>
        {item.model && <code className="model-tag" title={displayModelName(item.model)}>{displayModelName(item.model).replace(/ · Gateway$/, "")}</code>}
        <time>{formatClock(item.createdAt)}</time>
      </header>
      {item.pending && !item.content && item.role === "assistant" ? (
        <div className="thinking-line" role="status">
          <span className="thinking-dots" aria-hidden="true">
            <i />
            <i />
            <i />
          </span>
          <span>{item.tools?.length ? "Executing and verifying tool actions…" : "Thinking with a free cloud model…"}</span>
        </div>
      ) : empty ? (
        <div className="message-text">(No text was returned for this turn.)</div>
      ) : (
        <>
          <FormattedAssistantText content={item.content} />
          {item.streaming && <span className="stream-caret" aria-hidden="true" />}
        </>
      )}
      {item.error && item.errorMessage && (
        <p className="message-error-detail" role="alert">
          {item.errorMessage}
        </p>
      )}
      {item.tools && item.tools.length > 0 && (
        <div className="tool-stack" aria-label="Tool activity">
          {item.tools.map((tool) => (
            <ToolActivityCard key={tool.callId} tool={tool} />
          ))}
        </div>
      )}
    </article>
  );
}

export function AssistantView({
  status,
  state,
  messages,
  pending,
  draft,
  now,
  followUpDeadline,
  settings,
  voice,
  wakeEvents,
  activityVersion,
  showTelemetry,
  onDraftChange,
  onSend,
  onCancel,
  onStopListening,
  onNewChat,
  patchSettings,
  onToast,
  onNavigate,
}: AssistantViewProps) {
  const transcriptRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const meta = stateMeta(state);
  const remainingMs = followUpRemainingMs(followUpDeadline, now);
  const showTimer = state === "followup_listening" && Boolean(followUpDeadline) && remainingMs > 0;
  const canStop = isListeningState(state) || state === "speaking";
  const activeModelLabel = pending ? "Selecting free cloud model…" : status?.activeModel ? displayModelName(status.activeModel) : "No model active";
  const micActive = Boolean(voice.micEnabled && (isListeningState(state) || voice.state === "capturing"));
  const micLevel = micActive ? voice.level.meter : 0;
  const reducedMotion = settings?.reducedMotion ?? false;

  useEffect(() => {
    const element = transcriptRef.current;
    if (element) element.scrollTop = element.scrollHeight;
  }, [messages, pending]);

  function submit(event?: FormEvent) {
    event?.preventDefault();
    if (pending) return;
    const text = draft.trim();
    if (!text) return;
    void onSend(text);
  }

  function handleKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      submit();
    }
  }

  function usePrompt(prompt: string) {
    onDraftChange(prompt);
    window.requestAnimationFrame(() => {
      textareaRef.current?.focus();
      const length = prompt.length;
      textareaRef.current?.setSelectionRange(length, length);
    });
  }

  return (
    <div className="hud-stage">
      <ParticleField state={state} micLevel={micLevel} micActive={micActive} reducedMotion={reducedMotion} theme={settings?.theme} />
      <div className="hud-stage-vignette" aria-hidden="true" />

      <aside className="transcript-column" aria-label="Conversation transcript">
        <header className="column-kicker">
          <span>TRANSCRIPT</span>
          <span className="column-kicker-meta">{messages.length > 0 ? `${messages.length} ENTRIES` : "STANDBY"}</span>
        </header>
        <div className="transcript-panel" ref={transcriptRef}>
          {messages.length === 0 ? (
            <div className="welcome-state">
              <p className="eyebrow">EDITH · PERSONAL INTELLIGENCE</p>
              <h2>Standing by.</h2>
              <p>
                Say “Hey Edith” with the microphone on, or type a request. Tool actions are validated, permission-checked and verified before EDITH reports them.
              </p>
              <div className="starter-list">
                {STARTER_PROMPTS.map((prompt) => (
                  <button key={prompt} type="button" className="starter-card" onClick={() => usePrompt(prompt)}>
                    <span>{prompt}</span>
                    <Plus size={13} aria-hidden="true" />
                  </button>
                ))}
              </div>
              <p className="welcome-note">
                <ShieldCheck size={12} aria-hidden="true" /> Silent development build: no sound is played. Voice input uses cloud STT; no local AI model is installed.
              </p>
            </div>
          ) : (
            <div className="message-list">
              {messages.map((item) => (
                <TranscriptItem key={item.id} item={item} />
              ))}
            </div>
          )}
        </div>
      </aside>

      <section className="orb-column" aria-label="EDITH status">
        <div className="orb-caption">
          <span>EDITH // {humanizeToken(settings?.aiRoutingMode ?? "auto").toUpperCase()}</span>
          <span className="orb-caption-line" aria-hidden="true" />
        </div>
        <div className="orb-stage-wrap">
          <NeuralOrb state={state} micLevel={micLevel} micActive={micActive} reducedMotion={reducedMotion} theme={settings?.theme} />
          <div className="orb-hud-state" aria-live="polite">
            <span className={`orb-led orb-led--${state}`} aria-hidden="true" />
            <strong>{meta.label}</strong>
          </div>
        </div>
        <p className="orb-description">{meta.description}</p>
        <div className="orb-meta">
          <span className="orb-chip">
            <Cpu size={12} aria-hidden="true" /> {activeModelLabel}
          </span>
          <span className="orb-chip">
            <ShieldCheck size={12} aria-hidden="true" /> {status?.audioGuard.audibleAllowed ? "Audio guard: released" : "Audio guard: blocked"}
          </span>
          {showTimer && (
            <span className="orb-chip orb-chip--timer" role="timer" aria-label="Follow-up listening time remaining">
              <Timer size={12} aria-hidden="true" /> Follow-up {formatCountdown(remainingMs)}
            </span>
          )}
          {!showTimer && state === "followup_listening" && (
            <span className="orb-chip orb-chip--timer">
              {settings?.unlimitedConversation ? "Unlimited follow-up" : `Follow-up ${settings?.followUpSeconds ?? 30}s`}
            </span>
          )}
        </div>
        <div className="orb-controls">
          <button className="orb-pill" type="button" onClick={onNewChat} aria-label="Start a new conversation">
            <Plus size={14} aria-hidden="true" /> New chat
          </button>
          <button className="orb-pill" type="button" onClick={onStopListening} disabled={!canStop} aria-label="Stop listening or speaking">
            <Ear size={14} aria-hidden="true" /> Stop listening
          </button>
        </div>
      </section>

      {showTelemetry && (
        <StatusPanel
          status={status}
          state={state}
          now={now}
          followUpDeadline={followUpDeadline}
          settings={settings}
          voice={voice}
          version={activityVersion}
          onNavigate={onNavigate}
          onToast={onToast}
        />
      )}

      <div className="composer-zone">
        <VoicePanel voice={voice} settings={settings} wakeEvents={wakeEvents} patchSettings={patchSettings} onToast={onToast} />
        <form className="composer" onSubmit={submit}>
          <textarea
            ref={textareaRef}
            value={draft}
            onChange={(event) => onDraftChange(event.target.value)}
            onKeyDown={handleKeyDown}
            placeholder="Ask EDITH, or give a task…"
            aria-label="Message EDITH"
            rows={2}
            maxLength={8000}
            disabled={!settings}
          />
          <div className="composer-actions">
            <span className="composer-hint">Enter to send · Shift+Enter for a new line · No sound is played in development</span>
            {pending ? (
              <button className="btn btn--danger-ghost" type="button" onClick={onCancel}>
                <Square size={13} aria-hidden="true" /> Cancel response
              </button>
            ) : (
              <button className="btn btn--primary" type="submit" disabled={!draft.trim() || !settings}>
                <Send size={14} aria-hidden="true" /> Send
              </button>
            )}
          </div>
        </form>
        {pending && (
          <div className="active-run-note" role="status">
            <Wrench size={13} aria-hidden="true" /> Request in progress — you can cancel at any time. Tool details appear inline as they finish.
          </div>
        )}
      </div>
    </div>
  );
}
