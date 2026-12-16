import { createHash, randomUUID } from "node:crypto";
import type { ApprovalRecord, RiskLevel, ToolDescriptor } from "@openedith/contracts";
import type { Clock } from "../core/clock";
import { AppError } from "../core/errors";
import type { EventBus } from "../core/events";
import type { Logger } from "../core/logger";
import { redactArgs } from "../core/redact";
import type { SettingsService } from "../settings/service";
import type { AppDatabase } from "../storage/database";

export interface PermissionDecision {
  action: "allow" | "ask" | "deny";
  reason: string;
}

export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(",")}}`;
}

export function actionFingerprint(toolId: string, args: Record<string, unknown>): string {
  return createHash("sha256").update(`${toolId}:${canonicalJson(args)}`).digest("hex");
}

interface PendingApproval {
  record: ApprovalRecord;
  fingerprint: string;
  resolve: (approved: boolean, reason?: string) => void;
  timer?: ReturnType<typeof setTimeout>;
}

const APPROVAL_TTL_MS = 120_000;

export class ApprovalManager {
  private pendingMap = new Map<string, PendingApproval>();
  private audit: AppDatabase;

  constructor(
    private readonly clock: Clock,
    private readonly events: EventBus,
    audit: AppDatabase,
    private readonly logger?: Logger,
  ) {
    this.audit = audit;
  }

  pending(): ApprovalRecord[] {
    return [...this.pendingMap.values()].map((item) => structuredClone(item.record));
  }

  get(id: string): ApprovalRecord | null {
    const found = this.pendingMap.get(id);
    return found ? structuredClone(found.record) : null;
  }

  async request(input: {
    turnId: string;
    tool: string;
    title: string;
    summary: string;
    arguments: Record<string, unknown>;
    risk: RiskLevel;
    fingerprint: string;
    signal?: AbortSignal;
    onCreated?: (approval: ApprovalRecord) => void;
  }): Promise<{ approved: boolean; approvalId: string; reason: string }> {
    if (input.signal?.aborted) return { approved: false, approvalId: "", reason: "cancelled" };
    const id = randomUUID();
    const now = this.clock.now();
    const record: ApprovalRecord = {
      id,
      createdAt: new Date(now).toISOString(),
      expiresAt: new Date(now + APPROVAL_TTL_MS).toISOString(),
      turnId: input.turnId,
      tool: input.tool,
      title: input.title,
      summary: input.summary,
      arguments: redactArgs(input.arguments),
      risk: input.risk,
      status: "pending",
    };
    return new Promise((resolve) => {
      const finish = (approved: boolean, reason: string) => {
        const item = this.pendingMap.get(id);
        if (!item || item.record.status !== "pending") return;
        if (item.timer) clearTimeout(item.timer);
        const status: ApprovalRecord["status"] = approved
          ? "approved"
          : reason === "expired"
            ? "expired"
            : reason === "cancelled" || reason === "shutdown"
              ? "cancelled"
              : "denied";
        item.record.status = status;
        this.pendingMap.delete(id);
        this.audit.addAudit({
          at: new Date(this.clock.now()).toISOString(),
          actor: "user",
          action: `approval.${approved ? "approved" : status === "expired" ? "expired" : status === "cancelled" ? "cancelled" : "denied"}`,
          tool: input.tool,
          risk: input.risk,
          outcome: approved ? "approved" : status === "expired" ? "expired" : status === "cancelled" ? "cancelled" : "denied",
          detail: `${reason}; args=${canonicalJson(redactArgs(input.arguments)).slice(0, 500)}`,
        });
        this.events.emit("approval.resolved", { approvalId: id, approved, reason, tool: input.tool });
        resolve({ approved, approvalId: id, reason });
      };
      const item: PendingApproval = {
        record,
        fingerprint: input.fingerprint,
        resolve: (approved, reason) => finish(approved, reason ?? (approved ? "approved" : "denied")),
      };
      item.timer = this.clock.setTimeout(() => finish(false, "expired"), APPROVAL_TTL_MS);
      if (typeof item.timer === "object" && "unref" in item.timer && typeof item.timer.unref === "function") item.timer.unref();
      this.pendingMap.set(id, item);
      const onAbort = () => finish(false, "cancelled");
      input.signal?.addEventListener("abort", onAbort, { once: true });
      this.events.emit("approval.requested", { approval: record });
      input.onCreated?.(structuredClone(record));
      this.logger?.info("approval requested", { tool: input.tool, risk: input.risk, approvalId: id });
      void onAbort;
    });
  }

  decide(id: string, approve: boolean, fingerprint?: string): ApprovalRecord {
    const item = this.pendingMap.get(id);
    if (!item) throw new AppError("approval_not_found", "That approval request no longer exists.", 404);
    if (item.record.status !== "pending") throw new AppError("approval_already_resolved", "That approval was already resolved.", 409);
    if (fingerprint && fingerprint !== item.fingerprint) {
      throw new AppError("approval_mismatch", "Approval does not match the requested action.", 409);
    }
    item.resolve(approve);
    return structuredClone(item.record);
  }

  cancelAll(reason = "cancelled"): void {
    for (const item of [...this.pendingMap.values()]) {
      if (item.record.status === "pending") item.resolve(false, reason);
    }
  }

  cancelForTurn(turnId: string): void {
    for (const item of [...this.pendingMap.values()]) {
      if (item.record.turnId === turnId && item.record.status === "pending") item.resolve(false, "cancelled");
    }
  }
}

export class PermissionManager {
  constructor(
    private readonly settings: SettingsService,
    readonly approvals: ApprovalManager,
    private readonly audit: AppDatabase,
    private readonly clock: Clock,
  ) {}

  evaluate(tool: Pick<ToolDescriptor, "id" | "risk" | "requiresApproval">, _args: Record<string, unknown>): PermissionDecision {
    const current = this.settings.get();
    const policy = current.toolPolicies[tool.id];
    if (policy === "deny") return { action: "deny", reason: "This tool is disabled in settings." };
    if (tool.risk === "high" || tool.requiresApproval) {
      return { action: "ask", reason: "High-impact actions always need one-time approval." };
    }
    if (policy === "allow") return { action: "allow", reason: "Explicitly allowed by tool policy." };
    if (policy === "ask") return { action: "ask", reason: "Approval requested by tool policy." };
    if (tool.risk === "medium") {
      return current.autoApproveMediumRisk
        ? { action: "allow", reason: "Medium-risk tools are auto-approved in settings." }
        : { action: "ask", reason: "Medium-risk action requires approval." };
    }
    return current.autoApproveLowRisk
      ? { action: "allow", reason: "Low-risk tool allowed by settings." }
      : { action: "ask", reason: "Approval requested for low-risk tool." };
  }

  recordDecision(turnId: string, tool: string, risk: RiskLevel, outcome: string): void {
    this.audit.addAudit({
      at: new Date(this.clock.now()).toISOString(),
      actor: "agent",
      action: "tool.executed",
      tool,
      risk,
      outcome,
      detail: `turn=${turnId}`,
    });
  }
}
