import type { EmailAccountView, EmailMessage } from "@openedith/contracts";
import type { OAuthService } from "../oauth";
import { buildGmailQuery } from "./query";
import { EmailAdapterError, type EmailAdapter, type EmailPage, type EmailPageParams } from "./types";

function headerMap(headers: Array<{ name?: string; value?: string }> | undefined): Record<string, string> {
  const map: Record<string, string> = {};
  for (const header of headers ?? []) {
    if (header.name && header.value !== undefined) map[header.name.toLowerCase()] = header.value;
  }
  return map;
}

function stripHtmlBasic(html: string): string {
  return html.replace(/<style[\s\S]*?<\/style>/gi, " ").replace(/<script[\s\S]*?<\/script>/gi, " ").replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/\s+/g, " ").trim();
}

function decodeBase64Url(data: string): string {
  try {
    return Buffer.from(data.replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8");
  } catch {
    return "";
  }
}

interface GmailPayload {
  mimeType?: string;
  filename?: string;
  headers?: Array<{ name?: string; value?: string }>;
  body?: { data?: string };
  parts?: GmailPayload[];
}

function extractBody(payload: GmailPayload | undefined): { text: string; hasAttachments: boolean } {
  if (!payload) return { text: "", hasAttachments: false };
  let plain = "";
  let html = "";
  let hasAttachments = false;
  const visit = (part: GmailPayload) => {
    if (part.filename && part.filename.length > 0) hasAttachments = true;
    if (part.mimeType === "text/plain" && part.body?.data) plain += decodeBase64Url(part.body.data);
    else if (part.mimeType === "text/html" && part.body?.data) html += decodeBase64Url(part.body.data);
    for (const child of part.parts ?? []) visit(child);
  };
  visit(payload);
  return { text: plain.trim() || stripHtmlBasic(html), hasAttachments };
}

async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    for (;;) {
      const index = next++;
      if (index >= items.length) return;
      results[index] = await fn(items[index]!);
    }
  });
  await Promise.all(workers);
  return results;
}

export class GmailAdapter implements EmailAdapter {
  constructor(
    private readonly oauth: OAuthService,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  private async request(account: EmailAccountView, url: string, forceRefresh = false): Promise<Record<string, unknown>> {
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
        const json = JSON.parse(text) as { error?: { message?: string; status?: string } };
        detail = json.error?.message ?? detail;
      } catch {
        if (text) detail = text.slice(0, 200);
      }
      const lower = detail.toLowerCase();
      if (response.status === 401) throw new EmailAdapterError("auth_error", `Gmail authorization failed for ${account.email}. Reconnect the account. (${detail.slice(0, 180)})`);
      if (response.status === 403) {
        if (lower.includes("insufficient") || lower.includes("scope") || lower.includes("permission")) throw new EmailAdapterError("permission_error", `Gmail denied the required read permission for ${account.email}. Reconnect and grant read access. (${detail.slice(0, 180)})`);
        throw new EmailAdapterError("auth_error", `Gmail rejected the request for ${account.email}: ${detail.slice(0, 200)}`);
      }
      if (response.status === 429) throw new EmailAdapterError("rate_limited", `Gmail rate limit reached for ${account.email}. Try again later.`);
      throw new EmailAdapterError("provider_error", `Gmail returned HTTP ${response.status}: ${detail.slice(0, 200)}`);
    }
    return (await response.json()) as Record<string, unknown>;
  }

  async searchPage(account: EmailAccountView, params: EmailPageParams): Promise<EmailPage> {
    const q = buildGmailQuery({ ...params.parsed, readState: params.readState });
    const listUrl = new URL("https://gmail.googleapis.com/gmail/v1/users/me/messages");
    listUrl.searchParams.set("maxResults", String(Math.max(1, Math.min(100, params.pageSize))));
    if (q) listUrl.searchParams.set("q", q);
    if (params.cursor) listUrl.searchParams.set("pageToken", params.cursor);
    let list: Record<string, unknown>;
    try {
      list = await this.request(account, listUrl.toString());
    } catch (error) {
      if (error instanceof EmailAdapterError) throw error;
      throw new EmailAdapterError("network_error", `Could not reach Gmail: ${(error as Error).message.slice(0, 180)}`);
    }
    const ids = (Array.isArray(list.messages) ? list.messages : []) as Array<{ id?: string }>;
    const nextCursor = typeof list.nextPageToken === "string" && list.nextPageToken ? list.nextPageToken : undefined;
    const messages = await mapLimit(ids.filter((item) => typeof item.id === "string"), 6, async (item) => {
      const url = `https://gmail.googleapis.com/gmail/v1/users/me/messages/${encodeURIComponent(item.id!)}?format=metadata&metadataHeaders=Subject&metadataHeaders=From&metadataHeaders=To&metadataHeaders=Date`;
      const full = await this.request(account, url);
      const headers = headerMap(full.payload && typeof full.payload === "object" ? ((full.payload as GmailPayload).headers ?? []) : []);
      const labelIds = Array.isArray(full.labelIds) ? full.labelIds.map(String) : [];
      const internal = Number(full.internalDate);
      const date = Number.isFinite(internal) && internal > 0 ? new Date(internal).toISOString() : headers.date ? new Date(headers.date).toISOString() : new Date(0).toISOString();
      const message: EmailMessage = {
        id: String(full.id ?? item.id),
        threadId: String(full.threadId ?? full.id ?? item.id),
        accountId: account.id,
        subject: headers.subject ?? "(no subject)",
        from: headers.from ?? "(unknown sender)",
        to: headers.to ? headers.to.split(",").map((part) => part.trim()).filter(Boolean) : [],
        date,
        snippet: String(full.snippet ?? ""),
        unread: labelIds.includes("UNREAD"),
        labels: labelIds,
        folder: labelIds.includes("INBOX") ? "INBOX" : labelIds[0] ?? "",
        hasAttachments: false,
      };
      return message;
    });
    return { messages, nextCursor, scanned: ids.length };
  }

  async readMessage(account: EmailAccountView, messageId: string): Promise<EmailMessage> {
    const url = `https://gmail.googleapis.com/gmail/v1/users/me/messages/${encodeURIComponent(messageId)}?format=full`;
    let full: Record<string, unknown>;
    try {
      full = await this.request(account, url);
    } catch (error) {
      if (error instanceof EmailAdapterError) throw error;
      throw new EmailAdapterError("network_error", `Could not reach Gmail: ${(error as Error).message.slice(0, 180)}`);
    }
    const payload = full.payload as GmailPayload | undefined;
    const headers = headerMap(payload?.headers);
    const labelIds = Array.isArray(full.labelIds) ? full.labelIds.map(String) : [];
    const body = extractBody(payload);
    const internal = Number(full.internalDate);
    const date = Number.isFinite(internal) && internal > 0 ? new Date(internal).toISOString() : headers.date ? new Date(headers.date).toISOString() : new Date(0).toISOString();
    return {
      id: String(full.id ?? messageId),
      threadId: String(full.threadId ?? full.id ?? messageId),
      accountId: account.id,
      subject: headers.subject ?? "(no subject)",
      from: headers.from ?? "(unknown sender)",
      to: headers.to ? headers.to.split(",").map((part) => part.trim()).filter(Boolean) : [],
      date,
      snippet: String(full.snippet ?? ""),
      bodyText: body.text.slice(0, 100_000),
      unread: labelIds.includes("UNREAD"),
      labels: labelIds,
      folder: labelIds.includes("INBOX") ? "INBOX" : labelIds[0] ?? "",
      hasAttachments: body.hasAttachments,
    };
  }
}
