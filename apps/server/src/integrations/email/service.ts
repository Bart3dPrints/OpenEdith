import type { EmailAccountView, EmailMessage, EmailSearchResult } from "@openedith/contracts";
import { AppError } from "../../core/errors";
import { redactString } from "../../core/redact";
import type { Logger } from "../../core/logger";
import { asAppError } from "../mail-tools";
import type { SecretStore } from "../../security/secrets";
import type { AppDatabase } from "../../storage/database";
import { OAuthError, type OAuthProvider, type OAuthService } from "../oauth";
import { FIXTURE_ACCOUNT_EMAIL, FIXTURE_ACCOUNT_ID, FixtureEmailAdapter } from "./fixture";
import { GmailAdapter } from "./gmail";
import { OutlookAdapter } from "./outlook";
import { parseEmailQuery, type EmailReadState, type ParsedEmailQuery } from "./query";
import {
  EmailAdapterError,
  type EmailAdapter,
  type EmailAttachment,
  type EmailDraftInput,
  type EmailDraftResult,
  type EmailSendResult,
} from "./types";

export interface EmailSearchInput {
  accountId?: string;
  query: string;
  readState?: EmailReadState;
  limit?: number;
}

export interface EmailDraftServiceInput {
  accountId: string;
  to: string[];
  cc?: string[];
  bcc?: string[];
  subject: string;
  body: string;
  inReplyTo?: string;
  threadId?: string;
}

export interface EmailThreadSummary {
  threadId: string;
  subject: string;
  participants: string[];
  messageCount: number;
  unreadCount: number;
  latestDate: string;
  messages: Array<{ id: string; subject: string; from: string; date: string; unread: boolean; snippet: string }>;
}

export interface EmailThreadsResult {
  status: EmailSearchResult["status"];
  query: string;
  expandedTerms: string[];
  threadCount: number;
  threads: EmailThreadSummary[];
  scanned: number;
  truncated: boolean;
  detail: string;
}

const ERROR_STATUS: Record<string, EmailSearchResult["status"]> = {
  auth_error: "auth_error",
  rate_limited: "rate_limited",
  permission_error: "permission_error",
  provider_error: "provider_error",
  network_error: "provider_error",
  oauth_not_configured: "auth_error",
};

function normalizeAdapterError(error: unknown): { status: EmailSearchResult["status"]; detail: string } {
  if (error instanceof EmailAdapterError) return { status: ERROR_STATUS[error.code] ?? "provider_error", detail: redactString(error.message) };
  if (error instanceof OAuthError) return { status: ERROR_STATUS[error.code] ?? "auth_error", detail: redactString(error.message) };
  return { status: "provider_error", detail: redactString((error as Error).message || "Email provider error") };
}

const EMAIL_ADDRESS = /^[A-Za-z0-9.!#$%&*+/=?^_`{|}~-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$/;

function cleanRecipients(values: string[] | undefined, field: string): string[] {
  if (!values) return [];
  const cleaned: string[] = [];
  for (const raw of values) {
    const value = String(raw).trim();
    if (!value) continue;
    if (/[\r\n]/.test(value) || !EMAIL_ADDRESS.test(value)) throw new AppError("invalid_email_address", `${field} contains an invalid email address: “${value.slice(0, 80)}”.`, 422);
    if (!cleaned.some((existing) => existing.toLowerCase() === value.toLowerCase())) cleaned.push(value);
  }
  if (cleaned.length > 25) throw new AppError("too_many_recipients", `${field} can contain at most 25 addresses.`, 422);
  return cleaned;
}

function normalizeDraftInput(input: EmailDraftServiceInput): EmailDraftInput {
  const to = cleanRecipients(input.to, "To");
  if (to.length === 0) throw new AppError("missing_recipient", "Add at least one valid recipient email address.", 422);
  const cc = cleanRecipients(input.cc, "Cc");
  const bcc = cleanRecipients(input.bcc, "Bcc");
  const subject = String(input.subject ?? "").replace(/[\r\n]+/g, " ").trim();
  if (!subject) throw new AppError("missing_subject", "Add a subject for the email.", 422);
  if (subject.length > 300) throw new AppError("subject_too_long", "Email subjects must be 300 characters or fewer.", 422);
  const body = String(input.body ?? "").trim();
  if (!body) throw new AppError("missing_body", "Add a message body.", 422);
  if (body.length > 50_000) throw new AppError("body_too_long", "Email bodies must be 50,000 characters or fewer.", 422);
  return { to, cc, bcc, subject, body, inReplyTo: input.inReplyTo, threadId: input.threadId };
}

export class EmailService {
  private readonly adapters = new Map<string, EmailAdapter>();

  constructor(
    private readonly db: AppDatabase,
    private readonly oauth: OAuthService,
    private readonly secrets: SecretStore,
    private readonly options: { fixtures?: boolean; fetchImpl?: typeof fetch; logger?: Logger } = {},
  ) {
    const fetchImpl = options.fetchImpl ?? fetch;
    this.adapters.set("gmail", new GmailAdapter(oauth, fetchImpl));
    this.adapters.set("outlook", new OutlookAdapter(oauth, fetchImpl));
    if (options.fixtures) {
      this.adapters.set("fixture", new FixtureEmailAdapter(FIXTURE_ACCOUNT_ID));
      this.ensureFixtureAccount();
    }
  }

  /** Only used in explicit fixture mode or tests. */
  ensureFixtureAccount(): EmailAccountView {
    const existing = this.db.getEmailAccount(FIXTURE_ACCOUNT_ID);
    if (existing) return existing;
    return this.db.upsertEmailAccount({
      id: FIXTURE_ACCOUNT_ID,
      provider: "fixture",
      email: FIXTURE_ACCOUNT_EMAIL,
      label: "Synthetic test mailbox (fixture)",
      connected: true,
      scopes: ["fixture:read", "fixture:send"],
    });
  }

  registerAdapter(provider: string, adapter: EmailAdapter): void {
    this.adapters.set(provider, adapter);
  }

  listAccounts(): EmailAccountView[] {
    return this.db.listEmailAccounts();
  }

  private resolveAccounts(accountId?: string): { accounts: EmailAccountView[]; error?: EmailSearchResult } {
    const all = this.db.listEmailAccounts();
    if (accountId) {
      const found = all.find((account) => account.id === accountId);
      if (!found) {
        return { accounts: [], error: this.emptyResult("no_account", `Email account ${accountId} was not found.`, "") };
      }
      if (!found.connected) return { accounts: [], error: this.emptyResult("auth_error", `Email account ${found.email} is disconnected. Reconnect it first.`, "", found) };
      if (!this.adapters.has(found.provider)) return { accounts: [], error: this.emptyResult("provider_error", `No adapter is available for ${found.provider}.`, "", found) };
      return { accounts: [found] };
    }
    const connected = all.filter((account) => account.connected && this.adapters.has(account.provider));
    if (connected.length === 0) {
      return { accounts: [], error: this.emptyResult("no_account", "No authorized email account is connected. Connect Gmail or Outlook in Connections.", "") };
    }
    return { accounts: connected };
  }

  private requireAccount(accountId: string): { account?: EmailAccountView; adapter?: EmailAdapter } {
    const account = this.db.getEmailAccount(accountId);
    if (!account) throw new AppError("email_account_unavailable", "That email account was not found. Choose a connected account.", 404);
    if (!account.connected) throw new AppError("email_account_unavailable", `The account ${account.email} is disconnected. Reconnect it in Connections.`, 409);
    const adapter = this.adapters.get(account.provider);
    if (!adapter) throw new AppError("email_provider_unavailable", `No adapter is available for ${account.provider}.`, 400);
    return { account, adapter };
  }

  private emptyResult(status: EmailSearchResult["status"], detail: string, query: string, account?: EmailAccountView, expandedTerms: string[] = []): EmailSearchResult {
    return { status, accountId: account?.id, accountEmail: account?.email, query, expandedTerms, messages: [], scanned: 0, truncated: false, detail };
  }

  private async searchAccount(account: EmailAccountView, parsed: ParsedEmailQuery, limit: number): Promise<EmailSearchResult> {
    const adapter = this.adapters.get(account.provider);
    if (!adapter) return this.emptyResult("provider_error", `No adapter is available for ${account.provider}.`, parsed.raw, account, parsed.expandedTerms);
    const messages: EmailMessage[] = [];
    const seen = new Set<string>();
    let cursor: string | undefined;
    let scanned = 0;
    let pages = 0;
    let truncated = false;
    const pageSize = account.provider === "fixture" ? 5 : Math.min(50, Math.max(1, limit));
    try {
      for (;;) {
        if (pages >= 40) {
          truncated = true;
          break;
        }
        const page = await adapter.searchPage(account, { parsed, readState: parsed.readState, pageSize, cursor });
        pages++;
        scanned += page.scanned;
        let added = 0;
        for (const message of page.messages) {
          if (messages.length >= limit) break;
          const key = `${message.accountId}:${message.id}`;
          if (seen.has(key)) continue;
          seen.add(key);
          messages.push(message);
          added++;
        }
        cursor = page.nextCursor;
        if (messages.length >= limit) {
          // There are more matches if this page had more results than we kept or another page exists.
          if (added < page.messages.length || Boolean(cursor)) truncated = true;
          break;
        }
        if (!cursor) break;
        if (page.messages.length === 0) break;
      }
    } catch (error) {
      const normalized = normalizeAdapterError(error);
      return this.emptyResult(normalized.status, `${account.email}: ${normalized.detail}`, parsed.raw, account, parsed.expandedTerms);
    }
    this.db.updateEmailAccountSync(account.id);
    const sorted = messages.sort((a, b) => Date.parse(b.date) - Date.parse(a.date));
    if (sorted.length === 0) {
      return this.emptyResult("no_results", `No messages matched in ${account.email} for the scoped query (${scanned} scanned).`, parsed.raw, account, parsed.expandedTerms);
    }
    const status: EmailSearchResult["status"] = truncated ? "incomplete" : "ok";
    return {
      status,
      accountId: account.id,
      accountEmail: account.email,
      query: parsed.raw,
      expandedTerms: parsed.expandedTerms,
      messages: sorted,
      scanned,
      truncated,
      detail: truncated
        ? `Returned the first ${sorted.length} matches from ${account.email}; more results remain in the mailbox. Narrow the query or raise the limit. ${scanned} messages scanned.`
        : `Found ${sorted.length} matching message${sorted.length === 1 ? "" : "s"} in ${account.email} (${scanned} scanned).`,
    };
  }

  async search(input: EmailSearchInput): Promise<EmailSearchResult> {
    const query = input.query.trim();
    if (!query) throw new AppError("empty_query", "Enter an email search query.", 422);
    const limit = Math.max(1, Math.min(200, Math.round(input.limit ?? 25)));
    const parsed = parseEmailQuery(query, input.readState ?? "all");
    const resolved = this.resolveAccounts(input.accountId);
    if (resolved.error) return { ...resolved.error, query, expandedTerms: parsed.expandedTerms };
    if (resolved.accounts.length === 1) return this.searchAccount(resolved.accounts[0]!, parsed, limit);

    const perAccount = await Promise.all(resolved.accounts.map((account) => this.searchAccount(account, parsed, limit)));
    const allMessages = perAccount.flatMap((result) => result.messages).sort((a, b) => Date.parse(b.date) - Date.parse(a.date));
    const combined = allMessages.slice(0, limit);
    const truncated = allMessages.length > limit || perAccount.some((result) => result.truncated);
    const errors = perAccount.filter((result) => !["ok", "no_results", "incomplete"].includes(result.status));
    const nonEmpty = perAccount.filter((result) => result.messages.length > 0);
    const scanned = perAccount.reduce((sum, result) => sum + result.scanned, 0);
    const accountEmails = resolved.accounts.map((account) => account.email);
    let status: EmailSearchResult["status"];
    if (nonEmpty.length > 0) status = truncated || errors.length > 0 || perAccount.some((r) => r.status === "incomplete") ? "incomplete" : "ok";
    else if (errors.length === perAccount.length) status = errors[0]!.status;
    else if (errors.length > 0) status = errors[0]!.status;
    else status = truncated ? "incomplete" : "no_results";
    const details = perAccount.map((result) => result.detail).join(" | ");
    return {
      status,
      accountEmail: accountEmails.join(", "),
      query,
      expandedTerms: parsed.expandedTerms,
      messages: combined,
      scanned,
      truncated,
      detail: `${resolved.accounts.length} accounts searched (${scanned} messages scanned). ${details}`,
    };
  }

  async threads(input: EmailSearchInput): Promise<EmailThreadsResult> {
    const result = await this.search({ ...input, limit: Math.max(input.limit ?? 100, 100) });
    const groups = new Map<string, EmailMessage[]>();
    for (const message of result.messages) {
      const list = groups.get(message.threadId) ?? [];
      list.push(message);
      groups.set(message.threadId, list);
    }
    const threads: EmailThreadSummary[] = [];
    for (const [threadId, messages] of groups) {
      const sorted = [...messages].sort((a, b) => Date.parse(a.date) - Date.parse(b.date));
      const latest = sorted[sorted.length - 1]!;
      const participants = [...new Set(messages.map((message) => message.from))].slice(0, 12);
      threads.push({
        threadId,
        subject: latest.subject,
        participants,
        messageCount: messages.length,
        unreadCount: messages.filter((message) => message.unread).length,
        latestDate: latest.date,
        messages: messages
          .slice(0, 12)
          .map((message) => ({ id: message.id, subject: message.subject, from: message.from, date: message.date, unread: message.unread, snippet: message.snippet.slice(0, 240) })),
      });
    }
    threads.sort((a, b) => Date.parse(b.latestDate) - Date.parse(a.latestDate));
    return {
      status: result.status,
      query: result.query,
      expandedTerms: result.expandedTerms,
      threadCount: threads.length,
      threads: threads.slice(0, 40),
      scanned: result.scanned,
      truncated: result.truncated,
      detail: result.messages.length > 0
        ? `${threads.length} conversation thread${threads.length === 1 ? "" : "s"} across ${result.messages.length} messages (${result.scanned} scanned). ${result.detail}`
        : result.detail,
    };
  }

  async read(accountId: string, messageId: string): Promise<EmailMessage> {
    const account = this.db.getEmailAccount(accountId);
    if (!account || !account.connected) throw new AppError("email_account_unavailable", "That email account is not connected.", 404);
    const adapter = this.adapters.get(account.provider);
    if (!adapter) throw new AppError("email_provider_unavailable", `No adapter is available for ${account.provider}.`, 400);
    try {
      return await adapter.readMessage(account, messageId);
    } catch (error) {
      const normalized = normalizeAdapterError(error);
      throw new AppError(`email_${normalized.status}`, normalized.detail, normalized.status === "rate_limited" ? 429 : 502);
    }
  }

  async attachments(accountId: string, messageId: string): Promise<{ accountId: string; accountEmail: string; messageId: string; attachments: EmailAttachment[]; detail: string }> {
    const { account, adapter } = this.requireAccount(accountId);
    if (!adapter!.listAttachments) throw new AppError("email_attachments_unavailable", `Attachment listing is not supported for ${account!.provider}.`, 501);
    try {
      const attachments = await adapter!.listAttachments(account!, messageId);
      return {
        accountId: account!.id,
        accountEmail: account!.email,
        messageId,
        attachments,
        detail: attachments.length > 0 ? `${attachments.length} attachment${attachments.length === 1 ? "" : "s"} found for message ${messageId} in ${account!.email}. Only metadata is shown; nothing was downloaded.` : `Message ${messageId} in ${account!.email} has no attachments.`,
      };
    } catch (error) {
      if (error instanceof AppError) throw error;
      const normalized = normalizeAdapterError(error);
      throw new AppError(`email_${normalized.status}`, normalized.detail, normalized.status === "rate_limited" ? 429 : 502);
    }
  }

  async createDraft(input: EmailDraftServiceInput): Promise<EmailDraftResult> {
    const { account, adapter } = this.requireAccount(input.accountId);
    if (!adapter!.createDraft) throw new AppError("email_draft_unavailable", `Draft creation is not supported for ${account!.provider}.`, 501);
    const normalized = normalizeDraftInput(input);
    try {
      return await adapter!.createDraft(account!, normalized);
    } catch (error) {
      if (error instanceof AppError) throw error;
      const normalizedError = normalizeAdapterError(error);
      throw new AppError(`email_${normalizedError.status}`, normalizedError.detail, normalizedError.status === "rate_limited" ? 429 : 502);
    }
  }

  async send(input: EmailDraftServiceInput & { approved: boolean }): Promise<EmailSendResult> {
    if (input.approved !== true) {
      throw new AppError("email_send_requires_approval", "Sending email requires explicit one-time approval. Create a draft first, or ask again and approve the send action.", 403);
    }
    const { account, adapter } = this.requireAccount(input.accountId);
    if (!adapter!.sendMessage) throw new AppError("email_send_unavailable", `Sending is not supported for ${account!.provider}.`, 501);
    const normalized = normalizeDraftInput(input);
    try {
      const result = await adapter!.sendMessage(account!, normalized);
      if (!result.accepted) return result;
      return result;
    } catch (error) {
      if (error instanceof AppError) throw error;
      const normalizedError = normalizeAdapterError(error);
      throw new AppError(`email_${normalizedError.status}`, normalizedError.detail, normalizedError.status === "rate_limited" ? 429 : 502);
    }
  }

  /** Non-secret connection and authorization diagnostics for the HUD and tools. */
  async diagnostics(): Promise<{
    anyConnected: boolean;
    accounts: Array<{
      id: string;
      provider: string;
      email: string;
      label: string;
      connected: boolean;
      hasRefreshToken: boolean;
      accessTokenCached: boolean;
      accessTokenExpiresAt?: string;
      expired: boolean;
      usable: boolean;
      canSend: boolean;
      missingScopes: string[];
    }>;
    providers: Array<{ provider: OAuthProvider; configured: boolean; hasClientId: boolean; hasClientSecret: boolean; redirectUri: string; missing: string[] }>;
  }> {
    const accounts = this.db.listEmailAccounts();
    const providers = [await this.oauth.providerConfigStatus("gmail"), await this.oauth.providerConfigStatus("outlook")];
    const resultAccounts = [];
    for (const account of accounts) {
      const token = await this.oauth.accountTokenStatus(account);
      const missingScopes: string[] = [];
      if (account.provider === "gmail" && !account.scopes.includes("https://www.googleapis.com/auth/gmail.compose")) missingScopes.push("Gmail compose/read (reconnect the account)");
      if (account.provider === "outlook") {
        if (!account.scopes.includes("Mail.ReadWrite")) missingScopes.push("Mail.ReadWrite (reconnect the account)");
        if (!account.scopes.includes("Mail.Send")) missingScopes.push("Mail.Send (reconnect the account)");
      }
      resultAccounts.push({
        id: account.id,
        provider: account.provider,
        email: account.email,
        label: account.label,
        connected: account.connected,
        hasRefreshToken: token.hasRefreshToken,
        accessTokenCached: token.accessTokenCached,
        accessTokenExpiresAt: token.accessTokenExpiresAt,
        expired: token.expired,
        usable: token.usable,
        canSend: account.provider === "fixture" ? true : missingScopes.length === 0 && (account.provider === "gmail" || account.provider === "outlook"),
        missingScopes,
      });
    }
    return { anyConnected: accounts.some((account) => account.connected), accounts: resultAccounts, providers };
  }

  async disconnect(accountId: string): Promise<boolean> {
    const account = this.db.getEmailAccount(accountId);
    if (!account) return false;
    if (account.provider !== "fixture") await this.oauth.disconnect(accountId);
    return this.db.deleteEmailAccount(accountId);
  }

  async anyConnected(): Promise<boolean> {
    return this.db.listEmailAccounts().some((account) => account.connected);
  }

  // Keep a reference so secret store backends are visible to tests/diagnostics without exposing values.
  describeStorage(): string {
    return this.secrets.describe();
  }
}

export { asAppError };
