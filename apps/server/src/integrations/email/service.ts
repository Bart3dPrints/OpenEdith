import type { EmailAccountView, EmailMessage, EmailSearchResult } from "@openedith/contracts";
import { AppError } from "../../core/errors";
import { redactString } from "../../core/redact";
import type { Logger } from "../../core/logger";
import type { SecretStore } from "../../security/secrets";
import type { AppDatabase } from "../../storage/database";
import { OAuthError, type OAuthService } from "../oauth";
import { FIXTURE_ACCOUNT_EMAIL, FIXTURE_ACCOUNT_ID, FixtureEmailAdapter } from "./fixture";
import { GmailAdapter } from "./gmail";
import { OutlookAdapter } from "./outlook";
import { parseEmailQuery, type EmailReadState, type ParsedEmailQuery } from "./query";
import { EmailAdapterError, type EmailAdapter } from "./types";

export interface EmailSearchInput {
  accountId?: string;
  query: string;
  readState?: EmailReadState;
  limit?: number;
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
      scopes: ["fixture:read"],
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
        for (const message of page.messages) {
          const key = `${message.accountId}:${message.id}`;
          if (seen.has(key)) continue;
          seen.add(key);
          messages.push(message);
          if (messages.length >= limit) break;
        }
        cursor = page.nextCursor;
        if (!cursor) break;
        if (messages.length >= limit) {
          truncated = true;
          break;
        }
        if (page.messages.length === 0 && !page.nextCursor) break;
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
