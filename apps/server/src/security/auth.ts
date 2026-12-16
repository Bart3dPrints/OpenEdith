import { randomBytes, createHash, timingSafeEqual } from "node:crypto";
import { existsSync, readFileSync, writeFileSync, chmodSync } from "node:fs";
import { AppError } from "../core/errors";
import type { Clock } from "../core/clock";

interface Session {
  tokenHash: string;
  createdAt: number;
  expiresAt: number;
}

export interface AuthResult {
  ok: boolean;
  via?: "bearer" | "cookie";
  reason?: string;
}

export const SESSION_COOKIE = "edith_session";

function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function safeEqual(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  if (left.length !== right.length) return false;
  return timingSafeEqual(left, right);
}

export class AuthService {
  private sessions = new Map<string, Session>();
  private pairCode: string | null = null;
  private pairCodeExpiresAt = 0;
  private pairAttempts: number[] = [];
  private bearerToken: string;

  constructor(
    private readonly tokenFile: string,
    private readonly clock: Clock,
    private readonly allowedOrigins: string[],
  ) {
    this.bearerToken = this.loadOrCreateToken();
  }

  private loadOrCreateToken(): string {
    if (existsSync(this.tokenFile)) {
      const existing = readFileSync(this.tokenFile, "utf8").trim();
      if (existing.length >= 32) {
        try {
          chmodSync(this.tokenFile, 0o600);
        } catch {
          // Best effort.
        }
        return existing;
      }
    }
    const token = randomBytes(32).toString("base64url");
    writeFileSync(this.tokenFile, `${token}\n`, { encoding: "utf8", mode: 0o600 });
    try {
      chmodSync(this.tokenFile, 0o600);
    } catch {
      // Best effort.
    }
    return token;
  }

  getBearerToken(): string {
    return this.bearerToken;
  }

  /** Current one-time pairing code for the browser HUD. Native shell reads the bearer token file instead. */
  getPairingCode(): { code: string; expiresAt: string } {
    const now = this.clock.now();
    if (!this.pairCode || now >= this.pairCodeExpiresAt) {
      this.pairCode = String(Math.floor(100000 + Math.random() * 900000));
      this.pairCodeExpiresAt = now + 10 * 60_000;
    }
    return { code: this.pairCode, expiresAt: new Date(this.pairCodeExpiresAt).toISOString() };
  }

  rotatePairingCode(): { code: string; expiresAt: string } {
    this.pairCode = null;
    this.pairCodeExpiresAt = 0;
    return this.getPairingCode();
  }

  pair(code: string, now = this.clock.now()): { cookie: string; expiresAt: string } {
    this.pruneAttempts(now);
    if (this.pairAttempts.length >= 10) {
      throw new AppError("pair_rate_limited", "Too many pairing attempts. Wait a minute and try again.", 429);
    }
    this.pairAttempts.push(now);
    const current = this.getPairingCode();
    if (now >= this.pairCodeExpiresAt || !safeEqual(code.trim(), current.code)) {
      throw new AppError("invalid_pairing_code", "The pairing code is invalid or expired.", 401);
    }
    // One-time use: rotate immediately.
    const sessionToken = randomBytes(32).toString("base64url");
    const expiresAt = now + 12 * 60 * 60_000;
    this.sessions.set(sha256(sessionToken), { tokenHash: sha256(sessionToken), createdAt: now, expiresAt });
    this.pairCode = null;
    this.pairCodeExpiresAt = 0;
    const maxAge = 12 * 60 * 60;
    return {
      cookie: `${SESSION_COOKIE}=${sessionToken}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${maxAge}`,
      expiresAt: new Date(expiresAt).toISOString(),
    };
  }

  private pruneAttempts(now: number): void {
    this.pairAttempts = this.pairAttempts.filter((at) => now - at < 60_000);
  }

  private parseCookies(header: string | null): Record<string, string> {
    const out: Record<string, string> = {};
    if (!header) return out;
    for (const part of header.split(";")) {
      const index = part.indexOf("=");
      if (index <= 0) continue;
      const key = part.slice(0, index).trim();
      const value = part.slice(index + 1).trim();
      if (key) out[key] = decodeURIComponent(value);
    }
    return out;
  }

  authenticate(headers: Headers, now = this.clock.now()): AuthResult {
    const auth = headers.get("authorization");
    if (auth?.startsWith("Bearer ")) {
      const token = auth.slice(7).trim();
      if (safeEqual(token, this.bearerToken)) return { ok: true, via: "bearer" };
      return { ok: false, reason: "Invalid bearer token" };
    }
    const cookies = this.parseCookies(headers.get("cookie"));
    const sessionToken = cookies[SESSION_COOKIE];
    if (sessionToken) {
      const hash = sha256(sessionToken);
      const session = this.sessions.get(hash);
      if (session && session.expiresAt > now) return { ok: true, via: "cookie" };
      if (session) this.sessions.delete(hash);
    }
    return { ok: false, reason: "Authentication required" };
  }

  /**
   * Mutating browser requests must carry the HUD client header and an allowed Origin.
   * Bearer-token clients (native shell, CLI, tests) may omit Origin.
   */
  verifyRequestOrigin(headers: Headers, auth: AuthResult): boolean {
    const origin = headers.get("origin");
    if (auth.via === "cookie") {
      if (!origin || !this.allowedOrigins.includes(origin)) return false;
      if (headers.get("x-edith-client") !== "hud") return false;
      return true;
    }
    if (origin && !this.allowedOrigins.includes(origin)) return false;
    return true;
  }

  corsHeaders(origin: string | null): Record<string, string> {
    if (!origin || !this.allowedOrigins.includes(origin)) return {};
    return {
      "Access-Control-Allow-Origin": origin,
      "Access-Control-Allow-Credentials": "true",
      "Access-Control-Allow-Methods": "GET,POST,PUT,PATCH,DELETE,OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type, Authorization, X-EDITH-Client",
      "Access-Control-Max-Age": "600",
      Vary: "Origin",
    };
  }

  isAllowedOrigin(origin: string | null): boolean {
    return Boolean(origin && this.allowedOrigins.includes(origin));
  }
}
