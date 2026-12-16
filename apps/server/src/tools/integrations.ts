import { z } from "zod";
import type { CalendarService } from "../integrations/calendar";
import type { EmailService } from "../integrations/email/service";
import type { ToolDefinition, ToolRegistry } from "./types";
import { blocked, complete, fail } from "./types";

const EMAIL_CLOUD_PRECHECK = (_args: unknown, settings: { privacyAllowEmailToCloud: boolean }) => {
  if (!settings.privacyAllowEmailToCloud) {
    return { ok: false, code: "email_cloud_sharing_disabled", message: "Sharing email content with cloud models is disabled in settings. Ask the user to enable it in Settings or use the local Mail panel in Connections." };
  }
  return { ok: true };
};

const searchSchema = z
  .object({
    query: z.string().trim().min(1).max(500),
    accountId: z.string().trim().max(120).optional(),
    readState: z.enum(["all", "read", "unread"]).optional(),
    limit: z.number().int().min(1).max(100).optional(),
  })
  .strict();
const readSchema = z.object({ accountId: z.string().trim().min(1).max(120), messageId: z.string().trim().min(1).max(300) }).strict();
const threadsSchema = z
  .object({
    query: z.string().trim().min(1).max(500),
    accountId: z.string().trim().max(120).optional(),
    readState: z.enum(["all", "read", "unread"]).optional(),
    limit: z.number().int().min(1).max(200).optional(),
  })
  .strict();
const draftSchema = z
  .object({
    accountId: z.string().trim().min(1).max(120),
    to: z.array(z.string().trim().min(3).max(320)).min(1).max(25),
    cc: z.array(z.string().trim().min(3).max(320)).max(25).optional(),
    bcc: z.array(z.string().trim().min(3).max(320)).max(25).optional(),
    subject: z.string().trim().min(1).max(300),
    body: z.string().trim().min(1).max(50_000),
    inReplyTo: z.string().trim().max(500).optional(),
    threadId: z.string().trim().max(200).optional(),
  })
  .strict();
const sendSchema = draftSchema.extend({ confirm: z.literal(true) }).strict();
const calendarSchema = z.object({ accountId: z.string().trim().max(120).optional(), days: z.number().int().min(1).max(30).optional(), local: z.boolean().optional() }).strict();

function emailErrorCode(status: string): string {
  const codeMap: Record<string, string> = { auth_error: "email_auth_error", permission_error: "email_permission_error", rate_limited: "email_rate_limited", provider_error: "email_provider_error", no_account: "email_no_account" };
  return codeMap[status] ?? "email_error";
}

function emailFailure(status: string, detail: string) {
  const code = emailErrorCode(status);
  const blockedStatus = status === "auth_error" || status === "permission_error" || status === "no_account";
  return { ...fail(code, detail, blockedStatus ? "blocked" : "failed"), error: { code, message: detail, retryable: status === "rate_limited" || status === "provider_error" } };
}

function errorCodeOf(error: unknown): string {
  const code = (error as { code?: string }).code;
  if (code) return code;
  const message = (error as Error).message ?? "";
  if (/not configured|oauth/i.test(message)) return "email_auth_error";
  if (/permission|scope/i.test(message)) return "email_permission_error";
  if (/rate limit/i.test(message)) return "email_rate_limited";
  return "email_error";
}

export function registerMailTools(registry: ToolRegistry, deps: { email?: EmailService; calendar?: CalendarService }): void {
  const emailSearch: ToolDefinition<typeof searchSchema> = {
    id: "email_search",
    title: "Search authorized email",
    description: "Search the user's connected email accounts for real messages. Expands related keywords, handles read/unread, sender, subject, date, folder/label filters, follows pagination, and reports no-results separately from auth, permission, rate-limit, and incomplete-search outcomes. Only available when the user enables email sharing with cloud models.",
    risk: "low",
    parameters: {
      type: "object",
      properties: {
        query: { type: "string", description: "Search query; supports from:, to:, subject:, after:, before:, is:unread, is:read, in:, label:, folder:, and -exclusions." },
        accountId: { type: "string", description: "Specific connected account id. Omit to search all connected accounts." },
        readState: { type: "string", enum: ["all", "read", "unread"] },
        limit: { type: "integer", minimum: 1, maximum: 100 },
      },
      required: ["query"],
      additionalProperties: false,
    },
    schema: searchSchema,
    platforms: ["all"],
    timeoutMs: 45000,
    precheck: EMAIL_CLOUD_PRECHECK,
    summarize: (args) => ({ title: "Search email", summary: `Search ${args.accountId ? "the selected account" : "all connected accounts"} for “${args.query}”${args.readState ? ` (${args.readState})` : ""}.` }),
    async execute(args) {
      if (!deps.email) return blocked("email_unavailable", "Email integration is not available.");
      const result = await deps.email.search({ accountId: args.accountId, query: args.query, readState: args.readState, limit: Math.min(100, args.limit ?? 25) });
      const data = {
        status: result.status,
        accountId: result.accountId,
        accountEmail: result.accountEmail,
        query: result.query,
        expandedTerms: result.expandedTerms,
        messages: result.messages.map((message) => ({
          id: message.id,
          threadId: message.threadId,
          accountId: message.accountId,
          subject: message.subject,
          from: message.from,
          to: message.to,
          date: message.date,
          snippet: message.snippet,
          unread: message.unread,
          labels: message.labels,
          folder: message.folder,
          hasAttachments: message.hasAttachments,
        })),
        scanned: result.scanned,
        truncated: result.truncated,
        detail: result.detail,
      };
      if (result.status === "ok") return complete(result.detail, data, { verified: true, source: "email provider", scanned: result.scanned, returned: data.messages.length, truncated: false });
      if (result.status === "no_results") return complete(result.detail, { ...data, noResults: true }, { verified: true, source: "email provider", scanned: result.scanned, returned: 0 });
      if (result.status === "incomplete") {
        const error = { code: "email_search_incomplete", message: result.detail };
        return { ok: true, status: "partial", summary: result.detail, data, evidence: { verified: true, scanned: result.scanned, returned: data.messages.length, truncated: true }, error, durationMs: 0 };
      }
      return emailFailure(result.status, result.detail);
    },
  };

  const emailRead: ToolDefinition<typeof readSchema> = {
    id: "email_read",
    title: "Read email message",
    description: "Read the full content of one authorized email message by account id and message id. Only available when the user enables email sharing with cloud models.",
    risk: "low",
    parameters: { type: "object", properties: { accountId: { type: "string" }, messageId: { type: "string" } }, required: ["accountId", "messageId"], additionalProperties: false },
    schema: readSchema,
    platforms: ["all"],
    timeoutMs: 25000,
    precheck: EMAIL_CLOUD_PRECHECK,
    summarize: (args) => ({ title: "Read email", summary: `Read message ${args.messageId} from account ${args.accountId}.` }),
    async execute(args) {
      if (!deps.email) return blocked("email_unavailable", "Email integration is not available.");
      try {
        const message = await deps.email.read(args.accountId, args.messageId);
        return complete(`Read “${message.subject}” from ${message.from} (${message.date}).`, { message }, { verified: true, source: "email provider" });
      } catch (error) {
        const appError = error as { code?: string; message?: string };
        return blocked(appError.code ?? "email_read_failed", appError.message ?? "Could not read the message.");
      }
    },
  };

  const emailAttachments: ToolDefinition<typeof readSchema> = {
    id: "email_attachments",
    title: "List email attachments",
    description: "List attachment metadata (filename, type, size) for one authorized email message. Does not download or open attachments. Only available when the user enables email sharing with cloud models.",
    risk: "low",
    parameters: { type: "object", properties: { accountId: { type: "string" }, messageId: { type: "string" } }, required: ["accountId", "messageId"], additionalProperties: false },
    schema: readSchema,
    platforms: ["all"],
    timeoutMs: 20000,
    precheck: EMAIL_CLOUD_PRECHECK,
    summarize: (args) => ({ title: "List attachments", summary: `List attachment metadata for message ${args.messageId} in account ${args.accountId}.` }),
    async execute(args) {
      if (!deps.email) return blocked("email_unavailable", "Email integration is not available.");
      try {
        const result = await deps.email.attachments(args.accountId, args.messageId);
        return complete(result.detail, result, { verified: true, source: "email provider", attachmentCount: result.attachments.length, downloaded: false });
      } catch (error) {
        const code = errorCodeOf(error);
        const message = (error as Error).message || "Could not list attachments.";
        const stop = code === "email_account_unavailable" || code === "email_auth_error" || code === "email_permission_error" || code.includes("unavailable");
        return blocked(stop ? code : "email_attachments_failed", message);
      }
    },
  };

  const emailThreads: ToolDefinition<typeof threadsSchema> = {
    id: "email_threads",
    title: "Group email results into conversations",
    description: "Search authorized email and group matching messages into conversation threads with participants, message counts, unread counts, and latest dates. Use this to summarize a thread or find what needs attention. Only available when email sharing with cloud models is enabled.",
    risk: "low",
    parameters: {
      type: "object",
      properties: {
        query: { type: "string", description: "Search query; same operators as email_search." },
        accountId: { type: "string" },
        readState: { type: "string", enum: ["all", "read", "unread"] },
        limit: { type: "integer", minimum: 1, maximum: 200 },
      },
      required: ["query"],
      additionalProperties: false,
    },
    schema: threadsSchema,
    platforms: ["all"],
    timeoutMs: 45000,
    precheck: EMAIL_CLOUD_PRECHECK,
    summarize: (args) => ({ title: "Summarize email threads", summary: `Group messages matching “${args.query}” into conversation threads.` }),
    async execute(args) {
      if (!deps.email) return blocked("email_unavailable", "Email integration is not available.");
      const result = await deps.email.threads({ accountId: args.accountId, query: args.query, readState: args.readState, limit: Math.min(200, args.limit ?? 100) });
      if (result.status === "ok") return complete(result.detail, result, { verified: true, source: "email provider", threads: result.threadCount, scanned: result.scanned });
      if (result.status === "no_results") return complete(result.detail, { ...result, noResults: true }, { verified: true, source: "email provider", threads: 0, scanned: result.scanned });
      if (result.status === "incomplete") {
        return { ok: true, status: "partial", summary: result.detail, data: result, evidence: { verified: true, threads: result.threadCount, scanned: result.scanned, truncated: true }, error: { code: "email_search_incomplete", message: result.detail }, durationMs: 0 };
      }
      return emailFailure(result.status, result.detail);
    },
  };

  const emailDraftCreate: ToolDefinition<typeof draftSchema> = {
    id: "email_draft_create",
    title: "Create email draft",
    description: "Create a draft email in a connected mailbox without sending it. Use after searching/reading relevant mail. Creating a draft modifies the mailbox, so it asks for approval by default. Only available when email sharing with cloud models is enabled.",
    risk: "medium",
    parameters: {
      type: "object",
      properties: {
        accountId: { type: "string" },
        to: { type: "array", items: { type: "string" }, description: "Recipient email addresses." },
        cc: { type: "array", items: { type: "string" } },
        bcc: { type: "array", items: { type: "string" } },
        subject: { type: "string" },
        body: { type: "string" },
        inReplyTo: { type: "string" },
        threadId: { type: "string" },
      },
      required: ["accountId", "to", "subject", "body"],
      additionalProperties: false,
    },
    schema: draftSchema,
    platforms: ["all"],
    timeoutMs: 25000,
    precheck: EMAIL_CLOUD_PRECHECK,
    summarize: (args) => ({ title: "Create email draft", summary: `Create a draft to ${args.to.join(", ")} with subject “${args.subject}”. Body preview: ${args.body.slice(0, 140)}${args.body.length > 140 ? "…" : ""}` }),
    async execute(args) {
      if (!deps.email) return blocked("email_unavailable", "Email integration is not available.");
      try {
        const draft = await deps.email.createDraft(args);
        return complete(draft.detail, { draft, sent: false, verified: true }, { verified: true, source: "email provider", draftId: draft.draftId, sent: false });
      } catch (error) {
        const code = errorCodeOf(error);
        const message = (error as Error).message || "Could not create the draft.";
        const stop = code === "email_send_requires_approval" || code === "email_account_unavailable" || code === "email_auth_error" || code === "email_permission_error" || code === "invalid_email_address" || code === "missing_recipient" || code === "missing_subject" || code === "missing_body";
        return stop ? blocked(code, message) : fail(code, message);
      }
    },
  };

  const emailSend: ToolDefinition<typeof sendSchema> = {
    id: "email_send",
    title: "Send email (approval required)",
    description: "Send an email from a connected account. High-risk and irreversible: always requires explicit one-time user approval that shows the recipient, subject, and body preview, and the arguments must include confirm=true. Never send without the user's explicit confirmation. Only available when email sharing with cloud models is enabled.",
    risk: "high",
    requiresApproval: true,
    parameters: {
      type: "object",
      properties: {
        accountId: { type: "string" },
        to: { type: "array", items: { type: "string" }, description: "Recipient email addresses." },
        cc: { type: "array", items: { type: "string" } },
        bcc: { type: "array", items: { type: "string" } },
        subject: { type: "string" },
        body: { type: "string" },
        inReplyTo: { type: "string" },
        threadId: { type: "string" },
        confirm: { type: "boolean", description: "Must be true. Confirms the send action; the user is still asked for one-time approval." },
      },
      required: ["accountId", "to", "subject", "body", "confirm"],
      additionalProperties: false,
    },
    schema: sendSchema,
    platforms: ["all"],
    timeoutMs: 30000,
    precheck: EMAIL_CLOUD_PRECHECK,
    summarize: (args) => ({ title: "Send email", summary: `Send email to ${args.to.join(", ")}${args.cc?.length ? ` (cc ${args.cc.join(", ")})` : ""} with subject “${args.subject}”. Body preview: ${args.body.slice(0, 160)}${args.body.length > 160 ? "…" : ""}` }),
    async execute(args) {
      if (!deps.email) return blocked("email_unavailable", "Email integration is not available.");
      if (args.confirm !== true) return blocked("email_confirm_required", "Sending requires confirm=true and explicit user approval. Nothing was sent.");
      try {
        const result = await deps.email.send({ ...args, approved: true });
        if (!result.accepted) return fail("email_send_not_accepted", result.detail || "The provider did not accept the message.", "failed", { sent: false });
        return complete(result.detail, { sent: true, ...result }, { verified: true, source: "email provider", accepted: true, sentId: result.sentId, httpStatus: result.httpStatus });
      } catch (error) {
        const code = errorCodeOf(error);
        const message = (error as Error).message || "Could not send the email.";
        const stop = code === "email_send_requires_approval" || code === "email_account_unavailable" || code === "email_auth_error" || code === "email_permission_error" || code === "invalid_email_address" || code === "missing_recipient" || code === "missing_subject" || code === "missing_body";
        return stop ? blocked(code, message) : fail(code, message);
      }
    },
  };

  const calendarUpcoming: ToolDefinition<typeof calendarSchema> = {
    id: "calendar_upcoming",
    title: "Upcoming calendar events",
    description: "List upcoming real calendar events for the next 1–30 days. Uses connected authorized Gmail or Outlook calendar accounts when available. On macOS, pass local=true to explicitly read the local Calendar app; this can show an Automation/Calendar permission prompt. Never invents events.",
    risk: "low",
    parameters: { type: "object", properties: { accountId: { type: "string" }, days: { type: "integer", minimum: 1, maximum: 30 }, local: { type: "boolean", description: "On macOS only, read the local Calendar app (may prompt for Automation/Calendar permission)." } }, additionalProperties: false },
    schema: calendarSchema,
    platforms: ["all"],
    timeoutMs: 30000,
    summarize: (args) => ({ title: "Upcoming calendar", summary: `List calendar events for the next ${args.days ?? 7} days.` }),
    async execute(args) {
      if (!deps.calendar) return blocked("calendar_unavailable", "Calendar integration is not available.");
      const result = await deps.calendar.upcoming({ accountId: args.accountId, days: args.days ?? 7, local: args.local === true });
      if (result.status === "no_account") return blocked("calendar_no_account", result.detail);
      if (result.status === "permission_error") return blocked("calendar_permission_denied", result.detail);
      if (result.status === "provider_error") return fail("calendar_provider_error", result.detail);
      if (result.status === "partial") {
        return { ok: true, status: "partial", summary: result.detail, data: result, evidence: { verified: true, source: result.source ?? "calendar provider", count: result.events.length }, error: { code: "calendar_partial", message: result.detail }, durationMs: 0 };
      }
      return complete(result.detail, result, { verified: true, source: result.source ?? "calendar provider", count: result.events.length });
    },
  };

  registry.register(emailSearch);
  registry.register(emailRead);
  registry.register(emailAttachments);
  registry.register(emailThreads);
  registry.register(emailDraftCreate);
  registry.register(emailSend);
  registry.register(calendarUpcoming);
}
