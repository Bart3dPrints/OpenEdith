import type { ProviderHealth, ProviderModel } from "@openedith/contracts";
import type { Clock } from "../core/clock";
import type { Logger } from "../core/logger";
import { redactString } from "../core/redact";
import type { SecretStore } from "../security/secrets";
import { assertSafePublicUrl } from "../security/ssrf";
import { OpenAICompatibleProvider } from "./openai-compatible";
import {
  ProviderHttpError,
  type ChatOptions,
  type ChatProvider,
  type ChatResponse,
  type ModelCandidate,
  type ProviderDefinition,
  type RawModel,
} from "./types";

const MODEL_DISCOVERY_TTL_MS = 5 * 60_000;
const OMNIROUTE_ALLOWED_COMBOS = ["edith-free", "ultron-free"];
// Built-in fallback combos advertised when OmniRoute model discovery needs a key.
// Only combos known to exist belong here; edith-free is accepted when discovery lists it.
const OMNIROUTE_BUILTIN_COMBOS = ["ultron-free"];

function isNonChatModel(id: string): boolean {
  const lower = id.toLowerCase();
  return /(embed|rerank|retriev|retriever|bge-|nv-embed|e5-|clip|whisper|parakeet|riva|canary|tts|speech|audio|image|stable-diffusion|flux|sdxl|segformer|detector|ocr|deplot|kosmos|mamba.*vision|vision-encoder)/.test(lower);
}

function modelCapabilities(id: string, raw?: Record<string, unknown>): ProviderModel["capabilities"] {
  const lower = id.toLowerCase();
  const supported = Array.isArray(raw?.supported_parameters) ? (raw!.supported_parameters as unknown[]).map(String) : [];
  let tools = true;
  if (supported.length > 0) tools = supported.includes("tools");
  else if (/gemma|deepseek-r1|qwq|o1|o3|thinking|reasoner/.test(lower) && /deepseek-r1|qwq|reasoner/.test(lower)) tools = false;
  const codingStrong = /(coder|code|devstral|swe|kimi-k2|gpt-oss-120b|deepseek[-_]?v?3|qwen3[-_]?coder)/.test(lower);
  const reasoning = /(nemotron.*(ultra|super)|ultra|thinking|reason|deepseek-r1|\br1\b|\bo1\b|\bo3\b|\bo4\b|qwq|kimi-k2|glm-?5|nemotron-3)/.test(lower);
  const fast = /(lightning|flash|mini|nano|lite|instant|fast|small|\b[1-9]b\b|\b[1-3][0-9]b\b)/.test(lower);
  return {
    chat: true,
    tools,
    reasoning,
    coding: codingStrong ? "strong" : /code|coder/.test(lower) ? "basic" : "unknown",
    speed: fast ? "fast" : reasoning || codingStrong ? "slow" : "balanced",
  };
}

function openRouterOutputsText(raw?: Record<string, unknown>): boolean {
  const architecture = raw?.architecture as Record<string, unknown> | undefined;
  const modalities = architecture?.output_modalities;
  if (!Array.isArray(modalities)) return true;
  return modalities.map(String).includes("text");
}

function isOpenRouterFree(id: string, raw?: Record<string, unknown>): boolean {
  if (id.endsWith(":free")) return true;
  const pricing = raw?.pricing as Record<string, unknown> | undefined;
  if (!pricing) return false;
  const prompt = Number(pricing.prompt);
  const completion = Number(pricing.completion);
  return Number.isFinite(prompt) && Number.isFinite(completion) && prompt === 0 && completion === 0;
}

function isOmniRouteCombo(id: string): boolean {
  return OMNIROUTE_ALLOWED_COMBOS.includes(id.toLowerCase());
}

export function providerOrder(): string[] {
  return ["omniroute", "nvidia", "openrouter", "groq", "openai-compatible"];
}

export function parseModelKey(key: string): { providerId: string; modelId: string } | null {
  const index = key.indexOf(":");
  if (index <= 0 || index === key.length - 1) return null;
  return { providerId: key.slice(0, index), modelId: key.slice(index + 1) };
}

export class ProviderRegistry {
  private readonly providers = new Map<string, ChatProvider>();
  private modelCache: { at: number; models: ModelCandidate[] } | null = null;
  private healthCache = new Map<string, ProviderHealth>();
  private readonly clock: Clock;

  constructor(
    private readonly secrets: SecretStore,
    env: NodeJS.ProcessEnv = process.env,
    fetchImpl: typeof fetch = fetch,
    clock: Clock = { now: () => Date.now(), setTimeout, clearTimeout },
    private readonly logger?: Logger,
  ) {
    this.clock = clock;
    const definitions: ProviderDefinition[] = [
      {
        id: "omniroute",
        label: "OmniRoute",
        kind: "gateway",
        defaultBaseUrl: "http://127.0.0.1:20128/v1",
        keySecret: "provider.omniroute.apiKey",
        baseUrlSecret: "provider.omniroute.baseUrl",
        envBaseUrl: "OMNIROUTE_URL",
        defaultModels: [...OMNIROUTE_BUILTIN_COMBOS],
        requiresKey: false,
        freeOnly: true,
        healthUrlPath: "/api/health",
      },
      {
        id: "nvidia",
        label: "NVIDIA NIM",
        kind: "direct",
        defaultBaseUrl: "https://integrate.api.nvidia.com/v1",
        keySecret: "provider.nvidia.apiKey",
        requiresKey: true,
        freeOnly: true,
      },
      {
        id: "openrouter",
        label: "OpenRouter (free models)",
        kind: "direct",
        defaultBaseUrl: "https://openrouter.ai/api/v1",
        keySecret: "provider.openrouter.apiKey",
        requiresKey: true,
        freeOnly: true,
        headers: { "HTTP-Referer": "https://openedith.local", "X-Title": "OpenEdith" },
      },
      {
        id: "groq",
        label: "Groq (free tier)",
        kind: "direct",
        defaultBaseUrl: "https://api.groq.com/openai/v1",
        keySecret: "provider.groq.apiKey",
        requiresKey: true,
        freeOnly: true,
      },
      {
        id: "openai-compatible",
        label: "Custom free cloud endpoint",
        kind: "direct",
        defaultBaseUrl: "",
        keySecret: "provider.openai-compatible.apiKey",
        baseUrlSecret: "provider.openai-compatible.baseUrl",
        requiresKey: false,
        freeOnly: true,
      },
    ];

    for (const definition of definitions) {
      const wrappedFetch: typeof fetch =
        definition.id === "openai-compatible"
          ? (async (input, init) => {
              const raw = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
              await assertSafePublicUrl(raw);
              return fetchImpl(input, init);
            }) as typeof fetch
          : fetchImpl;
      this.providers.set(definition.id, new OpenAICompatibleProvider(definition, secrets, env, wrappedFetch));
    }
  }

  invalidate(): void {
    this.modelCache = null;
    this.healthCache.clear();
    for (const provider of this.providers.values()) provider.invalidateCaches?.();
  }

  getProvider(id: string): ChatProvider | undefined {
    return this.providers.get(id);
  }

  listProviderIds(): string[] {
    return providerOrder().filter((id) => this.providers.has(id));
  }

  private filterModels(providerId: string, raw: RawModel[]): ProviderModel[] {
    const output: ProviderModel[] = [];
    const seen = new Set<string>();
    for (const item of raw) {
      let free = true;
      if (providerId === "omniroute") {
        free = isOmniRouteCombo(item.id);
        if (!free) continue;
      } else if (providerId === "openrouter") {
        free = isOpenRouterFree(item.id, item.raw) && openRouterOutputsText(item.raw);
        if (!free) continue;
      } else if (providerId === "nvidia" || providerId === "groq") {
        if (isNonChatModel(item.id)) continue;
      } else if (providerId === "openai-compatible") {
        if (isNonChatModel(item.id)) continue;
      }
      if (!item.id || seen.has(item.id)) continue;
      seen.add(item.id);
      output.push({
        providerId,
        id: item.id,
        label: item.id,
        contextLength: typeof item.raw?.context_length === "number" ? item.raw.context_length : undefined,
        free,
        capabilities: modelCapabilities(item.id, item.raw),
        source: providerId === "omniroute" ? "combo" : "discovered",
      });
    }
    return output;
  }

  async refreshModels(force = false): Promise<ModelCandidate[]> {
    const all: ModelCandidate[] = [];
    for (const providerId of providerOrder()) {
      const provider = this.providers.get(providerId);
      if (!provider) continue;
      let configured = false;
      try {
        configured = await provider.isConfigured();
      } catch {
        configured = false;
      }
      if (!configured) {
        if (providerId === "omniroute") {
          // The gateway is local; keep its free combos visible so failures surface as real provider errors.
          for (const combo of provider.definition.defaultModels ?? []) {
            all.push(this.toCandidate({ providerId, id: combo, label: combo, free: true, capabilities: modelCapabilities(combo), source: "combo" }));
          }
        }
        continue;
      }
      try {
        const raw = await provider.listModels(force);
        const filtered = this.filterModels(providerId, raw);
        if (providerId === "omniroute") {
          const present = new Set(filtered.map((model) => model.id.toLowerCase()));
          for (const combo of provider.definition.defaultModels ?? []) {
            if (!present.has(combo.toLowerCase())) {
              filtered.push({ providerId, id: combo, label: combo, free: true, capabilities: modelCapabilities(combo), source: "combo" });
            }
          }
        }
        all.push(...filtered.map((model) => this.toCandidate(model)));
      } catch (error) {
        this.logger?.warn("model discovery failed", { providerId, code: error instanceof ProviderHttpError ? error.code : "error" });
        if (providerId === "omniroute") {
          for (const combo of provider.definition.defaultModels ?? []) {
            all.push(this.toCandidate({ providerId, id: combo, label: combo, free: true, capabilities: modelCapabilities(combo), source: "combo" }));
          }
        }
      }
    }
    const order = new Map(providerOrder().map((id, index) => [id, index]));
    all.sort((a, b) => (order.get(a.providerId) ?? 99) - (order.get(b.providerId) ?? 99) || a.id.localeCompare(b.id));
    this.modelCache = { at: this.clock.now(), models: all };
    return [...all];
  }

  private toCandidate(model: ProviderModel): ModelCandidate {
    return { ...model, modelKey: `${model.providerId}:${model.id}` };
  }

  async getModels(force = false): Promise<ModelCandidate[]> {
    if (force) return this.refreshModels(true);
    if (this.modelCache && this.clock.now() - this.modelCache.at < MODEL_DISCOVERY_TTL_MS) return [...this.modelCache.models];
    return this.refreshModels(false);
  }

  async getHealth(force = false): Promise<ProviderHealth[]> {
    const results: ProviderHealth[] = [];
    for (const providerId of providerOrder()) {
      const provider = this.providers.get(providerId);
      if (!provider) continue;
      if (!force && this.healthCache.has(providerId)) {
        const cached = this.healthCache.get(providerId)!;
        if (this.clock.now() - Date.parse(cached.lastCheckedAt) < 15_000) {
          results.push({ ...cached });
          continue;
        }
      }
      const health = await provider.checkHealth();
      this.healthCache.set(providerId, health);
      results.push(health);
    }
    return results;
  }

  async chat(providerId: string, model: string, options: Omit<ChatOptions, "model">): Promise<ChatResponse> {
    const provider = this.providers.get(providerId);
    if (!provider) throw new ProviderHttpError("unknown_provider", `Unknown provider: ${providerId}`);
    const models = await this.getModels();
    const allowed = models.some((m) => m.providerId === providerId && m.id === model && m.free);
    if (!allowed) {
      throw new ProviderHttpError("model_not_allowed", `Model ${providerId}:${model} is not in the free-only catalog. Refresh model discovery or choose another model.`, {
        providerId,
        model,
      });
    }
    return provider.chat({ ...options, model });
  }

  describeSecrets(): string {
    return redactString(this.secrets.describe());
  }
}
