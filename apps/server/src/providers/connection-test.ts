import type { ChatMessage } from "@openedith/contracts";
import { errorCode, errorMessage } from "../core/errors";
import { redactString } from "../core/redact";
import { parseModelKey, type ProviderRegistry } from "./registry";
import type { ModelRouter } from "./router";
import { ProviderHttpError } from "./types";

export interface ConnectionTestResult {
  ok: boolean;
  /** True only when the model returned the expected marker, proving a full round trip. */
  verified: boolean;
  model?: string;
  latencyMs?: number;
  textPreview?: string;
  error?: { code: string; message: string };
}

export function isMarkerReply(text: string): boolean {
  // Accept only the marker itself (optionally wrapped in code fences/quotes/punctuation), never a
  // sentence that merely mentions it such as "I cannot say OPENEDITH_OK".
  const unfenced = text.trim().replace(/^```[a-z0-9_-]*\s*/i, "").replace(/```$/, "").trim();
  const core = unfenced.replace(/^["'`*_]+/, "").replace(/["'`*_.!]+$/, "").trim();
  return core.toUpperCase() === "OPENEDITH_OK";
}

/**
 * Real end-to-end connectivity check: asks a free cloud model to reply with
 * OPENEDITH_OK. It never treats a saved API key, a dashboard load or a gateway health
 * endpoint as proof of a working model connection. No secrets are logged.
 */
export async function testProviderConnection(
  deps: { registry: ProviderRegistry; router: ModelRouter },
  options: { providerId?: string; model?: string } = {},
): Promise<ConnectionTestResult> {
  const messages: ChatMessage[] = [
    { role: "system", content: "This is a connectivity test for OpenEdith. Reply with exactly OPENEDITH_OK and nothing else." },
    { role: "user", content: "Reply with OPENEDITH_OK" },
  ];
  // Reasoning models can spend the first tokens on hidden reasoning; allow enough room
  // for the visible marker so an empty completion means a real failure, not truncation.
  const chatOptions = { messages, maxTokens: 320, temperature: 0, timeoutMs: 30_000 } as const;

  try {
    if (options.model && !options.providerId) {
      const parsed = options.model.includes(":") ? parseModelKey(options.model) : null;
      const providerId = parsed?.providerId ?? "omniroute";
      const modelId = parsed?.modelId ?? options.model;
      const response = await deps.registry.chat(providerId, modelId, chatOptions);
      return finish(response.providerId, response.model, response.text, response.latencyMs);
    }

    if (options.providerId) {
      const providerId = options.providerId;
      const candidates = options.model
        ? [{ providerId, id: options.model }]
        : (await deps.registry.getModels())
            .filter((candidate) => candidate.providerId === providerId && candidate.free)
            .slice(0, 3);
      if (candidates.length === 0) {
        return {
          ok: false,
          verified: false,
          error: { code: "no_free_models", message: `No free model is available for provider ${providerId}. Add credentials, refresh the catalog, or check the gateway.` },
        };
      }
      let lastError: ConnectionTestResult["error"];
      for (const candidate of candidates) {
        try {
          const response = await deps.registry.chat(providerId, candidate.id, chatOptions);
          return finish(response.providerId, response.model, response.text, response.latencyMs);
        } catch (error) {
          lastError = {
            code: error instanceof ProviderHttpError ? error.code : errorCode(error, "provider_test_failed"),
            message: redactString(errorMessage(error)).slice(0, 400) || "The provider test failed.",
          };
        }
      }
      return { ok: false, verified: false, error: lastError ?? { code: "provider_test_failed", message: "The provider test failed." } };
    }

    const response = await deps.router.chat({ ...chatOptions, mode: "auto" });
    return finish(response.providerId, response.model, response.text, response.latencyMs);
  } catch (error) {
    return {
      ok: false,
      verified: false,
      error: {
        code: error instanceof ProviderHttpError ? error.code : errorCode(error, "provider_test_failed"),
        message: redactString(errorMessage(error)).slice(0, 400) || "The provider test failed.",
      },
    };
  }
}

function finish(providerId: string, model: string, text: string, latencyMs: number): ConnectionTestResult {
  const trimmed = text.trim();
  if (!trimmed) {
    return {
      ok: false,
      verified: false,
      model: `${providerId}:${model}`,
      latencyMs: Math.round(latencyMs),
      error: { code: "empty_completion", message: "The model returned an empty response." },
    };
  }
  const verified = isMarkerReply(trimmed);
  return {
    ok: true,
    verified,
    model: `${providerId}:${model}`,
    latencyMs: Math.round(latencyMs),
    textPreview: trimmed.slice(0, 200),
  };
}
