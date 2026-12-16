import type { EmailAccountView } from "@openedith/contracts";
import { AppError } from "../core/errors";
import { redactString } from "../core/redact";
import type { AppDatabase } from "../storage/database";
import { OAuthError, type OAuthService } from "./oauth";

export interface CalendarEvent {
  title: string;
  start: string;
  end?: string;
  location?: string;
  accountEmail?: string;
  allDay?: boolean;
}

export class CalendarService {
  constructor(
    private readonly db: AppDatabase,
    private readonly oauth: OAuthService,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  async upcoming(input: { accountId?: string; days?: number }): Promise<{ events: CalendarEvent[]; status: string; detail: string }> {
    const days = Math.max(1, Math.min(30, Math.round(input.days ?? 7)));
    const accounts = this.db.listEmailAccounts().filter((account) => account.connected && (account.provider === "gmail" || account.provider === "outlook") && (!input.accountId || account.id === input.accountId));
    if (accounts.length === 0) {
      return { events: [], status: "no_account", detail: "No connected Gmail or Outlook account with calendar permission. Connect an account in Connections." };
    }
    const start = new Date();
    const end = new Date(start.getTime() + days * 86_400_000);
    const events: CalendarEvent[] = [];
    const errors: string[] = [];
    for (const account of accounts) {
      try {
        const accountEvents = account.provider === "gmail" ? await this.googleEvents(account, start, end) : await this.outlookEvents(account, start, end);
        events.push(...accountEvents);
      } catch (error) {
        errors.push(`${account.email}: ${redactString(error instanceof OAuthError ? error.message : (error as Error).message).slice(0, 180)}`);
      }
    }
    events.sort((a, b) => Date.parse(a.start) - Date.parse(b.start));
    if (events.length === 0 && errors.length === accounts.length) return { events: [], status: "provider_error", detail: errors.join(" | ") };
    return {
      events: events.slice(0, 40),
      status: errors.length > 0 ? "partial" : "ok",
      detail: `${events.length} event${events.length === 1 ? "" : "s"} in the next ${days} day${days === 1 ? "" : "s"}${errors.length ? `; some accounts failed: ${errors.join(" | ")}` : ""}.`,
    };
  }

  private async getJson(account: EmailAccountView, url: string): Promise<Record<string, unknown>> {
    let token = await this.oauth.getAccessToken(account);
    let response = await this.fetchImpl(url, { headers: { Authorization: `Bearer ${token}`, Accept: "application/json" } });
    if (response.status === 401) {
      token = await this.oauth.getAccessToken(account, true);
      response = await this.fetchImpl(url, { headers: { Authorization: `Bearer ${token}`, Accept: "application/json" } });
    }
    if (!response.ok) {
      const text = await response.text().catch(() => "");
      if (response.status === 403) throw new AppError("calendar_permission_error", `Calendar permission was denied for ${account.email}. Reconnect and grant calendar read access.`, 403);
      if (response.status === 429) throw new AppError("calendar_rate_limited", `Calendar rate limit reached for ${account.email}.`, 429);
      throw new AppError("calendar_provider_error", `Calendar request failed (HTTP ${response.status}): ${redactString(text).slice(0, 180)}`, 502);
    }
    return (await response.json()) as Record<string, unknown>;
  }

  private async googleEvents(account: EmailAccountView, start: Date, end: Date): Promise<CalendarEvent[]> {
    const url = new URL("https://www.googleapis.com/calendar/v3/calendars/primary/events");
    url.searchParams.set("timeMin", start.toISOString());
    url.searchParams.set("timeMax", end.toISOString());
    url.searchParams.set("singleEvents", "true");
    url.searchParams.set("orderBy", "startTime");
    url.searchParams.set("maxResults", "30");
    const body = await this.getJson(account, url.toString());
    const items = Array.isArray(body.items) ? (body.items as Array<Record<string, unknown>>) : [];
    return items.map((item) => {
      const startRaw = item.start as Record<string, unknown> | undefined;
      const endRaw = item.end as Record<string, unknown> | undefined;
      const startValue = typeof startRaw?.dateTime === "string" ? startRaw.dateTime : typeof startRaw?.date === "string" ? `${startRaw.date}T00:00:00` : start.toISOString();
      const endValue = typeof endRaw?.dateTime === "string" ? endRaw.dateTime : typeof endRaw?.date === "string" ? `${endRaw.date}T00:00:00` : undefined;
      return { title: String(item.summary ?? "(untitled event)"), start: startValue, end: endValue, location: typeof item.location === "string" ? item.location : undefined, accountEmail: account.email, allDay: typeof startRaw?.date === "string" };
    });
  }

  private async outlookEvents(account: EmailAccountView, start: Date, end: Date): Promise<CalendarEvent[]> {
    const url = new URL("https://graph.microsoft.com/v1.0/me/calendarView");
    url.searchParams.set("startDateTime", start.toISOString());
    url.searchParams.set("endDateTime", end.toISOString());
    url.searchParams.set("$orderby", "start/dateTime");
    url.searchParams.set("$top", "30");
    url.searchParams.set("$select", "subject,start,end,location,isAllDay");
    const body = await this.getJson(account, url.toString());
    const items = Array.isArray(body.value) ? (body.value as Array<Record<string, unknown>>) : [];
    return items.map((item) => {
      const startRaw = item.start as Record<string, unknown> | undefined;
      const endRaw = item.end as Record<string, unknown> | undefined;
      const location = item.location as Record<string, unknown> | undefined;
      const normalize = (value: unknown) => {
        const text = String(value ?? "");
        return /Z$|[+-]\d{2}:?\d{2}$/.test(text) ? text : `${text}Z`;
      };
      return {
        title: String(item.subject ?? "(untitled event)"),
        start: normalize(startRaw?.dateTime),
        end: typeof endRaw?.dateTime === "string" ? normalize(endRaw.dateTime) : undefined,
        location: typeof location?.displayName === "string" ? location.displayName : undefined,
        accountEmail: account.email,
        allDay: item.isAllDay === true,
      };
    });
  }
}
