#!/usr/bin/env bun
/**
 * Credential-gated live acceptance check for free cloud chat providers.
 *
 * - Does nothing without EDITH_LIVE_CHECK=1 (or --run). It never asks for keys, prints keys,
 *   writes to the real user data directory, uses local AI models, or touches audio.
 * - Uses a temporary data directory and an in-memory secret store that reads provider keys
 *   from environment variables (NVIDIA_API_KEY, OPENROUTER_API_KEY, GROQ_API_KEY,
 *   OMNIROUTE_API_KEY, OPENAI_COMPATIBLE_API_KEY, OPENAI_COMPATIBLE_BASE_URL, ...).
 * - Exit codes: 0 = live chat completion verified; 1 = live check ran and failed;
 *   2 = live check not enabled / no provider credentials were supplied.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "../app";

const ENABLED = process.env.EDITH_LIVE_CHECK === "1" || process.argv.includes("--run");

async function main(): Promise<number> {
  const baseUrl = process.env.OMNIROUTE_BASE_URL || process.env.EDITH_LIVE_GATEWAY_URL || "http://127.0.0.1:20128";
  if (!ENABLED) {
    console.log("OpenEdith live check is credential-gated and makes real network requests only when you opt in.");
    console.log("");
    console.log("This command tests free cloud chat providers with a temporary local data directory.");
    console.log("It does not use local AI models, does not play audio, and does not print API keys.");
    console.log("");
    console.log("To run it, export one or more free provider credentials and enable the check:");
    console.log("  export EDITH_LIVE_CHECK=1");
    console.log("  export NVIDIA_API_KEY=...            # free NVIDIA NIM key");
    console.log("  export OPENROUTER_API_KEY=...        # free OpenRouter key (zero-price models only)");
    console.log("  export GROQ_API_KEY=...              # optional");
    console.log(`  export OMNIROUTE_BASE_URL=${baseUrl}  # optional; set OMNIROUTE_API_KEY if your gateway needs it`);
    console.log("  bun run acceptance:live");
    return 2;
  }

  const env: NodeJS.ProcessEnv = {
    ...process.env,
    EDITH_ENV: "test",
    EDITH_DEV_MODE: "1",
    EDITH_DATA_DIR: ":memory:",
  };
  const scratch = mkdtempSync(join(tmpdir(), "openedith-live-check-"));
  const app = await createApp({ env, dataDir: scratch, dbPath: ":memory:", port: 0, startScheduler: false });
  try {
    console.log("[live] OpenEdith live check (no audio, no local AI models, free cloud only)");
    const health = await app.services.providerRegistry.getHealth(true);
    const models = await app.services.providerRegistry.getModels(true);
    const configured = health.filter((provider) => provider.configured);
    console.log(`[live] providers configured: ${configured.map((provider) => `${provider.id}=${provider.status}`).join(", ") || "none"}`);
    for (const provider of health) {
      console.log(`[live] provider ${provider.id}: status=${provider.status} configured=${provider.configured} detail=${provider.detail.slice(0, 140)}`);
    }
    const freeModels = models.filter((model) => model.free);
    console.log(`[live] free models discovered: ${freeModels.length}${freeModels.length > 0 ? ` (${freeModels.slice(0, 8).map((model) => model.modelKey).join(", ")})` : ""}`);
    if (configured.length === 0) {
      console.error("[live] BLOCKED: no free cloud provider credential is configured. Nothing was tested. Set NVIDIA_API_KEY, OPENROUTER_API_KEY, GROQ_API_KEY, or a gateway URL.");
      return 2;
    }

    // 1. Streaming chat completion through the free-only router.
    let deltas = 0;
    const messages = [
      { role: "system" as const, content: "This is a connectivity check for OpenEdith. Reply with exactly OPENEDITH_OK and nothing else." },
      { role: "user" as const, content: "Reply with OPENEDITH_OK" },
    ];
    try {
      const response = await app.services.router.chat({
        messages,
        mode: "auto",
        maxTokens: 24,
        temperature: 0,
        timeoutMs: 45_000,
        onTextDelta: () => {
          deltas++;
        },
      });
      const text = response.text.trim();
      console.log(`[live] chat: provider=${response.providerId} model=${response.model} latencyMs=${Math.round(response.latencyMs)} streamDeltas=${deltas} attempts=${response.attempts.length} text="${text.slice(0, 80)}"`);
      if (!text) {
        console.error("[live] FAIL: provider returned an empty chat completion.");
        return 1;
      }
      console.log(`[live] PASS: live cloud chat completion succeeded via ${response.providerId}:${response.model}.`);
      console.log("[live] STREAMING: " + (deltas > 0 ? "PASS (incremental deltas received)" : "UNVERIFIED (provider answered without streaming deltas; non-stream fallback may have been used)"));

      // 2. Tool calling and tool-result continuation through the agent runtime.
      try {
        const outcome = await app.services.runtime.runTurn({
          turnId: "live-check-tool-turn",
          conversationId: "live-check",
          text: "Use the system_info tool to read the operating system platform and CPU count, then report both in one short sentence.",
          history: [],
          emit: () => undefined,
          onState: () => undefined,
        });
        console.log(`[live] tool loop: status=${outcome.status} model=${outcome.model ?? "unknown"} toolsUsed=${outcome.toolsUsed.join(",") || "none"} steps=${outcome.steps} error=${outcome.error?.code ?? "none"}`);
        console.log(`[live] tool answer preview: ${outcome.text.replace(/\s+/g, " ").slice(0, 220)}`);
        if (outcome.toolsUsed.includes("system_info") && outcome.status === "complete") {
          console.log("[live] TOOL CALLING: PASS (function call, tool result continuation, and final answer completed)");
        } else {
          console.log("[live] TOOL CALLING: UNVERIFIED for this provider/model (the selected model did not complete a function-call round trip). This is not counted as a pass.");
        }
      } catch (error) {
        console.log(`[live] TOOL CALLING: FAIL (${(error as Error).message.slice(0, 180)})`);
      }
      return 0;
    } catch (error) {
      console.error(`[live] FAIL: no free cloud provider completed the chat request: ${(error as Error).message.slice(0, 300)}`);
      return 1;
    }
  } finally {
    await app.close();
    rmSync(scratch, { recursive: true, force: true });
  }
}

const code = await main();
process.exit(code);
