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

export interface EmailAdapter {
  searchPage(account: EmailAccountView, params: EmailPageParams): Promise<EmailPage>;
  readMessage(account: EmailAccountView, messageId: string): Promise<EmailMessage>;
}

export type EmailServiceSearchResult = EmailSearchResult;
