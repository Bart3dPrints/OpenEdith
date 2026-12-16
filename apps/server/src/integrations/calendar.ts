import type { EmailAccountView } from "@openedith/contracts";
import { AppError } from "../core/errors";
import { redactString } from "../core/redact";
import type { AppDatabase } from "../storage/database";
import { runCommand } from "../tools/platform";
import { OAuthError, type OAuthService } from "./oauth";

export interface CalendarEvent {
  title: string;
  start: string;
  end?: string;
  location?: string;
  accountEmail?: string;
  allDay?: boolean;
}

export interface CalendarUpcomingResult {
  events: CalendarEvent[];
  status: "ok" | "partial" | "no_account" | "provider_error" | "permission_error";
  detail: string;
  source?: string;
}

const LOCAL_CALENDAR_SCRIPT = [
  "on run argv",
  "  set days to (item 1 of argv) as integer",
  "  set startDate to (current date)",
  "  set endDate to startDate + (days * 86400)",
  "  set epoch to (current date)",
  "  set year of epoch to 1970",
  "  set month of epoch to January",
  "  set day of epoch to 1",
  "  set time of epoch to 0",
  "  set tabChar to (ASCII character 9)",
  "  set output to \"\"",
  "  with timeout of 20 seconds",
  "    tell application \"Calendar\"",
  "      set evs to (every event of every calendar whose start date ≥ startDate and start date ≤ endDate)",
  "      repeat with ev in evs",
  "        set loc to \"\"",
  "        try",
  "          set loc to (location of ev as text)",
  "        end try",
  "        set output to output & (summary of ev as text) & tabChar & (((start date of ev) - epoch) as integer) & tabChar & (((end date of ev) - epoch) as integer) & tabChar & loc & linefeed",
  "      end repeat",
  "    end tell",
  "  end timeout",
  "  return output",
  "end run",
].join("\n");

/**
 * Parse the tab-separated output of LOCAL_CALENDAR_SCRIPT. Epoch offsets are seconds
 * from local 1970-01-01 00:00:00, matching how AppleScript computes the difference.
 */
export function parseLocalCalendarOutput(output: string, now = new Date()): CalendarEvent[] {
  const epochLocalMs = new Date(1970, 0, 1, 0, 0, 0, 0).getTime();
  const events: CalendarEvent[] = [];
  for (const line of output.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const [titleRaw, startRaw, endRaw, ...locationParts] = line.split("\t");
    const title = (titleRaw ?? "").trim();
    const startSeconds = Number(startRaw);
    if (!title || !Number.isFinite(startSeconds)) continue;
    const start = new Date(epochLocalMs + startSeconds * 1000);
    if (!Number.isFinite(start.getTime())) continue;
    const endSeconds = Number(endRaw);
    const end = Number.isFinite(endSeconds) ? new Date(epochLocalMs + endSeconds * 1000) : undefined;
    const location = locationParts.join("\t").trim() || undefined;
    events.push({
      title: title.slice(0, 240),
      start: start.toISOString(),
      end: end && Number.isFinite(end.getTime()) ? end.toISOString() : undefined,
      location: location?.slice(0, 240),
      allDay: start.getHours() === 0 && start.getMinutes() === 0 && Boolean(end && end.getTime() - start.getTime() >= 23 * 3600 * 1000),
      accountEmail: "macOS Calendar",
    });
  }
  return events
    .filter((event) => Date.parse(event.start) >= now.getTime() - 60_000)
    .sort((a, b) => Date.parse(a.start) - Date.parse(b.start));
}

export class CalendarService {
  constructor(
    private readonly db: AppDatabase,
    private readonly oauth: OAuthService,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  async localMacCalendar(days: number): Promise<CalendarUpcomingResult> {
    if (process.platform !== "darwin") {
      return { events: [], status: "no_account", detail: "Local calendar access is implemented for macOS Calendar only. Connect Gmail or Outlook for cloud calendar access.", source: "local" };
    }
    const result = await runCommand("/usr/bin/osascript", ["-e", LOCAL_CALENDAR_SCRIPT, String(days)], { timeoutMs: 24_000, maxBytes: 256 * 1024 });
    const detailText = (result.stderr || result.stdout || "").trim();
    if (result.code !== 0) {
      const lower = detailText.toLowerCase();
      if (result.timedOut) return { events: [], status: "provider_error", detail: "macOS Calendar did not respond within 24 seconds. Open Calendar once, then retry.", source: "local" };
      if (lower.includes("-1743") || lower.includes("not authorized") || lower.includes("not allowed") || lower.includes("assistive access")) {
        return {
          events: [],
          status: "permission_error",
          detail: "macOS denied Automation access to Calendar. Open System Settings → Privacy & Security → Automation and allow OpenEdith to control Calendar, then try again.",
          source: "local",
        };
      }
      return { events: [], status: "provider_error", detail: `macOS Calendar could not be read: ${redactString(detailText).slice(0, 200)}`, source: "local" };
    }
    const events = parseLocalCalendarOutput(result.stdout);
    return {
      events: events.slice(0, 40),
      status: "ok",
      detail: `${events.length} local calendar event${events.length === 1 ? "" : "s"} in the next ${days} day${days === 1 ? "" : "s"} from macOS Calendar.`,
      source: "macOS Calendar (local)",
    };
  }

  async upcoming(input: { accountId?: string; days?: number; local?: boolean }): Promise<CalendarUpcomingResult> {
    const days = Math.max(1, Math.min(30, Math.round(input.days ?? 7)));
    const accounts = this.db.listEmailAccounts().filter((account) => account.connected && (account.provider === "gmail" || account.provider === "outlook") && (!input.accountId || account.id === input.accountId));
    if (accounts.length === 0) {
      // Reading the local macOS Calendar app can trigger an Automation/Calendar permission prompt,
      // so it only runs on an explicit request (local: true / source=local), never implicitly.
      if (input.local && !input.accountId && process.platform === "darwin") {
        return this.localMacCalendar(days);
      }
      return {
        events: [],
        status: "no_account",
        detail: process.platform === "darwin" && !input.local
          ? "No connected Gmail or Outlook account with calendar permission. Connect an account in Connections, or request local macOS Calendar access explicitly with source=local (API) or local=true (tool)."
          : "No connected Gmail or Outlook account with calendar permission. Connect an account in Connections.",
      };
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
      source: "connected calendar account",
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
