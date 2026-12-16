import type { ChatMessage } from "@openedith/contracts";
import type { Clock } from "../core/clock";
import type { Logger } from "../core/logger";
import { redactString } from "../core/redact";
import { parseModelKey, ProviderRegistry } from "./registry";
import { ProviderHttpError, type ModelCandidate, type RouterRequest, type RouterResponse } from "./types";

type RoutingMode = NonNullable<RouterRequest["mode"]>;

interface RoutePlan {
  mode: RoutingMode;
  candidates: ModelCandidate[];
  reason: string;
}

const CODING_PATTERN = /\b(code|coding|bug|debug|function|class|refactor|typescript|javascript|python|rust|sql|api|compile|test|regex|script|implement|programming)\b/i;
const REASONING_PATTERN = /\b(analy[sz]e|compare|plan|research|explain why|evaluate|strategy|architecture|trade-?offs?|investigate|diagnose|design|prove|reason|step by step|think through)\b/i;
const ACTION_PATTERN = /\b(open|launch|create|make|find|search|look up|check|send|write|read|run|execute|schedule|remind|remember|forget|organi[sz]e|list|copy|move|delete|email|calendar|screenshot|clipboard|install|switch|browse|download|summari[sz]e|draft|monitor)\b/i;
const WEB_RESEARCH_PATTERN = /\b(search (?:the )?(?:web|internet|online)|web search|google|look (?:it |this |that )?up(?: online)?|research|internet|online|websites?|sources|latest news|current (?:news|information|events)|browse the web|compare sources|find (?:documents|articles|information) (?:online|on the web))\b/i;
const COMPUTER_OBJECT_PATTERN = /\b(app|apps|application|applications|window|windows|desktop|finder|terminal|powershell|shell|file|files|folder|folders|directory|directories|screen|screenshot|computer|mouse|keyboard|click|scroll|type into|minimi[sz]e|maximi[sz]e|resize|quit|close|safari|chrome|firefox|edge|notes|reminders|messages|slack|vscode|visual studio code|word|excel|powerpoint|teams|zoom)\b/i;
const COMPUTER_VERB_PATTERN = /\b(open|launch|close|quit|switch|activate|click|type|scroll|move|drag|resize|minimi[sz]e|maximi[sz]e|organi[sz]e|search|find|create|read)\b/i;
const SIMPLE_PATTERN = /^\s*(hi|hello|hey|thanks|thank you|good morning|good evening|how are you|what time is it|what'?s up)\b[\s!.?]*$/i;

export type TaskKind = "simple" | "coding" | "reasoning" | "web_research" | "computer_control" | "action" | "general";

function lastUserText(messages: ChatMessage[]): string {
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i]!.role === "user") return messages[i]!.content ?? "";
  }
  return "";
}

export function classifyIntent(text: string, toolsAvailable: boolean): { kind: TaskKind; mode: RoutingMode; reason: string } {
  if (SIMPLE_PATTERN.test(text)) return { kind: "simple", mode: "fast", reason: "Simple request" };
  if (CODING_PATTERN.test(text)) return { kind: "coding", mode: "coding", reason: "Coding request" };
  if (toolsAvailable && WEB_RESEARCH_PATTERN.test(text)) return { kind: "web_research", mode: "tools", reason: "Web research request" };
  if (toolsAvailable && COMPUTER_VERB_PATTERN.test(text) && COMPUTER_OBJECT_PATTERN.test(text)) {
    return { kind: "computer_control", mode: "tools", reason: "Computer-control request" };
  }
  if (REASONING_PATTERN.test(text) || text.length > 400) return { kind: "reasoning", mode: "reasoning", reason: "Reasoning-heavy request" };
  if (toolsAvailable && ACTION_PATTERN.test(text)) return { kind: "action", mode: "tools", reason: "Action/tool request" };
  return { kind: "general", mode: "balanced", reason: "General request" };
}

export function classifyTask(messages: ChatMessage[], requestedMode: RoutingMode, toolsAvailable: boolean): { mode: RoutingMode; reason: string } {
  if (requestedMode !== "auto") return { mode: requestedMode, reason: `Requested routing mode: ${requestedMode}` };
  const intent = classifyIntent(lastUserText(messages), toolsAvailable);
  return { mode: intent.mode, reason: intent.reason };
}

interface PerformanceEntry {
  samples: number;
  successes: number;
  emaLatencyMs: number;
  consecutiveFailures: number;
  lastUsedAt: number;
}

/**
 * Bounded in-memory model performance memory. It starts neutral: a model needs at least
 * two observations before its success rate or latency changes routing scores, so a new
 * model is never penalised for being new. No data leaves this process.
 */
export class ModelPerformanceTracker {
  private readonly entries = new Map<string, PerformanceEntry>();

  constructor(private readonly maxEntries = 100) {}

  record(modelKey: string, sample: { ok: boolean; latencyMs: number; at: number }): void {
    const existing = this.entries.get(modelKey);
    const entry: PerformanceEntry = existing ?? { samples: 0, successes: 0, emaLatencyMs: 0, consecutiveFailures: 0, lastUsedAt: sample.at };
    entry.samples += 1;
    if (sample.ok) {
      entry.successes += 1;
      entry.consecutiveFailures = 0;
      if (sample.latencyMs > 0) {
        entry.emaLatencyMs = entry.emaLatencyMs === 0 ? sample.latencyMs : entry.emaLatencyMs * 0.7 + sample.latencyMs * 0.3;
      }
    } else {
      entry.consecutiveFailures += 1;
    }
    entry.lastUsedAt = sample.at;
    this.entries.set(modelKey, entry);
    if (this.entries.size > this.maxEntries) {
      let oldestKey: string | null = null;
      let oldestAt = Number.POSITIVE_INFINITY;
      for (const [key, value] of this.entries) {
        if (value.lastUsedAt < oldestAt) {
          oldestAt = value.lastUsedAt;
          oldestKey = key;
        }
      }
      if (oldestKey && oldestKey !== modelKey) this.entries.delete(oldestKey);
    }
  }

  adjustment(modelKey: string): number {
    const entry = this.entries.get(modelKey);
    if (!entry || entry.samples < 2) return 0;
    let adjustment = (entry.successes / entry.samples - 0.5) * 8;
    if (entry.emaLatencyMs > 0) {
      if (entry.emaLatencyMs < 2500) adjustment += 1.5;
      else if (entry.emaLatencyMs > 15_000) adjustment -= 2;
    }
    if (entry.consecutiveFailures >= 2) adjustment -= 6;
    return Math.max(-8, Math.min(8, adjustment));
  }

  snapshot(modelKey: string): PerformanceEntry | undefined {
    const entry = this.entries.get(modelKey);
    return entry ? { ...entry } : undefined;
  }

  size(): number {
    return this.entries.size;
  }
}

function scoreCandidate(model: ModelCandidate, mode: RoutingMode, options: { perfAdjustment?: number; preferred?: boolean } = {}): number {
  let score = options.perfAdjustment ?? 0;
  // Keep the same model for follow-up turns in the same mode unless another model is clearly better.
  if (options.preferred) score += 25;
  const caps = model.capabilities;
  if (mode === "fast") {
    if (caps.speed === "fast") score += 12;
    if (caps.speed === "slow") score -= 4;
    if (!caps.reasoning) score += 2;
  } else if (mode === "reasoning") {
    if (caps.reasoning) score += 12;
    if (caps.coding === "strong") score += 2;
    if (caps.speed === "slow") score += 1;
  } else if (mode === "coding") {
    if (caps.coding === "strong") score += 14;
    else if (caps.coding === "basic") score += 6;
    if (caps.tools) score += 4;
    if (caps.reasoning) score += 3;
  } else if (mode === "tools") {
    if (caps.tools) score += 14;
    else score -= 20;
    if (caps.reasoning) score += 4;
    if (caps.speed === "fast") score += 2;
  } else {
    if (caps.tools) score += 4;
    if (caps.speed === "balanced") score += 4;
    if (caps.speed === "fast") score += 2;
    if (caps.reasoning) score += 2;
  }
  if (model.providerId === "omniroute") {
    score += 5;
    if (model.id === "edith-free") score += 4;
    else if (model.id === "ultron-free") score += 2;
  } else if (model.providerId === "nvidia") score += 3;
  else if (model.providerId === "openrouter") score += 2;
  else if (model.providerId === "groq") score += 1;
  if (!caps.tools && mode === "tools") score -= 30;
  return score;
}

export class ModelRouter {
  private cooldowns = new Map<string, number>();
  private readonly performance = new ModelPerformanceTracker();
  private readonly lastSelections = new Map<string, { modelKey: string; mode: RoutingMode }>();

  constructor(
    private readonly registry: ProviderRegistry,
    private readonly clock: Clock,
    private readonly logger?: Logger,
  ) {}

  private sessionKey(request: RouterRequest): string {
    return request.sessionKey && request.sessionKey.trim() ? request.sessionKey.trim().slice(0, 200) : "__default__";
  }

  private rememberSelection(sessionKey: string, modelKey: string, mode: RoutingMode): void {
    this.lastSelections.delete(sessionKey);
    this.lastSelections.set(sessionKey, { modelKey, mode });
    while (this.lastSelections.size > 100) {
      const oldest = this.lastSelections.keys().next().value;
      if (oldest === undefined) break;
      this.lastSelections.delete(oldest);
    }
  }

  performanceSnapshot(modelKey: string) {
    return this.performance.snapshot(modelKey);
  }

  private isCooling(modelKey: string): boolean {
    const until = this.cooldowns.get(modelKey);
    if (!until) return false;
    if (until <= this.clock.now()) {
      this.cooldowns.delete(modelKey);
      return false;
    }
    return true;
  }

  private setCooldown(modelKey: string, error: ProviderHttpError): void {
    const now = this.clock.now();
    if (error.code === "cancelled" || error.code === "timeout") return;
    let ms = 30_000;
    if (error.code === "rate_limited") ms = error.options.retryAfterMs ?? 60_000;
    else if (error.code === "auth_error") ms = 5 * 60_000;
    else if (error.code === "model_not_found" || error.code === "model_not_allowed") ms = 10 * 60_000;
    else if (error.code === "unconfigured") ms = 0;
    if (ms > 0) this.cooldowns.set(modelKey, now + Math.min(ms, 15 * 60_000));
  }

  async plan(request: RouterRequest): Promise<RoutePlan> {
    const modeRequested = request.mode ?? "auto";
    const classified = classifyTask(request.messages, modeRequested, Boolean(request.tools?.length));
    let models = await this.registry.getModels();
    if (models.length === 0) models = await this.registry.getModels(true);
    const freeModels = models.filter((model) => model.free);
    if (freeModels.length === 0) {
      throw new ProviderHttpError("no_free_models", "No free cloud models are available. Configure NVIDIA, OpenRouter, Groq, OmniRoute, or a custom free cloud endpoint.");
    }

    if (classified.mode === "manual") {
      const parsed = parseModelKey(request.manualModel ?? "");
      if (!parsed) throw new ProviderHttpError("manual_model_required", "Manual routing requires a Provider:model selection in settings.");
      const match = freeModels.find((model) => model.providerId === parsed.providerId && model.id === parsed.modelId);
      if (!match) throw new ProviderHttpError("manual_model_unavailable", `Selected model ${request.manualModel} is not in the free-only catalog. Refresh models or select another.`);
      return { mode: "manual", candidates: [match], reason: `Manual model: ${match.id}` };
    }

    const effectiveMode = classified.mode === "auto" ? "balanced" : classified.mode;
    const usable = freeModels.filter((model) => !this.isCooling(model.modelKey));
    const pool = usable.length > 0 ? usable : freeModels;
    const previous = this.lastSelections.get(this.sessionKey(request));
    const preferredKey = previous && previous.mode === effectiveMode ? previous.modelKey : undefined;
    const score = (model: ModelCandidate) =>
      scoreCandidate(model, effectiveMode, {
        perfAdjustment: this.performance.adjustment(model.modelKey),
        preferred: preferredKey !== undefined && model.modelKey === preferredKey,
      });
    const candidates = [...pool].sort((a, b) => score(b) - score(a) || a.modelKey.localeCompare(b.modelKey));
    // Bound fallback depth so a broken setup fails fast with a useful error.
    const limited = candidates.slice(0, 8);
    const toolCapable = effectiveMode === "tools" ? limited.filter((m) => m.capabilities.tools) : limited;
    const finalCandidates = toolCapable.length > 0 ? toolCapable : limited;
    return {
      mode: effectiveMode,
      candidates: finalCandidates,
      reason: `${classified.reason} · ${effectiveMode} routing`,
    };
  }

  async chat(request: RouterRequest): Promise<RouterResponse> {
    const plan = await this.plan(request);
    const attempts: RouterResponse["attempts"] = [];
    const failures: string[] = [];
    let lastError: ProviderHttpError | null = null;

    for (const candidate of plan.candidates) {
      if (request.signal?.aborted) throw new ProviderHttpError("cancelled", "Request cancelled");
      request.onModelSelected?.({ providerId: candidate.providerId, modelId: candidate.id, label: candidate.modelKey });
      let deltaSeen = false;
      const wrappedOnDelta = request.onTextDelta
        ? (delta: string, full: string) => {
            deltaSeen = true;
            request.onTextDelta!(delta, full);
          }
        : undefined;
      try {
        const response = await this.registry.chat(candidate.providerId, candidate.id, {
          messages: request.messages,
          tools: request.tools,
          toolChoice: request.tools?.length ? "auto" : undefined,
          reasoningEffort: request.reasoningEffort,
          signal: request.signal,
          onTextDelta: wrappedOnDelta,
          maxTokens: request.maxTokens,
          temperature: request.temperature,
          timeoutMs: request.timeoutMs,
        });
        this.cooldowns.delete(candidate.modelKey);
        this.performance.record(candidate.modelKey, { ok: true, latencyMs: response.latencyMs, at: this.clock.now() });
        this.rememberSelection(this.sessionKey(request), candidate.modelKey, plan.mode);
        attempts.push({ providerId: candidate.providerId, modelId: candidate.id, ok: true, latencyMs: response.latencyMs });
        if (attempts.length > 1) {
          this.logger?.info("provider fallback succeeded", { model: candidate.modelKey, attempts: attempts.length });
        }
        return { ...response, attempts, routeReason: plan.reason };
      } catch (error) {
        const providerError =
          error instanceof ProviderHttpError
            ? error
            : new ProviderHttpError("provider_error", redactString((error as Error).message || "Provider error"), { providerId: candidate.providerId, model: candidate.id });
        lastError = providerError;
        this.setCooldown(candidate.modelKey, providerError);
        if (providerError.code !== "cancelled" && providerError.code !== "timeout") {
          this.performance.record(candidate.modelKey, { ok: false, latencyMs: 0, at: this.clock.now() });
        }
        attempts.push({ providerId: candidate.providerId, modelId: candidate.id, ok: false, code: providerError.code, latencyMs: 0 });
        failures.push(`${candidate.modelKey}: ${providerError.message.slice(0, 180)}`);
        this.logger?.warn("model attempt failed", { model: candidate.modelKey, code: providerError.code });
        if (providerError.code === "cancelled" || request.signal?.aborted) throw providerError;
        // Once tokens have streamed to the user, silently switching models would create a mixed reply.
        if (deltaSeen) throw providerError;
        request.onFallback?.({ providerId: candidate.providerId, modelId: candidate.id, code: providerError.code, message: providerError.message });
      }
    }

    throw new ProviderHttpError(
      "all_providers_failed",
      `All eligible free cloud models failed. ${failures.slice(-3).join(" | ") || lastError?.message || "No provider responded."}`,
      { providerId: lastError?.options.providerId },
    );
  }
}
