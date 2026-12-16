import type {
  ApprovalRecord,
  ProviderHealth,
  ProviderModel,
  SettingMeta,
  Settings,
  ToolOutcomeStatus,
  ToolResult,
} from "@openedith/contracts";

export type ViewId = "assistant" | "memory" | "activity" | "connections" | "capabilities" | "settings" | "diagnostics";

export interface ChatToolActivity {
  callId: string;
  tool: string;
  title: string;
  status: ToolOutcomeStatus | "running";
  summary?: string;
  error?: { code: string; message: string };
  data?: unknown;
  argsPreview?: string;
  risk?: string;
}

export interface ChatItem {
  id: string;
  role: "user" | "assistant" | "system";
  content: string;
  createdAt: string;
  tools?: ChatToolActivity[];
  pending?: boolean;
  streaming?: boolean;
  error?: boolean;
  errorMessage?: string;
  model?: string;
}

export interface ToastItem {
  id: string;
  kind: "info" | "success" | "error";
  title: string;
  message?: string;
}

export interface SettingsEnvelope {
  settings: Settings;
  meta: SettingMeta[];
  version: number;
  updatedAt: string;
  warnings: string[];
}

export interface ProviderBundle {
  providers: ProviderHealth[];
  models: ProviderModel[];
  secretsBackend: string;
  audioGuard: {
    devMode: boolean;
    audibleAllowed: boolean;
    reason: string;
  };
}

export interface VoiceCaptureSummary {
  callId: string;
  tool: string;
  result: ToolResult;
}

export interface PendingApproval extends ApprovalRecord {}

export type ApprovalDecisionHandler = (approval: ApprovalRecord, approve: boolean) => Promise<void>;
