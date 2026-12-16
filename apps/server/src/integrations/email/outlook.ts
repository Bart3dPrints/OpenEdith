import type { EmailAccountView, EmailMessage } from "@openedith/contracts";
import type { OAuthService } from "../oauth";
import { EmailAdapterError, type EmailAdapter, type EmailPage, type EmailPageParams } from "./types";

function stripHtmlBasic(html: string): string {
  return html.replace(/<style[\s\S]*?<\/style>/gi, " ").replace(/<script[\s\S]*?<\/script>/gi, " ").replace(/<br\s*\/?>/gi, "\n").replace(/<\/(p|div|li|tr|h[1-6])>/gi, "\n").replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/[ \t]+/g, " ").replace(/\n\s*\n+/g, "\n\n").trim();
}

function addressOf(recipient: Record<string, unknown> | undefined): string {
  const email = recipient?.emailAddress as Record<string, unknown> | undefined;
  const address = typeof email?.address === "string" ? email.address : "";
  const name = typeof email?.name === "string" ? email.name : "";
  return name && address ? `${name} <${address}>` : address || name;
}

function mapMessage(account: EmailAccountView, raw: Record<string, unknown>): EmailMessage {
  const recipients = Array.isArray(raw.toRecipients) ? (raw.toRecipients as Array<Record<string, unknown>>) : [];
  const categories = Array.isArray(raw.categories) ? raw.categories.map(String) : [];
  const body = raw.body as Record<string, unknown> | undefined;
  const bodyText = body && typeof body.content === "string" ? (body.contentType === "html" ? stripHtmlBasic(body.content) : body.content) : undefined;
  return {
    id: String(raw.id ?? ""),
    threadId: String(raw.conversationId ?? raw.id ?? ""),
    accountId: account.id,
    subject: String(raw.subject ?? "(no subject)"),
    from: addressOf(raw.from as Record<string, unknown> | undefined) || "(unknown sender)",
    to: recipients.map(addressOf).filter(Boolean),
    date: typeof raw.receivedDateTime === "string" ? new Date(raw.receivedDateTime).toISOString() : new Date(0).toISOString(),
    snippet: String(raw.bodyPreview ?? "").slice(0, 300),
    bodyText: bodyText?.slice(0, 100_000),
    unread: raw.isRead === false,
    labels: categories,
    folder: "INBOX",
    hasAttachments: raw.hasAttachments === true,
  };
}

export class OutlookAdapter implements EmailAdapter {
  constructor(
    private readonly oauth: OAuthService,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  private async request(account: EmailAccountView, url: string, forceRefresh = false): Promise<Record<string, unknown>> {
    if (!/^https:\/\/graph\.microsoft\.com\//i.test(url)) throw new EmailAdapterError("provider_error", "Refusing a non-Microsoft Graph URL returned by the mail provider.");
    let token = await this.oauth.getAccessToken(account, forceRefresh);
    let response = await this.fetchImpl(url, { headers: { Authorization: `Bearer ${token}`, Accept: "application/json" } });
    if (response.status === 401 && !forceRefresh) {
      token = await this.oauth.getAccessToken(account, true);
      response = await this.fetchImpl(url, { headers: { Authorization: `Bearer ${token}`, Accept: "application/json" } });
    }
    if (!response.ok) {
      const text = await response.text().catch(() => "");
      let detail = `HTTP ${response.status}`;
      try {
        const json = JSON.parse(text) as { error?: { message?: string; code?: string } };
        detail = json.error?.message ?? json.error?.code ?? detail;
      } catch {
        if (text) detail = text.slice(0, 200);
      }
      if (response.status === 401) throw new EmailAdapterError("auth_error", `Outlook authorization failed for ${account.email}. Reconnect the account. (${detail.slice(0, 180)})`);
      if (response.status === 403) throw new EmailAdapterError("permission_error", `Outlook denied the required mail permission for ${account.email}. Reconnect and grant Mail.Read. (${detail.slice(0, 180)})`);
      if (response.status === 429) throw new EmailAdapterError("rate_limited", `Outlook rate limit reached for ${account.email}. Try again later.`);
      throw new EmailAdapterError("provider_error", `Microsoft Graph returned HTTP ${response.status}: ${detail.slice(0, 200)}`);
    }
    return (await response.json()) as Record<string, unknown>;
  }

  async searchPage(account: EmailAccountView, params: EmailPageParams): Promise<EmailPage> {
    let url: string;
    if (params.cursor) {
      url = params.cursor;
    } else {
      const searchTerms = params.parsed.expandedTerms.filter((term) => !params.parsed.exclusions.some((excluded) => excluded.toLowerCase() === term.toLowerCase()));
      const search = new URLSearchParams();
      search.set("$top", String(Math.max(1, Math.min(50, params.pageSize))));
      search.set("$select", "id,conversationId,subject,from,toRecipients,receivedDateTime,bodyPreview,isRead,hasAttachments,categories");
      search.set("$orderby", "receivedDateTime desc");
      if (searchTerms.length > 0) {
        const kql = searchTerms.slice(0, 8).map((term) => `"${term.replace(/"/g, "")}"`).join(" OR ");
        search.set("$search", kql);
      }
      url = `https://graph.microsoft.com/v1.0/me/mailFolders/inbox/messages?${search.toString()}`;
    }
    let body: Record<string, unknown>;
    try {
      body = await this.request(account, url);
    } catch (error) {
      if (error instanceof EmailAdapterError) throw error;
      throw new EmailAdapterError("network_error", `Could not reach Microsoft Graph: ${(error as Error).message.slice(0, 180)}`);
    }
    const rawList = Array.isArray(body.value) ? (body.value as Array<Record<string, unknown>>) : [];
    const messages = rawList.map((raw) => mapMessage(account, raw));
    const next = typeof body["@odata.nextLink"] === "string" && body["@odata.nextLink"] ? body["@odata.nextLink"] : undefined;
    return { messages, nextCursor: next, scanned: rawList.length };
  }

  async readMessage(account: EmailAccountView, messageId: string): Promise<EmailMessage> {
    const url = `https://graph.microsoft.com/v1.0/me/messages/${encodeURIComponent(messageId)}?$select=id,conversationId,subject,from,toRecipients,receivedDateTime,bodyPreview,body,isRead,hasAttachments,categories`;
    let raw: Record<string, unknown>;
    try {
      raw = await this.request(account, url);
    } catch (error) {
      if (error instanceof EmailAdapterError) throw error;
      throw new EmailAdapterError("network_error", `Could not reach Microsoft Graph: ${(error as Error).message.slice(0, 180)}`);
    }
    return mapMessage(account, raw);
  }
}
