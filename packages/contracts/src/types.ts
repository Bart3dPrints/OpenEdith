import type { Settings } from "./settings";

export const APP_NAME = "OpenEdith";
export const ASSISTANT_NAME = "EDITH";
export const APP_VERSION = "0.2.0";
export const DEFAULT_PORT = 21420;
export const DEV_HUD_PORT = 21421;
export const API_VERSION = "v1";

export const CONVERSATION_STATES = [
  "disabled",
  "standby",
  "wake_detected",
  "listening",
  "transcribing",
  "thinking",
  "executing_tools",
  "awaiting_confirmation",
  "speaking",
  "followup_listening",
  "recovering_error",
] as const;
export type ConversationState = (typeof CONVERSATION_STATES)[number];

export const COMMANDS = ["stop listening", "stop speaking", "cancel", "goodbye", "end conversation"] as const;
export type ConversationCommand = (typeof COMMANDS)[number];

export type RiskLevel = "low" | "medium" | "high";
export type ToolOutcomeStatus = "complete" | "partial" | "blocked" | "failed" | "unverified";

export interface ToolResult<T = unknown> {
  ok: boolean;
  status: ToolOutcomeStatus;
  data?: T;
  summary: string;
  evidence?: Record<string, unknown>;
  error?: { code: string; message: string; retryable?: boolean };
  durationMs: number;
}

export interface ToolCall {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
}

export type ChatRole = "system" | "user" | "assistant" | "tool";

export interface ChatMessage {
  role: ChatRole;
  content: string | null;
  tool_calls?: ToolCall[];
  tool_call_id?: string;
  name?: string;
}

export interface ToolDescriptor {
  id: string;
  title: string;
  description: string;
  risk: RiskLevel;
  parameters: Record<string, unknown>;
  platforms: Array<"darwin" | "win32" | "linux" | "all">;
  timeoutMs: number;
  requiresApproval: boolean;
}

export interface ApprovalRecord {
  id: string;
  createdAt: string;
  expiresAt: string;
  turnId: string;
  tool: string;
  title: string;
  summary: string;
  arguments: Record<string, unknown>;
  risk: RiskLevel;
  status: "pending" | "approved" | "denied" | "expired" | "cancelled";
}

export interface PendingApprovalView {
  approval: ApprovalRecord;
}

export interface ProviderModel {
  providerId: string;
  id: string;
  label: string;
  contextLength?: number;
  free: boolean;
  capabilities: {
    chat: boolean;
    tools: boolean;
    reasoning: boolean;
    coding: "strong" | "basic" | "unknown";
    speed: "fast" | "balanced" | "slow" | "unknown";
  };
  source: "discovered" | "combo" | "fallback";
}

export interface ProviderHealth {
  id: string;
  label: string;
  kind: "gateway" | "direct";
  baseUrl: string;
  configured: boolean;
  requiresKey: boolean;
  freeOnly: boolean;
  status: "online" | "offline" | "unconfigured" | "auth_error" | "error";
  detail: string;
  latencyMs?: number;
  modelCount?: number;
  lastCheckedAt: string;
}

export interface ConnectionHealth {
  backend: "online" | "offline";
  aiGateway: "online" | "degraded" | "offline" | "unconfigured";
  microphone: "off" | "ready" | "denied" | "unavailable" | "active" | "transcribing" | "error";
  speechProvider: "ready" | "unconfigured" | "error";
  activeTools: string[];
}

export interface ServiceDiagnostics {
  audioGuard: {
    devMode: boolean;
    audibleAllowed: boolean;
    reason: string;
  };
  stt: { provider: string; configured: boolean; detail: string };
  tts: { provider: string; configured: boolean; detail: string };
  noise: { condition: string; rms: number; noiseFloor: number; speechThreshold: number };
  providers: ProviderHealth[];
  warnings: string[];
}

export interface TaskRecord {
  id: string;
  kind: "reminder" | "monitor" | "background";
  title: string;
  status: "pending" | "running" | "paused" | "completed" | "failed" | "cancelled";
  dueAt?: string;
  payload?: Record<string, unknown>;
  lastError?: string;
  attempts: number;
  createdAt: string;
  updatedAt: string;
}

export interface MonitoringRule {
  id: string;
  name: string;
  enabled: boolean;
  accountId: string;
  keywords: string[];
  senders: string[];
  includeReplies: boolean;
  excludeTerms: string[];
  intervalMinutes: number;
  quietHoursRespect: boolean;
  createdAt: string;
  updatedAt: string;
  lastRunAt?: string;
  lastError?: string;
}

export interface NotificationRecord {
  id: string;
  title: string;
  body: string;
  kind: "info" | "task" | "monitor" | "approval" | "error";
  createdAt: string;
  read: boolean;
  silent: true;
}

export interface EmailAccountView {
  id: string;
  provider: "gmail" | "outlook" | "fixture";
  email: string;
  label: string;
  connected: boolean;
  scopes: string[];
  lastSyncAt?: string;
  createdAt: string;
}

export interface EmailMessage {
  id: string;
  threadId: string;
  accountId: string;
  subject: string;
  from: string;
  to: string[];
  date: string;
  snippet: string;
  bodyText?: string;
  unread: boolean;
  labels: string[];
  folder?: string;
  hasAttachments: boolean;
}

export interface EmailSearchResult {
  status: "ok" | "no_results" | "auth_error" | "rate_limited" | "permission_error" | "provider_error" | "incomplete" | "no_account";
  accountId?: string;
  accountEmail?: string;
  query: string;
  expandedTerms: string[];
  messages: EmailMessage[];
  scanned: number;
  truncated: boolean;
  detail: string;
}

export interface MemoryRecord {
  id: string;
  kind: "fact" | "preference" | "task_context" | "summary";
  content: string;
  source: "explicit" | "auto" | "conversation";
  createdAt: string;
  updatedAt: string;
  sensitive: boolean;
}

export interface ConversationSummary {
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  messageCount: number;
}

export interface StoredMessage {
  id: string;
  conversationId: string;
  role: "user" | "assistant" | "tool" | "system";
  content: string;
  createdAt: string;
  metadata?: Record<string, unknown>;
}

export interface TurnOutcome {
  turnId: string;
  status: ToolOutcomeStatus;
  text: string;
  model?: string;
  toolsUsed: string[];
  steps: number;
  error?: { code: string; message: string };
}

export interface WakeEvent {
  id: string;
  at: string;
  transcript: string;
  matchedPhrase?: string;
  confidence: number;
  accepted: boolean;
  reason: string;
}

export interface VoiceUtteranceResult {
  text: string;
  provider: string;
  language?: string;
  wake: {
    detected: boolean;
    matchedPhrase?: string;
    confidence: number;
    remainder: string;
  };
  conversationState: ConversationState;
  handledAsCommand?: boolean;
  turn?: TurnOutcome;
}

export interface ServerEvent {
  id: number;
  type: string;
  at: string;
  data: Record<string, unknown>;
}

export interface ApiError {
  error: {
    code: string;
    message: string;
    details?: unknown;
  };
}

export type CapabilityStatus =
  | "available"
  | "connected"
  | "permission_required"
  | "auth_required"
  | "unavailable"
  | "error"
  | "verified";

export type CapabilityCategory = "voice" | "ai" | "productivity" | "computer" | "integrations" | "privacy";

export interface CapabilityItem {
  id: string;
  title: string;
  description: string;
  category: CapabilityCategory;
  status: CapabilityStatus;
  detail: string;
  action?: {
    kind: "route" | "url" | "settings";
    label: string;
    target?: string;
  };
  checkedAt: string;
}

export interface CapabilityReport {
  checkedAt: string;
  platform: string;
  capabilities: CapabilityItem[];
}

export interface StatusSnapshot {
  app: { name: string; version: string; apiVersion: string; platform: string; devMode: boolean };
  conversation: {
    state: ConversationState;
    conversationId: string | null;
    followUpDeadline?: string;
    followUpMs: number;
    endOfSpeechMs: number;
    unlimitedConversation: boolean;
  };
  activeModel: string | null;
  connections: ConnectionHealth;
  diagnostics: ServiceDiagnostics;
  activeTools: string[];
  pendingApprovals: number;
  settings: Pick<Settings, "theme" | "reducedMotion" | "compactMode" | "voiceOutputEnabled">;
  audioGuard: ServiceDiagnostics["audioGuard"];
  pairingRequired: boolean;
}
