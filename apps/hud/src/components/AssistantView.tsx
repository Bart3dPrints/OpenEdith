import { useEffect, useRef, type FormEvent, type KeyboardEvent } from "react";
import { Cpu, Ear, Info, Plus, Send, ShieldCheck, Square, Timer, Wrench } from "lucide-react";
import type { ConversationState, Settings, StatusSnapshot, WakeEvent } from "@openedith/contracts";
import { StateOrb } from "./StateOrb";
import { VoicePanel } from "./VoicePanel";
import {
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
import type { ChatItem, ToastItem } from "../lib/ui";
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
  onDraftChange: (value: string) => void;
  onSend: (text: string) => Promise<void>;
  onCancel: () => void;
  onStopListening: () => void;
  onNewChat: () => void;
  patchSettings: (patch: Partial<Settings>) => Promise<unknown>;
  onToast: (toast: Omit<ToastItem, "id">) => void;
}

const STARTER_PROMPTS = [
  "Summarize what you can do and which tools are available.",
  "Check the system status and explain any connection problems.",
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

function TranscriptItem({ item }: { item: ChatItem }) {
  if (item.role === "system") {
    return (
      <div className="message-system" role="status">
        <Info size={14} aria-hidden="true" />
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
        {item.model && <code className="model-tag">{item.model}</code>}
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
      ) : (
        <div className="message-text">
          {empty ? "(No text was returned for this turn.)" : item.content}
          {item.streaming && <span className="stream-caret" aria-hidden="true" />}
        </div>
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
  onDraftChange,
  onSend,
  onCancel,
  onStopListening,
  onNewChat,
  patchSettings,
  onToast,
}: AssistantViewProps) {
  const transcriptRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const meta = stateMeta(state);
  const remainingMs = followUpRemainingMs(followUpDeadline, now);
  const showTimer = state === "followup_listening" && Boolean(followUpDeadline) && remainingMs > 0;
  const canStop = isListeningState(state) || state === "speaking";
  const activeModelLabel = pending ? "Selecting free cloud model…" : status?.activeModel ?? "No model active";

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
    <div className="assistant-view">
      <section className="command-stage" aria-label="EDITH status">
        <div className="stage-orb-wrap">
          <StateOrb state={state} size="lg" reducedMotion={settings?.reducedMotion ?? false} />
        </div>
        <div className="stage-copy">
          <p className="eyebrow">EDITH · {humanizeToken(settings?.aiRoutingMode ?? "auto")} ROUTING</p>
          <div className="stage-title-row">
            <h1>{meta.label}</h1>
            <span className={`state-pill state-pill--${state}`}>{humanizeToken(state)}</span>
          </div>
          <p className="stage-desc">{meta.description}</p>
          <div className="stage-meta">
            <span className="meta-chip">
              <Cpu size={14} aria-hidden="true" /> {activeModelLabel}
            </span>
            <span className="meta-chip">
              <ShieldCheck size={14} aria-hidden="true" /> {status?.audioGuard.devMode === false ? "Audio guard: release" : "Audio guard: blocked"}
            </span>
            {showTimer && (
              <span className="meta-chip meta-chip--timer" role="timer" aria-label="Follow-up listening time remaining">
                <Timer size={14} aria-hidden="true" /> Follow-up {formatCountdown(remainingMs)}
              </span>
            )}
            {!showTimer && state === "followup_listening" && settings?.unlimitedConversation && (
              <span className="meta-chip meta-chip--timer">Unlimited follow-up active</span>
            )}
            {!showTimer && state === "followup_listening" && !settings?.unlimitedConversation && (
              <span className="meta-chip meta-chip--timer">Follow-up window active</span>
            )}
          </div>
        </div>
        <div className="stage-actions">
          <button className="btn btn--ghost btn--small" type="button" onClick={onNewChat} aria-label="Start a new conversation">
            <Plus size={15} aria-hidden="true" /> New chat
          </button>
          <button className="btn btn--ghost btn--small" type="button" onClick={onStopListening} disabled={!canStop} aria-label="Stop listening or speaking">
            <Ear size={15} aria-hidden="true" /> Stop listening
          </button>
        </div>
      </section>

      <section className="transcript-panel" aria-label="Conversation transcript" ref={transcriptRef}>
        {messages.length === 0 ? (
          <div className="welcome-state">
            <p className="eyebrow">OPENEDITH · PERSONAL INTELLIGENCE</p>
            <h2>EDITH is standing by.</h2>
            <p>
              Ask a question by text, enable the microphone to use your cloud speech provider, or give a real task. EDITH validates tool arguments,
              checks permissions, verifies results, and reports what actually happened.
            </p>
            <div className="starter-grid">
              {STARTER_PROMPTS.map((prompt) => (
                <button key={prompt} type="button" className="starter-card" onClick={() => usePrompt(prompt)}>
                  <span>{prompt}</span>
                  <Plus size={14} aria-hidden="true" />
                </button>
              ))}
            </div>
            <p className="welcome-note">
              <ShieldCheck size={13} aria-hidden="true" /> Development guard active: no sound will be played. Voice input uses cloud STT; no local AI
              model is installed.
            </p>
          </div>
        ) : (
          <div className="message-list">
            {messages.map((item) => (
              <TranscriptItem key={item.id} item={item} />
            ))}
          </div>
        )}
      </section>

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
                <Square size={14} aria-hidden="true" /> Cancel response
              </button>
            ) : (
              <button className="btn btn--primary" type="submit" disabled={!draft.trim() || !settings}>
                <Send size={15} aria-hidden="true" /> Send
              </button>
            )}
          </div>
        </form>
        {pending && (
          <div className="active-run-note" role="status">
            <Wrench size={14} aria-hidden="true" /> Request in progress — you can cancel at any time. Tool details appear inline as they finish.
          </div>
        )}
      </div>
    </div>
  );
}
