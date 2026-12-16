import { createHash, randomBytes, randomUUID } from "node:crypto";
import type { EmailAccountView } from "@openedith/contracts";
import { AppError } from "../core/errors";
import { redactString } from "../core/redact";
import type { SecretStore } from "../security/secrets";
import type { AppDatabase } from "../storage/database";

export type OAuthProvider = "gmail" | "outlook";
export type MailProvider = OAuthProvider | "fixture";

export class OAuthError extends Error {
  constructor(
    public readonly code: "oauth_not_configured" | "auth_error" | "permission_error" | "rate_limited" | "provider_error" | "network_error",
    message: string,
  ) {
    super(message);
    this.name = "OAuthError";
  }
}

interface PendingAuth {
  provider: OAuthProvider;
  codeVerifier: string;
  redirectUri: string;
  createdAt: number;
  scopes: string[];
}

interface CachedToken {
  accessToken: string;
  expiresAt: number;
  scope?: string;
}

const GOOGLE_SCOPES = ["openid", "email", "https://www.googleapis.com/auth/gmail.compose", "https://www.googleapis.com/auth/calendar.readonly"];
const MICROSOFT_SCOPES = ["offline_access", "User.Read", "Mail.ReadWrite", "Mail.Send", "Calendars.Read"];

function base64Url(buffer: Buffer): string {
  return buffer.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function htmlEscape(text: string): string {
  return text.replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch] ?? ch);
}

export function oauthResultPage(title: string, message: string, ok: boolean): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${htmlEscape(title)} · OpenEdith</title><style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#050807;color:#e8f5ee;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif}main{max-width:560px;padding:36px;border:1px solid ${ok ? "#1f6b4f" : "#7a2d2d"};border-radius:18px;background:#0a1210}h1{font-size:20px;margin:0 0 12px;color:${ok ? "#54e6a5" : "#ff8c8c"}}p{line-height:1.6;color:#b9cfc4;margin:0}code{color:#54e6a5}</style></head><body><main><h1>${htmlEscape(title)}</h1><p>${htmlEscape(message)}</p></main></body></html>`;
}

export class OAuthService {
  private pending = new Map<string, PendingAuth>();

  constructor(
    private readonly secrets: SecretStore,
    private readonly db: AppDatabase,
    private readonly options: { port?: number; env?: NodeJS.ProcessEnv; fetchImpl?: typeof fetch } = {},
  ) {}

  private fetchImpl(): typeof fetch {
    return this.options.fetchImpl ?? fetch;
  }

  private env(): NodeJS.ProcessEnv {
    return this.options.env ?? process.env;
  }

  setPort(port: number): void {
    this.options.port = port;
  }

  private redirectUri(): string {
    return `http://127.0.0.1:${this.options.port ?? 21420}/api/oauth/callback`;
  }

  private async credentials(provider: OAuthProvider): Promise<{ clientId: string; clientSecret: string | null }> {
    const prefix = provider === "gmail" ? "oauth.google" : "oauth.microsoft";
    const clientId = (await this.secrets.get(`${prefix}.clientId`)) || (provider === "gmail" ? this.env().GOOGLE_OAUTH_CLIENT_ID : this.env().MICROSOFT_OAUTH_CLIENT_ID) || "";
    const clientSecret = (await this.secrets.get(`${prefix}.clientSecret`)) || (provider === "gmail" ? this.env().GOOGLE_OAUTH_CLIENT_SECRET : this.env().MICROSOFT_OAUTH_CLIENT_SECRET) || null;
    if (!clientId) throw new OAuthError("oauth_not_configured", `${provider === "gmail" ? "Google" : "Microsoft"} OAuth client ID is not configured. Add it in Connections.`);
    if (provider === "gmail" && !clientSecret) throw new OAuthError("oauth_not_configured", "Google OAuth client secret is not configured. Add it in Connections.");
    return { clientId, clientSecret };
  }

  private tokenEndpoint(provider: OAuthProvider): string {
    return provider === "gmail" ? "https://oauth2.googleapis.com/token" : "https://login.microsoftonline.com/common/oauth2/v2.0/token";
  }

  async start(provider: OAuthProvider): Promise<{ authUrl: string }> {
    const { clientId } = await this.credentials(provider);
    const scopes = provider === "gmail" ? GOOGLE_SCOPES : MICROSOFT_SCOPES;
    const state = base64Url(randomBytes(24));
    const codeVerifier = base64Url(randomBytes(48));
    const challenge = base64Url(createHash("sha256").update(codeVerifier).digest());
    const redirectUri = this.redirectUri();
    this.pending.set(state, { provider, codeVerifier, redirectUri, createdAt: Date.now(), scopes });
    // Expire stale pending requests.
    for (const [key, value] of this.pending) if (Date.now() - value.createdAt > 10 * 60_000) this.pending.delete(key);
    const params = new URLSearchParams({
      client_id: clientId,
      redirect_uri: redirectUri,
      response_type: "code",
      scope: scopes.join(" "),
      state,
      code_challenge: challenge,
      code_challenge_method: "S256",
    });
    let authUrl: string;
    if (provider === "gmail") {
      params.set("access_type", "offline");
      params.set("prompt", "consent");
      params.set("include_granted_scopes", "true");
      authUrl = `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`;
    } else {
      params.set("response_mode", "query");
      params.set("prompt", "select_account");
      authUrl = `https://login.microsoftonline.com/common/oauth2/v2.0/authorize?${params.toString()}`;
    }
    return { authUrl };
  }

  private async postForm(endpoint: string, form: Record<string, string>): Promise<{ status: number; body: Record<string, unknown>; text: string }> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 20_000);
    try {
      const response = await this.fetchImpl()(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
        body: new URLSearchParams(form).toString(),
        signal: controller.signal,
      });
      const text = await response.text();
      let body: Record<string, unknown> = {};
      try {
        body = JSON.parse(text) as Record<string, unknown>;
      } catch {
        body = {};
      }
      return { status: response.status, body, text };
    } catch (error) {
      throw new OAuthError("network_error", `OAuth request failed: ${redactString((error as Error).message).slice(0, 200)}`);
    } finally {
      clearTimeout(timer);
    }
  }

  async handleCallback(params: { code?: string | null; state?: string | null; error?: string | null; errorDescription?: string | null }): Promise<{ ok: boolean; title: string; message: string; accountId?: string; provider?: OAuthProvider }> {
    if (params.error) {
      return { ok: false, title: "Connection cancelled", message: `The provider returned: ${(params.errorDescription || params.error).slice(0, 300)}` };
    }
    const state = params.state ?? "";
    const pending = this.pending.get(state);
    if (!pending) return { ok: false, title: "Connection expired", message: "This authorization request is unknown or expired. Return to OpenEdith and start the connection again." };
    this.pending.delete(state);
    if (!params.code) return { ok: false, title: "Connection failed", message: "The provider did not return an authorization code." };
    let creds: { clientId: string; clientSecret: string | null };
    try {
      creds = await this.credentials(pending.provider);
    } catch (error) {
      return { ok: false, title: "OAuth not configured", message: (error as Error).message };
    }
    let tokenResponse: { status: number; body: Record<string, unknown>; text: string };
    try {
      tokenResponse = await this.postForm(this.tokenEndpoint(pending.provider), {
        code: params.code,
        client_id: creds.clientId,
        ...(creds.clientSecret ? { client_secret: creds.clientSecret } : {}),
        redirect_uri: pending.redirectUri,
        grant_type: "authorization_code",
        code_verifier: pending.codeVerifier,
      });
    } catch (error) {
      return { ok: false, title: "Connection failed", message: (error as Error).message };
    }
    if (tokenResponse.status >= 400 || typeof tokenResponse.body.access_token !== "string") {
      const detail = typeof tokenResponse.body.error_description === "string" ? tokenResponse.body.error_description : typeof tokenResponse.body.error === "string" ? tokenResponse.body.error : `HTTP ${tokenResponse.status}`;
      return { ok: false, title: "Connection failed", message: redactString(detail).slice(0, 300) };
    }
    const accessToken = tokenResponse.body.access_token as string;
    const refreshToken = typeof tokenResponse.body.refresh_token === "string" ? tokenResponse.body.refresh_token : null;
    if (!refreshToken) {
      return { ok: false, title: "Offline access not granted", message: "The provider did not return a refresh token. Revoke OpenEdith's access in the provider account settings, then connect again." };
    }
    const expiresIn = Number(tokenResponse.body.expires_in) || 3600;
    const scope = typeof tokenResponse.body.scope === "string" ? tokenResponse.body.scope : pending.scopes.join(" ");
    let email = "";
    try {
      email = await this.fetchEmail(pending.provider, accessToken);
    } catch (error) {
      return { ok: false, title: "Account lookup failed", message: (error as Error).message };
    }
    if (!email) return { ok: false, title: "Account lookup failed", message: "The provider did not return an email address for the authorized account." };
    const id = randomUUID();
    await this.secrets.set(`email.${id}.refreshToken`, refreshToken);
    await this.secrets.set(`email.${id}.token`, JSON.stringify({ accessToken, expiresAt: Date.now() + expiresIn * 1000, scope } satisfies CachedToken));
    this.db.upsertEmailAccount({
      id,
      provider: pending.provider,
      email,
      label: pending.provider === "gmail" ? "Gmail" : "Outlook",
      connected: true,
      scopes: scope.split(/\s+/).filter(Boolean),
    });
    return {
      ok: true,
      title: "Account connected",
      message: `Connected ${email} to OpenEdith. You can close this tab and return to the HUD.`,
      accountId: id,
      provider: pending.provider,
    };
  }

  private async fetchEmail(provider: OAuthProvider, accessToken: string): Promise<string> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 12_000);
    try {
      const url = provider === "gmail" ? "https://openidconnect.googleapis.com/v1/userinfo" : "https://graph.microsoft.com/v1.0/me?$select=mail,userPrincipalName";
      const response = await this.fetchImpl()(url, { headers: { Authorization: `Bearer ${accessToken}`, Accept: "application/json" }, signal: controller.signal });
      if (!response.ok) throw new Error(`Account lookup returned HTTP ${response.status}`);
      const body = (await response.json()) as Record<string, unknown>;
      return String(body.email ?? body.mail ?? body.userPrincipalName ?? "").trim();
    } finally {
      clearTimeout(timer);
    }
  }

  async getAccessToken(account: EmailAccountView, forceRefresh = false): Promise<string> {
    if (account.provider === "fixture") throw new OAuthError("oauth_not_configured", "Fixture accounts do not use OAuth tokens.");
    const provider: OAuthProvider = account.provider;
    const cachedRaw = forceRefresh ? null : await this.secrets.get(`email.${account.id}.token`);
    if (cachedRaw) {
      try {
        const cached = JSON.parse(cachedRaw) as CachedToken;
        if (cached.accessToken && cached.expiresAt > Date.now() + 60_000) return cached.accessToken;
      } catch {
        // Fall through to refresh.
      }
    }
    const refreshToken = await this.secrets.get(`email.${account.id}.refreshToken`);
    if (!refreshToken) throw new OAuthError("auth_error", `No stored authorization for ${account.email}. Reconnect the account.`);
    const creds = await this.credentials(provider);
    const response = await this.postForm(this.tokenEndpoint(provider), {
      client_id: creds.clientId,
      ...(creds.clientSecret ? { client_secret: creds.clientSecret } : {}),
      refresh_token: refreshToken,
      grant_type: "refresh_token",
    });
    if (response.status >= 400 || typeof response.body.access_token !== "string") {
      const err = String(response.body.error ?? "");
      const detail = typeof response.body.error_description === "string" ? response.body.error_description : typeof response.body.error === "string" ? response.body.error : `HTTP ${response.status}`;
      if (err === "invalid_grant" || response.status === 400 || response.status === 401) {
        throw new OAuthError("auth_error", `Authorization for ${account.email} expired or was revoked. Reconnect the account. (${redactString(detail).slice(0, 180)})`);
      }
      if (response.status === 429) throw new OAuthError("rate_limited", `Token refresh for ${account.email} was rate limited.`);
      throw new OAuthError("provider_error", `Could not refresh authorization for ${account.email}: ${redactString(detail).slice(0, 180)}`);
    }
    const accessToken = response.body.access_token as string;
    const refreshNew = typeof response.body.refresh_token === "string" ? response.body.refresh_token : refreshToken;
    const expiresIn = Number(response.body.expires_in) || 3600;
    const scope = typeof response.body.scope === "string" ? response.body.scope : account.scopes.join(" ");
    await this.secrets.set(`email.${account.id}.refreshToken`, refreshNew);
    await this.secrets.set(`email.${account.id}.token`, JSON.stringify({ accessToken, expiresAt: Date.now() + expiresIn * 1000, scope } satisfies CachedToken));
    return accessToken;
  }

  async disconnect(accountId: string): Promise<boolean> {
    await this.secrets.delete(`email.${accountId}.refreshToken`);
    await this.secrets.delete(`email.${accountId}.token`);
    return this.db.deleteEmailAccount(accountId);
  }

  /** Non-secret setup diagnostics for one OAuth provider. Never returns credential values. */
  async providerConfigStatus(provider: OAuthProvider): Promise<{ provider: OAuthProvider; configured: boolean; hasClientId: boolean; hasClientSecret: boolean; redirectUri: string; missing: string[] }> {
    const prefix = provider === "gmail" ? "oauth.google" : "oauth.microsoft";
    const clientId = (await this.secrets.get(`${prefix}.clientId`)) || (provider === "gmail" ? this.env().GOOGLE_OAUTH_CLIENT_ID : this.env().MICROSOFT_OAUTH_CLIENT_ID) || "";
    const clientSecret = (await this.secrets.get(`${prefix}.clientSecret`)) || (provider === "gmail" ? this.env().GOOGLE_OAUTH_CLIENT_SECRET : this.env().MICROSOFT_OAUTH_CLIENT_SECRET) || "";
    const missing: string[] = [];
    if (!clientId) missing.push(`${provider === "gmail" ? "Google" : "Microsoft"} OAuth client ID`);
    if (provider === "gmail" && !clientSecret) missing.push("Google OAuth client secret");
    return { provider, configured: missing.length === 0, hasClientId: Boolean(clientId), hasClientSecret: Boolean(clientSecret), redirectUri: this.redirectUri(), missing };
  }

  /** Non-secret token health for a connected account. Never returns token values. */
  async accountTokenStatus(account: EmailAccountView): Promise<{ accountId: string; email: string; provider: string; hasRefreshToken: boolean; accessTokenCached: boolean; accessTokenExpiresAt?: string; expired: boolean; usable: boolean }> {
    if (account.provider === "fixture") {
      return { accountId: account.id, email: account.email, provider: account.provider, hasRefreshToken: false, accessTokenCached: false, expired: false, usable: account.connected };
    }
    const refreshToken = await this.secrets.get(`email.${account.id}.refreshToken`);
    const cachedRaw = await this.secrets.get(`email.${account.id}.token`);
    let expiresAt: number | undefined;
    if (cachedRaw) {
      try {
        const cached = JSON.parse(cachedRaw) as CachedToken;
        if (typeof cached.expiresAt === "number") expiresAt = cached.expiresAt;
      } catch {
        // Treat a corrupt cache as no cache.
      }
    }
    const cacheUsable = Boolean(cachedRaw && expiresAt && expiresAt > Date.now() + 60_000);
    const expired = Boolean(expiresAt && expiresAt <= Date.now());
    const config = await this.providerConfigStatus(account.provider);
    return {
      accountId: account.id,
      email: account.email,
      provider: account.provider,
      hasRefreshToken: Boolean(refreshToken),
      accessTokenCached: cacheUsable,
      accessTokenExpiresAt: expiresAt ? new Date(expiresAt).toISOString() : undefined,
      expired,
      usable: Boolean(account.connected && (cacheUsable || (refreshToken && config.configured))),
    };
  }

}
