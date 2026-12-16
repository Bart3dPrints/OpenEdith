#!/usr/bin/env bun
/**
 * Credential-gated live acceptance check for free cloud AI providers and speech services.
 *
 * - Does nothing without EDITH_LIVE_CHECK=1 (or --run). It never asks for keys, prints keys,
 *   writes to the real user data directory, uses local AI models, or plays audio.
 * - Uses a temporary data directory and provider credentials from environment variables
 *   (NVIDIA_API_KEY, OPENROUTER_API_KEY, GROQ_API_KEY, OMNIROUTE_API_KEY,
 *   OPENAI_COMPATIBLE_API_KEY, OPENAI_COMPATIBLE_BASE_URL, DEEPGRAM_API_KEY, ...).
 * - Speech synthesis runs only if a cloud TTS provider is configured; generated audio is
 *   written to a silent temp file and is never played. If cloud STT is also configured, the
 *   silent file is transcribed to check the pipeline end to end.
 * - Exit codes: 0 = live chat completion verified; 1 = live check ran and failed;
 *   2 = live check not enabled / no ready provider credentials were supplied.
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { createApp } from "../app";

const ENABLED = process.env.EDITH_LIVE_CHECK === "1" || process.argv.includes("--run");

type CheckOutcome = "PASS" | "FAIL" | "UNVERIFIED" | "SKIPPED" | "BLOCKED";

interface CheckRecord {
  name: string;
  outcome: CheckOutcome;
  detail: string;
}

function record(records: CheckRecord[], name: string, outcome: CheckOutcome, detail: string): void {
  records.push({ name, outcome, detail });
  console.log(`[live] ${name}: ${outcome} — ${detail}`);
}

function brief(text: string, max = 120): string {
  return text.replace(/\s+/g, " ").trim().slice(0, max);
}

async function main(): Promise<number> {
  const baseUrl = process.env.OMNIROUTE_BASE_URL || process.env.EDITH_LIVE_GATEWAY_URL || "http://127.0.0.1:20128";
  if (!ENABLED) {
    console.log("OpenEdith live check is credential-gated and makes real network requests only when you opt in.");
    console.log("");
    console.log("This command tests free cloud AI + speech providers with a temporary local data directory.");
    console.log("It does not use local AI models, does not play audio, and does not print API keys.");
    console.log("");
    console.log("To run it, export one or more free provider credentials and enable the check:");
    console.log("  export EDITH_LIVE_CHECK=1");
    console.log("  export NVIDIA_API_KEY=...            # free NVIDIA NIM key");
    console.log("  export OPENROUTER_API_KEY=...        # free OpenRouter key (zero-price models only)");
    console.log("  export GROQ_API_KEY=...              # optional (also enables free cloud STT)");
    console.log("  export DEEPGRAM_API_KEY=...          # optional cloud STT");
    console.log("  export OPENAI_COMPATIBLE_BASE_URL=https://... # optional custom free cloud endpoint");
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
  // Stay inside the user's home so the file tools' PathGuard accepts the workspace folder,
  // and keep the app data directory separate because PathGuard blocks tool access to it.
  // The whole temporary root is removed in the finally block below.
  const scratch = mkdtempSync(join(homedir(), ".openedith-live-check-"));
  const scratchData = join(scratch, "data");
  const scratchWorkspace = join(scratch, "workspace");
  mkdirSync(scratchWorkspace, { recursive: true });
  const app = await createApp({ env, dataDir: scratchData, dbPath: ":memory:", port: 0, startScheduler: false });
  const records: CheckRecord[] = [];
  try {
    console.log("[live] OpenEdith live check (no audio playback, no local AI models, free cloud only)");
    const health = await app.services.providerRegistry.getHealth(true);
    const models = await app.services.providerRegistry.getModels(true);
    for (const provider of health) {
      console.log(`[live] provider ${provider.id}: status=${provider.status} configured=${provider.configured} detail=${provider.detail.slice(0, 160)}`);
    }
    const freeModels = models.filter((model) => model.free);
    console.log(`[live] free models discovered: ${freeModels.length}${freeModels.length > 0 ? ` (${freeModels.slice(0, 10).map((model) => model.modelKey).join(", ")}${freeModels.length > 10 ? ", …" : ""})` : ""}`);

    const ready = health.filter((provider) => provider.configured && provider.status === "online");
    if (ready.length === 0) {
      const reasons = health
        .filter((provider) => provider.configured || provider.status === "auth_error")
        .map((provider) => `${provider.id}: ${provider.status} (${provider.detail.slice(0, 120)})`);
      console.error(`[live] BLOCKED: no free cloud provider is ready. ${reasons.join(" | ") || "No credentials supplied."}`);
      console.error("[live] Nothing was tested. Set NVIDIA_API_KEY, OPENROUTER_API_KEY, GROQ_API_KEY, or configure OmniRoute with an API key.");
      return 2;
    }

    const messages = [
      { role: "system" as const, content: "This is a connectivity check for OpenEdith. Reply with exactly OPENEDITH_OK and nothing else." },
      { role: "user" as const, content: "Reply with OPENEDITH_OK" },
    ];

    // 1. Streaming chat completion through the free-only router.
    let deltas = 0;
    try {
      const response = await app.services.router.chat({
        messages,
        mode: "auto",
        maxTokens: 400,
        temperature: 0,
        timeoutMs: 45_000,
        onTextDelta: () => {
          deltas++;
        },
      });
      const text = response.text.trim();
      console.log(`[live] chat: provider=${response.providerId} model=${response.model} latencyMs=${Math.round(response.latencyMs)} streamDeltas=${deltas} attempts=${response.attempts.length} text="${brief(text, 80)}"`);
      if (!text) {
        record(records, "chat completion", "FAIL", "provider returned an empty chat completion");
        console.error("[live] FAIL: provider returned an empty chat completion.");
        return 1;
      }
      record(records, "chat completion", "PASS", `${response.providerId}:${response.model} in ${Math.round(response.latencyMs)} ms`);
      record(
        records,
        "streaming",
        deltas > 0 ? "PASS" : "UNVERIFIED",
        deltas > 0 ? `${deltas} incremental delta(s) received` : "provider answered without streaming deltas; a non-stream fallback may have been used",
      );

      // 2. Instruction following.
      try {
        const reply = await app.services.router.chat({
          messages: [
            { role: "system", content: "Follow the instruction exactly. Reply with one word only." },
            { role: "user", content: "Reply with the single word BANANA and nothing else." },
          ],
          mode: "fast",
          maxTokens: 400,
          temperature: 0,
          timeoutMs: 45_000,
        });
        const clean = reply.text.replace(/[^a-z]/gi, "").toUpperCase();
        record(
          records,
          "instruction following",
          clean === "BANANA" ? "PASS" : "FAIL",
          clean === "BANANA" ? `${reply.providerId}:${reply.model} replied exactly` : `unexpected reply "${brief(reply.text, 60)}"`,
        );
      } catch (error) {
        record(records, "instruction following", "FAIL", brief((error as Error).message, 160));
      }

      // 3. Reasoning (small deterministic arithmetic word problem).
      try {
        const reply = await app.services.router.chat({
          messages: [
            { role: "system", content: "Solve carefully and reply with only the final number." },
            { role: "user", content: "A train travels 60 km in 30 minutes at a constant speed. How many kilometres does it travel in 2 hours? Reply with only the number." },
          ],
          mode: "reasoning",
          reasoningEffort: "low",
          maxTokens: 800,
          temperature: 0,
          timeoutMs: 60_000,
        });
        const numbers: string[] = reply.text.match(/\d+/g) ?? [];
        const passed = numbers.includes("240");
        record(
          records,
          "reasoning",
          passed ? "PASS" : "FAIL",
          passed ? `${reply.providerId}:${reply.model} answered 240` : `unexpected reply "${brief(reply.text, 80)}"`,
        );
      } catch (error) {
        record(records, "reasoning", "FAIL", brief((error as Error).message, 160));
      }

      // 4. Tool calling, tool-result continuation and final answer through the agent runtime.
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
        console.log(`[live] tool answer preview: ${brief(outcome.text, 220)}`);
        record(
          records,
          "tool calling + result continuation",
          outcome.toolsUsed.includes("system_info") && outcome.status === "complete" ? "PASS" : "UNVERIFIED",
          outcome.toolsUsed.includes("system_info") && outcome.status === "complete"
            ? `completed round trip with ${outcome.toolsUsed.join(", ")} in ${outcome.steps} step(s)`
            : "the selected model did not complete a function-call round trip; not counted as a pass",
        );
      } catch (error) {
        record(records, "tool calling + result continuation", "FAIL", brief((error as Error).message, 180));
      }

      // 5. Multistep execution with two safe low-risk tools in one bounded loop.
      try {
        const outcome = await app.services.runtime.runTurn({
          turnId: "live-check-multistep-turn",
          conversationId: "live-check",
          text: `First call the system_info tool. Then call the file_list tool with path "${scratchWorkspace}" to count the entries in that folder. Report the CPU count and the number of folder entries in one short sentence.`,
          history: [],
          emit: () => undefined,
          onState: () => undefined,
        });
        const toolSet = new Set(outcome.toolsUsed);
        const multistep = toolSet.has("system_info") && toolSet.has("file_list") && outcome.status === "complete";
        record(
          records,
          "multistep execution",
          multistep ? "PASS" : "UNVERIFIED",
          `${multistep ? "both tools ran" : `toolsUsed=${outcome.toolsUsed.join(",") || "none"}`}; steps=${outcome.steps}; status=${outcome.status}`,
        );
      } catch (error) {
        record(records, "multistep execution", "FAIL", brief((error as Error).message, 180));
      }

      // 6. Model fallback is not simulated against live traffic; report it honestly.
      record(records, "model fallback", "UNVERIFIED", "not exercised against live providers; a failing provider is needed to observe real fallback");

      // 7. Silent speech pipeline: cloud TTS generates a temp file (never played); if cloud STT
      //    is configured, the same silent file is transcribed to test the full loop.
      const ttsStatus = await app.services.tts.status();
      const sttStatus = await app.services.stt.status();
      if (!ttsStatus.configured) {
        record(records, "silent speech synthesis", "SKIPPED", `no cloud TTS provider configured (${ttsStatus.detail.slice(0, 120)})`);
      } else {
        try {
          const synthesis = await app.services.tts.synthesize("OpenEdith speech pipeline check. This audio is never played.");
          const file = readFileSync(synthesis.filePath);
          record(
            records,
            "silent speech synthesis",
            file.byteLength > 0 && synthesis.playbackAllowed === false ? "PASS" : "FAIL",
            `${synthesis.provider}/${synthesis.voice} produced ${file.byteLength} bytes (${synthesis.mimeType}); playbackAllowed=${synthesis.playbackAllowed}; guardBlocked=${!synthesis.guard.audibleAllowed}`,
          );
          if (!sttStatus.configured) {
            record(records, "speech synthesis → transcription loop", "SKIPPED", `no cloud STT provider configured (${sttStatus.detail.slice(0, 120)})`);
          } else {
            try {
              const transcript = await app.services.stt.transcribe({
                audioBase64: file.toString("base64"),
                mimeType: synthesis.mimeType,
              });
              record(
                records,
                "speech synthesis → transcription loop",
                transcript.text.trim().length > 0 ? "PASS" : "FAIL",
                transcript.text.trim().length > 0
                  ? `${transcript.provider} returned "${brief(transcript.text, 100)}"`
                  : "speech provider returned an empty transcript for the synthesized audio",
              );
            } catch (error) {
              record(records, "speech synthesis → transcription loop", "FAIL", brief((error as Error).message, 160));
            }
          }
        } catch (error) {
          record(records, "silent speech synthesis", "FAIL", brief((error as Error).message, 160));
        }
      }

      const passed = records.filter((item) => item.outcome === "PASS").length;
      const failed = records.filter((item) => item.outcome === "FAIL").length;
      const unverified = records.filter((item) => item.outcome === "UNVERIFIED").length;
      const skipped = records.filter((item) => item.outcome === "SKIPPED").length;
      console.log(`[live] summary: ${passed} PASS, ${failed} FAIL, ${unverified} UNVERIFIED, ${skipped} SKIPPED`);
      if (failed > 0) {
        console.error("[live] FAIL: one or more live checks failed. See the individual results above.");
        return 1;
      }
      console.log("[live] PASS: live cloud checks completed without failures. UNVERIFIED items are not counted as passes.");
      return 0;
    } catch (error) {
      console.error(`[live] FAIL: no free cloud provider completed the chat request: ${brief((error as Error).message, 300)}`);
      return 1;
    }
  } finally {
    await app.close();
    rmSync(scratch, { recursive: true, force: true });
  }
}

const code = await main();
process.exit(code);
