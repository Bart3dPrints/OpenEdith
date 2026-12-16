import type { EmailAccountView, EmailMessage } from "@openedith/contracts";
import type { OAuthService } from "../oauth";
import { buildGmailQuery } from "./query";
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

function encodeBase64Url(data: Buffer | string): string {
  return (typeof data === "string" ? Buffer.from(data, "utf8") : data).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

interface GmailPayload {
  mimeType?: string;
  filename?: string;
  headers?: Array<{ name?: string; value?: string }>;
  body?: { data?: string; attachmentId?: string; size?: number };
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
  if (payload) visit(payload);
  return { text: plain.trim() || stripHtmlBasic(html), hasAttachments };
}

function collectAttachments(payload: GmailPayload | undefined, messageId: string): EmailAttachment[] {
  const attachments: EmailAttachment[] = [];
  let index = 0;
  const visit = (part: GmailPayload) => {
    if (part.filename && part.filename.length > 0) {
      index++;
      attachments.push({
        id: String(part.body?.attachmentId ?? `${messageId}:attachment:${index}`),
        filename: part.filename,
        mimeType: part.mimeType ?? "application/octet-stream",
        sizeBytes: typeof part.body?.size === "number" ? part.body.size : undefined,
      });
    }
    for (const child of part.parts ?? []) visit(child);
  };
  if (payload) visit(payload);
  return attachments;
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

function sanitizeHeader(value: string): string {
  return value.replace(/[\r\n]+/g, " ").trim();
}

function encodeSubject(subject: string): string {
  const clean = sanitizeHeader(subject);
  if (/^[\x20-\x7e]*$/.test(clean)) return clean;
  return `=?UTF-8?B?${Buffer.from(clean, "utf8").toString("base64")}?=`;
}

export function buildGmailRawMessage(input: EmailDraftInput): string {
  const lines: string[] = [];
  lines.push(`To: ${input.to.map(sanitizeHeader).join(", ")}`);
  if (input.cc && input.cc.length > 0) lines.push(`Cc: ${input.cc.map(sanitizeHeader).join(", ")}`);
  if (input.bcc && input.bcc.length > 0) lines.push(`Bcc: ${input.bcc.map(sanitizeHeader).join(", ")}`);
  lines.push(`Subject: ${encodeSubject(input.subject)}`);
  if (input.inReplyTo) lines.push(`In-Reply-To: ${sanitizeHeader(input.inReplyTo)}`);
  lines.push("MIME-Version: 1.0");
  lines.push("Content-Type: text/plain; charset=UTF-8");
  lines.push("Content-Transfer-Encoding: 8bit");
  lines.push("");
  lines.push(input.body);
  return encodeBase64Url(`${lines.join("\r\n")}\r\n`);
}

function parseGmailMessage(account: EmailAccountView, full: Record<string, unknown>, fallbackId: string): { message: EmailMessage; payload?: GmailPayload } {
  const payload = full.payload as GmailPayload | undefined;
  const headers = headerMap(payload?.headers);
  const labelIds = Array.isArray(full.labelIds) ? full.labelIds.map(String) : [];
  const body = extractBody(payload);
  const internal = Number(full.internalDate);
  let date = new Date(0).toISOString();
  if (Number.isFinite(internal) && internal > 0) date = new Date(internal).toISOString();
  else if (headers.date) {
    const parsed = Date.parse(headers.date);
    if (Number.isFinite(parsed)) date = new Date(parsed).toISOString();
  }
  const message: EmailMessage = {
    id: String(full.id ?? fallbackId),
    threadId: String(full.threadId ?? full.id ?? fallbackId),
    accountId: account.id,
    subject: headers.subject ?? "(no subject)",
    from: headers.from ?? "(unknown sender)",
    to: headers.to ? headers.to.split(",").map((part) => part.trim()).filter(Boolean) : [],
    date,
    snippet: String(full.snippet ?? "") || body.text.slice(0, 200),
    bodyText: body.text.slice(0, 100_000),
    unread: labelIds.includes("UNREAD"),
    labels: labelIds,
    folder: labelIds.includes("INBOX") ? "INBOX" : labelIds[0] ?? "",
    hasAttachments: body.hasAttachments,
  };
  return { message, payload };
}

export class GmailAdapter implements EmailAdapter {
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
        const json = JSON.parse(text) as { error?: { message?: string; status?: string } | string };
        detail = typeof json.error === "string" ? json.error : json.error?.message ?? detail;
      } catch {
        if (text) detail = text.slice(0, 200);
      }
      const lower = detail.toLowerCase();
      if (response.status === 401) throw new EmailAdapterError("auth_error", `Gmail authorization failed for ${account.email}. Reconnect the account. (${detail.slice(0, 180)})`);
      if (response.status === 403) {
        if (lower.includes("insufficient") || lower.includes("scope") || lower.includes("permission")) {
          throw new EmailAdapterError("permission_error", `Gmail denied the required permission for ${account.email}. Reconnect the account and grant Gmail compose/read access. (${detail.slice(0, 180)})`);
        }
        throw new EmailAdapterError("auth_error", `Gmail rejected the request for ${account.email}: ${detail.slice(0, 200)}`);
      }
      if (response.status === 429) throw new EmailAdapterError("rate_limited", `Gmail rate limit reached for ${account.email}. Try again later.`);
      throw new EmailAdapterError("provider_error", `Gmail returned HTTP ${response.status}: ${detail.slice(0, 200)}`);
    }
    const text = await response.text().catch(() => "");
    if (!text.trim()) return { status: response.status, body: {} };
    try {
      return { status: response.status, body: JSON.parse(text) as Record<string, unknown> };
    } catch {
      throw new EmailAdapterError("provider_error", "Gmail returned a non-JSON response.");
    }
  }

  private async requestJson(account: EmailAccountView, url: string, init: { method?: string; body?: unknown } = {}): Promise<Record<string, unknown>> {
    try {
      return (await this.request(account, url, init)).body;
    } catch (error) {
      if (error instanceof EmailAdapterError) throw error;
      throw new EmailAdapterError("network_error", `Could not reach Gmail: ${(error as Error).message.slice(0, 180)}`);
    }
  }

  async searchPage(account: EmailAccountView, params: EmailPageParams): Promise<EmailPage> {
    const q = buildGmailQuery({ ...params.parsed, readState: params.readState });
    const listUrl = new URL("https://gmail.googleapis.com/gmail/v1/users/me/messages");
    listUrl.searchParams.set("maxResults", String(Math.max(1, Math.min(100, params.pageSize))));
    if (q) listUrl.searchParams.set("q", q);
    if (params.cursor) listUrl.searchParams.set("pageToken", params.cursor);
    const list = await this.requestJson(account, listUrl.toString());
    const ids = (Array.isArray(list.messages) ? list.messages : []) as Array<{ id?: string }>;
    const nextCursor = typeof list.nextPageToken === "string" && list.nextPageToken ? list.nextPageToken : undefined;
    const messages = await mapLimit(ids.filter((item) => typeof item.id === "string"), 6, async (item) => {
      const url = `https://gmail.googleapis.com/gmail/v1/users/me/messages/${encodeURIComponent(item.id!)}?format=full`;
      const full = await this.requestJson(account, url);
      return parseGmailMessage(account, full, item.id!).message;
    });
    return { messages, nextCursor, scanned: ids.length };
  }

  async readMessage(account: EmailAccountView, messageId: string): Promise<EmailMessage> {
    const url = `https://gmail.googleapis.com/gmail/v1/users/me/messages/${encodeURIComponent(messageId)}?format=full`;
    const full = await this.requestJson(account, url);
    return parseGmailMessage(account, full, messageId).message;
  }

  async listAttachments(account: EmailAccountView, messageId: string): Promise<EmailAttachment[]> {
    const url = `https://gmail.googleapis.com/gmail/v1/users/me/messages/${encodeURIComponent(messageId)}?format=full`;
    const full = await this.requestJson(account, url);
    return collectAttachments(full.payload as GmailPayload | undefined, messageId);
  }

  async createDraft(account: EmailAccountView, input: EmailDraftInput): Promise<EmailDraftResult> {
    const raw = buildGmailRawMessage(input);
    const created = await this.requestJson(account, "https://gmail.googleapis.com/gmail/v1/users/me/drafts", {
      method: "POST",
      body: { message: { raw } },
    });
    const message = created.message as Record<string, unknown> | undefined;
    const draftId = String(created.id ?? message?.id ?? "");
    if (!draftId) throw new EmailAdapterError("provider_error", "Gmail did not return a draft id; the draft was not confirmed as created.");
    return {
      provider: "gmail",
      accountId: account.id,
      draftId,
      to: input.to,
      subject: input.subject,
      status: "draft_created",
      detail: `Gmail draft created for ${input.to.join(", ")} with subject “${input.subject}”. It was not sent.`,
    };
  }

  async sendMessage(account: EmailAccountView, input: EmailDraftInput): Promise<EmailSendResult> {
    const raw = buildGmailRawMessage(input);
    const sent = await this.requestJson(account, "https://gmail.googleapis.com/gmail/v1/users/me/messages/send", {
      method: "POST",
      body: { raw, ...(input.threadId ? { threadId: input.threadId } : {}) },
    });
    const sentId = typeof sent.id === "string" ? sent.id : undefined;
    if (!sentId) throw new EmailAdapterError("provider_error", "Gmail did not return a sent message id; delivery is unverified.");
    return {
      provider: "gmail",
      accountId: account.id,
      sentId,
      to: input.to,
      subject: input.subject,
      accepted: true,
      httpStatus: 200,
      detail: `Gmail accepted the message for delivery (message id ${sentId}) to ${input.to.join(", ")}.`,
    };
  }
}
