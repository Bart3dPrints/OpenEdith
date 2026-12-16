import { describe, expect, test } from "bun:test";
import { AppError } from "../src/core/errors";
import { FIXTURE_ACCOUNT_EMAIL, FIXTURE_ACCOUNT_ID, FixtureEmailAdapter } from "../src/integrations/email/fixture";
import { buildGmailRawMessage } from "../src/integrations/email/gmail";
import { buildGmailQuery, messageMatchesFilters, parseEmailQuery } from "../src/integrations/email/query";
import { makeTestApp } from "./helpers";

function expectAppError(error: unknown, code: string, status: number): void {
  expect(error).toBeInstanceOf(AppError);
  const appError = error as AppError;
  expect(appError.code).toBe(code);
  expect(appError.status).toBe(status);
}

describe("email query parsing", () => {
  test("scout queries expand to related scouting terms", () => {
    const parsed = parseEmailQuery("scout");
    expect(parsed.baseTerms).toEqual(["scout"]);
    expect(parsed.expandedTerms).toContain("Boy Scouts");
    expect(parsed.expandedTerms).toContain("Troop 255");
    expect(parsed.expandedTerms).toContain("Camping trip");
    expect(parsed.expandedTerms.length).toBe(8);
  });

  test("operators and exclusions are parsed, and quoted operator values stay intact", () => {
    const parsed = parseEmailQuery(
      'scout -unsubscribe is:unread from:scoutmaster@troop255.example.test subject:"camping trip" after:2026-01-01 before:2026-02-01 in:inbox label:work folder:archive',
    );
    expect(parsed.readState).toBe("unread");
    expect(parsed.from).toBe("scoutmaster@troop255.example.test");
    expect(parsed.subject).toBe("camping trip");
    expect(parsed.after).toBe("2026-01-01");
    expect(parsed.before).toBe("2026-02-01");
    expect(parsed.exclusions).toEqual(["unsubscribe"]);
    expect(parsed.baseTerms).toEqual(["scout"]);
    expect(parsed.expandedTerms).toContain("Camping trip");
  });

  test("excluded expansion terms are omitted", () => {
    const parsed = parseEmailQuery("scout -scouting -patrol");
    expect(parsed.expandedTerms).toEqual(["scout", "Boy Scouts", "Troop 255", "Camping trip", "Merit badges", "Court of Honor"]);
  });

  test("readState defaults to all and is:read is honored", () => {
    expect(parseEmailQuery("hello").readState).toBe("all");
    expect(parseEmailQuery("hello", "unread").readState).toBe("unread");
    expect(parseEmailQuery("is:read").readState).toBe("read");
    expect(parseEmailQuery("is:unread is:read").readState).toBe("read");
  });

  test("buildGmailQuery composes terms, operators, dates, exclusions, and read state", () => {
    const parsed = parseEmailQuery("scout is:unread from:a@b.test -spam after:2026-01-05");
    const query = buildGmailQuery(parsed);
    expect(query).toContain('(scout OR "Boy Scouts" OR Scouting OR "Troop 255" OR Patrol OR "Camping trip" OR "Merit badges" OR "Court of Honor")');
    expect(query).toContain("from:a@b.test");
    expect(query).toContain("after:2026/01/05");
    expect(query).toContain("-spam");
    expect(query).toContain("is:unread");
    const simple = buildGmailQuery(parseEmailQuery("xylophone-quantum"));
    expect(simple).toBe("xylophone-quantum");
    const subject = buildGmailQuery(parseEmailQuery('subject:"camping trip"'));
    expect(subject).toContain("subject:(camping trip)");
  });

  test("messageMatchesFilters applies read state, headers, dates, exclusions, and terms", () => {
    const base = {
      subject: "Weekly meeting notes",
      from: "den.leader@example.test",
      to: ["scoutleader@example.test"],
      body: "Please bring the craft supplies.",
      date: "2026-01-10T12:00:00.000Z",
      unread: true,
    };
    expect(messageMatchesFilters({ ...base, parsed: parseEmailQuery("is:unread") })).toBe(true);
    expect(messageMatchesFilters({ ...base, parsed: parseEmailQuery("is:read") })).toBe(false);
    expect(messageMatchesFilters({ ...base, unread: false, parsed: parseEmailQuery("is:read") })).toBe(true);
    expect(messageMatchesFilters({ ...base, parsed: parseEmailQuery("from:den.leader") })).toBe(true);
    expect(messageMatchesFilters({ ...base, parsed: parseEmailQuery("from:someone-else") })).toBe(false);
    expect(messageMatchesFilters({ ...base, parsed: parseEmailQuery("to:scoutleader") })).toBe(true);
    expect(messageMatchesFilters({ ...base, parsed: parseEmailQuery("subject:weekly") })).toBe(true);
    expect(messageMatchesFilters({ ...base, parsed: parseEmailQuery("subject:camping") })).toBe(false);
    expect(messageMatchesFilters({ ...base, parsed: parseEmailQuery("craft supplies") })).toBe(true);
    expect(messageMatchesFilters({ ...base, parsed: parseEmailQuery("craft -supplies") })).toBe(false);
    expect(messageMatchesFilters({ ...base, parsed: parseEmailQuery("after:2026-01-11") })).toBe(false);
    expect(messageMatchesFilters({ ...base, parsed: parseEmailQuery("after:2026-01-09") })).toBe(true);
    expect(messageMatchesFilters({ ...base, parsed: parseEmailQuery("before:2026-01-09") })).toBe(false);
    expect(messageMatchesFilters({ ...base, parsed: parseEmailQuery("before:2026-01-10") })).toBe(true);
  });
});

describe("email service with synthetic fixture mailbox", () => {
  test("fixture mode connects a clearly synthetic account", async () => {
    const ctx = await makeTestApp({ fixtures: true });
    try {
      const accounts = await ctx.app.services.email.listAccounts();
      expect(accounts.length).toBe(1);
      expect(accounts[0]!.id).toBe(FIXTURE_ACCOUNT_ID);
      expect(accounts[0]!.email).toBe(FIXTURE_ACCOUNT_EMAIL);
      expect(accounts[0]!.email.endsWith(".test")).toBe(true);
      expect(accounts[0]!.provider).toBe("fixture");
      expect(accounts[0]!.connected).toBe(true);
    } finally {
      await ctx.cleanup();
    }
  });

  test("scout search expands and returns all ten synthetic matches, newest first", async () => {
    const ctx = await makeTestApp({ fixtures: true });
    try {
      const result = await ctx.app.services.email.search({ query: "scout" });
      expect(result.status).toBe("ok");
      expect(result.accountId).toBe(FIXTURE_ACCOUNT_ID);
      expect(result.expandedTerms).toContain("Troop 255");
      expect(result.messages.length).toBe(10);
      expect(result.truncated).toBe(false);
      expect(result.messages[0]!.subject).toBe("Troop 255 Spring Camping Trip permission form");
      expect(result.messages.map((message) => message.id)).toContain("fixture-msg-022");
      expect(result.messages.map((message) => message.id)).not.toContain("fixture-msg-001");
      for (const message of result.messages) {
        expect(message.from.endsWith(".test")).toBe(true);
        expect(message.to.every((address) => address.endsWith(".test"))).toBe(true);
        expect(message.bodyText).toBeUndefined();
      }
      for (let i = 1; i < result.messages.length; i++) {
        expect(Date.parse(result.messages[i - 1]!.date)).toBeGreaterThanOrEqual(Date.parse(result.messages[i]!.date));
      }
    } finally {
      await ctx.cleanup();
    }
  });

  test("a lower limit marks results as incomplete and truncated", async () => {
    const ctx = await makeTestApp({ fixtures: true });
    try {
      const result = await ctx.app.services.email.search({ query: "scout", limit: 3 });
      expect(result.status).toBe("incomplete");
      expect(result.truncated).toBe(true);
      expect(result.messages.length).toBe(3);
      expect(result.detail).toContain("more results remain");
    } finally {
      await ctx.cleanup();
    }
  });

  test("is:unread returns exactly the nine unread fixture messages", async () => {
    const ctx = await makeTestApp({ fixtures: true });
    try {
      const result = await ctx.app.services.email.search({ query: "is:unread" });
      expect(result.status).toBe("ok");
      expect(result.messages.length).toBe(9);
      expect(result.messages.every((message) => message.unread)).toBe(true);
      const read = await ctx.app.services.email.search({ query: "is:read" });
      expect(read.status).toBe("ok");
      expect(read.messages.length).toBe(13);
      expect(read.messages.every((message) => !message.unread)).toBe(true);
    } finally {
      await ctx.cleanup();
    }
  });

  test("a query with no matches returns no_results with an empty list", async () => {
    const ctx = await makeTestApp({ fixtures: true });
    try {
      const result = await ctx.app.services.email.search({ query: "xylophone-quantum" });
      expect(result.status).toBe("no_results");
      expect(result.messages).toEqual([]);
      expect(result.detail).toContain("No messages matched");
    } finally {
      await ctx.cleanup();
    }
  });

  test("unknown account returns no_account", async () => {
    const ctx = await makeTestApp({ fixtures: true });
    try {
      const result = await ctx.app.services.email.search({ accountId: "missing-account", query: "scout" });
      expect(result.status).toBe("no_account");
      expect(result.messages).toEqual([]);
      expect(result.detail).toContain("not found");
    } finally {
      await ctx.cleanup();
    }
  });

  test("reading a fixture message returns the full body and unknown ids fail clearly", async () => {
    const ctx = await makeTestApp({ fixtures: true });
    try {
      const message = await ctx.app.services.email.read(FIXTURE_ACCOUNT_ID, "fixture-msg-013");
      expect(message.subject).toBe("Troop 255 Spring Camping Trip permission form");
      expect(message.bodyText).toContain("signed permission form");
      expect(message.from).toBe("scoutmaster@troop255.example.test");
      let caught: unknown;
      try {
        await ctx.app.services.email.read(FIXTURE_ACCOUNT_ID, "fixture-msg-999");
      } catch (error) {
        caught = error;
      }
      expectAppError(caught, "email_provider_error", 502);
    } finally {
      await ctx.cleanup();
    }
  });

  test("disconnecting the fixture account removes it", async () => {
    const ctx = await makeTestApp({ fixtures: true });
    try {
      const deleted = await ctx.app.services.email.disconnect(FIXTURE_ACCOUNT_ID);
      expect(deleted).toBe(true);
      expect(await ctx.app.services.email.listAccounts()).toEqual([]);
      const result = await ctx.app.services.email.search({ query: "scout" });
      expect(result.status).toBe("no_account");
      expect(await ctx.app.services.email.disconnect(FIXTURE_ACCOUNT_ID)).toBe(false);
    } finally {
      await ctx.cleanup();
    }
  });

  test("without fixture mode no account is connected", async () => {
    const ctx = await makeTestApp();
    try {
      expect(await ctx.app.services.email.listAccounts()).toEqual([]);
      const result = await ctx.app.services.email.search({ query: "scout" });
      expect(result.status).toBe("no_account");
      expect(result.messages).toEqual([]);
      let caught: unknown;
      try {
        await ctx.app.services.email.read("any-account", "any-message");
      } catch (error) {
        caught = error;
      }
      expectAppError(caught, "email_account_unavailable", 404);
      expect(await ctx.app.services.email.anyConnected()).toBe(false);
    } finally {
      await ctx.cleanup();
    }
  });

  test("empty query is rejected", async () => {
    const ctx = await makeTestApp({ fixtures: true });
    try {
      let caught: unknown;
      try {
        await ctx.app.services.email.search({ query: "   " });
      } catch (error) {
        caught = error;
      }
      expectAppError(caught, "empty_query", 422);
    } finally {
      await ctx.cleanup();
    }
  });

  test("folder, label, and in: operators are parsed, queried, and matched", () => {
    const parsed = parseEmailQuery("scout in:inbox label:camping -unsubscribe");
    expect(parsed.folder).toBe("inbox");
    expect(parsed.label).toBe("camping");
    expect(parsed.exclusions).toEqual(["unsubscribe"]);
    const gmail = buildGmailQuery(parsed);
    expect(gmail).toContain("in:inbox");
    expect(gmail).toContain('label:"camping"');
    expect(gmail).toContain("-unsubscribe");
    const base = { subject: "Camping trip", from: "leader@example.test", to: ["family.mailbox@example.test"], body: "Pack list", date: "2026-12-10T12:00:00.000Z", unread: false };
    expect(messageMatchesFilters({ ...base, labels: ["INBOX", "CAMPING"], folder: "INBOX", parsed: parseEmailQuery("in:inbox label:camping") })).toBe(true);
    expect(messageMatchesFilters({ ...base, labels: ["INBOX"], folder: "INBOX", parsed: parseEmailQuery("in:inbox label:camping") })).toBe(false);
    expect(messageMatchesFilters({ ...base, labels: ["SENT"], folder: "SENT", parsed: parseEmailQuery("in:inbox") })).toBe(false);
  });

  test("Gmail raw messages encode headers and strip CRLF header injection", () => {
    const raw = buildGmailRawMessage({
      to: ["friend@example.test"],
      subject: "Hello\r\nBcc: evil@example.test",
      body: "Camping plans\nSee you there",
    });
    const decoded = Buffer.from(raw.replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8");
    expect(decoded).toContain("To: friend@example.test\r\n");
    expect(decoded).toContain("Subject: Hello Bcc: evil@example.test\r\n");
    expect(decoded.split("\r\n").filter((line) => line.toLowerCase().startsWith("bcc:")).length).toBe(0);
    expect(decoded).toContain("Content-Type: text/plain; charset=UTF-8");
    expect(decoded.endsWith("Camping plans\nSee you there\r\n")).toBe(true);
  });

  test("attachment metadata is listed without downloading", async () => {
    const ctx = await makeTestApp({ fixtures: true });
    try {
      const withAttachment = await ctx.app.services.email.attachments(FIXTURE_ACCOUNT_ID, "fixture-msg-013");
      expect(withAttachment.attachments.length).toBe(1);
      expect(withAttachment.attachments[0]).toMatchObject({ filename: "Spring-Camping-Permission-Form.pdf", mimeType: "application/pdf" });
      expect(withAttachment.detail).toContain("Only metadata");
      const none = await ctx.app.services.email.attachments(FIXTURE_ACCOUNT_ID, "fixture-msg-001");
      expect(none.attachments).toEqual([]);
      expect(none.detail).toContain("no attachments");
      const message = await ctx.app.services.email.read(FIXTURE_ACCOUNT_ID, "fixture-msg-013");
      expect(message.hasAttachments).toBe(true);
    } finally {
      await ctx.cleanup();
    }
  });

  test("draft creation does not send, and sending requires explicit approval and valid input", async () => {
    const ctx = await makeTestApp({ fixtures: true });
    try {
      const draft = await ctx.app.services.email.createDraft({
        accountId: FIXTURE_ACCOUNT_ID,
        to: ["friend@example.test"],
        subject: "Draft only subject",
        body: "This draft has not been sent.",
      });
      expect(draft.status).toBe("draft_created");
      expect(draft.draftId).toStartWith("fixture-draft-");
      expect(draft.detail).toContain("not sent");
      const draftSearch = await ctx.app.services.email.search({ query: "Draft only subject" });
      expect(draftSearch.status).toBe("no_results");

      let caught: unknown;
      try {
        await ctx.app.services.email.send({ accountId: FIXTURE_ACCOUNT_ID, to: ["friend@example.test"], subject: "Draft only subject", body: "Unapproved send", approved: false });
      } catch (error) {
        caught = error;
      }
      expectAppError(caught, "email_send_requires_approval", 403);
      expect((await ctx.app.services.email.search({ query: "Draft only subject" })).status).toBe("no_results");

      const sent = await ctx.app.services.email.send({ accountId: FIXTURE_ACCOUNT_ID, to: ["friend@example.test"], subject: "Draft only subject", body: "Approved send body", approved: true });
      expect(sent.accepted).toBe(true);
      expect(sent.sentId).toStartWith("fixture-sent-");
      const found = await ctx.app.services.email.search({ query: "Draft only subject" });
      expect(found.status).toBe("ok");
      expect(found.messages.some((message) => message.id === sent.sentId && message.folder === "SENT")).toBe(true);

      caught = undefined;
      try {
        await ctx.app.services.email.createDraft({ accountId: FIXTURE_ACCOUNT_ID, to: ["not-an-email"], subject: "Bad", body: "Bad" });
      } catch (error) {
        caught = error;
      }
      expectAppError(caught, "invalid_email_address", 422);
      caught = undefined;
      try {
        await ctx.app.services.email.createDraft({ accountId: FIXTURE_ACCOUNT_ID, to: ["friend@example.test"], subject: "", body: "Body" });
      } catch (error) {
        caught = error;
      }
      expectAppError(caught, "missing_subject", 422);
    } finally {
      await ctx.cleanup();
    }
  });

  test("threads group scout results with participants and counts", async () => {
    const ctx = await makeTestApp({ fixtures: true });
    try {
      const result = await ctx.app.services.email.threads({ query: "scout" });
      expect(result.status).toBe("ok");
      expect(result.threadCount).toBe(10);
      expect(result.threads.length).toBe(10);
      expect(result.threads[0]!.subject).toBeTruthy();
      expect(result.threads[0]!.participants.length).toBeGreaterThan(0);
      expect(result.threads[0]!.messageCount).toBe(1);
      expect(result.detail).toContain("conversation thread");
    } finally {
      await ctx.cleanup();
    }
  });

  test("multi-account search combines results from every connected account", async () => {
    const ctx = await makeTestApp({ fixtures: true });
    try {
      ctx.app.services.email.registerAdapter("fixture-copy", new FixtureEmailAdapter("second-account"));
      ctx.app.services.email.ensureFixtureAccount();
      // The database view restricts providers to the built-in set; the service adapter map accepts registered provider names.
      ctx.app.services.db.upsertEmailAccount({ id: "second-account", provider: "fixture-copy" as "fixture", email: "second@example.test", label: "Second synthetic mailbox", connected: true, scopes: ["fixture:read"] });
      const result = await ctx.app.services.email.search({ query: "scout", limit: 25 });
      expect(result.status).toBe("ok");
      expect(result.messages.length).toBe(20);
      expect(result.accountEmail).toContain(FIXTURE_ACCOUNT_EMAIL);
      expect(result.accountEmail).toContain("second@example.test");
      expect(new Set(result.messages.map((message) => message.accountId))).toEqual(new Set([FIXTURE_ACCOUNT_ID, "second-account"]));
    } finally {
      await ctx.cleanup();
    }
  });

  test("diagnostics report configuration and token status without exposing secret values", async () => {
    const ctx = await makeTestApp({ fixtures: true });
    try {
      let report = await ctx.app.services.email.diagnostics();
      expect(report.anyConnected).toBe(true);
      const fixture = report.accounts.find((account) => account.id === FIXTURE_ACCOUNT_ID)!;
      expect(fixture.usable).toBe(true);
      expect(fixture.canSend).toBe(true);
      expect(fixture.missingScopes).toEqual([]);
      const gmail = report.providers.find((provider) => provider.provider === "gmail")!;
      expect(gmail.configured).toBe(false);
      expect(gmail.missing.length).toBeGreaterThan(0);
      expect(JSON.stringify(report)).not.toContain("secret-value");
      await ctx.secrets.set("oauth.google.clientId", "client-id.example");
      await ctx.secrets.set("oauth.google.clientSecret", "secret-value.example");
      await ctx.secrets.set("oauth.microsoft.clientId", "ms-client-id.example");
      report = await ctx.app.services.email.diagnostics();
      expect(report.providers.find((provider) => provider.provider === "gmail")!.configured).toBe(true);
      expect(report.providers.find((provider) => provider.provider === "outlook")!.configured).toBe(true);
      expect(JSON.stringify(report)).not.toContain("secret-value");
      await ctx.secrets.set(`email.${FIXTURE_ACCOUNT_ID}.token`, JSON.stringify({ accessToken: "not-returned", expiresAt: Date.now() + 600_000 }));
      const status = await ctx.app.services.oauth.accountTokenStatus({ id: "acct-1", provider: "gmail", email: "user@example.test", label: "Gmail", connected: true, scopes: ["https://www.googleapis.com/auth/gmail.compose"], createdAt: new Date().toISOString() });
      expect(status.usable).toBe(false);
      expect(status.hasRefreshToken).toBe(false);
      expect(JSON.stringify(status)).not.toContain("not-returned");
    } finally {
      await ctx.cleanup();
    }
  });
});
