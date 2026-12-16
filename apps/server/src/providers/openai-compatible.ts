import type { ChatMessage, ProviderHealth, ToolCall, ToolDescriptor } from "@openedith/contracts";
import { redactString } from "../core/redact";
import type { SecretStore } from "../security/secrets";
import {
  ProviderHttpError,
  type ChatOptions,
  type ChatProvider,
  type ChatResponse,
  type ProviderDefinition,
  type RawModel,
} from "./types";

const MODEL_CACHE_TTL_MS = 5 * 60_000;
const HEALTH_CACHE_TTL_MS = 15_000;

export function joinUrl(base: string, path: string): string {
  return `${base.replace(/\/+$/, "")}/${path.replace(/^\/+/, "")}`;
}

function parseRetryAfter(value: string | null): number | undefined {
  if (!value) return undefined;
  const seconds = Number(value);
  if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000);
  const date = Date.parse(value);
  if (Number.isFinite(date)) return Math.max(0, date - Date.now());
  return undefined;
}

function extractErrorMessage(body: unknown): string {
  if (!body || typeof body !== "object") return "Provider request failed";
  const record = body as Record<string, unknown>;
  const error = record.error;
  if (error && typeof error === "object") {
    const e = error as Record<string, unknown>;
    if (typeof e.message === "string") return e.message;
  }
  if (typeof record.message === "string") return record.message;
  if (typeof record.detail === "string") return record.detail;
  return "Provider request failed";
}

function mapHttpError(status: number, body: unknown, retryAfterHeader: string | null, providerId: string, model?: string): ProviderHttpError {
  const message = redactString(extractErrorMessage(body)).slice(0, 500);
  const code = status === 401 || status === 403 ? "auth_error" : status === 404 ? "model_not_found" : status === 429 ? "rate_limited" : status === 408 || status === 504 ? "timeout" : "provider_error";
  return new ProviderHttpError(code, `${providerId}: ${message}`, {
    status,
    retryAfterMs: parseRetryAfter(retryAfterHeader),
    providerId,
    model,
  });
}

async function readJsonSafe(response: Response): Promise<unknown> {
  const text = await response.text();
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return { message: text.slice(0, 300) };
  }
}

function maybeString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function normalizeBaseUrl(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, "");
  if (!trimmed) return "";
  return trimmed.endsWith("/v1") ? trimmed : `${trimmed}/v1`;
}

const VALID_TOOL_NAME = /^[a-zA-Z0-9_-]{1,64}$/;

function encodeMessages(messages: ChatMessage[]): Array<Record<string, unknown>> {
  return messages.map((message) => {
    if (message.role === "assistant" && message.tool_calls?.length) {
      return {
        role: "assistant",
        content: message.content ?? null,
        tool_calls: message.tool_calls.map((call) => ({
          id: call.id,
          type: "function",
          function: { name: call.name, arguments: JSON.stringify(call.arguments ?? {}) },
        })),
      };
    }
    if (message.role === "tool") {
      return { role: "tool", tool_call_id: message.tool_call_id, name: message.name, content: message.content ?? "" };
    }
    return { role: message.role, content: message.content ?? "" };
  });
}

function encodeTools(tools: ToolDescriptor[] | undefined): Array<Record<string, unknown>> | undefined {
  if (!tools?.length) return undefined;
  return tools
    .filter((tool) => VALID_TOOL_NAME.test(tool.id))
    .map((tool) => ({
      type: "function",
      function: {
        name: tool.id,
        description: tool.description.slice(0, 1024),
        parameters: tool.parameters,
      },
    }));
}

function parseArguments(raw: unknown): Record<string, unknown> {
  if (raw && typeof raw === "object" && !Array.isArray(raw)) return raw as Record<string, unknown>;
  if (typeof raw !== "string" || !raw.trim()) return {};
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed as Record<string, unknown>;
    return { __invalidJson: true, raw: String(raw).slice(0, 500) };
  } catch {
    return { __invalidJson: true, raw: raw.slice(0, 500) };
  }
}

export class OpenAICompatibleProvider implements ChatProvider {
  private modelCache: { at: number; models: RawModel[] } | null = null;
  private healthCache: { at: number; value: ProviderHealth } | null = null;

  constructor(
    readonly definition: ProviderDefinition,
    private readonly secrets: SecretStore,
    private readonly env: NodeJS.ProcessEnv = process.env,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  invalidateCaches(): void {
    this.modelCache = null;
    this.healthCache = null;
  }

  async baseUrl(): Promise<string> {
    const def = this.definition;
    if (def.baseUrlSecret) {
      const stored = await this.secrets.get(def.baseUrlSecret);
      if (stored) return normalizeBaseUrl(stored);
    }
    if (def.envBaseUrl && this.env[def.envBaseUrl]) return normalizeBaseUrl(this.env[def.envBaseUrl]!);
    return normalizeBaseUrl(def.defaultBaseUrl);
  }

  async getApiKey(): Promise<string | null> {
    const value = await this.secrets.get(this.definition.keySecret);
    return value?.trim() ? value.trim() : null;
  }

  async isConfigured(): Promise<boolean> {
    const base = await this.baseUrl();
    if (!base) return false;
    if (!this.definition.requiresKey) return true;
    return Boolean(await this.getApiKey());
  }

  private headers(apiKey: string | null): Record<string, string> {
    const headers: Record<string, string> = { "Content-Type": "application/json", Accept: "application/json" };
    if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
    return { ...headers, ...(this.definition.headers ?? {}) };
  }

  private async rawFetch(pathOrUrl: string, init: RequestInit, timeoutMs = 15_000): Promise<Response> {
    const base = await this.baseUrl();
    const url = /^https?:\/\//.test(pathOrUrl) ? pathOrUrl : joinUrl(base, pathOrUrl);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const signal = init.signal ? AbortSignal.any([init.signal, controller.signal]) : controller.signal;
    try {
      return await this.fetchImpl(url, { ...init, signal });
    } catch (error) {
      if (controller.signal.aborted && !init.signal?.aborted) {
        throw new ProviderHttpError("timeout", `${this.definition.id}: request timed out after ${timeoutMs} ms`, { providerId: this.definition.id });
      }
      if (init.signal?.aborted) throw new ProviderHttpError("cancelled", "Request cancelled", { providerId: this.definition.id });
      throw new ProviderHttpError("network_error", `${this.definition.id}: ${redactString((error as Error).message || "Network error")}`, { providerId: this.definition.id });
    } finally {
      clearTimeout(timer);
    }
  }

  async listModels(force = false): Promise<RawModel[]> {
    if (!force && this.modelCache && Date.now() - this.modelCache.at < MODEL_CACHE_TTL_MS) return this.modelCache.models;
    const apiKey = await this.getApiKey();
    if (this.definition.requiresKey && !apiKey) {
      throw new ProviderHttpError("unconfigured", `${this.definition.label} has no API key configured`, { providerId: this.definition.id });
    }
    const response = await this.rawFetch("/models", { method: "GET", headers: this.headers(apiKey) }, 12_000);
    const body = await readJsonSafe(response);
    if (!response.ok) throw mapHttpError(response.status, body, response.headers.get("retry-after"), this.definition.id);
    const record = (body ?? {}) as Record<string, unknown>;
    const list = Array.isArray(record.data) ? record.data : Array.isArray(record.models) ? record.models : [];
    const models: RawModel[] = [];
    const seen = new Set<string>();
    for (const item of list) {
      if (!item || typeof item !== "object") continue;
      const raw = item as Record<string, unknown>;
      const id = maybeString(raw.id) ?? maybeString(raw.name);
      if (!id || seen.has(id)) continue;
      seen.add(id);
      models.push({ id, raw });
    }
    this.modelCache = { at: Date.now(), models };
    return models;
  }

  async checkHealth(): Promise<ProviderHealth> {
    if (this.healthCache && Date.now() - this.healthCache.at < HEALTH_CACHE_TTL_MS) return { ...this.healthCache.value };
    const def = this.definition;
    const checkedAt = new Date().toISOString();
    const baseResult: ProviderHealth = {
      id: def.id,
      label: def.label,
      kind: def.kind,
      baseUrl: await this.baseUrl(),
      configured: await this.isConfigured(),
      requiresKey: def.requiresKey,
      freeOnly: true,
      status: "unconfigured",
      detail: def.requiresKey ? "API key not configured" : "Not configured",
      lastCheckedAt: checkedAt,
    };
    if (!baseResult.configured) {
      this.healthCache = { at: Date.now(), value: baseResult };
      return { ...baseResult };
    }
    const started = performance.now();
    if (def.kind === "gateway") {
      try {
        const baseOrigin = new URL(await this.baseUrl()).origin;
        const healthPath = def.healthUrlPath ?? "/api/health";
        const response = await this.rawFetch(`${baseOrigin}${healthPath}`, { method: "GET", headers: { Accept: "application/json" } }, 5000);
        if (!response.ok && response.status !== 401 && response.status !== 403 && response.status !== 404) {
          const result: ProviderHealth = { ...baseResult, status: "offline", detail: `Gateway health returned HTTP ${response.status}`, lastCheckedAt: checkedAt, latencyMs: Math.round(performance.now() - started) };
          this.healthCache = { at: Date.now(), value: result };
          return { ...result };
        }
        // 401/403/404 from /api/health (auth-protected or absent health route) still proves the
        // gateway is listening. /v1/models below is the real probe, with the configured key.
      } catch (error) {
        const result: ProviderHealth = {
          ...baseResult,
          status: "offline",
          detail: `Gateway is not reachable at ${baseResult.baseUrl}. Start OmniRoute and retry. (${redactString((error as Error).message).slice(0, 120)})`,
          lastCheckedAt: checkedAt,
          latencyMs: Math.round(performance.now() - started),
        };
        this.healthCache = { at: Date.now(), value: result };
        return { ...result };
      }
      // Health endpoint alone does not prove the API is usable: probe model discovery with
      // the configured credentials. A gateway that answers /api/health but returns 401 on
      // /v1/models must be reported as an auth problem, not as connected.
      try {
        const models = await this.listModels(true);
        const result: ProviderHealth = {
          ...baseResult,
          status: "online",
          detail: `Gateway reachable · ${models.length} model${models.length === 1 ? "" : "s"} visible via /v1/models`,
          latencyMs: Math.round(performance.now() - started),
          modelCount: models.length,
          lastCheckedAt: checkedAt,
        };
        this.healthCache = { at: Date.now(), value: result };
        return { ...result };
      } catch (error) {
        const providerError = error instanceof ProviderHttpError ? error : null;
        if (providerError?.code === "auth_error" && !def.requiresKey) {
          // OmniRoute can serve local chat completions for free combos even when the
          // catalog endpoint asks for a client API key. Keep the free combos usable and
          // state the limitation; the live connection test is the proof of a working model.
          const combos = def.defaultModels?.length ?? 0;
          const result: ProviderHealth = {
            ...baseResult,
            status: "online",
            detail: `Gateway reachable at ${baseResult.baseUrl}. Model catalog requires an API key (HTTP ${providerError.options.status ?? 401}); using the built-in gateway free combo${combos === 1 ? "" : "s"}. Run “Test connection” to verify a real completion.`,
            latencyMs: Math.round(performance.now() - started),
            modelCount: combos,
            lastCheckedAt: checkedAt,
          };
          this.healthCache = { at: Date.now(), value: result };
          return { ...result };
        }
        const detail = providerError?.code === "auth_error"
          ? `Gateway is reachable at ${baseResult.baseUrl}, but /v1/models rejected the request (HTTP ${providerError.options.status ?? 401}). Add a valid OmniRoute API key in Connections.`
          : `Gateway health is reachable, but model discovery failed: ${redactString((error as Error).message).slice(0, 160)}`;
        const result: ProviderHealth = {
          ...baseResult,
          status: "error",
          detail,
          latencyMs: Math.round(performance.now() - started),
          lastCheckedAt: checkedAt,
        };
        this.healthCache = { at: Date.now(), value: result };
        return { ...result };
      }
    }
    try {
      const raw = await this.listModels(true);
      const result: ProviderHealth = {
        ...baseResult,
        status: "online",
        detail: `Connected · ${raw.length} model${raw.length === 1 ? "" : "s"} visible`,
        latencyMs: Math.round(performance.now() - started),
        modelCount: raw.length,
        lastCheckedAt: checkedAt,
      };
      this.healthCache = { at: Date.now(), value: result };
      return { ...result };
    } catch (error) {
      const code = error instanceof ProviderHttpError ? error.code : "provider_error";
      const result: ProviderHealth = {
        ...baseResult,
        status: code === "auth_error" ? "auth_error" : "error",
        detail: redactString((error as Error).message).slice(0, 220),
        latencyMs: Math.round(performance.now() - started),
        lastCheckedAt: checkedAt,
      };
      this.healthCache = { at: Date.now(), value: result };
      return { ...result };
    }
  }

  async chat(options: ChatOptions): Promise<ChatResponse> {
    const started = performance.now();
    const apiKey = await this.getApiKey();
    if (this.definition.requiresKey && !apiKey) {
      throw new ProviderHttpError("unconfigured", `${this.definition.label} has no API key configured`, { providerId: this.definition.id, model: options.model });
    }
    const tools = encodeTools(options.tools);
    const body: Record<string, unknown> = {
      model: options.model,
      messages: encodeMessages(options.messages),
      stream: true,
      stream_options: { include_usage: true },
      max_tokens: options.maxTokens ?? 2048,
    };
    if (tools?.length) {
      body.tools = tools;
      body.tool_choice = options.toolChoice ?? "auto";
    }
    if (typeof options.temperature === "number") body.temperature = options.temperature;
    if (options.reasoningEffort && options.reasoningEffort !== "auto") {
      if (this.definition.id === "openrouter") body.reasoning = { effort: options.reasoningEffort };
      else body.reasoning_effort = options.reasoningEffort;
    }
    const timeoutMs = options.timeoutMs ?? 90_000;
    const response = await this.rawFetch("/chat/completions", {
      method: "POST",
      headers: { ...this.headers(apiKey), Accept: "text/event-stream, application/json" },
      body: JSON.stringify(body),
      signal: options.signal,
    }, timeoutMs);

    if (!response.ok) {
      const errorBody = await readJsonSafe(response);
      throw mapHttpError(response.status, errorBody, response.headers.get("retry-after"), this.definition.id, options.model);
    }

    const contentType = response.headers.get("content-type") ?? "";
    if (!contentType.includes("text/event-stream") || !response.body) {
      const parsed = (await readJsonSafe(response)) as Record<string, unknown>;
      return this.parseNonStreaming(parsed, options, started);
    }
    return this.parseStreaming(response, options, started);
  }

  private parseNonStreaming(body: Record<string, unknown>, options: ChatOptions, started: number): ChatResponse {
    const choice = (Array.isArray(body?.choices) ? body.choices[0] : null) as Record<string, unknown> | null;
    const message = (choice?.message ?? {}) as Record<string, unknown>;
    const text = typeof message.content === "string" ? message.content : "";
    if (text && options.onTextDelta) options.onTextDelta(text, text);
    const toolCalls: ToolCall[] = [];
    if (Array.isArray(message.tool_calls)) {
      for (const rawCall of message.tool_calls) {
        const call = rawCall as Record<string, unknown>;
        const fn = (call.function ?? {}) as Record<string, unknown>;
        const id = maybeString(call.id) ?? `call_${toolCalls.length}`;
        const name = maybeString(fn.name) ?? "";
        toolCalls.push({ id, name, arguments: parseArguments(fn.arguments) });
      }
    }
    const usageRaw = (body.usage ?? {}) as Record<string, unknown>;
    return {
      providerId: this.definition.id,
      model: options.model,
      text,
      toolCalls,
      finishReason: typeof choice?.finish_reason === "string" ? choice.finish_reason : toolCalls.length ? "tool_calls" : "stop",
      usage: {
        promptTokens: typeof usageRaw.prompt_tokens === "number" ? usageRaw.prompt_tokens : undefined,
        completionTokens: typeof usageRaw.completion_tokens === "number" ? usageRaw.completion_tokens : undefined,
        totalTokens: typeof usageRaw.total_tokens === "number" ? usageRaw.total_tokens : undefined,
      },
      latencyMs: Math.round(performance.now() - started),
    };
  }

  private async parseStreaming(response: Response, options: ChatOptions, started: number): Promise<ChatResponse> {
    const reader = response.body!.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    let fullText = "";
    let finishReason = "stop";
    const toolAcc = new Map<number, { id: string; name: string; args: string }>();
    let usage: ChatResponse["usage"];
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let newline: number;
        while ((newline = buffer.indexOf("\n")) >= 0) {
          const line = buffer.slice(0, newline).replace(/\r$/, "");
          buffer = buffer.slice(newline + 1);
          if (!line.startsWith("data:")) continue;
          const data = line.slice(5).trim();
          if (!data || data === "[DONE]") continue;
          let json: Record<string, unknown>;
          try {
            json = JSON.parse(data) as Record<string, unknown>;
          } catch {
            continue;
          }
          if (json.error) throw mapHttpError(502, json, null, this.definition.id, options.model);
          const usageRaw = json.usage as Record<string, unknown> | undefined;
          if (usageRaw) {
            usage = {
              promptTokens: typeof usageRaw.prompt_tokens === "number" ? usageRaw.prompt_tokens : undefined,
              completionTokens: typeof usageRaw.completion_tokens === "number" ? usageRaw.completion_tokens : undefined,
              totalTokens: typeof usageRaw.total_tokens === "number" ? usageRaw.total_tokens : undefined,
            };
          }
          const choices = Array.isArray(json.choices) ? json.choices : [];
          const choice = choices[0] as Record<string, unknown> | undefined;
          if (!choice) continue;
          if (typeof choice.finish_reason === "string" && choice.finish_reason) finishReason = choice.finish_reason;
          const delta = (choice.delta ?? {}) as Record<string, unknown>;
          if (typeof delta.content === "string" && delta.content) {
            fullText += delta.content;
            options.onTextDelta?.(delta.content, fullText);
          }
          if (Array.isArray(delta.tool_calls)) {
            for (const raw of delta.tool_calls) {
              const part = raw as Record<string, unknown>;
              const index = typeof part.index === "number" ? part.index : 0;
              const current = toolAcc.get(index) ?? { id: "", name: "", args: "" };
              if (typeof part.id === "string" && part.id) current.id = part.id;
              const fn = (part.function ?? {}) as Record<string, unknown>;
              if (typeof fn.name === "string" && fn.name) current.name += fn.name;
              if (typeof fn.arguments === "string") current.args += fn.arguments;
              toolAcc.set(index, current);
            }
          }
        }
      }
    } catch (error) {
      if (options.signal?.aborted) throw new ProviderHttpError("cancelled", "Request cancelled", { providerId: this.definition.id, model: options.model });
      if (error instanceof ProviderHttpError) throw error;
      throw new ProviderHttpError("stream_error", `${this.definition.id}: stream failed (${redactString((error as Error).message).slice(0, 160)})`, { providerId: this.definition.id, model: options.model });
    } finally {
      try {
        await reader.cancel();
      } catch {
        // Stream already closed.
      }
    }
    const toolCalls: ToolCall[] = [...toolAcc.entries()]
      .sort(([a], [b]) => a - b)
      .map(([index, call]) => ({ id: call.id || `call_${index}`, name: call.name, arguments: parseArguments(call.args) }))
      .filter((call) => call.name);
    return {
      providerId: this.definition.id,
      model: options.model,
      text: fullText,
      toolCalls,
      finishReason: toolCalls.length && finishReason === "stop" ? "tool_calls" : finishReason,
      usage,
      latencyMs: Math.round(performance.now() - started),
    };
  }
}
