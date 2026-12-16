import type { EmailMessage, MonitoringRule, NotificationRecord, Settings, TaskRecord } from "@openedith/contracts";
import type { Clock, TimerHandle } from "../core/clock";
import type { EventBus } from "../core/events";
import type { Logger } from "../core/logger";
import type { SettingsService } from "../settings/service";
import type { AppDatabase } from "../storage/database";
import type { EmailService } from "./email/service";

export interface RuleRunResult {
  rule: MonitoringRule;
  result: {
    status: string;
    detail: string;
    messages: EmailMessage[];
    matched: number;
    scanned?: number;
  };
}

export function isInQuietHours(settings: Settings, date: Date): boolean {
  if (!settings.quietHoursEnabled) return false;
  const parse = (value: string): number => {
    const [h, m] = value.split(":").map((part) => Number.parseInt(part, 10));
    return (Number.isFinite(h) ? h! : 0) * 60 + (Number.isFinite(m) ? m! : 0);
  };
  const start = parse(settings.quietHoursStart);
  const end = parse(settings.quietHoursEnd);
  const current = date.getHours() * 60 + date.getMinutes();
  if (start === end) return false;
  if (start < end) return current >= start && current < end;
  return current >= start || current < end;
}

function emailAddressOf(from: string): string {
  const match = from.match(/<([^>]+)>/);
  return (match?.[1] ?? from).trim().toLowerCase();
}

export class BackgroundScheduler {
  private loopTimer: TimerHandle | null = null;
  private runningRules = new Set<string>();
  private ticking = false;
  private stopped = false;

  constructor(
    private readonly deps: {
      db: AppDatabase;
      settings: SettingsService;
      email?: EmailService;
      events: EventBus;
      clock: Clock;
      logger?: Logger;
    },
  ) {}

  start(): void {
    this.stopped = false;
    const schedule = (delay: number) => {
      if (this.stopped) return;
      const timer = this.deps.clock.setTimeout(() => {
        void this.tick().finally(() => schedule(15_000));
      }, delay);
      if (typeof timer === "object" && timer && "unref" in timer && typeof (timer as { unref?: () => void }).unref === "function") (timer as { unref: () => void }).unref();
      this.loopTimer = timer;
    };
    schedule(2500);
  }

  stop(): void {
    this.stopped = true;
    if (this.loopTimer !== null) {
      this.deps.clock.clearTimeout(this.loopTimer);
      this.loopTimer = null;
    }
  }

  private async runDueTasks(now: number): Promise<void> {
    const due = this.deps.db.dueTasks(now).slice(0, 5);
    for (const task of due) {
      const running = this.deps.db.updateTask(task.id, { status: "running", attempts: task.attempts + 1 });
      if (running) this.deps.events.emit("task.updated", { taskId: task.id, status: "running" });
      try {
        // Reminders are local and deterministic. A background marker task completes the same way.
        const completed = this.deps.db.updateTask(task.id, { status: "completed", lastError: undefined });
        if (completed) {
          this.deps.events.emit("task.updated", { taskId: task.id, status: "completed" });
          if (completed.kind === "reminder" && this.notificationsAllowed()) {
            this.createNotification({ title: "Reminder", body: completed.title, kind: "task" });
          }
        }
      } catch (error) {
        const failed = this.deps.db.updateTask(task.id, { status: "failed", lastError: (error as Error).message.slice(0, 300) });
        if (failed) this.deps.events.emit("task.updated", { taskId: task.id, status: "failed" });
      }
    }
  }

  private notificationsAllowed(): boolean {
    const settings = this.deps.settings.get();
    if (!settings.notificationsEnabled) return false;
    if (isInQuietHours(settings, new Date(this.deps.clock.now()))) return false;
    return true;
  }

  private createNotification(input: Pick<NotificationRecord, "title" | "body" | "kind">): NotificationRecord {
    const record = this.deps.db.createNotification(input);
    this.deps.events.emit("notification.created", { notification: record });
    return record;
  }

  async runRule(ruleOrId: MonitoringRule | string, options: { manual?: boolean } = {}): Promise<RuleRunResult> {
    const existing = typeof ruleOrId === "string" ? this.deps.db.getRule(ruleOrId) : ruleOrId;
    if (!existing) {
      return {
        rule: { id: typeof ruleOrId === "string" ? ruleOrId : ruleOrId.id, name: "", enabled: false, accountId: "", keywords: [], senders: [], includeReplies: false, excludeTerms: [], intervalMinutes: 0, quietHoursRespect: true, createdAt: new Date(0).toISOString(), updatedAt: new Date(0).toISOString() },
        result: { status: "not_found", detail: "Monitoring rule was not found.", messages: [], matched: 0 },
      };
    }
    if (this.runningRules.has(existing.id)) {
      return { rule: existing, result: { status: "running", detail: "This rule is already running.", messages: [], matched: 0 } };
    }
    this.runningRules.add(existing.id);
    const nowIso = new Date(this.deps.clock.now()).toISOString();
    const settings = this.deps.settings.get();
    try {
      if (!this.deps.email) {
        const updated = this.deps.db.updateRule(existing.id, { lastRunAt: nowIso, lastError: "Email integration is unavailable." }) ?? existing;
        this.deps.events.emit("rule.updated", { ruleId: existing.id, status: "error" });
        return { rule: updated, result: { status: "no_account", detail: "Email integration is unavailable.", messages: [], matched: 0 } };
      }
      const query = existing.keywords.length > 0 ? existing.keywords.join(" OR ") : "";
      const search = await this.deps.email.search({ accountId: existing.accountId, query: query || "*", readState: "all", limit: 100 });
      if (!["ok", "no_results", "incomplete"].includes(search.status)) {
        const updated = this.deps.db.updateRule(existing.id, { lastRunAt: nowIso, lastError: search.detail.slice(0, 400) }) ?? existing;
        this.deps.events.emit("rule.updated", { ruleId: existing.id, status: "error" });
        return { rule: updated, result: { status: search.status, detail: search.detail, messages: [], matched: 0, scanned: search.scanned } };
      }
      const account = this.deps.db.getEmailAccount(existing.accountId);
      const ownAddress = account?.email.toLowerCase() ?? "";
      const lowerExclusions = existing.excludeTerms.map((term) => term.toLowerCase()).filter(Boolean);
      const lowerKeywords = existing.keywords.map((term) => term.toLowerCase()).filter(Boolean);
      const lowerSenders = existing.senders.map((term) => term.toLowerCase()).filter(Boolean);
      const filtered = search.messages.filter((message) => {
        const haystack = `${message.subject}\n${message.snippet}\n${message.from}`.toLowerCase();
        if (lowerExclusions.some((term) => haystack.includes(term))) return false;
        if (!existing.includeReplies && ownAddress && emailAddressOf(message.from) === ownAddress) return false;
        const senderMatch = lowerSenders.length === 0 || lowerSenders.some((term) => message.from.toLowerCase().includes(term));
        const keywordMatch = lowerKeywords.length === 0 || lowerKeywords.some((term) => haystack.includes(term));
        if (lowerSenders.length > 0 && lowerKeywords.length > 0) return senderMatch || keywordMatch;
        if (lowerSenders.length > 0) return senderMatch;
        if (lowerKeywords.length > 0) return keywordMatch;
        return true;
      });
      const unseen = filtered.filter((message) => !this.deps.db.hasSeenRuleMessage(existing.id, message.id));
      let status = "ok";
      let detail = `${filtered.length} message${filtered.length === 1 ? "" : "s"} matched; ${unseen.length} new.`;
      const settingsNow = this.deps.settings.get();
      const quiet = existing.quietHoursRespect && isInQuietHours(settingsNow, new Date(this.deps.clock.now()));
      if (unseen.length > 0) {
        if (!settingsNow.notificationsEnabled) {
          status = "notifications_disabled";
          detail += " Notifications are disabled; new matches were marked seen.";
          for (const message of unseen) this.deps.db.markRuleMessageSeen(existing.id, message.id);
        } else if (quiet) {
          status = "quiet_hours";
          detail += " Quiet hours are active; notification suppressed for now.";
        } else {
          for (const message of unseen) this.deps.db.markRuleMessageSeen(existing.id, message.id);
          const subjects = unseen.slice(0, 3).map((message) => message.subject).join("; ");
          this.createNotification({
            title: `Rule “${existing.name}”: ${unseen.length} new match${unseen.length === 1 ? "" : "es"}`,
            body: subjects.slice(0, 900),
            kind: "monitor",
          });
        }
      }
      const updated = this.deps.db.updateRule(existing.id, { lastRunAt: nowIso, lastError: undefined }) ?? existing;
      this.deps.events.emit("rule.updated", { ruleId: existing.id, status, manual: Boolean(options.manual) });
      return { rule: updated, result: { status, detail, messages: unseen.slice(0, 10), matched: unseen.length, scanned: search.scanned } };
    } catch (error) {
      const message = (error as Error).message.slice(0, 300);
      const updated = this.deps.db.updateRule(existing.id, { lastRunAt: nowIso, lastError: message }) ?? existing;
      this.deps.events.emit("rule.updated", { ruleId: existing.id, status: "error" });
      this.deps.logger?.warn("monitor rule failed", { ruleId: existing.id, error: message });
      return { rule: updated, result: { status: "error", detail: `Rule run failed: ${message}`, messages: [], matched: 0 } };
    } finally {
      this.runningRules.delete(existing.id);
    }
  }

  async tick(): Promise<void> {
    if (this.ticking) return;
    this.ticking = true;
    try {
      if (!this.deps.settings.get().backgroundTasksEnabled) return;
      const now = this.deps.clock.now();
      await this.runDueTasks(now);
      const rules = this.deps.db.listRules().filter((rule) => rule.enabled && !this.runningRules.has(rule.id));
      const due = rules.filter((rule) => {
        if (!rule.lastRunAt) return true;
        const last = Date.parse(rule.lastRunAt);
        return !Number.isFinite(last) || now - last >= Math.max(5, rule.intervalMinutes) * 60_000;
      });
      // Bounded concurrency: at most two rules per tick.
      for (const rule of due.slice(0, 2)) {
        await this.runRule(rule);
      }
    } finally {
      this.ticking = false;
    }
  }

  // Exposed for tests that want to inspect scheduler state.
  isRuleRunning(ruleId: string): boolean {
    return this.runningRules.has(ruleId);
  }

  dueTasks(now = this.deps.clock.now()): TaskRecord[] {
    return this.deps.db.dueTasks(now);
  }
}
