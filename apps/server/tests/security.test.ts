import { describe, expect, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ApprovalRecord, RiskLevel } from "@openedith/contracts";
import { FakeClock } from "../src/core/clock";
import { AppError } from "../src/core/errors";
import { AuthService, SESSION_COOKIE } from "../src/security/auth";
import { PathGuard } from "../src/security/paths";
import { actionFingerprint, canonicalJson } from "../src/security/permissions";
import { makeTestApp } from "./helpers";

function expectAppError(error: unknown, code: string, status: number): void {
  expect(error).toBeInstanceOf(AppError);
  const appError = error as AppError;
  expect(appError.code).toBe(code);
  expect(appError.status).toBe(status);
}

async function catchError(fn: () => unknown): Promise<unknown> {
  try {
    await fn();
  } catch (error) {
    return error;
  }
  return undefined;
}

describe("permission evaluation", () => {
  test("default policy auto-allows low risk, asks for medium and high risk", async () => {
    const ctx = await makeTestApp();
    try {
      const permissions = ctx.app.services.permissions;
      expect(permissions.evaluate({ id: "system_info", risk: "low", requiresApproval: false }, {}).action).toBe("allow");
      expect(permissions.evaluate({ id: "file_create", risk: "medium", requiresApproval: false }, {}).action).toBe("ask");
      expect(permissions.evaluate({ id: "file_write", risk: "high", requiresApproval: false }, {}).action).toBe("ask");
      expect(permissions.evaluate({ id: "shell_run", risk: "high", requiresApproval: true }, {}).action).toBe("ask");
    } finally {
      await ctx.cleanup();
    }
  });

  test("explicit policies override defaults but deny always wins and high risk always asks", async () => {
    const ctx = await makeTestApp();
    try {
      const permissions = ctx.app.services.permissions;
      ctx.app.services.settings.update({
        autoApproveMediumRisk: true,
        toolPolicies: {
          file_create: "allow",
          system_info: "deny",
          memory_list: "ask",
          shell_run: "allow",
        },
      });
      expect(permissions.evaluate({ id: "file_create", risk: "medium", requiresApproval: false }, {}).action).toBe("allow");
      expect(permissions.evaluate({ id: "system_info", risk: "low", requiresApproval: false }, {}).action).toBe("deny");
      expect(permissions.evaluate({ id: "memory_list", risk: "low", requiresApproval: false }, {}).action).toBe("ask");
      expect(permissions.evaluate({ id: "shell_run", risk: "high", requiresApproval: true }, {}).action).toBe("ask");
      ctx.app.services.settings.update({ toolPolicies: { shell_run: "deny" } });
      expect(permissions.evaluate({ id: "shell_run", risk: "high", requiresApproval: true }, {}).action).toBe("deny");
    } finally {
      await ctx.cleanup();
    }
  });

  test("canonicalJson and actionFingerprint are order-independent and tool-bound", () => {
    expect(canonicalJson({ b: 1, a: [3, { z: 1, y: 2 }] })).toBe('{"a":[3,{"y":2,"z":1}],"b":1}');
    expect(canonicalJson(null)).toBe("null");
    const a = actionFingerprint("file_write", { path: "notes.txt", content: "hi" });
    const b = actionFingerprint("file_write", { content: "hi", path: "notes.txt" });
    const c = actionFingerprint("file_write", { path: "notes.txt", content: "bye" });
    const d = actionFingerprint("file_read", { path: "notes.txt", content: "hi" });
    expect(a).toBe(b);
    expect(a).not.toBe(c);
    expect(a).not.toBe(d);
    expect(a).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe("approval manager", () => {
  function makeInput(turnId: string, overrides: Record<string, unknown> = {}) {
    const args = { command: "echo hello" };
    return {
      turnId,
      tool: "shell_run",
      title: "Run shell command",
      summary: "Run: echo hello",
      arguments: args,
      risk: "high" as RiskLevel,
      fingerprint: actionFingerprint("shell_run", args),
      ...overrides,
    };
  }

  test("approve resolves the pending promise and records the decision", async () => {
    const ctx = await makeTestApp();
    try {
      const approvals = ctx.app.services.approvals;
      const promise = approvals.request(makeInput("turn-1"));
      const pending = approvals.pending();
      expect(pending.length).toBe(1);
      const record = pending[0]!;
      expect(record.status).toBe("pending");
      expect(record.tool).toBe("shell_run");
      const resolved = approvals.decide(record.id, true);
      expect(resolved.status).toBe("approved");
      const result = await promise;
      expect(result.approved).toBe(true);
      expect(result.reason).toBe("approved");
      expect(result.approvalId).toBe(record.id);
      expect(approvals.pending().length).toBe(0);
      expect(approvals.get(record.id)).toBeNull();
      const second = await catchError(() => approvals.decide(record.id, false));
      expectAppError(second, "approval_not_found", 404);
    } finally {
      await ctx.cleanup();
    }
  });

  test("deny resolves with reason denied and records denied status", async () => {
    const ctx = await makeTestApp();
    try {
      const approvals = ctx.app.services.approvals;
      const promise = approvals.request(makeInput("turn-2"));
      const record = approvals.pending()[0]!;
      const updated = approvals.decide(record.id, false);
      expect(updated.status).toBe("denied");
      const result = await promise;
      expect(result.approved).toBe(false);
      expect(result.reason).toBe("denied");
    } finally {
      await ctx.cleanup();
    }
  });

  test("a mismatched fingerprint is rejected and leaves the request pending", async () => {
    const ctx = await makeTestApp();
    try {
      const approvals = ctx.app.services.approvals;
      const promise = approvals.request(makeInput("turn-3"));
      const record = approvals.pending()[0]!;
      const wrong = await catchError(() => approvals.decide(record.id, true, "not-the-fingerprint"));
      expectAppError(wrong, "approval_mismatch", 409);
      expect(approvals.pending().length).toBe(1);
      approvals.decide(record.id, true);
      const result = await promise;
      expect(result.approved).toBe(true);
    } finally {
      await ctx.cleanup();
    }
  });

  test("expires after two minutes via the injected clock", async () => {
    const ctx = await makeTestApp();
    try {
      const approvals = ctx.app.services.approvals;
      const promise = approvals.request(makeInput("turn-4"));
      const record = approvals.pending()[0]!;
      ctx.clock.advance(119_999);
      expect(approvals.pending().length).toBe(1);
      ctx.clock.advance(1);
      const result = await promise;
      expect(result.approved).toBe(false);
      expect(result.reason).toBe("expired");
      expect(approvals.pending().length).toBe(0);
      const late = await catchError(() => approvals.decide(record.id, true));
      expectAppError(late, "approval_not_found", 404);
    } finally {
      await ctx.cleanup();
    }
  });

  test("cancelForTurn resolves only that turn's approval as cancelled", async () => {
    const ctx = await makeTestApp();
    try {
      const approvals = ctx.app.services.approvals;
      const a = approvals.request(makeInput("turn-a"));
      const b = approvals.request(makeInput("turn-b"));
      expect(approvals.pending().length).toBe(2);
      approvals.cancelForTurn("turn-a");
      const resultA = await a;
      expect(resultA.approved).toBe(false);
      expect(resultA.reason).toBe("cancelled");
      expect(approvals.pending().map((item: ApprovalRecord) => item.turnId)).toEqual(["turn-b"]);
      approvals.decide(approvals.pending()[0]!.id, true);
      const resultB = await b;
      expect(resultB.approved).toBe(true);
      expect(resultB.reason).toBe("approved");
    } finally {
      await ctx.cleanup();
    }
  });

  test("cancelAll resolves every pending approval with the given reason", async () => {
    const ctx = await makeTestApp();
    try {
      const approvals = ctx.app.services.approvals;
      const a = approvals.request(makeInput("turn-x"));
      const b = approvals.request(makeInput("turn-y"));
      approvals.cancelAll("shutdown");
      const [resultA, resultB] = await Promise.all([a, b]);
      expect(resultA).toMatchObject({ approved: false, reason: "shutdown" });
      expect(resultB).toMatchObject({ approved: false, reason: "shutdown" });
      expect(approvals.pending().length).toBe(0);
      expect(await catchError(() => approvals.decide(resultA.approvalId, true))).toMatchObject({ code: "approval_not_found" });
    } finally {
      await ctx.cleanup();
    }
  });

  test("an already aborted signal returns cancelled without creating a request", async () => {
    const ctx = await makeTestApp();
    try {
      const controller = new AbortController();
      controller.abort();
      const result = await ctx.app.services.approvals.request(makeInput("turn-z", { signal: controller.signal }));
      expect(result).toEqual({ approved: false, approvalId: "", reason: "cancelled" });
      expect(ctx.app.services.approvals.pending().length).toBe(0);
    } finally {
      await ctx.cleanup();
    }
  });

  test("aborting while pending cancels the request", async () => {
    const ctx = await makeTestApp();
    try {
      const controller = new AbortController();
      const promise = ctx.app.services.approvals.request(makeInput("turn-abort", { signal: controller.signal }));
      expect(ctx.app.services.approvals.pending().length).toBe(1);
      controller.abort();
      const result = await promise;
      expect(result).toMatchObject({ approved: false, reason: "cancelled" });
      expect(ctx.app.services.approvals.pending().length).toBe(0);
    } finally {
      await ctx.cleanup();
    }
  });
});

function tmpDir(prefix: string): string {
  return realpathSync(mkdtempSync(join(tmpdir(), prefix)));
}

describe("authentication service", () => {
  test("persists the bearer token and validates it", async () => {
    const dir = tmpDir("openedith-auth-");
    try {
      const clock = new FakeClock();
      const auth = new AuthService(join(dir, "api-token"), clock, ["http://127.0.0.1:21421"]);
      const token = auth.getBearerToken();
      expect(token.length).toBeGreaterThanOrEqual(32);
      const second = new AuthService(join(dir, "api-token"), clock, ["http://127.0.0.1:21421"]);
      expect(second.getBearerToken()).toBe(token);
      const ok = auth.authenticate(new Headers({ authorization: `Bearer ${token}` }));
      expect(ok).toEqual({ ok: true, via: "bearer" });
      expect(auth.authenticate(new Headers({ authorization: "Bearer wrong-token" })).ok).toBe(false);
      expect(auth.authenticate(new Headers()).ok).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("pairing issues a one-time HttpOnly cookie that expires after 12 hours", async () => {
    const dir = tmpDir("openedith-auth-");
    try {
      const clock = new FakeClock();
      const auth = new AuthService(join(dir, "api-token"), clock, ["http://127.0.0.1:21421"]);
      const { code } = auth.getPairingCode();
      expect(code).toMatch(/^\d{6}$/);
      const paired = auth.pair(code);
      expect(paired.cookie).toContain(`${SESSION_COOKIE}=`);
      expect(paired.cookie).toContain("HttpOnly");
      expect(paired.cookie).toContain("SameSite=Strict");
      expect(paired.cookie).toContain("Path=/");
      expect(paired.cookie).toContain("Max-Age=43200");
      const headers = new Headers({ cookie: paired.cookie.split(";")[0]! });
      expect(auth.authenticate(headers, clock.now())).toEqual({ ok: true, via: "cookie" });
      const reuse = await catchError(() => auth.pair(code));
      expectAppError(reuse, "invalid_pairing_code", 401);
      clock.advance(12 * 60 * 60_000 - 1);
      expect(auth.authenticate(headers, clock.now()).ok).toBe(true);
      clock.advance(1);
      expect(auth.authenticate(headers, clock.now()).ok).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("pairing rejects wrong codes and rate limits after ten attempts", async () => {
    const dir = tmpDir("openedith-auth-");
    try {
      const clock = new FakeClock();
      const auth = new AuthService(join(dir, "api-token"), clock, ["http://127.0.0.1:21421"]);
      auth.getPairingCode();
      for (let i = 0; i < 10; i++) {
        const error = await catchError(() => auth.pair("wrong-code"));
        expectAppError(error, "invalid_pairing_code", 401);
      }
      const limited = await catchError(() => auth.pair("wrong-code"));
      expectAppError(limited, "pair_rate_limited", 429);
      const realCode = auth.getPairingCode().code;
      const limitedReal = await catchError(() => auth.pair(realCode));
      expectAppError(limitedReal, "pair_rate_limited", 429);
      clock.advance(61_000);
      const success = auth.pair(realCode);
      expect(success.cookie).toContain(SESSION_COOKIE);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("cookie mutations require an allowed Origin and the HUD client header", () => {
    const dir = tmpDir("openedith-auth-");
    try {
      const clock = new FakeClock();
      const origin = "http://127.0.0.1:21421";
      const auth = new AuthService(join(dir, "api-token"), clock, [origin]);
      const { code } = auth.getPairingCode();
      const cookie = auth.pair(code).cookie.split(";")[0]!;
      const cookieAuth = auth.authenticate(new Headers({ cookie }), clock.now());
      expect(cookieAuth.via).toBe("cookie");
      expect(auth.verifyRequestOrigin(new Headers({ origin, "x-edith-client": "hud" }), cookieAuth)).toBe(true);
      expect(auth.verifyRequestOrigin(new Headers({ origin }), cookieAuth)).toBe(false);
      expect(auth.verifyRequestOrigin(new Headers({ "x-edith-client": "hud" }), cookieAuth)).toBe(false);
      expect(auth.verifyRequestOrigin(new Headers({ origin: "http://evil.example", "x-edith-client": "hud" }), cookieAuth)).toBe(false);
      const bearerAuth = { ok: true, via: "bearer" as const };
      expect(auth.verifyRequestOrigin(new Headers(), bearerAuth)).toBe(true);
      expect(auth.verifyRequestOrigin(new Headers({ origin }), bearerAuth)).toBe(true);
      expect(auth.verifyRequestOrigin(new Headers({ origin: "http://evil.example" }), bearerAuth)).toBe(false);
      expect(auth.corsHeaders(origin)["Access-Control-Allow-Origin"]).toBe(origin);
      expect(auth.corsHeaders("http://evil.example")).toEqual({});
      expect(auth.isAllowedOrigin(origin)).toBe(true);
      expect(auth.isAllowedOrigin(null)).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("path guard", () => {
  test("resolves inside home and rejects paths outside allowed roots or via symlinks", () => {
    const home = tmpDir("openedith-paths-home-");
    const outside = tmpDir("openedith-paths-outside-");
    try {
      const guard = new PathGuard({ homeDir: home, appDataDir: join(home, "Library", "Application Support", "OpenEdith") });
      expect(guard.resolvePath("notes.txt")).toBe(join(home, "notes.txt"));
      expect(guard.resolvePath("~/Documents/notes.txt")).toBe(join(home, "Documents", "notes.txt"));
      expect(() => guard.resolvePath("/etc/passwd")).toThrow("outside the allowed user folders");
      expect(() => guard.resolvePath(join(outside, "secret.txt"))).toThrow("outside the allowed user folders");
      expect(() => guard.resolvePath("../escape.txt")).toThrow("outside the allowed user folders");
      expect(() => guard.resolvePath("bad\0name")).toThrow();
      symlinkSync(outside, join(home, "escape-link"));
      expect(() => guard.resolvePath("escape-link/secret.txt")).toThrow("outside the allowed user folders");
    } finally {
      rmSync(home, { recursive: true, force: true });
      rmSync(outside, { recursive: true, force: true });
    }
  });

  test("blocks credential, secret, and app-data locations", () => {
    const home = tmpDir("openedith-paths-home-");
    try {
      const guard = new PathGuard({ homeDir: home, appDataDir: join(home, "Library", "Application Support", "OpenEdith") });
      expect(() => guard.assertNotSensitive("~/.ssh/id_rsa")).toThrow("protected");
      expect(() => guard.assertNotSensitive("~/.aws/credentials")).toThrow("protected");
      expect(() => guard.assertNotSensitive("~/.gnupg/secring.gpg")).toThrow("protected");
      expect(() => guard.assertNotSensitive("~/project/.env.local")).toThrow("protected");
      expect(() => guard.assertNotSensitive("~/project/server.pem")).toThrow("protected");
      expect(() => guard.assertNotSensitive("~/project/private.key")).toThrow("protected");
      expect(() => guard.assertNotSensitive("~/project/id_ed25519")).toThrow("protected");
      expect(() => guard.assertNotSensitive("~/Library/Application Support/OpenEdith/edith.sqlite")).toThrow("application data");
      expect(() => guard.assertNotSensitive("~/Library/Keychains/login.keychain-db")).toThrow("protected");
      expect(guard.assertNotSensitive("~/Documents/notes.txt")).toBe(join(home, "Documents", "notes.txt"));
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});

describe("memory service", () => {
  test("stores, lists, retrieves, exports, and deletes memories", async () => {
    const ctx = await makeTestApp();
    try {
      const memory = ctx.app.services.memory;
      const saved = memory.remember("I prefer green tea in the morning", "preference");
      expect(saved.content).toBe("I prefer green tea in the morning");
      expect(saved.kind).toBe("preference");
      memory.remember("My favorite editor is Neovim");
      expect(memory.list({ limit: 10 }).length).toBe(2);
      expect(memory.list({ kind: "preference" }).length).toBe(1);
      expect(memory.retrieve("tea").map((item) => item.id)).toContain(saved.id);
      expect(memory.retrieve("quantum physics")).toEqual([]);
      expect(memory.formatForPrompt([saved])).toContain("[preference]");
      expect(memory.export().memories.length).toBe(2);
      expect(memory.delete(saved.id)).toBe(true);
      expect(memory.delete(saved.id)).toBe(false);
      expect(memory.clear()).toBe(1);
      expect(memory.list().length).toBe(0);
    } finally {
      await ctx.cleanup();
    }
  });

  test("rejects secrets, empty content, oversized content, and disabled memory", async () => {
    const ctx = await makeTestApp();
    try {
      const memory = ctx.app.services.memory;
      expectAppError(await catchError(() => memory.remember("password: hunter2")), "sensitive_memory_rejected", 422);
      expectAppError(await catchError(() => memory.remember("api_key=abcdef123456")), "sensitive_memory_rejected", 422);
      expectAppError(await catchError(() => memory.remember("sk-test-placeholder-abcdefghijklmnop")), "sensitive_memory_rejected", 422);
      expectAppError(await catchError(() => memory.remember("-----BEGIN PRIVATE KEY----- test placeholder")), "sensitive_memory_rejected", 422);
      expectAppError(await catchError(() => memory.remember("a")), "empty_memory", 422);
      expectAppError(await catchError(() => memory.remember("x".repeat(2001))), "memory_too_long", 422);
      ctx.app.services.settings.update({ memoryEnabled: false });
      expectAppError(await catchError(() => memory.remember("I like tea")), "memory_disabled", 409);
      expect(memory.list().length).toBe(0);
    } finally {
      await ctx.cleanup();
    }
  });

  test("handles explicit memory commands without a model", async () => {
    const ctx = await makeTestApp();
    try {
      const memory = ctx.app.services.memory;
      const saved = memory.handleCommand("Remember that I prefer oat milk in coffee");
      expect(saved.handled).toBe(true);
      expect(saved.response).toContain("Saved to memory (preference)");
      expect(memory.list().length).toBe(1);

      const listed = memory.handleCommand("what do you remember?");
      expect(listed.handled).toBe(true);
      expect(listed.response).toContain("oat milk");

      const forgot = memory.handleCommand("forget oat milk");
      expect(forgot.handled).toBe(true);
      expect(forgot.response).toContain("Forgotten");
      expect(memory.list().length).toBe(0);

      const secret = memory.handleCommand("remember this: password: hunter2");
      expect(secret.handled).toBe(true);
      expect(secret.response).toContain("will not store");
      expect(memory.list().length).toBe(0);

      const ignored = memory.handleCommand("do not remember: my birthday is May 5");
      expect(ignored.handled).toBe(true);
      expect(memory.list().length).toBe(0);

      const status = memory.handleCommand("memory status");
      expect(status.handled).toBe(true);
      expect(status.response).toContain("Persistent memory is enabled");

      expect(memory.handleCommand("open the calendar").handled).toBe(false);
    } finally {
      await ctx.cleanup();
    }
  });

  test("memory commands respect disabled memory", async () => {
    const ctx = await makeTestApp();
    try {
      ctx.app.services.settings.update({ memoryEnabled: false });
      const memory = ctx.app.services.memory;
      const result = memory.handleCommand("remember that I like tea");
      expect(result.handled).toBe(true);
      expect(result.response).toContain("disabled");
      expect(memory.list().length).toBe(0);
    } finally {
      await ctx.cleanup();
    }
  });
});
