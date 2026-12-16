import type { ConversationState, SettingControl, SettingKey, Settings, ToolOutcomeStatus } from "@openedith/contracts";

export const STATE_META: Record<ConversationState, { label: string; short: string; description: string }> = {
  disabled: {
    label: "Disabled",
    short: "Off",
    description: "Conversation processing is disabled. Turn it back on or start a new chat.",
  },
  standby: {
    label: "Standby",
    short: "Standby",
    description: "Waiting for your wake phrase or a text request.",
  },
  wake_detected: {
    label: "Wake phrase detected",
    short: "Wake",
    description: "EDITH heard its name and is opening the listening window.",
  },
  listening: {
    label: "Listening",
    short: "Listening",
    description: "Speak now. EDITH is capturing your request.",
  },
  transcribing: {
    label: "Transcribing",
    short: "Transcribing",
    description: "Sending the short utterance to your cloud speech provider.",
  },
  thinking: {
    label: "Thinking",
    short: "Thinking",
    description: "Reasoning over your request and choosing a free cloud model.",
  },
  executing_tools: {
    label: "Executing tools",
    short: "Executing",
    description: "Running a verified tool action. Results are checked before reporting.",
  },
  awaiting_confirmation: {
    label: "Awaiting approval",
    short: "Approval",
    description: "A sensitive action needs your explicit one-time approval.",
  },
  speaking: {
    label: "Speaking",
    short: "Speaking",
    description: "The reply is complete and the voice stage is active.",
  },
  followup_listening: {
    label: "Follow-up window",
    short: "Follow-up",
    description: "You can continue without repeating the wake phrase.",
  },
  recovering_error: {
    label: "Recovering",
    short: "Recovering",
    description: "A step failed. EDITH is returning to a usable state.",
  },
};

export function stateMeta(state: ConversationState): { label: string; short: string; description: string } {
  return STATE_META[state] ?? STATE_META.standby;
}

export function isListeningState(state: ConversationState): boolean {
  return state === "listening" || state === "followup_listening" || state === "wake_detected";
}

export function isBusyState(state: ConversationState): boolean {
  return state === "thinking" || state === "transcribing" || state === "executing_tools" || state === "awaiting_confirmation";
}

export function followUpRemainingMs(deadlineIso: string | null | undefined, nowMs: number): number {
  if (!deadlineIso) return 0;
  const deadline = Date.parse(deadlineIso);
  if (!Number.isFinite(deadline)) return 0;
  return Math.max(0, deadline - nowMs);
}

export function formatCountdown(ms: number): string {
  const total = Math.max(0, Math.ceil(ms / 1000));
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  return `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
}

export function formatFollowUpWindow(followUpMs: number): string {
  if (followUpMs <= 0) return "0:00";
  return formatCountdown(followUpMs);
}

export function formatClock(iso: string | undefined | null): string {
  if (!iso) return "—";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "—";
  return date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
}

export function formatDateTime(iso: string | undefined | null): string {
  if (!iso) return "—";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "—";
  return date.toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
}

export function formatRelative(iso: string | undefined | null, nowMs = Date.now()): string {
  if (!iso) return "never";
  const at = Date.parse(iso);
  if (!Number.isFinite(at)) return "unknown";
  const seconds = Math.round((nowMs - at) / 1000);
  if (seconds < 5) return "just now";
  if (seconds < 60) return `${seconds}s ago`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.floor(hours / 24)}d ago`;
}

export function formatLatency(ms: number | undefined): string {
  if (ms === undefined || !Number.isFinite(ms)) return "—";
  if (ms < 1000) return `${Math.round(ms)} ms`;
  return `${(ms / 1000).toFixed(1)} s`;
}

export function formatDurationMs(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return "0 ms";
  if (ms < 1000) return `${Math.round(ms)} ms`;
  return `${(ms / 1000).toFixed(1)} s`;
}

/** User-facing model label. Internal gateway combo ids that contain an upstream product
 * name are shown as EDITH Free aliases in the HUD; the API still returns the real id. */
export function displayModelName(model: string | null | undefined): string {
  if (!model?.trim()) return "None";
  const trimmed = model.trim();
  const lower = trimmed.toLowerCase();
  if (lower === "omniroute:ultron-free" || lower === "ultron-free") return "EDITH Free · Gateway";
  if (lower === "omniroute:edith-free" || lower === "edith-free") return "EDITH Free";
  return trimmed.replace(/ultron-free/gi, "gateway-free");
}

export function humanizeToken(value: string): string {
  const friendly: Record<string, string> = {
    auto: "Auto",
    fast: "Fast",
    balanced: "Balanced",
    reasoning: "Deep reasoning",
    tools: "Tool execution",
    coding: "Coding",
    manual: "Manual model",
    concise: "Concise",
    detailed: "Detailed",
    anyone: "Anyone can activate",
    enrolled_only: "Enrolled speakers only",
    gmail: "Gmail",
    outlook: "Microsoft Outlook",
    fixture: "Test fixture",
    low: "Low risk",
    medium: "Medium risk",
    high: "High risk",
    allow: "Allow",
    ask: "Ask every time",
    deny: "Deny",
    pending: "Pending",
    running: "Running",
    paused: "Paused",
    completed: "Completed",
    failed: "Failed",
    cancelled: "Cancelled",
    complete: "Complete",
    partial: "Partial",
    blocked: "Blocked",
    unverified: "Unverified",
    ok: "OK",
    no_results: "No matching messages",
    auth_error: "Authentication error",
    rate_limited: "Rate limited",
    permission_error: "Permission error",
    provider_error: "Provider error",
    incomplete: "Results incomplete",
    no_account: "No account connected",
    online: "Online",
    offline: "Offline",
    unconfigured: "Not configured",
    error: "Error",
    emerald: "Emerald",
    ocean: "Ocean blue",
    crimson: "Crimson",
    amber: "Amber",
    mono: "Monochrome",
    quiet: "Quiet room",
    fan: "Fan / steady hum",
    keyboard: "Keyboard noise",
    conversation: "Background conversation",
    unknown: "Unclassified ambient",
  };
  return friendly[value] ?? value.replace(/_/g, " ").replace(/\b\w/g, (char) => char.toUpperCase());
}

export function toolStatusLabel(status: ToolOutcomeStatus | "running" | string): string {
  return humanizeToken(status);
}

export function pretty(value: unknown): string {
  if (typeof value === "string") return value;
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

export function truncate(value: string, max = 120): string {
  if (value.length <= max) return value;
  return `${value.slice(0, Math.max(0, max - 1))}…`;
}

export function formatSettingValue(value: unknown, control?: SettingControl): string {
  if (typeof value === "boolean") return value ? "On" : "Off";
  if (Array.isArray(value)) return value.length ? value.join(", ") : "None";
  if (value && typeof value === "object") return `${Object.keys(value as Record<string, unknown>).length} entries`;
  if (control === "slider" && typeof value === "number") {
    return Number.isInteger(value) ? String(value) : String(Math.round(value * 100) / 100);
  }
  return String(value ?? "—");
}

export function valueForSettingControl(key: SettingKey, settings: Settings): string | number | boolean | string[] | Record<string, string> {
  return settings[key] as string | number | boolean | string[] | Record<string, string>;
}

export function countRecordingMs(startedAt: number | null, nowMs: number): number {
  if (!startedAt) return 0;
  return Math.max(0, nowMs - startedAt);
}
