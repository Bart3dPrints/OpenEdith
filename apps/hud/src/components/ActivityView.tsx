import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Bell, BellOff, Check, Clock3, MailSearch, Pause, Play, Plus, RefreshCw, Trash2 } from "lucide-react";
import type { EmailAccountView, MonitoringRule, NotificationRecord, TaskRecord } from "@openedith/contracts";
import { apiRequest, describeError } from "../lib/api";
import { formatDateTime, formatRelative, humanizeToken, truncate } from "../lib/format";
import type { ToastItem, ViewId } from "../lib/ui";

interface ActivityViewProps {
  version: number;
  onToast: (toast: Omit<ToastItem, "id">) => void;
  onNavigate: (view: ViewId) => void;
}

function splitList(value: string): string[] {
  return value
    .split(/[,\n]/)
    .map((item) => item.trim())
    .filter(Boolean);
}

export function ActivityView({ version, onToast, onNavigate }: ActivityViewProps) {
  const [tasks, setTasks] = useState<TaskRecord[]>([]);
  const [notifications, setNotifications] = useState<NotificationRecord[]>([]);
  const [rules, setRules] = useState<MonitoringRule[]>([]);
  const [accounts, setAccounts] = useState<EmailAccountView[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const [reminderTitle, setReminderTitle] = useState("");
  const [reminderDue, setReminderDue] = useState("");
  const [reminderError, setReminderError] = useState<string | null>(null);

  const [ruleName, setRuleName] = useState("");
  const [ruleAccount, setRuleAccount] = useState("");
  const [ruleKeywords, setRuleKeywords] = useState("");
  const [ruleSenders, setRuleSenders] = useState("");
  const [ruleExclude, setRuleExclude] = useState("");
  const [ruleReplies, setRuleReplies] = useState(false);
  const [ruleQuiet, setRuleQuiet] = useState(true);
  const [ruleInterval, setRuleInterval] = useState(15);
  const [ruleError, setRuleError] = useState<string | null>(null);
  const [ruleFeedback, setRuleFeedback] = useState<Record<string, string>>({});

  const loadAll = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [taskResult, noteResult, ruleResult, accountResult] = await Promise.allSettled([
        apiRequest<{ tasks: TaskRecord[] }>("/api/tasks"),
        apiRequest<{ notifications: NotificationRecord[] }>("/api/notifications"),
        apiRequest<{ rules: MonitoringRule[] }>("/api/rules"),
        apiRequest<{ accounts: EmailAccountView[] }>("/api/email/accounts"),
      ]);
      const failures: string[] = [];
      if (taskResult.status === "fulfilled") setTasks(taskResult.value.tasks);
      else failures.push(`tasks: ${describeError(taskResult.reason)}`);
      if (noteResult.status === "fulfilled") setNotifications(noteResult.value.notifications);
      else failures.push(`notifications: ${describeError(noteResult.reason)}`);
      if (ruleResult.status === "fulfilled") setRules(ruleResult.value.rules);
      else failures.push(`rules: ${describeError(ruleResult.reason)}`);
      if (accountResult.status === "fulfilled") {
        setAccounts(accountResult.value.accounts);
        setRuleAccount((current) => current || accountResult.value.accounts.find((account) => account.connected)?.id || "");
      } else {
        failures.push(`email accounts: ${describeError(accountResult.reason)}`);
      }
      if (failures.length > 0) setError(`Some activity data could not be loaded — ${failures.join(" | ")}`);
    } catch (caught) {
      setError(describeError(caught));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadAll();
  }, [loadAll, version]);

  async function createReminder(event: FormEvent) {
    event.preventDefault();
    setReminderError(null);
    const title = reminderTitle.trim();
    if (!title) {
      setReminderError("Enter a reminder title.");
      return;
    }
    const dueDate = new Date(reminderDue);
    if (!reminderDue || Number.isNaN(dueDate.getTime())) {
      setReminderError("Choose a valid due date and time.");
      return;
    }
    try {
      await apiRequest<{ task: TaskRecord }>("/api/tasks", {
        method: "POST",
        body: { title, dueAt: dueDate.toISOString(), kind: "reminder" },
      });
      setReminderTitle("");
      setReminderDue("");
      onToast({ kind: "success", title: "Reminder scheduled", message: "It will appear in the task list while OpenEdith is running." });
      await loadAll();
    } catch (caught) {
      setReminderError(describeError(caught));
    }
  }

  async function cancelTask(task: TaskRecord) {
    setBusyId(task.id);
    setError(null);
    try {
      await apiRequest<{ task: TaskRecord }>(`/api/tasks/${encodeURIComponent(task.id)}/cancel`, { method: "POST" });
      onToast({ kind: "info", title: "Task cancelled", message: task.title });
      await loadAll();
    } catch (caught) {
      setError(describeError(caught));
    } finally {
      setBusyId(null);
    }
  }

  async function markRead(id: string) {
    try {
      await apiRequest<{ ok: boolean }>(`/api/notifications/${encodeURIComponent(id)}/read`, { method: "POST" });
      setNotifications((current) => current.map((item) => (item.id === id ? { ...item, read: true } : item)));
    } catch (caught) {
      setError(describeError(caught));
    }
  }

  async function createRule(event: FormEvent) {
    event.preventDefault();
    setRuleError(null);
    const keywords = splitList(ruleKeywords);
    if (!ruleName.trim()) {
      setRuleError("Give the rule a name.");
      return;
    }
    if (!ruleAccount) {
      setRuleError("Connect and select an email account first.");
      return;
    }
    if (keywords.length === 0 && splitList(ruleSenders).length === 0) {
      setRuleError("Add at least one keyword or sender.");
      return;
    }
    if (!Number.isFinite(ruleInterval) || ruleInterval < 5 || ruleInterval > 1440) {
      setRuleError("Interval must be between 5 and 1440 minutes.");
      return;
    }
    try {
      await apiRequest<{ rule: MonitoringRule }>("/api/rules", {
        method: "POST",
        body: {
          name: ruleName.trim(),
          enabled: true,
          accountId: ruleAccount,
          keywords,
          senders: splitList(ruleSenders),
          includeReplies: ruleReplies,
          excludeTerms: splitList(ruleExclude),
          intervalMinutes: Math.round(ruleInterval),
          quietHoursRespect: ruleQuiet,
        },
      });
      setRuleName("");
      setRuleKeywords("");
      setRuleSenders("");
      setRuleExclude("");
      setRuleReplies(false);
      onToast({ kind: "success", title: "Monitoring rule created", message: "The rule is active and runs silently in the background." });
      await loadAll();
    } catch (caught) {
      setRuleError(describeError(caught));
    }
  }

  async function toggleRule(rule: MonitoringRule) {
    setBusyId(rule.id);
    setError(null);
    try {
      await apiRequest<{ rule: MonitoringRule }>(`/api/rules/${encodeURIComponent(rule.id)}`, {
        method: "PATCH",
        body: { enabled: !rule.enabled },
      });
      await loadAll();
    } catch (caught) {
      setError(describeError(caught));
    } finally {
      setBusyId(null);
    }
  }

  async function runRule(rule: MonitoringRule) {
    setBusyId(rule.id);
    setError(null);
    try {
      const data = await apiRequest<{ rule: MonitoringRule; result?: { status?: string; detail?: string; messages?: unknown[]; matched?: number } }>(
        `/api/rules/${encodeURIComponent(rule.id)}/run`,
        { method: "POST" },
      );
      const summary =
        data.result?.detail ||
        (data.result?.status ? `Status: ${humanizeToken(data.result.status)}` : "Rule run completed.") +
          (Array.isArray(data.result?.messages) ? ` ${data.result.messages.length} matching message(s).` : "");
      setRuleFeedback((current) => ({ ...current, [rule.id]: summary }));
      onToast({ kind: "info", title: "Rule run finished", message: summary });
      await loadAll();
    } catch (caught) {
      const message = describeError(caught);
      setRuleFeedback((current) => ({ ...current, [rule.id]: message }));
      setError(message);
    } finally {
      setBusyId(null);
    }
  }

  async function deleteRule(rule: MonitoringRule) {
    if (!window.confirm(`Delete monitoring rule “${rule.name}”?`)) return;
    setBusyId(rule.id);
    setError(null);
    try {
      await apiRequest<{ deleted: boolean }>(`/api/rules/${encodeURIComponent(rule.id)}`, { method: "DELETE" });
      await loadAll();
    } catch (caught) {
      setError(describeError(caught));
    } finally {
      setBusyId(null);
    }
  }

  const unread = notifications.filter((item) => !item.read).length;
  const connectedAccounts = accounts.filter((account) => account.connected);

  return (
    <div className="view-scroll">
      <div className="view-head">
        <div>
          <p className="eyebrow">BACKGROUND OPERATIONS</p>
          <h1>Activity</h1>
          <p className="view-lead">Reminders, silent notifications, and monitoring rules. State persists across restarts; duplicate alerts are suppressed.</p>
        </div>
        <div className="view-actions">
          <button className="btn btn--ghost" type="button" onClick={() => void loadAll()} disabled={loading}>
            <RefreshCw size={15} aria-hidden="true" className={loading ? "spin" : ""} /> Refresh
          </button>
        </div>
      </div>

      {error && (
        <div className="banner banner--error" role="alert">
          {error}
        </div>
      )}

      <div className="activity-grid">
        <section className="panel" aria-labelledby="tasks-title">
          <div className="panel-head">
            <h2 id="tasks-title">
              <Clock3 size={16} aria-hidden="true" /> Reminders &amp; tasks
            </h2>
            <span className="panel-count">{tasks.length}</span>
          </div>
          <form className="form-stack compact-form" onSubmit={createReminder}>
            <div className="field-row">
              <div className="field grow">
                <label htmlFor="reminder-title">New reminder</label>
                <input
                  id="reminder-title"
                  value={reminderTitle}
                  onChange={(event) => setReminderTitle(event.target.value)}
                  placeholder="Follow up on the project"
                  maxLength={200}
                />
              </div>
              <div className="field">
                <label htmlFor="reminder-due">Due</label>
                <input id="reminder-due" type="datetime-local" value={reminderDue} onChange={(event) => setReminderDue(event.target.value)} />
              </div>
              <button className="btn btn--primary align-end" type="submit">
                <Plus size={15} aria-hidden="true" /> Add
              </button>
            </div>
            {reminderError && (
              <p className="form-error" role="alert">
                {reminderError}
              </p>
            )}
          </form>

          {loading ? (
            <p className="empty-state">Loading tasks…</p>
          ) : tasks.length === 0 ? (
            <p className="empty-state">No reminders or background tasks yet.</p>
          ) : (
            <ul className="record-list">
              {tasks.map((task) => {
                const cancellable = task.status === "pending" || task.status === "running" || task.status === "paused" || task.status === "failed";
                return (
                  <li key={task.id} className="record-item">
                    <div className="record-main">
                      <div className="record-title-row">
                        <strong>{task.title}</strong>
                        <span className={`status-badge status-badge--${task.status}`}>{humanizeToken(task.status)}</span>
                      </div>
                      <span className="muted-small">
                        {humanizeToken(task.kind)}
                        {task.dueAt ? ` · due ${formatDateTime(task.dueAt)}` : ""} · created {formatDateTime(task.createdAt)}
                        {task.attempts > 0 ? ` · attempts ${task.attempts}` : ""}
                      </span>
                      {task.lastError && <p className="inline-error">Last error: {task.lastError}</p>}
                    </div>
                    {cancellable && (
                      <button
                        className="icon-btn icon-btn--danger"
                        type="button"
                        aria-label={`Cancel task: ${task.title}`}
                        onClick={() => void cancelTask(task)}
                        disabled={busyId === task.id}
                      >
                        <Trash2 size={15} aria-hidden="true" />
                      </button>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </section>

        <section className="panel" aria-labelledby="notifications-title">
          <div className="panel-head">
            <h2 id="notifications-title">
              <Bell size={16} aria-hidden="true" /> Notifications
            </h2>
            <span className="panel-count">{unread} unread</span>
          </div>
          <p className="field-hint silent-note">
            <BellOff size={13} aria-hidden="true" /> Silent in development. No notification sounds are played.
          </p>
          {notifications.length === 0 ? (
            <p className="empty-state">No notifications. Completed reminders and monitoring matches appear here.</p>
          ) : (
            <ul className="record-list">
              {notifications.map((note) => (
                <li key={note.id} className={`record-item ${note.read ? "record-item--read" : ""}`}>
                  <div className="record-main">
                    <div className="record-title-row">
                      <strong>{note.title}</strong>
                      <span className="kind-badge">{humanizeToken(note.kind)}</span>
                    </div>
                    <p className="record-body">{note.body}</p>
                    <span className="muted-small">{formatDateTime(note.createdAt)}</span>
                  </div>
                  {!note.read && (
                    <button className="icon-btn" type="button" aria-label={`Mark notification read: ${note.title}`} onClick={() => void markRead(note.id)}>
                      <Check size={15} aria-hidden="true" />
                    </button>
                  )}
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>

      <section className="panel rules-panel" aria-labelledby="rules-title">
        <div className="panel-head">
          <h2 id="rules-title">
            <MailSearch size={16} aria-hidden="true" /> Monitoring rules
          </h2>
          <span className="panel-count">{rules.filter((rule) => rule.enabled).length} active</span>
        </div>
        <p className="panel-sub">
          Rules search only accounts you have connected. Matching message IDs are deduplicated, and quiet hours suppress alerts.{" "}
          {connectedAccounts.length === 0 && (
            <button className="link-btn" type="button" onClick={() => onNavigate("connections")}>
              Connect an email account
            </button>
          )}
        </p>

        <div className="rules-layout">
          <form className="form-stack rules-form" onSubmit={createRule}>
            <h3>Create a rule</h3>
            <div className="field-row">
              <div className="field grow">
                <label htmlFor="rule-name">Rule name</label>
                <input id="rule-name" value={ruleName} onChange={(event) => setRuleName(event.target.value)} placeholder="Scout messages" maxLength={100} />
              </div>
              <div className="field">
                <label htmlFor="rule-account">Account</label>
                <select id="rule-account" value={ruleAccount} onChange={(event) => setRuleAccount(event.target.value)} disabled={connectedAccounts.length === 0}>
                  <option value="">{connectedAccounts.length === 0 ? "No connected accounts" : "Select account"}</option>
                  {connectedAccounts.map((account) => (
                    <option key={account.id} value={account.id}>
                      {account.email}
                    </option>
                  ))}
                </select>
              </div>
            </div>
            <div className="field-row">
              <div className="field grow">
                <label htmlFor="rule-keywords">Keywords (comma or newline separated)</label>
                <input id="rule-keywords" value={ruleKeywords} onChange={(event) => setRuleKeywords(event.target.value)} placeholder="scouting, troop 255, merit badges" />
              </div>
              <div className="field">
                <label htmlFor="rule-interval">Check every (minutes)</label>
                <input
                  id="rule-interval"
                  type="number"
                  min={5}
                  max={1440}
                  value={ruleInterval}
                  onChange={(event) => setRuleInterval(Number(event.target.value))}
                />
              </div>
            </div>
            <div className="field-row">
              <div className="field grow">
                <label htmlFor="rule-senders">Senders (optional)</label>
                <input id="rule-senders" value={ruleSenders} onChange={(event) => setRuleSenders(event.target.value)} placeholder="leader@example.org" />
              </div>
              <div className="field grow">
                <label htmlFor="rule-exclude">Exclude terms (optional)</label>
                <input id="rule-exclude" value={ruleExclude} onChange={(event) => setRuleExclude(event.target.value)} placeholder="newsletter, fundraiser" />
              </div>
            </div>
            <div className="checkbox-row">
              <label className="check-label">
                <input type="checkbox" checked={ruleReplies} onChange={(event) => setRuleReplies(event.target.checked)} /> Include replies
              </label>
              <label className="check-label">
                <input type="checkbox" checked={ruleQuiet} onChange={(event) => setRuleQuiet(event.target.checked)} /> Respect quiet hours
              </label>
            </div>
            {ruleError && (
              <p className="form-error" role="alert">
                {ruleError}
              </p>
            )}
            <button className="btn btn--primary" type="submit" disabled={connectedAccounts.length === 0}>
              <Plus size={15} aria-hidden="true" /> Create rule
            </button>
            <p className="field-hint">Broad rules search expanded keyword variants and paginate results instead of checking only recent unread mail.</p>
          </form>

          <div className="rules-list">
            <h3>Your rules</h3>
            {rules.length === 0 ? (
              <p className="empty-state">No monitoring rules yet.</p>
            ) : (
              <ul className="record-list">
                {rules.map((rule) => {
                  const account = accounts.find((item) => item.id === rule.accountId);
                  return (
                    <li key={rule.id} className="record-item rule-item">
                      <div className="record-main">
                        <div className="record-title-row">
                          <strong>{rule.name}</strong>
                          <span className={`status-badge status-badge--${rule.enabled ? "running" : "paused"}`}>
                            {rule.enabled ? "Active" : "Paused"}
                          </span>
                        </div>
                        <span className="muted-small">
                          {account?.email ?? rule.accountId} · every {rule.intervalMinutes} min · last run {formatRelative(rule.lastRunAt)}
                        </span>
                        <div className="tag-row">
                          {rule.keywords.map((keyword) => (
                            <span key={keyword} className="mini-tag">
                              {keyword}
                            </span>
                          ))}
                          {rule.senders.map((sender) => (
                            <span key={sender} className="mini-tag mini-tag--alt">
                              from {truncate(sender, 28)}
                            </span>
                          ))}
                        </div>
                        {rule.lastError && <p className="inline-error">Last error: {rule.lastError}</p>}
                        {ruleFeedback[rule.id] && <p className="rule-feedback">{ruleFeedback[rule.id]}</p>}
                      </div>
                      <div className="row-actions">
                        <button
                          className="icon-btn"
                          type="button"
                          aria-label={rule.enabled ? `Pause rule: ${rule.name}` : `Resume rule: ${rule.name}`}
                          onClick={() => void toggleRule(rule)}
                          disabled={busyId === rule.id}
                        >
                          {rule.enabled ? <Pause size={15} aria-hidden="true" /> : <Play size={15} aria-hidden="true" />}
                        </button>
                        <button
                          className="icon-btn"
                          type="button"
                          aria-label={`Run rule now: ${rule.name}`}
                          onClick={() => void runRule(rule)}
                          disabled={busyId === rule.id}
                        >
                          <RefreshCw size={15} aria-hidden="true" className={busyId === rule.id ? "spin" : ""} />
                        </button>
                        <button
                          className="icon-btn icon-btn--danger"
                          type="button"
                          aria-label={`Delete rule: ${rule.name}`}
                          onClick={() => void deleteRule(rule)}
                          disabled={busyId === rule.id}
                        >
                          <Trash2 size={15} aria-hidden="true" />
                        </button>
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </div>
      </section>
    </div>
  );
}
