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

const CODING_PATTERN = /\b(code|coding|bug|debug|function|class|refactor|typescript|javascript|python|rust|sql|api|compile|test|regex|script)\b/i;
const REASONING_PATTERN = /\b(analy[sz]e|compare|plan|research|explain why|evaluate|strategy|architecture|trade-?offs?|investigate|diagnose|design|prove|reason)\b/i;
const ACTION_PATTERN = /\b(open|launch|create|make|find|search|look up|check|send|write|read|run|execute|schedule|remind|remember|forget|organi[sz]e|list|copy|move|delete|email|calendar|screenshot|clipboard|install|switch)\b/i;
const SIMPLE_PATTERN = /^\s*(hi|hello|hey|thanks|thank you|good morning|good evening|how are you|what time is it|what'?s up)\b[\s!.?]*$/i;

function lastUserText(messages: ChatMessage[]): string {
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i]!.role === "user") return messages[i]!.content ?? "";
  }
  return "";
}

export function classifyTask(messages: ChatMessage[], requestedMode: RoutingMode, toolsAvailable: boolean): { mode: RoutingMode; reason: string } {
  if (requestedMode !== "auto") return { mode: requestedMode, reason: `Requested routing mode: ${requestedMode}` };
  const text = lastUserText(messages);
  if (SIMPLE_PATTERN.test(text)) return { mode: "fast", reason: "Simple request" };
  if (CODING_PATTERN.test(text)) return { mode: "coding", reason: "Coding keywords detected" };
  if (REASONING_PATTERN.test(text) || text.length > 400) return { mode: "reasoning", reason: "Reasoning-heavy request" };
  if (toolsAvailable && ACTION_PATTERN.test(text)) return { mode: "tools", reason: "Action/tool request" };
  return { mode: "balanced", reason: "General request" };
}

function scoreCandidate(model: ModelCandidate, mode: RoutingMode): number {
  let score = 0;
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

  constructor(
    private readonly registry: ProviderRegistry,
    private readonly clock: Clock,
    private readonly logger?: Logger,
  ) {}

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
    const candidates = [...pool].sort((a, b) => scoreCandidate(b, effectiveMode) - scoreCandidate(a, effectiveMode) || a.modelKey.localeCompare(b.modelKey));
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
