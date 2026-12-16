import { z } from "zod";
import type { CalendarService } from "../integrations/calendar";
import type { EmailService } from "../integrations/email/service";
import type { ToolDefinition, ToolRegistry } from "./types";
import { blocked, complete, fail } from "./types";

const searchSchema = z
  .object({
    query: z.string().trim().min(1).max(500),
    accountId: z.string().trim().max(120).optional(),
    readState: z.enum(["all", "read", "unread"]).optional(),
    limit: z.number().int().min(1).max(100).optional(),
  })
  .strict();
const readSchema = z.object({ accountId: z.string().trim().min(1).max(120), messageId: z.string().trim().min(1).max(300) }).strict();
const calendarSchema = z.object({ accountId: z.string().trim().max(120).optional(), days: z.number().int().min(1).max(30).optional() }).strict();

export function registerMailTools(registry: ToolRegistry, deps: { email?: EmailService; calendar?: CalendarService }): void {
  const emailSearch: ToolDefinition<typeof searchSchema> = {
    id: "email_search",
    title: "Search authorized email",
    description: "Search the user's connected email accounts for real messages. Expands related keywords, handles read/unread and sender/date filters, follows pagination, and reports no-results separately from auth, permission, rate-limit, and incomplete-search outcomes. Only available when the user enables email sharing with cloud models.",
    risk: "low",
    parameters: {
      type: "object",
      properties: {
        query: { type: "string", description: "Search query; supports from:, to:, subject:, after:, before:, is:unread, is:read, and -exclusions." },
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
    precheck: (_args, settings) => {
      if (!settings.privacyAllowEmailToCloud) {
        return { ok: false, code: "email_cloud_sharing_disabled", message: "Sharing email content with cloud models is disabled in settings. Ask the user to enable it in Settings or use the local Mail panel in Connections." };
      }
      return { ok: true };
    },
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
      const codeMap: Record<string, string> = { auth_error: "email_auth_error", permission_error: "email_permission_error", rate_limited: "email_rate_limited", provider_error: "email_provider_error", no_account: "email_no_account" };
      const code = codeMap[result.status] ?? "email_error";
      const status = result.status === "auth_error" || result.status === "permission_error" || result.status === "no_account" ? "blocked" : "failed";
      return { ...fail(code, result.detail, status, data), error: { code, message: result.detail, retryable: result.status === "rate_limited" || result.status === "provider_error" } };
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
    precheck: (_args, settings) => {
      if (!settings.privacyAllowEmailToCloud) {
        return { ok: false, code: "email_cloud_sharing_disabled", message: "Sharing email content with cloud models is disabled in settings." };
      }
      return { ok: true };
    },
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

  const calendarUpcoming: ToolDefinition<typeof calendarSchema> = {
    id: "calendar_upcoming",
    title: "Upcoming calendar events",
    description: "List upcoming calendar events from connected authorized Gmail or Outlook accounts for the next 1–30 days.",
    risk: "low",
    parameters: { type: "object", properties: { accountId: { type: "string" }, days: { type: "integer", minimum: 1, maximum: 30 } }, additionalProperties: false },
    schema: calendarSchema,
    platforms: ["all"],
    timeoutMs: 25000,
    summarize: (args) => ({ title: "Upcoming calendar", summary: `List calendar events for the next ${args.days ?? 7} days.` }),
    async execute(args) {
      if (!deps.calendar) return blocked("calendar_unavailable", "Calendar integration is not available.");
      const result = await deps.calendar.upcoming({ accountId: args.accountId, days: args.days ?? 7 });
      if (result.status === "no_account") return blocked("calendar_no_account", result.detail);
      if (result.status === "provider_error") return fail("calendar_provider_error", result.detail);
      if (result.status === "partial") {
        return { ok: true, status: "partial", summary: result.detail, data: result, evidence: { verified: true, source: "calendar provider", count: result.events.length }, error: { code: "calendar_partial", message: result.detail }, durationMs: 0 };
      }
      return complete(result.detail, result, { verified: true, source: "calendar provider", count: result.events.length });
    },
  };

  registry.register(emailSearch);
  registry.register(emailRead);
  registry.register(calendarUpcoming);
}
