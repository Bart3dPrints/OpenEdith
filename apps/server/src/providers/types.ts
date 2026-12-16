import type { ChatMessage, ProviderHealth, ProviderModel, ToolCall, ToolDescriptor } from "@openedith/contracts";

export class ProviderHttpError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly options: { status?: number; retryAfterMs?: number; providerId?: string; model?: string } = {},
  ) {
    super(message);
    this.name = "ProviderHttpError";
  }
}

export interface ChatOptions {
  model: string;
  messages: ChatMessage[];
  tools?: ToolDescriptor[];
  toolChoice?: "auto" | "none";
  temperature?: number;
  maxTokens?: number;
  reasoningEffort?: "auto" | "low" | "medium" | "high";
  signal?: AbortSignal;
  onTextDelta?: (delta: string, fullText: string) => void;
  timeoutMs?: number;
}

export interface ChatResponse {
  providerId: string;
  model: string;
  text: string;
  toolCalls: ToolCall[];
  finishReason: string;
  usage?: { promptTokens?: number; completionTokens?: number; totalTokens?: number };
  latencyMs: number;
}

export interface RawModel {
  id: string;
  raw?: Record<string, unknown>;
}

export interface ProviderDefinition {
  id: string;
  label: string;
  kind: "gateway" | "direct";
  defaultBaseUrl: string;
  keySecret: string;
  baseUrlSecret?: string;
  envBaseUrl?: string;
  defaultModels?: string[];
  requiresKey: boolean;
  freeOnly: true;
  healthUrlPath?: string;
  headers?: Record<string, string>;
}

export interface ChatProvider {
  readonly definition: ProviderDefinition;
  baseUrl(): Promise<string>;
  getApiKey(): Promise<string | null>;
  isConfigured(): Promise<boolean>;
  checkHealth(): Promise<ProviderHealth>;
  listModels(force?: boolean): Promise<RawModel[]>;
  chat(options: ChatOptions): Promise<ChatResponse>;
  invalidateCaches?(): void;
}

export interface RouterRequest {
  messages: ChatMessage[];
  /** Optional conversation key so follow-up turns keep the same model when it is still suitable. */
  sessionKey?: string;
  tools?: ToolDescriptor[];
  mode?: "auto" | "fast" | "balanced" | "reasoning" | "tools" | "coding" | "manual";
  manualModel?: string;
  reasoningEffort?: "auto" | "low" | "medium" | "high";
  signal?: AbortSignal;
  onTextDelta?: (delta: string, fullText: string) => void;
  onModelSelected?: (selection: { providerId: string; modelId: string; label: string }) => void;
  onFallback?: (failure: { providerId: string; modelId: string; code: string; message: string }) => void;
  maxTokens?: number;
  temperature?: number;
  timeoutMs?: number;
}

export interface RouterResponse extends ChatResponse {
  attempts: Array<{ providerId: string; modelId: string; ok: boolean; code?: string; latencyMs: number }>;
  routeReason: string;
}

export interface ModelCandidate extends ProviderModel {
  modelKey: string;
}
