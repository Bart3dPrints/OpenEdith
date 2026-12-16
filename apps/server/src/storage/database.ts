import { Database } from "bun:sqlite";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, chmodSync } from "node:fs";
import { dirname } from "node:path";
import type {
  ConversationSummary,
  EmailAccountView,
  MemoryRecord,
  MonitoringRule,
  NotificationRecord,
  StoredMessage,
  TaskRecord,
  ToolResult,
} from "@openedith/contracts";

function nowIso(): string {
  return new Date().toISOString();
}

function parseJson<T>(value: unknown, fallback: T): T {
  if (typeof value !== "string") return fallback;
  try {
    return JSON.parse(value) as T;
  } catch {
    return fallback;
  }
}

export interface AuditEntry {
  id?: number;
  at: string;
  actor: string;
  action: string;
  tool?: string;
  risk?: string;
  outcome: string;
  detail?: string;
}

export interface VoiceProfileRow {
  id: string;
  name: string;
  features: number[];
  createdAt: string;
}

export class AppDatabase {
  readonly db: Database;
  private closed = false;

  constructor(private readonly filePath: string) {
    if (filePath !== ":memory:") {
      const dir = dirname(filePath);
      if (!existsSync(dir)) mkdirSync(dir, { recursive: true, mode: 0o700 });
    }
    this.db = new Database(filePath, { create: true });
    try {
      chmodSync(filePath, 0o600);
    } catch {
      // Best effort for non-POSIX filesystems and memory databases.
    }
    this.db.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;");
    this.migrate();
  }

  private migrate(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS conversations (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS messages (
        id TEXT PRIMARY KEY,
        conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
        role TEXT NOT NULL,
        content TEXT NOT NULL,
        created_at TEXT NOT NULL,
        metadata TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_messages_conversation ON messages(conversation_id, created_at);
      CREATE TABLE IF NOT EXISTS memories (
        id TEXT PRIMARY KEY,
        kind TEXT NOT NULL,
        content TEXT NOT NULL,
        source TEXT NOT NULL,
        sensitive INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_memories_kind ON memories(kind);
      CREATE TABLE IF NOT EXISTS tasks (
        id TEXT PRIMARY KEY,
        kind TEXT NOT NULL,
        title TEXT NOT NULL,
        status TEXT NOT NULL,
        due_at TEXT,
        payload TEXT,
        last_error TEXT,
        attempts INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS rules (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        enabled INTEGER NOT NULL DEFAULT 1,
        account_id TEXT NOT NULL,
        keywords TEXT NOT NULL,
        senders TEXT NOT NULL,
        include_replies INTEGER NOT NULL DEFAULT 0,
        exclude_terms TEXT NOT NULL,
        interval_minutes INTEGER NOT NULL,
        quiet_hours_respect INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        last_run_at TEXT,
        last_error TEXT
      );
      CREATE TABLE IF NOT EXISTS rule_seen (
        rule_id TEXT NOT NULL,
        message_id TEXT NOT NULL,
        seen_at TEXT NOT NULL,
        PRIMARY KEY (rule_id, message_id)
      );
      CREATE TABLE IF NOT EXISTS notifications (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        body TEXT NOT NULL,
        kind TEXT NOT NULL,
        created_at TEXT NOT NULL,
        read INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE IF NOT EXISTS audit_log (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        at TEXT NOT NULL,
        actor TEXT NOT NULL,
        action TEXT NOT NULL,
        tool TEXT,
        risk TEXT,
        outcome TEXT NOT NULL,
        detail TEXT
      );
      CREATE TABLE IF NOT EXISTS email_accounts (
        id TEXT PRIMARY KEY,
        provider TEXT NOT NULL,
        email TEXT NOT NULL,
        label TEXT NOT NULL,
        connected INTEGER NOT NULL DEFAULT 1,
        scopes TEXT NOT NULL,
        created_at TEXT NOT NULL,
        last_sync_at TEXT
      );
      CREATE TABLE IF NOT EXISTS voice_profiles (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        features TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS tool_runs (
        id TEXT PRIMARY KEY,
        turn_id TEXT NOT NULL,
        tool TEXT NOT NULL,
        args TEXT NOT NULL,
        result TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS reminders (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        due_at TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending',
        created_at TEXT NOT NULL
      );
    `);
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.db.close();
  }

  // ---------- Conversations ----------
  createConversation(title = "New conversation", id = randomUUID()): ConversationSummary {
    const now = nowIso();
    this.db.query("INSERT INTO conversations (id, title, created_at, updated_at) VALUES (?, ?, ?, ?)").run(id, title.slice(0, 120), now, now);
    return { id, title: title.slice(0, 120), createdAt: now, updatedAt: now, messageCount: 0 };
  }

  getConversation(id: string): ConversationSummary | null {
    const row = this.db
      .query(
        `SELECT c.id, c.title, c.created_at, c.updated_at,
          (SELECT COUNT(*) FROM messages m WHERE m.conversation_id = c.id) AS message_count
         FROM conversations c WHERE c.id = ?`,
      )
      .get(id) as Record<string, unknown> | null;
    return row ? this.mapConversation(row) : null;
  }

  listConversations(limit = 50): ConversationSummary[] {
    const rows = this.db
      .query(
        `SELECT c.id, c.title, c.created_at, c.updated_at,
          (SELECT COUNT(*) FROM messages m WHERE m.conversation_id = c.id) AS message_count
         FROM conversations c ORDER BY c.updated_at DESC LIMIT ?`,
      )
      .all(Math.max(1, Math.min(limit, 200))) as Array<Record<string, unknown>>;
    return rows.map((row) => this.mapConversation(row));
  }

  private mapConversation(row: Record<string, unknown>): ConversationSummary {
    return {
      id: String(row.id),
      title: String(row.title),
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
      messageCount: Number(row.message_count ?? 0),
    };
  }

  touchConversation(id: string, title?: string): void {
    const now = nowIso();
    if (title) {
      this.db.query("UPDATE conversations SET updated_at = ?, title = COALESCE(NULLIF(title, 'New conversation'), ?) WHERE id = ?").run(now, title.slice(0, 120), id);
    } else {
      this.db.query("UPDATE conversations SET updated_at = ? WHERE id = ?").run(now, id);
    }
  }

  deleteConversation(id: string): boolean {
    const result = this.db.query("DELETE FROM conversations WHERE id = ?").run(id);
    return result.changes > 0;
  }

  addMessage(message: Omit<StoredMessage, "id" | "createdAt"> & { id?: string; createdAt?: string }): StoredMessage {
    const stored: StoredMessage = {
      id: message.id ?? randomUUID(),
      conversationId: message.conversationId,
      role: message.role,
      content: message.content,
      createdAt: message.createdAt ?? nowIso(),
      metadata: message.metadata,
    };
    this.db
      .query("INSERT INTO messages (id, conversation_id, role, content, created_at, metadata) VALUES (?, ?, ?, ?, ?, ?)")
      .run(stored.id, stored.conversationId, stored.role, stored.content, stored.createdAt, stored.metadata ? JSON.stringify(stored.metadata) : null);
    this.touchConversation(stored.conversationId);
    return stored;
  }

  getMessages(conversationId: string, limit = 100): StoredMessage[] {
    const rows = this.db
      .query(
        `SELECT id, conversation_id, role, content, created_at, metadata FROM (
           SELECT rowid AS seq, id, conversation_id, role, content, created_at, metadata
           FROM messages WHERE conversation_id = ? ORDER BY created_at DESC, rowid DESC LIMIT ?
         ) ORDER BY created_at ASC, seq ASC`,
      )
      .all(conversationId, Math.max(1, Math.min(limit, 1000))) as Array<Record<string, unknown>>;
    return rows.map((row) => ({
      id: String(row.id),
      conversationId: String(row.conversation_id),
      role: String(row.role) as StoredMessage["role"],
      content: String(row.content),
      createdAt: String(row.created_at),
      metadata: row.metadata ? parseJson<Record<string, unknown>>(row.metadata, {}) : undefined,
    }));
  }

  // ---------- Memories ----------
  addMemory(input: Pick<MemoryRecord, "kind" | "content" | "source"> & { sensitive?: boolean; id?: string }): MemoryRecord {
    const now = nowIso();
    const record: MemoryRecord = {
      id: input.id ?? randomUUID(),
      kind: input.kind,
      content: input.content.trim(),
      source: input.source,
      sensitive: input.sensitive ?? false,
      createdAt: now,
      updatedAt: now,
    };
    this.db
      .query("INSERT INTO memories (id, kind, content, source, sensitive, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .run(record.id, record.kind, record.content, record.source, record.sensitive ? 1 : 0, record.createdAt, record.updatedAt);
    return record;
  }

  private mapMemory(row: Record<string, unknown>): MemoryRecord {
    return {
      id: String(row.id),
      kind: String(row.kind) as MemoryRecord["kind"],
      content: String(row.content),
      source: String(row.source) as MemoryRecord["source"],
      sensitive: Number(row.sensitive) === 1,
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
    };
  }

  listMemories(options: { q?: string; kind?: string; limit?: number } = {}): MemoryRecord[] {
    const clauses: string[] = [];
    const params: Array<string | number> = [];
    if (options.kind) {
      clauses.push("kind = ?");
      params.push(options.kind);
    }
    if (options.q?.trim()) {
      clauses.push("content LIKE ? ESCAPE '\\'");
      params.push(`%${options.q.trim().replace(/[\\%_]/g, "\\$&")}%`);
    }
    const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
    const limit = Math.max(1, Math.min(options.limit ?? 100, 500));
    const rows = this.db
      .query(`SELECT * FROM memories ${where} ORDER BY updated_at DESC LIMIT ?`)
      .all(...params, limit) as Array<Record<string, unknown>>;
    return rows.map((row) => this.mapMemory(row));
  }

  getMemory(id: string): MemoryRecord | null {
    const row = this.db.query("SELECT * FROM memories WHERE id = ?").get(id) as Record<string, unknown> | null;
    return row ? this.mapMemory(row) : null;
  }

  deleteMemory(id: string): boolean {
    const result = this.db.query("DELETE FROM memories WHERE id = ?").run(id);
    return result.changes > 0;
  }

  deleteMemoriesMatching(query: string): number {
    const q = query.trim();
    if (!q) return 0;
    const escaped = `%${q.replace(/[\\%_]/g, "\\$&")}%`;
    const result = this.db.query("DELETE FROM memories WHERE content LIKE ? ESCAPE '\\'").run(escaped);
    return result.changes;
  }

  clearMemories(): number {
    const result = this.db.query("DELETE FROM memories").run();
    return result.changes;
  }

  // ---------- Tasks / reminders ----------
  createTask(input: { kind: TaskRecord["kind"]; title: string; dueAt?: string; payload?: Record<string, unknown>; status?: TaskRecord["status"] }): TaskRecord {
    const now = nowIso();
    const task: TaskRecord = {
      id: randomUUID(),
      kind: input.kind,
      title: input.title.slice(0, 200),
      status: input.status ?? "pending",
      dueAt: input.dueAt,
      payload: input.payload,
      attempts: 0,
      createdAt: now,
      updatedAt: now,
    };
    this.db
      .query("INSERT INTO tasks (id, kind, title, status, due_at, payload, last_error, attempts, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .run(task.id, task.kind, task.title, task.status, task.dueAt ?? null, task.payload ? JSON.stringify(task.payload) : null, null, 0, now, now);
    return task;
  }

  private mapTask(row: Record<string, unknown>): TaskRecord {
    return {
      id: String(row.id),
      kind: String(row.kind) as TaskRecord["kind"],
      title: String(row.title),
      status: String(row.status) as TaskRecord["status"],
      dueAt: row.due_at ? String(row.due_at) : undefined,
      payload: row.payload ? parseJson<Record<string, unknown>>(row.payload, {}) : undefined,
      lastError: row.last_error ? String(row.last_error) : undefined,
      attempts: Number(row.attempts ?? 0),
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
    };
  }

  listTasks(limit = 100): TaskRecord[] {
    const rows = this.db.query("SELECT * FROM tasks ORDER BY created_at DESC LIMIT ?").all(Math.max(1, Math.min(limit, 300))) as Array<Record<string, unknown>>;
    return rows.map((row) => this.mapTask(row));
  }

  getTask(id: string): TaskRecord | null {
    const row = this.db.query("SELECT * FROM tasks WHERE id = ?").get(id) as Record<string, unknown> | null;
    return row ? this.mapTask(row) : null;
  }

  updateTask(id: string, patch: Partial<Pick<TaskRecord, "status" | "title" | "dueAt" | "lastError" | "attempts" | "payload">>): TaskRecord | null {
    const existing = this.getTask(id);
    if (!existing) return null;
    const next = {
      title: patch.title ?? existing.title,
      status: patch.status ?? existing.status,
      dueAt: patch.dueAt ?? existing.dueAt ?? null,
      lastError: patch.lastError ?? existing.lastError ?? null,
      attempts: patch.attempts ?? existing.attempts,
      payload: patch.payload ?? existing.payload ?? null,
    };
    this.db
      .query("UPDATE tasks SET title = ?, status = ?, due_at = ?, last_error = ?, attempts = ?, payload = ?, updated_at = ? WHERE id = ?")
      .run(next.title, next.status, next.dueAt, next.lastError, next.attempts, next.payload ? JSON.stringify(next.payload) : null, nowIso(), id);
    return this.getTask(id);
  }

  dueTasks(nowMs: number): TaskRecord[] {
    return this.listTasks(300).filter((task) => {
      if (task.status !== "pending") return false;
      if (!task.dueAt) return false;
      return Date.parse(task.dueAt) <= nowMs;
    });
  }

  // ---------- Monitoring rules ----------
  createRule(input: Omit<MonitoringRule, "id" | "createdAt" | "updatedAt"> & { id?: string }): MonitoringRule {
    const now = nowIso();
    const rule: MonitoringRule = { ...input, id: input.id ?? randomUUID(), createdAt: now, updatedAt: now };
    this.db
      .query(
        `INSERT INTO rules (id, name, enabled, account_id, keywords, senders, include_replies, exclude_terms, interval_minutes, quiet_hours_respect, created_at, updated_at, last_run_at, last_error)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        rule.id,
        rule.name,
        rule.enabled ? 1 : 0,
        rule.accountId,
        JSON.stringify(rule.keywords),
        JSON.stringify(rule.senders),
        rule.includeReplies ? 1 : 0,
        JSON.stringify(rule.excludeTerms),
        rule.intervalMinutes,
        rule.quietHoursRespect ? 1 : 0,
        rule.createdAt,
        rule.updatedAt,
        rule.lastRunAt ?? null,
        rule.lastError ?? null,
      );
    return rule;
  }

  private mapRule(row: Record<string, unknown>): MonitoringRule {
    return {
      id: String(row.id),
      name: String(row.name),
      enabled: Number(row.enabled) === 1,
      accountId: String(row.account_id),
      keywords: parseJson<string[]>(row.keywords, []),
      senders: parseJson<string[]>(row.senders, []),
      includeReplies: Number(row.include_replies) === 1,
      excludeTerms: parseJson<string[]>(row.exclude_terms, []),
      intervalMinutes: Number(row.interval_minutes),
      quietHoursRespect: Number(row.quiet_hours_respect) === 1,
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
      lastRunAt: row.last_run_at ? String(row.last_run_at) : undefined,
      lastError: row.last_error ? String(row.last_error) : undefined,
    };
  }

  listRules(): MonitoringRule[] {
    const rows = this.db.query("SELECT * FROM rules ORDER BY created_at DESC").all() as Array<Record<string, unknown>>;
    return rows.map((row) => this.mapRule(row));
  }

  getRule(id: string): MonitoringRule | null {
    const row = this.db.query("SELECT * FROM rules WHERE id = ?").get(id) as Record<string, unknown> | null;
    return row ? this.mapRule(row) : null;
  }

  updateRule(id: string, patch: Partial<Omit<MonitoringRule, "id" | "createdAt">>): MonitoringRule | null {
    const existing = this.getRule(id);
    if (!existing) return null;
    const next: MonitoringRule = { ...existing, ...patch, id, createdAt: existing.createdAt, updatedAt: nowIso() };
    this.db
      .query(
        `UPDATE rules SET name = ?, enabled = ?, account_id = ?, keywords = ?, senders = ?, include_replies = ?, exclude_terms = ?, interval_minutes = ?, quiet_hours_respect = ?, updated_at = ?, last_run_at = ?, last_error = ? WHERE id = ?`,
      )
      .run(
        next.name,
        next.enabled ? 1 : 0,
        next.accountId,
        JSON.stringify(next.keywords),
        JSON.stringify(next.senders),
        next.includeReplies ? 1 : 0,
        JSON.stringify(next.excludeTerms),
        next.intervalMinutes,
        next.quietHoursRespect ? 1 : 0,
        next.updatedAt,
        next.lastRunAt ?? null,
        next.lastError ?? null,
        id,
      );
    return this.getRule(id);
  }

  deleteRule(id: string): boolean {
    this.db.query("DELETE FROM rule_seen WHERE rule_id = ?").run(id);
    return this.db.query("DELETE FROM rules WHERE id = ?").run(id).changes > 0;
  }

  hasSeenRuleMessage(ruleId: string, messageId: string): boolean {
    return Boolean(this.db.query("SELECT 1 FROM rule_seen WHERE rule_id = ? AND message_id = ?").get(ruleId, messageId));
  }

  markRuleMessageSeen(ruleId: string, messageId: string): void {
    this.db.query("INSERT OR IGNORE INTO rule_seen (rule_id, message_id, seen_at) VALUES (?, ?, ?)").run(ruleId, messageId, nowIso());
  }

  // ---------- Notifications ----------
  createNotification(input: Pick<NotificationRecord, "title" | "body" | "kind">): NotificationRecord {
    const record: NotificationRecord = {
      id: randomUUID(),
      title: input.title.slice(0, 160),
      body: input.body.slice(0, 1200),
      kind: input.kind,
      createdAt: nowIso(),
      read: false,
      silent: true,
    };
    this.db
      .query("INSERT INTO notifications (id, title, body, kind, created_at, read) VALUES (?, ?, ?, ?, ?, 0)")
      .run(record.id, record.title, record.body, record.kind, record.createdAt);
    return record;
  }

  listNotifications(limit = 50): NotificationRecord[] {
    const rows = this.db.query("SELECT * FROM notifications ORDER BY created_at DESC LIMIT ?").all(Math.max(1, Math.min(limit, 200))) as Array<Record<string, unknown>>;
    return rows.map((row) => ({
      id: String(row.id),
      title: String(row.title),
      body: String(row.body),
      kind: String(row.kind) as NotificationRecord["kind"],
      createdAt: String(row.created_at),
      read: Number(row.read) === 1,
      silent: true,
    }));
  }

  markNotificationRead(id: string): boolean {
    return this.db.query("UPDATE notifications SET read = 1 WHERE id = ?").run(id).changes > 0;
  }

  // ---------- Audit / tool runs ----------
  addAudit(entry: AuditEntry): void {
    this.db
      .query("INSERT INTO audit_log (at, actor, action, tool, risk, outcome, detail) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .run(entry.at, entry.actor, entry.action, entry.tool ?? null, entry.risk ?? null, entry.outcome, entry.detail ?? null);
  }

  listAudit(limit = 100): AuditEntry[] {
    const rows = this.db.query("SELECT * FROM audit_log ORDER BY id DESC LIMIT ?").all(Math.max(1, Math.min(limit, 500))) as Array<Record<string, unknown>>;
    return rows.map((row) => ({
      id: Number(row.id),
      at: String(row.at),
      actor: String(row.actor),
      action: String(row.action),
      tool: row.tool ? String(row.tool) : undefined,
      risk: row.risk ? String(row.risk) : undefined,
      outcome: String(row.outcome),
      detail: row.detail ? String(row.detail) : undefined,
    }));
  }

  recordToolRun(turnId: string, tool: string, args: Record<string, unknown>, result: ToolResult): void {
    this.db
      .query("INSERT INTO tool_runs (id, turn_id, tool, args, result, created_at) VALUES (?, ?, ?, ?, ?, ?)")
      .run(randomUUID(), turnId, tool, JSON.stringify(args), JSON.stringify(result), nowIso());
  }

  // ---------- Email accounts ----------
  upsertEmailAccount(account: Omit<EmailAccountView, "createdAt" | "lastSyncAt"> & { createdAt?: string; lastSyncAt?: string }): EmailAccountView {
    const existing = this.getEmailAccount(account.id);
    const createdAt = existing?.createdAt ?? account.createdAt ?? nowIso();
    this.db
      .query(
        `INSERT INTO email_accounts (id, provider, email, label, connected, scopes, created_at, last_sync_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET provider = excluded.provider, email = excluded.email, label = excluded.label, connected = excluded.connected, scopes = excluded.scopes, last_sync_at = excluded.last_sync_at`,
      )
      .run(account.id, account.provider, account.email, account.label, account.connected ? 1 : 0, JSON.stringify(account.scopes), createdAt, account.lastSyncAt ?? existing?.lastSyncAt ?? null);
    return this.getEmailAccount(account.id)!;
  }

  private mapEmailAccount(row: Record<string, unknown>): EmailAccountView {
    return {
      id: String(row.id),
      provider: String(row.provider) as EmailAccountView["provider"],
      email: String(row.email),
      label: String(row.label),
      connected: Number(row.connected) === 1,
      scopes: parseJson<string[]>(row.scopes, []),
      createdAt: String(row.created_at),
      lastSyncAt: row.last_sync_at ? String(row.last_sync_at) : undefined,
    };
  }

  getEmailAccount(id: string): EmailAccountView | null {
    const row = this.db.query("SELECT * FROM email_accounts WHERE id = ?").get(id) as Record<string, unknown> | null;
    return row ? this.mapEmailAccount(row) : null;
  }

  listEmailAccounts(): EmailAccountView[] {
    const rows = this.db.query("SELECT * FROM email_accounts ORDER BY created_at ASC").all() as Array<Record<string, unknown>>;
    return rows.map((row) => this.mapEmailAccount(row));
  }

  updateEmailAccountSync(id: string): void {
    this.db.query("UPDATE email_accounts SET last_sync_at = ? WHERE id = ?").run(nowIso(), id);
  }

  deleteEmailAccount(id: string): boolean {
    return this.db.query("DELETE FROM email_accounts WHERE id = ?").run(id).changes > 0;
  }

  // ---------- Voice profiles ----------
  saveVoiceProfile(profile: { id?: string; name: string; features: number[] }): VoiceProfileRow {
    const row: VoiceProfileRow = { id: profile.id ?? randomUUID(), name: profile.name.slice(0, 80), features: profile.features, createdAt: nowIso() };
    this.db.query("INSERT OR REPLACE INTO voice_profiles (id, name, features, created_at) VALUES (?, ?, ?, ?)").run(row.id, row.name, JSON.stringify(row.features), row.createdAt);
    return row;
  }

  listVoiceProfiles(): VoiceProfileRow[] {
    const rows = this.db.query("SELECT * FROM voice_profiles ORDER BY created_at ASC").all() as Array<Record<string, unknown>>;
    return rows.map((row) => ({ id: String(row.id), name: String(row.name), features: parseJson<number[]>(row.features, []), createdAt: String(row.created_at) }));
  }

  deleteVoiceProfile(id: string): boolean {
    return this.db.query("DELETE FROM voice_profiles WHERE id = ?").run(id).changes > 0;
  }

  clearVoiceProfiles(): number {
    return this.db.query("DELETE FROM voice_profiles").run().changes;
  }
}
