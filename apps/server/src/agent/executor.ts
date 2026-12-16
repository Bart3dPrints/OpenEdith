import type { ToolCall, ToolResult } from "@openedith/contracts";
import type { ZodIssue } from "zod";
import type { Clock } from "../core/clock";
import { errorMessage } from "../core/errors";
import type { Logger } from "../core/logger";
import { redactArgs, redactString } from "../core/redact";
import { actionFingerprint } from "../security/permissions";
import type { PermissionManager } from "../security/permissions";
import type { SettingsService } from "../settings/service";
import type { AppDatabase } from "../storage/database";
import { currentPlatform } from "../tools/platform";
import type { ToolRegistry } from "../tools/registry";
import type { ToolContext, ToolDefinition } from "../tools/types";
import { blocked, fail } from "../tools/types";
import { ToolResultSchema } from "./validation";

export class ToolExecutor {
  private activeTools = new Set<string>();

  getActiveTools(): string[] {
    return [...this.activeTools];
  }

  constructor(
    private readonly registry: ToolRegistry,
    private readonly permissions: PermissionManager,
    private readonly settings: SettingsService,
    private readonly db: AppDatabase,
    private readonly clock: Clock,
    private readonly logger?: Logger,
  ) {}

  async execute(call: ToolCall, baseCtx: Omit<ToolContext, "callId">): Promise<ToolResult> {
    const started = performance.now();
    const tool = this.registry.get(call.name) as ToolDefinition<any> | undefined;
    const ctx: ToolContext = { ...baseCtx, callId: call.id };
    const finish = (result: ToolResult): ToolResult => {
      const final: ToolResult = { ...result, durationMs: Math.round(performance.now() - started) };
      this.db.recordToolRun(ctx.turnId, call.name, redactArgs(call.arguments ?? {}), final);
      this.permissions.recordDecision(ctx.turnId, call.name, tool?.risk ?? "low", final.ok ? final.status : `${final.status}:${final.error?.code ?? "error"}`);
      this.db.addAudit({
        at: new Date(this.clock.now()).toISOString(),
        actor: "agent",
        action: "tool.completed",
        tool: call.name,
        risk: tool?.risk,
        outcome: final.ok ? final.status : `${final.status}:${final.error?.code ?? "error"}`,
        detail: final.summary.slice(0, 300),
      });
      this.logger?.info("tool completed", { tool: call.name, ok: final.ok, status: final.status, ms: final.durationMs, code: final.error?.code });
      return final;
    };

    if (!tool) {
      return finish(fail("unknown_tool", `Tool “${call.name}” is not available in this build. Do not invent its result.`));
    }
    const platform = currentPlatform();
    if (!tool.platforms.includes("all") && !tool.platforms.includes(platform as "darwin" | "win32" | "linux")) {
      return finish(blocked("unsupported_platform", `Tool “${tool.id}” is not supported on ${platform}.`));
    }
    if (ctx.signal?.aborted) return finish(fail("cancelled", "The request was cancelled before this tool ran."));

    // 1. Validate arguments before any permission check or execution.
    const parsed = tool.schema.safeParse(call.arguments ?? {});
    if (!parsed.success) {
      const issues = parsed.error.issues.map((issue: ZodIssue) => `${issue.path.map(String).join(".") || "arguments"}: ${issue.message}`).slice(0, 8);
      return finish({
        ...fail("invalid_arguments", `Tool arguments were rejected by schema validation: ${issues.join("; ")}`, "failed", { issues }),
      });
    }
    const args = parsed.data;

    // 2. Tool-specific preconditions (e.g. screen awareness, dangerous commands).
    const settings = this.settings.get();
    const precheck = tool.precheck?.(args, settings);
    if (precheck && !precheck.ok) {
      return finish(blocked(precheck.code ?? "precondition_failed", precheck.message ?? "Tool precondition failed."));
    }

    // 3. Permission decision.
    const descriptor = this.registry.descriptor(tool);
    const decision = this.permissions.evaluate({ id: descriptor.id, risk: descriptor.risk, requiresApproval: descriptor.requiresApproval }, args);
    if (decision.action === "deny") {
      return finish(blocked("tool_policy_denied", `Tool “${tool.id}” is disabled by policy. ${decision.reason}`));
    }
    if (decision.action === "ask") {
      const { title, summary } = tool.summarize(args);
      ctx.onState("awaiting_confirmation");
      const fingerprint = actionFingerprint(tool.id, args);
      const approval = await this.permissions.approvals.request({
        turnId: ctx.turnId,
        tool: tool.id,
        title,
        summary,
        arguments: args,
        risk: descriptor.risk,
        fingerprint,
        signal: ctx.signal,
        onCreated: (record) => ctx.emit("approval", { approval: record }),
      });
      if (!approval.approved) {
        ctx.onState("thinking");
        const stopped = approval.reason === "cancelled" || approval.reason === "shutdown";
        const code = approval.reason === "expired" ? "approval_expired" : stopped ? "cancelled" : "approval_denied";
        const message = approval.reason === "expired"
          ? "The approval request expired before the user answered. The action was not executed."
          : stopped
            ? "The approval request was cancelled. The action was not executed."
            : "The user denied this action. It was not executed.";
        this.db.addAudit({ at: new Date(this.clock.now()).toISOString(), actor: "user", action: "approval.blocked", tool: tool.id, risk: descriptor.risk, outcome: code, detail: summary.slice(0, 300) });
        return finish(blocked(code, message));
      }
      ctx.onState("executing_tools");
    }

    // 4. Execute with timeout and cancellation.
    this.activeTools.add(tool.id);
    const local = new AbortController();
    let timedOut = false;
    const onParentAbort = () => local.abort();
    ctx.signal?.addEventListener("abort", onParentAbort, { once: true });
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const timeoutMs = Math.max(100, tool.timeoutMs);
      const timeoutPromise = new Promise<ToolResult>((resolve) => {
        timer = setTimeout(() => {
          timedOut = true;
          local.abort();
          resolve(fail("timeout", `Tool “${tool.id}” timed out after ${timeoutMs} ms.`));
        }, timeoutMs);
      });
      const execution = Promise.resolve()
        .then(() => tool.execute(args, { ...ctx, signal: local.signal }))
        .catch((error): ToolResult => {
          const code = (error as { code?: string }).code ?? "tool_exception";
          return fail(code, `Tool “${tool.id}” failed: ${redactString(errorMessage(error)).slice(0, 300)}`);
        });
      // Avoid unhandled rejections if the timeout wins the race.
      execution.catch(() => undefined);
      const rawResult = await Promise.race([execution, timeoutPromise]);
      const validated = ToolResultSchema.safeParse(rawResult);
      if (!validated.success) {
        return finish(fail("invalid_tool_result", `Tool “${tool.id}” returned a malformed result and it was not trusted.`, "failed"));
      }
      const result = validated.data;
      if (ctx.signal?.aborted && !timedOut) {
        return finish(blocked("cancelled", "The request was cancelled while the tool was running.", result.data));
      }
      return finish(result);
    } finally {
      if (timer) clearTimeout(timer);
      this.activeTools.delete(tool.id);
      ctx.signal?.removeEventListener("abort", onParentAbort);
    }
  }
}
