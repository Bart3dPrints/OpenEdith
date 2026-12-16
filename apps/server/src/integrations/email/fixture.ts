import type { EmailAccountView, EmailMessage } from "@openedith/contracts";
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

export const FIXTURE_ACCOUNT_ID = "fixture-scout-account";
// The synthetic mailbox address is deliberately unrelated to scouting search terms,
// so "scout" searches match message content instead of every message's To header.
export const FIXTURE_ACCOUNT_EMAIL = "family.mailbox@example.test";

function makeMessages(accountId: string): EmailMessage[] {
  const baseTime = Date.parse("2026-12-14T15:00:00.000Z");
  const templates: Array<Partial<EmailMessage> & { subject: string; from: string; body: string; daysAgo: number; unread?: boolean; labels?: string[] }> = [
    { subject: "Weekly pack meeting notes", from: "den.leader@example.test", body: "Den meeting moved to Thursday. Please bring the craft supplies.", daysAgo: 0, unread: true, labels: ["INBOX", "UNREAD"] },
    { subject: "Office closed for maintenance", from: "facilities@example.test", body: "The building will be closed on Friday for maintenance.", daysAgo: 0, unread: true, labels: ["INBOX", "UNREAD"] },
    { subject: "Lunch plans on Thursday", from: "friend@example.test", body: "Want to grab lunch near the park?", daysAgo: 1, unread: true, labels: ["INBOX", "UNREAD"] },
    { subject: "Your streaming subscription receipt", from: "billing@streaming.example.test", body: "Receipt for your monthly subscription.", daysAgo: 1, labels: ["INBOX"] },
    { subject: "Library books due next week", from: "library@example.test", body: "A reminder that three books are due next week.", daysAgo: 2, unread: true, labels: ["INBOX", "UNREAD"] },
    { subject: "Neighborhood street cleanup", from: "civic@example.test", body: "Volunteers meet Saturday at 9am.", daysAgo: 2, labels: ["INBOX"] },
    { subject: "Dentist appointment confirmation", from: "frontdesk@dental.example.test", body: "Your cleaning is confirmed for next Tuesday.", daysAgo: 3, labels: ["INBOX"] },
    { subject: "Quarterly utility statement", from: "billing@utility.example.test", body: "Your utility statement is attached.", daysAgo: 4, unread: true, labels: ["INBOX", "UNREAD"] },
    { subject: "Weekend hiking photos", from: "friend@example.test", body: "Here are the photos from the ridge trail.", daysAgo: 5, labels: ["INBOX"] },
    { subject: "Newsletter: local arts calendar", from: "arts@example.test", body: "Upcoming concerts and gallery openings.", daysAgo: 6, unread: true, labels: ["INBOX", "UNREAD"] },
    { subject: "Gym membership renewal", from: "membership@gym.example.test", body: "Your membership renews next month.", daysAgo: 8, labels: ["INBOX"] },
    { subject: "Package delivery update", from: "shipping@example.test", body: "Your package is out for delivery.", daysAgo: 9, unread: true, labels: ["INBOX", "UNREAD"] },
    { subject: "Troop 255 Spring Camping Trip permission form", from: "scoutmaster@troop255.example.test", body: "Please return the signed permission form for the spring camping trip by Friday. We will review patrol gear lists at the next meeting.", daysAgo: 11, labels: ["INBOX"] },
    { subject: "Court of Honor — Merit Badges due", from: "advancement@troop255.example.test", body: "Scouts should submit merit badge worksheets before the Court of Honor. Patrol leaders, please confirm attendance.", daysAgo: 14, unread: true, labels: ["INBOX", "UNREAD"] },
    { subject: "Scouting fundraiser kickoff", from: "committee@troop255.example.test", body: "The annual Scouting fundraiser starts Monday. Opt out of updates with the unsubscribe link.", daysAgo: 16, labels: ["INBOX"] },
    { subject: "Patrol Leaders Council notes", from: "spl@troop255.example.test", body: "Notes from the Patrol Leaders Council: camping trip menu, merit badge sign-ups, and troop equipment inventory.", daysAgo: 19, labels: ["INBOX"] },
    { subject: "Boy Scouts annual registration", from: "registrar@scouting.example.test", body: "Annual Boy Scouts registration is now open. Please update your Scout's health form.", daysAgo: 22, labels: ["INBOX"] },
    { subject: "Summer camp packing list", from: "camp@troop255.example.test", body: "Pack list for summer camp: uniform, rain gear, water bottle, and merit badge booklet. Patrol tents are provided.", daysAgo: 25, unread: true, labels: ["INBOX", "UNREAD"] },
    { subject: "Scouting for Food volunteer signup", from: "service@scouting.example.test", body: "Sign up for the Scouting for Food service project. Patrol assignments are listed in the shared sheet.", daysAgo: 29, labels: ["INBOX"] },
    { subject: "Court of Honor ceremony schedule", from: "scoutmaster@troop255.example.test", body: "The Court of Honor starts at 7pm in the gym. Families are welcome.", daysAgo: 33, labels: ["INBOX"] },
    { subject: "Merit badge counselor training", from: "district@scouting.example.test", body: "Training for new merit badge counselors is available online.", daysAgo: 38, labels: ["INBOX"] },
    { subject: "Old troop roster archive", from: "historian@troop255.example.test", body: "Archived roster and camping trip records for Troop 255.", daysAgo: 45, labels: ["INBOX"] },
  ];
  const messages: EmailMessage[] = templates.map((template, index) => ({
    id: `fixture-msg-${String(index + 1).padStart(3, "0")}`,
    threadId: `fixture-thread-${index + 1}`,
    accountId,
    subject: template.subject,
    from: template.from,
    to: [FIXTURE_ACCOUNT_EMAIL],
    date: new Date(baseTime - template.daysAgo * 86_400_000).toISOString(),
    snippet: template.body.slice(0, 140),
    bodyText: template.body,
    unread: template.unread ?? false,
    labels: template.labels ?? ["INBOX"],
    folder: "INBOX",
    hasAttachments: false,
  }));
  // Synthetic attachment metadata for two scouting messages (metadata only, clearly synthetic names).
  for (const message of messages) {
    if (message.id === "fixture-msg-013") message.hasAttachments = true;
    if (message.id === "fixture-msg-017") message.hasAttachments = true;
  }
  return messages;
}

/**
 * Deterministic synthetic mailbox for automated tests and explicit fixture mode only.
 * It is never registered in normal runtime unless EDITH_FIXTURES=1, and the account
 * is clearly labeled as a fixture with an example.test address.
 */
export class FixtureEmailAdapter implements EmailAdapter {
  private readonly messages: EmailMessage[];
  private readonly drafts: EmailDraftResult[] = [];
  private readonly sent: EmailSendResult[] = [];
  private sequence = 0;

  constructor(accountId = FIXTURE_ACCOUNT_ID) {
    this.messages = makeMessages(accountId);
  }

  async searchPage(_account: EmailAccountView, params: EmailPageParams): Promise<EmailPage> {
    const filtered = this.messages
      .filter((message) =>
        messageMatchesFilters({
          parsed: params.parsed,
          subject: message.subject,
          from: message.from,
          to: message.to,
          body: message.bodyText ?? message.snippet,
          date: message.date,
          unread: message.unread,
          labels: message.labels,
          folder: message.folder,
        }),
      )
      .sort((a, b) => Date.parse(b.date) - Date.parse(a.date));
    const offset = params.cursor ? Number.parseInt(params.cursor, 10) || 0 : 0;
    const page = filtered.slice(offset, offset + params.pageSize).map((message) => ({ ...message, bodyText: undefined }));
    const nextOffset = offset + page.length;
    return { messages: page, nextCursor: nextOffset < filtered.length ? String(nextOffset) : undefined, scanned: Math.min(filtered.length, offset + page.length) };
  }

  async readMessage(account: EmailAccountView, messageId: string): Promise<EmailMessage> {
    const found = this.messages.find((message) => message.id === messageId && message.accountId === account.id);
    if (!found) throw new EmailAdapterError("provider_error", `Fixture message ${messageId} was not found.`);
    return { ...found };
  }

  async listAttachments(account: EmailAccountView, messageId: string): Promise<EmailAttachment[]> {
    const found = this.messages.find((message) => message.id === messageId && message.accountId === account.id);
    if (!found) throw new EmailAdapterError("provider_error", `Fixture message ${messageId} was not found.`);
    if (messageId === "fixture-msg-013") {
      return [{ id: "fixture-att-1", filename: "Spring-Camping-Permission-Form.pdf", mimeType: "application/pdf", sizeBytes: 48213 }];
    }
    if (messageId === "fixture-msg-017") {
      return [{ id: "fixture-att-2", filename: "Annual-Health-Form.pdf", mimeType: "application/pdf", sizeBytes: 31200 }];
    }
    return [];
  }

  async createDraft(_account: EmailAccountView, input: EmailDraftInput): Promise<EmailDraftResult> {
    this.sequence++;
    const draft: EmailDraftResult = {
      provider: "fixture",
      accountId: _account.id,
      draftId: `fixture-draft-${String(this.sequence).padStart(3, "0")}`,
      to: input.to,
      subject: input.subject,
      status: "draft_created",
      detail: `Synthetic fixture draft created for ${input.to.join(", ")} with subject “${input.subject}”. It was not sent.`,
    };
    this.drafts.push(draft);
    return draft;
  }

  async sendMessage(account: EmailAccountView, input: EmailDraftInput): Promise<EmailSendResult> {
    this.sequence++;
    const sentId = `fixture-sent-${String(this.sequence).padStart(3, "0")}`;
    const now = new Date().toISOString();
    const result: EmailSendResult = {
      provider: "fixture",
      accountId: account.id,
      sentId,
      to: input.to,
      subject: input.subject,
      accepted: true,
      detail: `Synthetic fixture accepted the message (${sentId}) for ${input.to.join(", ")}. Nothing left the machine.`,
    };
    this.sent.push(result);
    this.messages.push({
      id: sentId,
      threadId: sentId,
      accountId: account.id,
      subject: input.subject,
      from: FIXTURE_ACCOUNT_EMAIL,
      to: input.to,
      date: now,
      snippet: input.body.slice(0, 140),
      bodyText: input.body,
      unread: false,
      labels: ["SENT"],
      folder: "SENT",
      hasAttachments: false,
    });
    return result;
  }

  listDrafts(): EmailDraftResult[] {
    return [...this.drafts];
  }

  listSent(): EmailSendResult[] {
    return [...this.sent];
  }
}
