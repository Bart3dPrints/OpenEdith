import type { EmailAccountView, EmailMessage } from "@openedith/contracts";
import type { OAuthService } from "../oauth";
import { messageMatchesFilters } from "./query";
import {
  EmailAdapterError,
  type EmailAdapter,
  type EmailAttachment,
  type EmailDraftInput,
  type EmailDraftResult,
  type EmailPage,
  type EmailPageParams,
  type EmailSendResult,
} from "./types";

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
    folder: undefined,
    hasAttachments: raw.hasAttachments === true,
  };
}

function recipientsOf(addresses: string[] | undefined): Array<{ emailAddress: { address: string } }> {
  return (addresses ?? []).map((address) => ({ emailAddress: { address: address.trim() } })).filter((item) => item.emailAddress.address);
}

function outlookPayload(input: EmailDraftInput): Record<string, unknown> {
  return {
    subject: input.subject,
    body: { contentType: "Text", content: input.body },
    toRecipients: recipientsOf(input.to),
    ...(input.cc && input.cc.length > 0 ? { ccRecipients: recipientsOf(input.cc) } : {}),
    ...(input.bcc && input.bcc.length > 0 ? { bccRecipients: recipientsOf(input.bcc) } : {}),
  };
}

export class OutlookAdapter implements EmailAdapter {
  constructor(
    private readonly oauth: OAuthService,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  private async request(
    account: EmailAccountView,
    url: string,
    init: { method?: string; body?: unknown } = {},
    forceRefresh = false,
  ): Promise<{ status: number; body: Record<string, unknown> }> {
    if (!/^https:\/\/graph\.microsoft\.com\//i.test(url)) throw new EmailAdapterError("provider_error", "Refusing a non-Microsoft Graph URL returned by the mail provider.");
    let token = await this.oauth.getAccessToken(account, forceRefresh);
    const send = async (bearer: string): Promise<Response> =>
      this.fetchImpl(url, {
        method: init.method ?? "GET",
        headers: {
          Authorization: `Bearer ${bearer}`,
          Accept: "application/json",
          ...(init.body !== undefined ? { "Content-Type": "application/json" } : {}),
        },
        body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
      });
    let response = await send(token);
    if (response.status === 401 && !forceRefresh) {
      token = await this.oauth.getAccessToken(account, true);
      response = await send(token);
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
      if (response.status === 403) throw new EmailAdapterError("permission_error", `Outlook denied the required mail permission for ${account.email}. Reconnect and grant Mail.ReadWrite, Mail.Send, and Calendars.Read. (${detail.slice(0, 180)})`);
      if (response.status === 429) throw new EmailAdapterError("rate_limited", `Outlook rate limit reached for ${account.email}. Try again later.`);
      throw new EmailAdapterError("provider_error", `Microsoft Graph returned HTTP ${response.status}: ${detail.slice(0, 200)}`);
    }
    const text = await response.text().catch(() => "");
    if (!text.trim()) return { status: response.status, body: {} };
    try {
      return { status: response.status, body: JSON.parse(text) as Record<string, unknown> };
    } catch {
      throw new EmailAdapterError("provider_error", "Microsoft Graph returned a non-JSON response.");
    }
  }

  private async requestJson(account: EmailAccountView, url: string, init: { method?: string; body?: unknown } = {}): Promise<Record<string, unknown>> {
    try {
      return (await this.request(account, url, init)).body;
    } catch (error) {
      if (error instanceof EmailAdapterError) throw error;
      throw new EmailAdapterError("network_error", `Could not reach Microsoft Graph: ${(error as Error).message.slice(0, 180)}`);
    }
  }

  async searchPage(account: EmailAccountView, params: EmailPageParams): Promise<EmailPage> {
    let url: string;
    if (params.cursor) {
      url = params.cursor;
    } else {
      const searchTerms = params.parsed.expandedTerms.filter((term) => !params.parsed.exclusions.some((excluded) => excluded.toLowerCase() === term.toLowerCase()));
      const search = new URLSearchParams();
      const top = Math.max(1, Math.min(50, Math.max(params.pageSize, searchTerms.length > 0 ? 30 : params.pageSize)));
      search.set("$top", String(top));
      search.set("$select", "id,conversationId,subject,from,toRecipients,receivedDateTime,bodyPreview,isRead,hasAttachments,categories");
      if (searchTerms.length > 0) {
        const kql = searchTerms.slice(0, 10).map((term) => `"${term.replace(/"/g, "")}"`).join(" OR ");
        search.set("$search", kql);
      } else {
        search.set("$orderby", "receivedDateTime desc");
      }
      const folder = params.parsed.folder?.toLowerCase();
      const base = folder === "inbox" ? "https://graph.microsoft.com/v1.0/me/mailFolders/inbox/messages" : "https://graph.microsoft.com/v1.0/me/messages";
      url = `${base}?${search.toString()}`;
    }
    const body = await this.requestJson(account, url);
    const rawList = Array.isArray(body.value) ? (body.value as Array<Record<string, unknown>>) : [];
    const mapped = rawList.map((raw) => mapMessage(account, raw));
    // The Graph endpoint spans all folders, so folder filtering is handled by choosing the inbox endpoint; other filters are applied locally with the same rules as the fixture.
    const filterParsed = { ...params.parsed, folder: undefined, readState: params.readState };
    const messages = mapped.filter((message) =>
      messageMatchesFilters({
        parsed: filterParsed,
        subject: message.subject,
        from: message.from,
        to: message.to,
        body: `${message.snippet}\n${message.bodyText ?? ""}`,
        date: message.date,
        unread: message.unread,
        labels: message.labels,
        folder: undefined,
      }),
    );
    const next = typeof body["@odata.nextLink"] === "string" && body["@odata.nextLink"] ? body["@odata.nextLink"] : undefined;
    return { messages, nextCursor: next, scanned: rawList.length };
  }

  async readMessage(account: EmailAccountView, messageId: string): Promise<EmailMessage> {
    const url = `https://graph.microsoft.com/v1.0/me/messages/${encodeURIComponent(messageId)}?$select=id,conversationId,subject,from,toRecipients,receivedDateTime,bodyPreview,body,isRead,hasAttachments,categories`;
    const raw = await this.requestJson(account, url);
    return mapMessage(account, raw);
  }

  async listAttachments(account: EmailAccountView, messageId: string): Promise<EmailAttachment[]> {
    const url = `https://graph.microsoft.com/v1.0/me/messages/${encodeURIComponent(messageId)}/attachments?$select=id,name,contentType,size`;
    const body = await this.requestJson(account, url);
    const list = Array.isArray(body.value) ? (body.value as Array<Record<string, unknown>>) : [];
    return list.map((item) => ({
      id: String(item.id ?? ""),
      filename: String(item.name ?? "attachment"),
      mimeType: String(item.contentType ?? "application/octet-stream"),
      sizeBytes: typeof item.size === "number" ? item.size : undefined,
    }));
  }

  async createDraft(account: EmailAccountView, input: EmailDraftInput): Promise<EmailDraftResult> {
    const created = await this.requestJson(account, "https://graph.microsoft.com/v1.0/me/messages", { method: "POST", body: outlookPayload(input) });
    const draftId = String(created.id ?? "");
    if (!draftId) throw new EmailAdapterError("provider_error", "Microsoft Graph did not return a draft id; the draft was not confirmed as created.");
    return {
      provider: "outlook",
      accountId: account.id,
      draftId,
      to: input.to,
      subject: input.subject,
      status: "draft_created",
      detail: `Outlook draft created for ${input.to.join(", ")} with subject “${input.subject}”. It was not sent.`,
    };
  }

  async sendMessage(account: EmailAccountView, input: EmailDraftInput): Promise<EmailSendResult> {
    const response = await this.request(account, "https://graph.microsoft.com/v1.0/me/sendMail", {
      method: "POST",
      body: { message: outlookPayload(input), saveToSentItems: true },
    });
    if (response.status !== 202 && response.status !== 200) {
      throw new EmailAdapterError("provider_error", `Microsoft Graph returned HTTP ${response.status} for sendMail.`);
    }
    return {
      provider: "outlook",
      accountId: account.id,
      to: input.to,
      subject: input.subject,
      accepted: true,
      httpStatus: response.status,
      detail: `Microsoft Graph accepted the message for delivery to ${input.to.join(", ")} (HTTP ${response.status}). Delivery to the recipient mailbox is not independently verified.`,
    };
  }
}
