import { useCallback, useEffect, useRef, useState } from "react";
import { AlertCircle, RefreshCw } from "lucide-react";
import type {
  ApprovalRecord,
  ChatStreamEvent,
  ConversationState,
  ConversationSummary,
  ServerEvent,
  Settings,
  StatusSnapshot,
  StoredMessage,
  ToolOutcomeStatus,
  TurnOutcome,
  VoiceUtteranceResult,
  WakeEvent,
} from "@openedith/contracts";
import {
  ApiError,
  apiRequest,
  apiStream,
  describeError,
  detectTauri,
  downloadApiJson,
  initConnection,
} from "./lib/api";
import { consumeSse, parseSseJson } from "./lib/sse";
import { truncate } from "./lib/format";
import type { ChatItem, ChatToolActivity, SettingsEnvelope, ToastItem, ViewId } from "./lib/ui";
import { useVoice } from "./hooks/useVoice";
import { StateOrb } from "./components/StateOrb";
import { PairingScreen } from "./components/PairingScreen";
import { ApprovalModal } from "./components/ApprovalModal";
import { ToastStack } from "./components/Toast";
import { Rail } from "./components/Rail";
import { TopBar } from "./components/TopBar";
import { AssistantView } from "./components/AssistantView";
import { StatusPanel } from "./components/StatusPanel";
import { MemoryView } from "./components/MemoryView";
import { ActivityView } from "./components/ActivityView";
import { ConnectionsView } from "./components/ConnectionsView";
import { SettingsView } from "./components/SettingsView";
import { DiagnosticsView } from "./components/DiagnosticsView";

type Phase = "booting" | "connecting" | "pairing" | "ready" | "fatal";

interface PendingTurn {
  controller: AbortController;
  assistantId: string;
}

function makeId(prefix: string): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) return `${prefix}-${crypto.randomUUID()}`;
  return `${prefix}-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

function asStatusSnapshot(value: unknown): StatusSnapshot | null {
  if (!value || typeof value !== "object") return null;
  const record = value as Record<string, unknown>;
  if (record.app && record.conversation && record.connections) return value as StatusSnapshot;
  return null;
}

function statusFromEnvelope(data: unknown): StatusSnapshot | null {
  if (!data || typeof data !== "object") return null;
  const direct = asStatusSnapshot(data);
  if (direct) return direct;
  return asStatusSnapshot((data as Record<string, unknown>).status);
}

function toChatItems(messages: StoredMessage[]): ChatItem[] {
  return messages
    .filter((message) => message.role === "user" || message.role === "assistant")
    .filter((message) => message.content.trim().length > 0)
    .map((message) => ({
      id: message.id,
      role: message.role === "user" ? "user" : "assistant",
      content: message.content,
      createdAt: message.createdAt,
      model: message.metadata && typeof message.metadata.model === "string" ? message.metadata.model : undefined,
    }));
}

export default function App() {
  const [phase, setPhase] = useState<Phase>("booting");
  const [fatalError, setFatalError] = useState<string | null>(null);
  const [pairingReason, setPairingReason] = useState<string | null>(null);
  const [isTauri, setIsTauri] = useState(false);

  const [status, setStatus] = useState<StatusSnapshot | null>(null);
  const [settingsEnvelope, setSettingsEnvelope] = useState<SettingsEnvelope | null>(null);
  const [view, setView] = useState<ViewId>("assistant");
  const [messages, setMessages] = useState<ChatItem[]>([]);
  const [conversationId, setConversationId] = useState<string | null>(null);
  const [conversationState, setConversationState] = useState<ConversationState>("standby");
  const [followUpDeadline, setFollowUpDeadline] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [pendingTurn, setPendingTurn] = useState<PendingTurn | null>(null);
  const [approvals, setApprovals] = useState<ApprovalRecord[]>([]);
  const [approvalBusy, setApprovalBusy] = useState(false);
  const [approvalError, setApprovalError] = useState<string | null>(null);
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const [events, setEvents] = useState<ServerEvent[]>([]);
  const [wakeEvents, setWakeEvents] = useState<WakeEvent[]>([]);
  const [eventStreamConnected, setEventStreamConnected] = useState(false);
  const [activityVersion, setActivityVersion] = useState(0);
  const [connectionsVersion, setConnectionsVersion] = useState(0);
  const [now, setNow] = useState(() => Date.now());

  const pendingRef = useRef<PendingTurn | null>(null);
  const conversationIdRef = useRef<string | null>(null);
  const handleServerEventRef = useRef<(event: ServerEvent) => void>(() => undefined);
  conversationIdRef.current = conversationId;

  const settings = settingsEnvelope?.settings ?? null;
  const compact = settings?.compactMode ?? false;
  const pending = pendingTurn !== null;

  const pushToast = useCallback((toast: Omit<ToastItem, "id">) => {
    const id = makeId("toast");
    setToasts((current) => [...current.slice(-3), { ...toast, id }]);
    window.setTimeout(
      () => setToasts((current) => current.filter((item) => item.id !== id)),
      toast.kind === "error" ? 9000 : 5200,
    );
  }, []);

  const dismissToast = useCallback((id: string) => {
    setToasts((current) => current.filter((item) => item.id !== id));
  }, []);

  const handleAuthError = useCallback((caught: unknown): boolean => {
    if (caught instanceof ApiError && caught.status === 401) {
      setPairingReason(caught.message);
      setPhase("pairing");
      return true;
    }
    return false;
  }, []);

  const applyStatus = useCallback((snapshot: StatusSnapshot) => {
    setStatus(snapshot);
    setConversationState(snapshot.conversation.state);
    if (snapshot.conversation.conversationId) setConversationId(snapshot.conversation.conversationId);
    setFollowUpDeadline(snapshot.conversation.followUpDeadline ?? null);
  }, []);

  const fetchAndApplyStatus = useCallback(async (): Promise<StatusSnapshot> => {
    const snapshot = await apiRequest<StatusSnapshot>("/api/status");
    applyStatus(snapshot);
    return snapshot;
  }, [applyStatus]);

  const refreshStatus = useCallback(async (): Promise<void> => {
    try {
      await fetchAndApplyStatus();
    } catch (caught) {
      if (!handleAuthError(caught)) {
        // Polling and background refreshes stay quiet; explicit actions show their own errors.
      }
    }
  }, [fetchAndApplyStatus, handleAuthError]);

  const refreshSettings = useCallback(async (): Promise<SettingsEnvelope | null> => {
    try {
      const envelope = await apiRequest<SettingsEnvelope>("/api/settings");
      setSettingsEnvelope(envelope);
      return envelope;
    } catch (caught) {
      handleAuthError(caught);
      return null;
    }
  }, [handleAuthError]);

  const refreshApprovals = useCallback(async (): Promise<void> => {
    try {
      const data = await apiRequest<{ approvals: ApprovalRecord[] }>("/api/approvals");
      setApprovals(data.approvals);
    } catch (caught) {
      handleAuthError(caught);
    }
  }, [handleAuthError]);

  const synthesizeSilently = useCallback(
    async (text: string) => {
      const clean = text.trim();
      if (!clean) return;
      try {
        const data = await apiRequest<{
          provider: string;
          voice: string;
          playbackAllowed: boolean;
          guard?: { devMode: boolean; audibleAllowed: boolean; reason: string };
        }>("/api/voice/synthesize", {
          method: "POST",
          body: { text: clean.slice(0, 2000) },
        });
        pushToast({
          kind: "info",
          title: "Voice reply synthesized silently",
          message: data.playbackAllowed
            ? "Synthesis finished. The HUD never plays audio."
            : `Playback blocked by the audio guard: ${data.guard?.reason ?? "development guard active"}`,
        });
      } catch (caught) {
        if (!handleAuthError(caught)) {
          pushToast({ kind: "error", title: "Voice synthesis failed", message: describeError(caught) });
        }
      }
    },
    [handleAuthError, pushToast],
  );

  const bootstrap = useCallback(async () => {
    setFatalError(null);
    setPairingReason(null);
    setPhase((current) => (current === "pairing" ? "connecting" : "booting"));
    try {
      const snapshot = await apiRequest<StatusSnapshot>("/api/status");
      const envelope = await apiRequest<SettingsEnvelope>("/api/settings");
      const approvalData = await apiRequest<{ approvals: ApprovalRecord[] }>("/api/approvals").catch(() => ({ approvals: [] as ApprovalRecord[] }));
      applyStatus(snapshot);
      setSettingsEnvelope(envelope);
      setApprovals(approvalData.approvals);
      if (snapshot.conversation.conversationId) {
        try {
          const conversation = await apiRequest<{ conversation: ConversationSummary; messages: StoredMessage[] }>(
            `/api/conversations/${encodeURIComponent(snapshot.conversation.conversationId)}`,
          );
          setConversationId(conversation.conversation.id);
          setMessages(toChatItems(conversation.messages));
        } catch {
          setMessages([]);
        }
      } else {
        setMessages([]);
      }
      setPhase("ready");
    } catch (caught) {
      if (caught instanceof ApiError && caught.status === 401) {
        setPairingReason(caught.message);
        setPhase("pairing");
      } else {
        setFatalError(describeError(caught));
        setPhase("fatal");
      }
    }
  }, [applyStatus]);

  const connectAndBootstrap = useCallback(async () => {
    setPhase("booting");
    setFatalError(null);
    try {
      const connection = await initConnection();
      setIsTauri(connection.mode === "tauri");
      await bootstrap();
    } catch (caught) {
      setFatalError(describeError(caught));
      setPhase("fatal");
    }
  }, [bootstrap]);

  useEffect(() => {
    void connectAndBootstrap();
  }, [connectAndBootstrap]);

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    const root = document.documentElement;
    root.dataset.theme = settings?.theme ?? "emerald";
    root.dataset.reducedMotion = settings?.reducedMotion ? "true" : "false";
  }, [settings?.theme, settings?.reducedMotion]);

  // Keep the server and the HUD synchronized even if an SSE event is dropped.
  useEffect(() => {
    if (phase !== "ready") return;
    const timer = window.setInterval(() => void refreshStatus(), 20_000);
    return () => window.clearInterval(timer);
  }, [phase, refreshStatus]);

  const patchSettings = useCallback(
    async (patch: Partial<Settings>): Promise<Settings> => {
      try {
        const envelope = await apiRequest<SettingsEnvelope>("/api/settings", { method: "PATCH", body: patch });
        setSettingsEnvelope(envelope);
        setStatus((current) =>
          current
            ? {
                ...current,
                settings: {
                  theme: envelope.settings.theme,
                  reducedMotion: envelope.settings.reducedMotion,
                  compactMode: envelope.settings.compactMode,
                  voiceOutputEnabled: envelope.settings.voiceOutputEnabled,
                },
              }
            : current,
        );
        void refreshStatus();
        return envelope.settings;
      } catch (caught) {
        handleAuthError(caught);
        throw caught;
      }
    },
    [handleAuthError, refreshStatus],
  );

  const resetSettings = useCallback(async (): Promise<Settings> => {
    try {
      const envelope = await apiRequest<SettingsEnvelope>("/api/settings/reset", { method: "POST" });
      setSettingsEnvelope(envelope);
      setStatus((current) =>
        current
          ? {
              ...current,
              settings: {
                theme: envelope.settings.theme,
                reducedMotion: envelope.settings.reducedMotion,
                compactMode: envelope.settings.compactMode,
                voiceOutputEnabled: envelope.settings.voiceOutputEnabled,
              },
            }
          : current,
      );
      void refreshStatus();
      return envelope.settings;
    } catch (caught) {
      handleAuthError(caught);
      throw caught;
    }
  }, [handleAuthError, refreshStatus]);

  const exportSettings = useCallback(async (): Promise<void> => {
    try {
      await downloadApiJson("/api/settings/export", `openedith-settings-${new Date().toISOString().slice(0, 10)}.json`);
    } catch (caught) {
      handleAuthError(caught);
      throw caught;
    }
  }, [handleAuthError]);

  const toggleCompact = useCallback(async () => {
    try {
      await patchSettings({ compactMode: !compact });
    } catch (caught) {
      pushToast({ kind: "error", title: "Could not change compact mode", message: describeError(caught) });
    }
  }, [compact, patchSettings, pushToast]);

  // ---------- Conversation streaming ----------
  const sendText = useCallback(
    async (rawText: string, source: "text" | "voice" | "followup" = "text") => {
      const text = rawText.trim();
      if (!text) return;
      if (pendingRef.current) {
        pushToast({ kind: "info", title: "Request already in progress", message: "Cancel the current response before sending another message." });
        return;
      }
      setDraft("");
      const createdAt = new Date().toISOString();
      const assistantId = makeId("assistant");
      const userItem: ChatItem = { id: makeId("user"), role: "user", content: text, createdAt };
      const assistantItem: ChatItem = {
        id: assistantId,
        role: "assistant",
        content: "",
        createdAt,
        pending: true,
        streaming: true,
        tools: [],
      };
      setMessages((current) => [...current, userItem, assistantItem]);
      const controller = new AbortController();
      const turn: PendingTurn = { controller, assistantId };
      pendingRef.current = turn;
      setPendingTurn(turn);
      setConversationState("thinking");
      setFollowUpDeadline(null);

      let completed = false;
      let errored = false;
      let streamedText = "";

      const updateAssistant = (updater: (item: ChatItem) => ChatItem) => {
        setMessages((current) => current.map((item) => (item.id === assistantId ? updater(item) : item)));
      };

      try {
        const response = await apiStream("/api/conversation/stream", {
          method: "POST",
          body: { text, conversationId: conversationIdRef.current ?? undefined, source },
          signal: controller.signal,
        });
        await consumeSse(
          response,
          (message) => {
            const envelope = parseSseJson<ChatStreamEvent>(message);
            if (!envelope || typeof envelope.event !== "string") return;
            const data = (envelope.data ?? {}) as Record<string, unknown>;
            switch (envelope.event) {
              case "state": {
                if (typeof data.state === "string") setConversationState(data.state as ConversationState);
                if (typeof data.conversationId === "string" && data.conversationId) setConversationId(data.conversationId);
                if ("followUpDeadline" in data) setFollowUpDeadline(typeof data.followUpDeadline === "string" ? data.followUpDeadline : null);
                break;
              }
              case "delta": {
                const piece = typeof data.text === "string" ? data.text : "";
                if (piece) {
                  streamedText += piece;
                  updateAssistant((item) => ({ ...item, content: item.content + piece, streaming: true }));
                }
                break;
              }
              case "tool_start": {
                const activity: ChatToolActivity = {
                  callId: typeof data.callId === "string" ? data.callId : makeId("tool"),
                  tool: typeof data.tool === "string" ? data.tool : "unknown_tool",
                  title: typeof data.title === "string" ? data.title : typeof data.tool === "string" ? data.tool : "Tool",
                  status: "running",
                  argsPreview: typeof data.argsPreview === "string" ? data.argsPreview : undefined,
                  risk: typeof data.risk === "string" ? data.risk : undefined,
                };
                updateAssistant((item) => {
                  const existing = item.tools ?? [];
                  if (existing.some((tool) => tool.callId === activity.callId)) {
                    return { ...item, tools: existing.map((tool) => (tool.callId === activity.callId ? { ...tool, ...activity } : tool)) };
                  }
                  return { ...item, tools: [...existing, activity] };
                });
                break;
              }
              case "tool_result": {
                const callId = typeof data.callId === "string" ? data.callId : makeId("tool");
                const toolName = typeof data.tool === "string" ? data.tool : "unknown_tool";
                const outcomeStatus = (typeof data.status === "string" ? data.status : data.ok ? "complete" : "failed") as ToolOutcomeStatus;
                const errorRaw = data.error as { code?: string; message?: string } | undefined;
                const summary = typeof data.summary === "string" ? data.summary : undefined;
                updateAssistant((item) => {
                  const existing = item.tools ?? [];
                  const resultTool: ChatToolActivity = {
                    callId,
                    tool: toolName,
                    title: existing.find((tool) => tool.callId === callId)?.title ?? toolName,
                    status: outcomeStatus,
                    summary,
                    error: errorRaw
                      ? {
                          code: errorRaw.code ?? "tool_error",
                          message: errorRaw.message ?? "The tool reported an error.",
                        }
                      : undefined,
                    data: data.data,
                    argsPreview: existing.find((tool) => tool.callId === callId)?.argsPreview,
                    risk: existing.find((tool) => tool.callId === callId)?.risk,
                  };
                  if (existing.some((tool) => tool.callId === callId)) {
                    return { ...item, tools: existing.map((tool) => (tool.callId === callId ? resultTool : tool)) };
                  }
                  return { ...item, tools: [...existing, resultTool] };
                });
                break;
              }
              case "approval": {
                const approval = data.approval as ApprovalRecord | undefined;
                if (approval?.id) {
                  setApprovals((current) => (current.some((item) => item.id === approval.id) ? current : [...current, approval]));
                  setConversationState("awaiting_confirmation");
                }
                break;
              }
              case "status": {
                const snapshot = statusFromEnvelope(data) ?? asStatusSnapshot(data);
                if (snapshot) applyStatus(snapshot);
                break;
              }
              case "turn_complete": {
                completed = true;
                const outcome = data.outcome as TurnOutcome | undefined;
                const nextConversationId = typeof data.conversationId === "string" ? data.conversationId : null;
                if (nextConversationId) {
                  conversationIdRef.current = nextConversationId;
                  setConversationId(nextConversationId);
                }
                const outcomeText = outcome?.text ?? "";
                if (outcomeText) streamedText = outcomeText;
                const activeModel = typeof data.activeModel === "string" ? data.activeModel : outcome?.model;
                updateAssistant((item) => ({
                  ...item,
                  content: outcomeText || item.content || "(No text was returned for this turn.)",
                  pending: false,
                  streaming: false,
                  model: activeModel ?? item.model,
                  error: outcome?.status === "failed" || outcome?.status === "blocked",
                  errorMessage: outcome?.error ? `${outcome.error.code}: ${outcome.error.message}` : undefined,
                }));
                if (outcome?.status === "failed" || outcome?.status === "blocked") {
                  setConversationState("recovering_error");
                  if (outcome.error) pushToast({ kind: "error", title: "Request did not complete", message: outcome.error.message });
                } else if (typeof data.state === "string") {
                  setConversationState(data.state as ConversationState);
                }
                break;
              }
              case "error": {
                errored = true;
                const code = typeof data.code === "string" ? data.code : "error";
                const message = typeof data.message === "string" ? data.message : "The request failed.";
                updateAssistant((item) => ({
                  ...item,
                  content: item.content || "(Request failed before a response was returned.)",
                  pending: false,
                  streaming: false,
                  error: true,
                  errorMessage: `${code}: ${message}`,
                }));
                setConversationState("recovering_error");
                pushToast({ kind: "error", title: "Request failed", message });
                break;
              }
              default:
                break;
            }
          },
          controller.signal,
        );
      } catch (caught) {
        if ((caught as Error).name === "AbortError" || controller.signal.aborted) {
          // Handled in finally as an explicit cancellation.
        } else if (caught instanceof ApiError && caught.status === 401) {
          handleAuthError(caught);
          errored = true;
          updateAssistant((item) => ({
            ...item,
            content: item.content || "(Request failed before a response was returned.)",
            pending: false,
            streaming: false,
            error: true,
            errorMessage: "Authentication with the local backend expired. Pair the HUD again.",
          }));
        } else {
          errored = true;
          const message = describeError(caught);
          updateAssistant((item) => ({
            ...item,
            content: item.content || "(Request failed before a response was returned.)",
            pending: false,
            streaming: false,
            error: true,
            errorMessage: message,
          }));
          setConversationState("recovering_error");
          pushToast({ kind: "error", title: "Request failed", message });
        }
      } finally {
        if (pendingRef.current === turn) {
          pendingRef.current = null;
          setPendingTurn(null);
        }
        updateAssistant((item) => ({ ...item, pending: false, streaming: false }));

        if (controller.signal.aborted) {
          setMessages((current) => [
            ...current,
            { id: makeId("system"), role: "system", content: "Response cancelled.", createdAt: new Date().toISOString() },
          ]);
          setConversationState("standby");
          pushToast({ kind: "info", title: "Response cancelled", message: "The request was aborted and cancellation was sent to the backend." });
        } else if (!completed && !errored) {
          const message = "The response stream ended before EDITH reported completion. The request may be incomplete.";
          updateAssistant((item) => ({
            ...item,
            content: item.content || "(No completed response was received.)",
            pending: false,
            streaming: false,
            error: true,
            errorMessage: message,
          }));
          pushToast({ kind: "error", title: "Incomplete response", message });
        }

        // Resync authoritative state after every turn, including cancelled and failed turns.
        try {
          const snapshot = await fetchAndApplyStatus();
          await refreshApprovals();
          if (snapshot.settings.voiceOutputEnabled && completed && !controller.signal.aborted && streamedText.trim()) {
            void synthesizeSilently(streamedText);
          }
        } catch (caught) {
          handleAuthError(caught);
        }
      }
    },
    [applyStatus, fetchAndApplyStatus, handleAuthError, pushToast, refreshApprovals, synthesizeSilently],
  );

  const cancelTurn = useCallback(async () => {
    const active = pendingRef.current;
    if (active) active.controller.abort();
    try {
      const data = await apiRequest<{ status?: StatusSnapshot } & Record<string, unknown>>("/api/conversation/cancel", { method: "POST", body: {} });
      const snapshot = statusFromEnvelope(data);
      if (snapshot) applyStatus(snapshot);
      else await refreshStatus();
    } catch (caught) {
      if (!handleAuthError(caught)) pushToast({ kind: "error", title: "Cancel failed", message: describeError(caught) });
    }
  }, [applyStatus, handleAuthError, pushToast, refreshStatus]);

  const stopListening = useCallback(async () => {
    try {
      const data = await apiRequest<{ status?: StatusSnapshot } & Record<string, unknown>>("/api/conversation/stop-listening", { method: "POST", body: {} });
      const snapshot = statusFromEnvelope(data);
      if (snapshot) applyStatus(snapshot);
      else await refreshStatus();
      pushToast({ kind: "info", title: "Listening stopped", message: "EDITH returned to standby." });
    } catch (caught) {
      if (!handleAuthError(caught)) pushToast({ kind: "error", title: "Could not stop listening", message: describeError(caught) });
    }
  }, [applyStatus, handleAuthError, pushToast, refreshStatus]);

  const newChat = useCallback(async () => {
    try {
      const active = pendingRef.current;
      if (active) {
        active.controller.abort();
        await apiRequest("/api/conversation/cancel", { method: "POST", body: {} }).catch(() => undefined);
      }
      const data = await apiRequest<{ conversationId: string; status?: StatusSnapshot }>("/api/conversation/new", { method: "POST", body: {} });
      setMessages([]);
      setDraft("");
      setConversationId(data.conversationId);
      conversationIdRef.current = data.conversationId;
      setApprovals([]);
      setFollowUpDeadline(null);
      const snapshot = statusFromEnvelope(data);
      if (snapshot) applyStatus(snapshot);
      else {
        setConversationState("standby");
        await refreshStatus();
      }
      await refreshApprovals();
      pushToast({ kind: "info", title: "New conversation", message: "Conversation context was reset." });
    } catch (caught) {
      if (!handleAuthError(caught)) pushToast({ kind: "error", title: "Could not start a new chat", message: describeError(caught) });
    }
  }, [applyStatus, handleAuthError, pushToast, refreshApprovals, refreshStatus]);

  const decideApproval = useCallback(
    async (approve: boolean) => {
      const pendingApproval = approvals.find((item) => item.status === "pending");
      if (!pendingApproval) return;
      setApprovalBusy(true);
      setApprovalError(null);
      try {
        await apiRequest<{ approval: ApprovalRecord }>(`/api/approvals/${encodeURIComponent(pendingApproval.id)}/decision`, {
          method: "POST",
          body: { approve },
        });
        await refreshApprovals();
        await refreshStatus();
      } catch (caught) {
        const message = describeError(caught);
        setApprovalError(message);
        pushToast({ kind: "error", title: "Approval could not be submitted", message });
        await refreshApprovals();
      } finally {
        setApprovalBusy(false);
      }
    },
    [approvals, handleAuthError, pushToast, refreshApprovals, refreshStatus],
  );

  // ---------- Voice orchestration ----------
  const handleSpeechStart = useCallback(async () => {
    try {
      const data = await apiRequest<{ state?: ConversationState; followUpDeadline?: string | null }>("/api/conversation/speech-start", {
        method: "POST",
        body: {},
      });
      if (data.state) setConversationState(data.state);
      if ("followUpDeadline" in data) setFollowUpDeadline(typeof data.followUpDeadline === "string" ? data.followUpDeadline : null);
    } catch (caught) {
      handleAuthError(caught);
    }
  }, [handleAuthError]);

  const handleUtteranceResult = useCallback(
    async (result: VoiceUtteranceResult) => {
      const createdAt = new Date().toISOString();
      if (typeof result.conversationState === "string") setConversationState(result.conversationState);
      try {
        if (result.turn) {
          const turn = result.turn;
          const toolActivities: ChatToolActivity[] = turn.toolsUsed.map((tool, index) => ({
            callId: `voice-tool-${turn.turnId}-${index}`,
            tool,
            title: tool,
            status: turn.status === "complete" ? "complete" : turn.status,
            summary: `Listed in toolsUsed for this voice turn (turn outcome: ${turn.status}). Per-tool evidence is not included in the voice response; open the conversation or Diagnostics for details.`,
          }));
          const userItem: ChatItem = {
            id: makeId("voice-user"),
            role: "user",
            content: result.text || result.wake.remainder || "(voice request)",
            createdAt,
          };
          const assistantItem: ChatItem = {
            id: makeId("voice-assistant"),
            role: "assistant",
            content: turn.text || (turn.error ? "(No response text was returned.)" : "(No text was returned for this voice turn.)"),
            createdAt: new Date().toISOString(),
            model: turn.model,
            error: turn.status === "failed" || turn.status === "blocked",
            errorMessage: turn.error ? `${turn.error.code}: ${turn.error.message}` : undefined,
            tools: toolActivities.length > 0 ? toolActivities : undefined,
          };
          setMessages((current) => [...current, userItem, assistantItem]);
        } else if (result.wake.detected) {
          setMessages((current) => [
            ...current,
            {
              id: makeId("voice-wake"),
              role: "system",
              content: `Wake phrase “${result.wake.matchedPhrase ?? "detected"}” heard (confidence ${result.wake.confidence.toFixed(2)}). EDITH is listening for your request.`,
              createdAt,
            },
          ]);
        } else if (result.handledAsCommand) {
          setMessages((current) => [
            ...current,
            { id: makeId("voice-command"), role: "system", content: `Voice command handled: “${result.text}”`, createdAt },
          ]);
        } else if (result.text.trim()) {
          pushToast({
            kind: "info",
            title: "Wake phrase not matched",
            message: `Heard “${truncate(result.text, 80)}”. Say “Hey Edith” or type a request.`,
          });
        }
        const snapshot = await fetchAndApplyStatus();
        await refreshApprovals();
        if (snapshot.settings.voiceOutputEnabled && result.turn?.text?.trim()) {
          void synthesizeSilently(result.turn.text);
        }
      } catch (caught) {
        handleAuthError(caught);
      }
    },
    [fetchAndApplyStatus, handleAuthError, pushToast, refreshApprovals, synthesizeSilently],
  );

  const voice = useVoice({
    settings,
    conversationState,
    patchSettings,
    onSpeechStart: handleSpeechStart,
    onUtteranceResult: handleUtteranceResult,
    onErrorToast: (message) => pushToast({ kind: "error", title: "Voice input", message }),
  });

  // ---------- Server-sent event stream ----------
  const handleServerEvent = useCallback(
    (event: ServerEvent) => {
      setEvents((current) => [...current.slice(-149), event]);
      switch (event.type) {
        case "conversation.state": {
          const data = event.data as Record<string, unknown>;
          if (typeof data.state === "string") setConversationState(data.state as ConversationState);
          if (typeof data.conversationId === "string" && data.conversationId) setConversationId(data.conversationId);
          if ("followUpDeadline" in data) setFollowUpDeadline(typeof data.followUpDeadline === "string" ? data.followUpDeadline : null);
          break;
        }
        case "settings.changed":
        case "settings.reset":
          void refreshSettings();
          break;
        case "approval.requested":
        case "approval.resolved":
          void refreshApprovals();
          void refreshStatus();
          break;
        case "wake.detected": {
          const raw = event.data as unknown as Partial<WakeEvent>;
          if (raw && typeof raw.id === "string" && typeof raw.transcript === "string") {
            const wake: WakeEvent = {
              id: raw.id,
              at: typeof raw.at === "string" ? raw.at : event.at,
              transcript: raw.transcript,
              matchedPhrase: raw.matchedPhrase,
              confidence: Number(raw.confidence ?? 0),
              accepted: Boolean(raw.accepted),
              reason: typeof raw.reason === "string" ? raw.reason : "",
            };
            setWakeEvents((current) => {
              if (current.some((item) => item.id === wake.id && item.at === wake.at)) return current;
              return [...current.slice(-19), wake];
            });
          }
          break;
        }
        case "notification.created":
        case "task.updated":
        case "rule.updated":
          setActivityVersion((version) => version + 1);
          break;
        case "provider.status":
          setConnectionsVersion((version) => version + 1);
          break;
        case "conversation.turn":
          setActivityVersion((version) => version + 1);
          break;
        case "error": {
          const message = typeof event.data.message === "string" ? event.data.message : "The backend reported an error.";
          if (typeof event.data.code === "string" && event.data.code !== "stt_unconfigured") {
            pushToast({ kind: "error", title: "Backend error", message });
          }
          break;
        }
        default:
          break;
      }
    },
    [pushToast, refreshApprovals, refreshSettings, refreshStatus],
  );
  handleServerEventRef.current = handleServerEvent;

  useEffect(() => {
    if (phase !== "ready") {
      setEventStreamConnected(false);
      return;
    }
    const controller = new AbortController();
    let stopped = false;
    let retryMs = 1000;
    // Reconnects may replay recent events, and a backend restart resets event ids.
    // Deduplicate by id + timestamp + type instead of relying only on a numeric cursor.
    const seenEventKeys = new Set<string>();

    void (async () => {
      while (!stopped && !controller.signal.aborted) {
        try {
          const response = await apiStream("/api/events", { signal: controller.signal });
          setEventStreamConnected(true);
          retryMs = 1000;
          await consumeSse(
            response,
            (message) => {
              const event = parseSseJson<ServerEvent>(message);
              if (!event || typeof event.id !== "number" || typeof event.type !== "string") return;
              const key = `${event.id}|${event.at ?? ""}|${event.type}`;
              if (seenEventKeys.has(key)) return;
              seenEventKeys.add(key);
              if (seenEventKeys.size > 600) {
                const oldest = seenEventKeys.values().next().value;
                if (oldest !== undefined) seenEventKeys.delete(oldest);
              }
              handleServerEventRef.current(event);
            },
            controller.signal,
          );
        } catch (caught) {
          if (stopped || controller.signal.aborted) break;
          if (caught instanceof ApiError && caught.status === 401) {
            setPairingReason(caught.message);
            setPhase("pairing");
            break;
          }
        }
        setEventStreamConnected(false);
        if (stopped || controller.signal.aborted) break;
        await new Promise((resolve) => window.setTimeout(resolve, retryMs));
        retryMs = Math.min(retryMs * 2, 15_000);
      }
    })();

    return () => {
      stopped = true;
      controller.abort();
      setEventStreamConnected(false);
    };
  }, [phase]);

  const pendingApproval = approvals.find((item) => item.status === "pending") ?? null;
  const pendingApprovalsCount = approvals.filter((item) => item.status === "pending").length;
  const guardBlocked = !(status?.audioGuard.audibleAllowed ?? false);

  if (phase === "pairing") {
    return (
      <PairingScreen
        onPaired={async () => {
          await bootstrap();
        }}
      />
    );
  }

  if (phase === "fatal") {
    return (
      <div className="startup-screen">
        <div className="startup-card startup-card--error" role="alert">
          <div className="startup-icon">
            <AlertCircle size={24} aria-hidden="true" />
          </div>
          <p className="eyebrow">OPENEDITH · CONNECTION ERROR</p>
          <h1>Could not reach the local backend</h1>
          <p>{fatalError ?? "The OpenEdith backend did not respond."}</p>
          <p className="field-hint">Start OpenEdith from the desktop app or run the backend on 127.0.0.1:21420, then retry. No sound is played.</p>
          <button className="btn btn--primary" type="button" onClick={() => void connectAndBootstrap()}>
            <RefreshCw size={15} aria-hidden="true" /> Retry connection
          </button>
        </div>
      </div>
    );
  }

  if (phase !== "ready" || !settingsEnvelope) {
    return (
      <div className="startup-screen">
        <div className="startup-card">
          <StateOrb state="standby" size="md" />
          <p className="eyebrow">OPENEDITH · EDITH HUD</p>
          <h1>{phase === "connecting" ? "Linking to the local backend…" : "Starting the command deck…"}</h1>
          <p className="field-hint">Connecting over loopback only. Audio guard remains active.</p>
          {pairingReason && <p className="field-hint">{pairingReason}</p>}
        </div>
      </div>
    );
  }

  return (
    <div className="app-shell" data-compact={compact ? "true" : "false"}>
      <Rail
        view={view}
        onNavigate={setView}
        state={conversationState}
        compact={compact}
        onToggleCompact={() => void toggleCompact()}
        guardBlocked={guardBlocked}
        pendingApprovals={pendingApprovalsCount}
      />
      <div className="workspace">
        <TopBar
          view={view}
          status={status}
          conversationState={conversationState}
          voice={voice}
          eventStreamConnected={eventStreamConnected}
          pendingApprovals={pendingApprovalsCount}
          onNavigate={setView}
        />
        {view === "assistant" ? (
          <div className="assistant-layout">
            <AssistantView
              status={status}
              state={conversationState}
              messages={messages}
              pending={pending}
              draft={draft}
              now={now}
              followUpDeadline={followUpDeadline}
              settings={settings}
              voice={voice}
              wakeEvents={wakeEvents}
              onDraftChange={setDraft}
              onSend={(text) => sendText(text, "text")}
              onCancel={() => void cancelTurn()}
              onStopListening={() => void stopListening()}
              onNewChat={() => void newChat()}
              patchSettings={patchSettings}
              onToast={pushToast}
            />
            {!compact && (
              <StatusPanel
                status={status}
                state={conversationState}
                now={now}
                followUpDeadline={followUpDeadline}
                settings={settings}
                voice={voice}
                version={activityVersion}
                onNavigate={setView}
                onToast={pushToast}
              />
            )}
          </div>
        ) : view === "memory" ? (
          <MemoryView onToast={pushToast} onNavigate={setView} />
        ) : view === "activity" ? (
          <ActivityView version={activityVersion} onToast={pushToast} onNavigate={setView} />
        ) : view === "connections" ? (
          <ConnectionsView version={connectionsVersion} onToast={pushToast} onRefreshStatus={refreshStatus} />
        ) : view === "settings" ? (
          <SettingsView
            envelope={settingsEnvelope}
            isTauri={isTauri}
            onPatch={patchSettings}
            onReset={resetSettings}
            onExport={exportSettings}
            onToast={pushToast}
          />
        ) : (
          <DiagnosticsView
            status={status}
            events={events}
            eventStreamConnected={eventStreamConnected}
            onRefreshStatus={refreshStatus}
            onToast={pushToast}
          />
        )}
      </div>

      {pendingApproval && (
        <ApprovalModal
          approval={pendingApproval}
          now={now}
          busy={approvalBusy}
          error={approvalError}
          onDecide={async (approve) => {
            await decideApproval(approve);
          }}
        />
      )}
      <ToastStack toasts={toasts} onDismiss={dismissToast} />
    </div>
  );
}
