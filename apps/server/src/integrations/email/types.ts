import type { EmailAccountView, EmailMessage, EmailSearchResult } from "@openedith/contracts";
import type { EmailReadState, ParsedEmailQuery } from "./query";

export class EmailAdapterError extends Error {
  constructor(
    public readonly code: "auth_error" | "rate_limited" | "permission_error" | "provider_error" | "network_error",
    message: string,
  ) {
    super(message);
    this.name = "EmailAdapterError";
  }
}

export interface EmailPageParams {
  parsed: ParsedEmailQuery;
  readState: EmailReadState;
  pageSize: number;
  cursor?: string;
}

export interface EmailPage {
  messages: EmailMessage[];
  nextCursor?: string;
  scanned: number;
}

export interface EmailAttachment {
  id: string;
  filename: string;
  mimeType: string;
  sizeBytes?: number;
}

export interface EmailDraftInput {
  to: string[];
  cc?: string[];
  bcc?: string[];
  subject: string;
  body: string;
  inReplyTo?: string;
  threadId?: string;
}

export interface EmailDraftResult {
  provider: string;
  accountId: string;
  draftId: string;
  to: string[];
  subject: string;
  status: "draft_created";
  detail: string;
}

export interface EmailSendResult {
  provider: string;
  accountId: string;
  sentId?: string;
  to: string[];
  subject: string;
  accepted: boolean;
  detail: string;
  httpStatus?: number;
}

export interface EmailAdapter {
  searchPage(account: EmailAccountView, params: EmailPageParams): Promise<EmailPage>;
  readMessage(account: EmailAccountView, messageId: string): Promise<EmailMessage>;
  listAttachments?(account: EmailAccountView, messageId: string): Promise<EmailAttachment[]>;
  createDraft?(account: EmailAccountView, input: EmailDraftInput): Promise<EmailDraftResult>;
  sendMessage?(account: EmailAccountView, input: EmailDraftInput): Promise<EmailSendResult>;
}

export type EmailServiceSearchResult = EmailSearchResult;
