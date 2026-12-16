import type { z } from "zod";
import type { ConversationState, Settings, ToolDescriptor, ToolResult } from "@openedith/contracts";
import type { EventBus } from "../core/events";
import type { MemoryService } from "../memory/service";
import type { PermissionManager } from "../security/permissions";
import type { SettingsService } from "../settings/service";
import type { AppDatabase } from "../storage/database";
import type { TextToSpeechService } from "../voice/tts";
import type { SpeechToTextService } from "../voice/stt";

export type { ToolRegistry } from "./registry";

export interface ToolStreamEvent {
  event: string;
  data: Record<string, unknown>;
}

export interface ToolContext {
  turnId: string;
  conversationId: string;
  callId: string;
  signal?: AbortSignal;
  emit: (event: string, data: Record<string, unknown>) => void;
  onState: (state: ConversationState) => void;
}

export interface ToolPrecheckResult {
  ok: boolean;
  code?: string;
  message?: string;
}

export interface ToolDefinition<S extends z.ZodType = z.ZodType> {
  id: string;
  title: string;
  description: string;
  risk: ToolDescriptor["risk"];
  parameters: Record<string, unknown>;
  schema: S;
  platforms: ToolDescriptor["platforms"];
  timeoutMs: number;
  requiresApproval?: boolean;
  precheck?: (args: z.infer<S>, settings: Settings) => ToolPrecheckResult;
  summarize: (args: z.infer<S>) => { title: string; summary: string };
  execute: (args: z.infer<S>, ctx: ToolContext) => Promise<ToolResult>;
}

export interface ToolServices {
  db: AppDatabase;
  memory: MemoryService;
  settings: SettingsService;
  events: EventBus;
  permissions: PermissionManager;
  stt?: SpeechToTextService;
  tts?: TextToSpeechService;
  email?: {
    search(input: { accountId?: string; query: string; readState?: "all" | "read" | "unread"; limit?: number }): Promise<import("@openedith/contracts").EmailSearchResult>;
    read(accountId: string, messageId: string): Promise<import("@openedith/contracts").EmailMessage>;
  };
  calendar?: {
    upcoming(input: { accountId?: string; days?: number }): Promise<{ events: Array<{ title: string; start: string; end?: string; location?: string; accountEmail?: string }>; status: string; detail: string }>;
  };
}

export function makeResult(
  ok: boolean,
  status: ToolResult["status"],
  summary: string,
  extra: Partial<Omit<ToolResult, "ok" | "status" | "summary" | "durationMs">> = {},
): ToolResult {
  return {
    ok,
    status,
    summary,
    data: extra.data,
    evidence: extra.evidence,
    error: extra.error,
    durationMs: 0,
  };
}

export function complete(summary: string, data?: unknown, evidence?: Record<string, unknown>): ToolResult {
  return makeResult(true, "complete", summary, { data, evidence });
}

export function fail(code: string, message: string, status: ToolResult["status"] = "failed", data?: unknown): ToolResult {
  return makeResult(false, status, message, { data, error: { code, message } });
}

export function blocked(code: string, message: string, data?: unknown): ToolResult {
  return makeResult(false, "blocked", message, { data, error: { code, message } });
}
