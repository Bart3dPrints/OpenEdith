import { z } from "zod";
import {
  APP_NAME,
  SETTINGS_META,
  SETTINGS_VERSION,
  TTS_PROVIDERS,
  type ChatMessage,
  type ProviderModel,
} from "@openedith/contracts";
import type { ToolExecutor } from "../agent/executor";
import type { AppConfig } from "../config";
import type { Clock } from "../core/clock";
import { AppError, errorCode, errorMessage } from "../core/errors";
import type { EventBus } from "../core/events";
import type { Logger } from "../core/logger";
import { redactString } from "../core/redact";
import type { CapabilityService } from "../capabilities";
import type { ConversationMachine } from "../conversation/machine";
import type { ConversationService } from "../conversation/service";
import type { CalendarService } from "../integrations/calendar";
import type { EmailService } from "../integrations/email/service";
import { OAuthError, oauthResultPage, type OAuthService } from "../integrations/oauth";
import type { BackgroundScheduler } from "../integrations/scheduler";
import type { MemoryService } from "../memory/service";
import { ProviderHttpError as ProviderErrorClass } from "../providers/types";
import { testProviderConnection } from "../providers/connection-test";
import type { ModelRouter } from "../providers/router";
import { parseModelKey, type ProviderRegistry } from "../providers/registry";
import { assertSafePublicUrl } from "../security/ssrf";
import type { AuthService } from "../security/auth";
import type { ApprovalManager, PermissionManager } from "../security/permissions";
import { ALLOWED_SECRET_NAMES, isAllowedSecretName, type SecretStore } from "../security/secrets";
import type { SettingsService } from "../settings/service";
import type { AppDatabase } from "../storage/database";
import type { ToolRegistry } from "../tools/registry";
import type { AudioOutputGuard } from "../voice/guard";
import type { SpeechOutputService } from "../voice/output";
import type { TextToSpeechService } from "../voice/tts";
import type { SpeechToTextService } from "../voice/stt";
import type { WakeDetector } from "../voice/wake";
import { buildDiagnosticReport, computeStatus, type StatusDeps } from "../status";

export interface ApiContext {
  config: AppConfig;
  clock: Clock;
  logger?: Logger;
  events: EventBus;
  db: AppDatabase;
  secrets: SecretStore;
  auth: AuthService;
  settings: SettingsService;
  memory: MemoryService;
  guard: AudioOutputGuard;
  stt: SpeechToTextService;
  tts: TextToSpeechService;
  speechOutput: SpeechOutputService;
  capabilities: CapabilityService;
  wakeDetector: WakeDetector;
  oauth: OAuthService;
  email: EmailService;
  calendar: CalendarService;
  registry: ToolRegistry;
  executor: ToolExecutor;
  machine: ConversationMachine;
  conversation: ConversationService;
  approvals: ApprovalManager;
  permissions: PermissionManager;
  providerRegistry: ProviderRegistry;
  router: ModelRouter;
  scheduler: BackgroundScheduler;
  status: StatusDeps;
}

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1", "[::1]", "tauri.localhost"]);

const ChatBodySchema = z
  .object({
    text: z.string().trim().min(1, "Enter a message for EDITH.").max(12_000),
    conversationId: z.string().trim().min(1).max(120).optional(),
    source: z.enum(["text", "voice", "followup"]).optional(),
  })
  .strict();

const IsoDateSchema = z.string().refine((value) => Number.isFinite(Date.parse(value)), "Must be a valid ISO date-time.");

const MemoryCreateSchema = z.object({ content: z.string().min(1).max(2000), kind: z.enum(["fact", "preference", "task_context", "summary"]).optional() }).strict();
const TaskCreateSchema = z.object({ title: z.string().trim().min(1).max(200), dueAt: IsoDateSchema, kind: z.enum(["reminder", "background"]).optional() }).strict();

const RuleFields = {
  name: z.string().trim().min(1).max(120),
  enabled: z.boolean().optional(),
  accountId: z.string().trim().min(1).max(120),
  keywords: z.array(z.string().trim().min(1).max(80)).max(30).optional(),
  senders: z.array(z.string().trim().min(1).max(200)).max(30).optional(),
  includeReplies: z.boolean().optional(),
  excludeTerms: z.array(z.string().trim().min(1).max(80)).max(30).optional(),
  intervalMinutes: z.number().int().min(5).max(1440).optional(),
  quietHoursRespect: z.boolean().optional(),
};
const RuleCreateSchema = z.object(RuleFields).strict();
const RulePatchSchema = z.object(RuleFields).partial().strict();

const EmailSearchSchema = z
  .object({
    accountId: z.string().trim().min(1).max(120).optional(),
    query: z.string().trim().min(1).max(500),
    readState: z.enum(["all", "read", "unread"]).optional(),
    limit: z.number().int().min(1).max(200).optional(),
  })
  .strict();
const EmailReadSchema = z.object({ accountId: z.string().trim().min(1).max(120), messageId: z.string().trim().min(1).max(400) }).strict();
const EmailThreadsSchema = z
  .object({
    accountId: z.string().trim().min(1).max(120).optional(),
    query: z.string().trim().min(1).max(500),
    readState: z.enum(["all", "read", "unread"]).optional(),
    limit: z.number().int().min(1).max(200).optional(),
  })
  .strict();
const EmailDraftSchema = z
  .object({
    accountId: z.string().trim().min(1).max(120),
    to: z.array(z.string().trim().email()).min(1).max(20),
    cc: z.array(z.string().trim().email()).max(20).optional(),
    bcc: z.array(z.string().trim().email()).max(20).optional(),
    subject: z.string().trim().min(1).max(300),
    body: z.string().min(1).max(20_000),
    inReplyTo: z.string().trim().max(400).optional(),
    threadId: z.string().trim().max(400).optional(),
  })
  .strict();

const VoiceTranscribeSchema = z.object({ audioBase64: z.string().min(1).max(18_000_000), mimeType: z.string().min(1).max(120), language: z.string().min(2).max(20).optional() }).strict();
const VoiceUtteranceSchema = z
  .object({
    audioBase64: z.string().min(1).max(18_000_000),
    mimeType: z.string().min(1).max(120),
    durationMs: z.number().nonnegative().max(600_000).optional(),
    mode: z.enum(["auto", "wake", "command"]).optional(),
    clientNoise: z
      .object({ condition: z.string().max(40).optional(), rms: z.number().min(0).max(1).optional(), noiseFloor: z.number().min(0).max(1).optional() })
      .strict()
      .optional(),
  })
  .strict();
const VoiceSynthSchema = z
  .object({
    text: z.string().min(1).max(4000),
    provider: z.enum(TTS_PROVIDERS).optional(),
    voice: z.string().min(1).max(80).optional(),
    speed: z.number().min(0.5).max(2).optional(),
    pitch: z.number().min(-6).max(6).optional(),
  })
  .strict();
const VoiceProfileCreateSchema = z.object({ name: z.string().trim().min(1).max(80), sampleBase64: z.string().min(1).max(18_000_000), mimeType: z.string().min(1).max(120) }).strict();

function parseWith<T>(schema: z.ZodType<T>, data: unknown): T {
  const parsed = schema.safeParse(data);
  if (!parsed.success) {
    throw new AppError(
      "invalid_request",
      "The request body is invalid.",
      422,
      parsed.error.issues.map((issue) => ({ path: issue.path.join("."), message: issue.message })),
    );
  }
  return parsed.data;
}

function json(data: unknown, status = 200, extraHeaders: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...extraHeaders },
  });
}

function errorResponse(code: string, message: string, status: number, details?: unknown): Response {
  return json({ error: { code, message, ...(details === undefined ? {} : { details }) } }, status);
}

function withCors(response: Response, cors: Record<string, string>): Response {
  const headers = new Headers(response.headers);
  for (const [key, value] of Object.entries(cors)) headers.set(key, value);
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

async function readJson(req: Request, maxBytes = 1_000_000): Promise<unknown> {
  const length = Number(req.headers.get("content-length") ?? "0");
  if (Number.isFinite(length) && length > maxBytes) throw new AppError("payload_too_large", "Request body is too large.", 413);
  const text = await req.text();
  if (text.length > maxBytes) throw new AppError("payload_too_large", "Request body is too large.", 413);
  if (!text.trim()) return {};
  try {
    return JSON.parse(text);
  } catch {
    throw new AppError("invalid_json", "Request body must be valid JSON.", 400);
  }
}

function settingsEnvelope(deps: ApiContext) {
  return {
    settings: deps.settings.get(),
    meta: SETTINGS_META,
    version: SETTINGS_VERSION,
    updatedAt: deps.settings.getUpdatedAt(),
    warnings: deps.settings.getWarnings(),
  };
}

function publicModel(model: ProviderModel): ProviderModel {
  return {
    providerId: model.providerId,
    id: model.id,
    label: model.label,
    contextLength: model.contextLength,
    free: model.free,
    capabilities: model.capabilities,
    source: model.source,
  };
}

async function providerBundle(deps: ApiContext, force: boolean) {
  if (force) deps.providerRegistry.invalidate();
  const [providers, models] = await Promise.all([deps.providerRegistry.getHealth(force), deps.providerRegistry.getModels(force)]);
  return {
    providers,
    models: models.map(publicModel),
    secretsBackend: deps.secrets.describe(),
    audioGuard: deps.guard.status(),
  };
}

async function validateSecretValue(name: string, value: string): Promise<void> {
  const clean = value.trim();
  if (!clean) throw new AppError("invalid_secret_value", "Secret value cannot be empty.", 422);
  if (!/BaseUrl$|baseUrl$/.test(name)) return;
  let url: URL;
  try {
    url = new URL(clean);
  } catch {
    throw new AppError("invalid_secret_value", "Enter a valid base URL.", 422);
  }
  if (url.username || url.password) throw new AppError("invalid_secret_value", "Base URLs must not contain embedded credentials.", 422);
  if (name === "provider.omniroute.baseUrl") {
    if (url.protocol !== "http:" && url.protocol !== "https:") throw new AppError("invalid_secret_value", "OmniRoute URL must use http or https.", 422);
    if (url.protocol === "http:" && !["127.0.0.1", "localhost", "::1", "[::1]"].includes(url.hostname)) {
      throw new AppError("invalid_secret_value", "Remote OmniRoute gateways must use HTTPS. Plain HTTP is only allowed on loopback.", 422);
    }
    return;
  }
  if (url.protocol !== "https:") {
    throw new AppError("invalid_secret_value", "Cloud endpoints must use HTTPS. Local AI model endpoints are not allowed.", 422);
  }
  try {
    await assertSafePublicUrl(url.toString());
  } catch (error) {
    throw new AppError("invalid_secret_value", `Cloud endpoint URL was rejected: ${(error as Error).message}`, 422);
  }
}

function sseResponse(stream: ReadableStream<Uint8Array>): Response {
  return new Response(stream, {
    status: 200,
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    },
  });
}

function makeEventsStream(deps: ApiContext, req: Request, since: number): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  let cleanupRef: (() => void) | null = null;
  return new ReadableStream<Uint8Array>({
    start(controller) {
      let closed = false;
      let off: (() => void) | null = null;
      let interval: ReturnType<typeof setInterval> | null = null;
      const cleanup = () => {
        if (closed) return;
        closed = true;
        if (off) off();
        if (interval) clearInterval(interval);
        req.signal.removeEventListener("abort", cleanup);
        try {
          controller.close();
        } catch {
          // Stream already closed.
        }
      };
      cleanupRef = cleanup;
      const send = (chunk: string) => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(chunk));
        } catch {
          cleanup();
        }
      };
      send(": connected\n\n");
      for (const event of deps.events.recent(50)) {
        if (event.id > since) send(`data: ${JSON.stringify(event)}\n\n`);
      }
      off = deps.events.on("*", (event) => send(`data: ${JSON.stringify(event)}\n\n`));
      interval = setInterval(() => send(": ping\n\n"), 15_000);
      if (typeof interval === "object" && interval && "unref" in interval && typeof interval.unref === "function") interval.unref();
      req.signal.addEventListener("abort", cleanup, { once: true });
    },
    cancel() {
      cleanupRef?.();
    },
  });
}

async function handleConversationStream(deps: ApiContext, req: Request, rawBody: unknown): Promise<Response> {
  const body = parseWith(ChatBodySchema, rawBody);
  if (deps.conversation.isTurnActive()) {
    throw new AppError("turn_in_progress", "A request is already running. Wait for it to finish or cancel it first.", 409);
  }
  const encoder = new TextEncoder();
  let stopStream: ((cancelTurn: boolean) => void) | null = null;
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      let closed = false;
      let heartbeat: ReturnType<typeof setInterval> | null = null;
      const onAbort = () => stopStream?.(true);
      const cleanup = (cancelTurn: boolean) => {
        if (closed) return;
        closed = true;
        if (heartbeat) clearInterval(heartbeat);
        req.signal.removeEventListener("abort", onAbort);
        try {
          controller.close();
        } catch {
          // Already closed.
        }
        if (cancelTurn && deps.conversation.isTurnActive()) deps.conversation.cancelActive();
      };
      stopStream = cleanup;
      const emit = (event: string, data: Record<string, unknown>) => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(`data: ${JSON.stringify({ event, data })}\n\n`));
        } catch {
          closed = true;
        }
      };
      heartbeat = setInterval(() => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(": ping\n\n"));
        } catch {
          closed = true;
        }
      }, 10_000);
      if (typeof heartbeat === "object" && heartbeat && "unref" in heartbeat && typeof heartbeat.unref === "function") heartbeat.unref();
      req.signal.addEventListener("abort", onAbort, { once: true });
      try {
        await deps.conversation.handleText({ text: body.text, conversationId: body.conversationId, source: body.source ?? "text", emit });
      } catch (error) {
        emit("error", { code: errorCode(error, "turn_failed"), message: redactString(errorMessage(error)).slice(0, 500) });
      } finally {
        cleanup(false);
      }
    },
    cancel() {
      stopStream?.(true);
    },
  });
  return sseResponse(stream);
}

async function handleProviderTest(deps: ApiContext, body: unknown) {
  const parsed = z.object({ providerId: z.string().trim().min(1).max(80).optional(), model: z.string().trim().min(1).max(240).optional() }).strict().safeParse(body ?? {});
  if (!parsed.success) return { ok: false, verified: false, error: { code: "invalid_request", message: "Invalid provider test request." } };
  const result = await testProviderConnection({ registry: deps.providerRegistry, router: deps.router }, parsed.data);
  // A successful round trip may reveal newly reachable free models; refresh the catalog.
  if (result.ok) deps.providerRegistry.invalidate();
  return result;
}

export async function handleRequest(req: Request, deps: ApiContext): Promise<Response> {
  const cors = deps.auth.corsHeaders(req.headers.get("origin"));
  // DNS-rebinding protection: only loopback (or Tauri local) hostnames are accepted.
  const hostHeader = req.headers.get("host");
  if (hostHeader) {
    let hostname = "";
    try {
      hostname = new URL(`http://${hostHeader}`).hostname.toLowerCase();
    } catch {
      hostname = "";
    }
    if (!LOOPBACK_HOSTS.has(hostname)) {
      return withCors(errorResponse("invalid_host", "OpenEdith only accepts loopback hostnames.", 403), cors);
    }
  }

  const method = req.method.toUpperCase();
  const url = new URL(req.url);
  const pathname = url.pathname;

  if (method === "OPTIONS") {
    const origin = req.headers.get("origin");
    if (!origin || !deps.auth.isAllowedOrigin(origin)) {
      return errorResponse("forbidden_origin", "The request origin is not allowed.", 403);
    }
    return new Response(null, { status: 204, headers: deps.auth.corsHeaders(origin) });
  }

  try {
    if (pathname === "/api/health" && method === "GET") {
      return withCors(json({ status: "ok", app: APP_NAME, version: deps.config.version, time: new Date(deps.clock.now()).toISOString() }), cors);
    }

    if (pathname === "/api/session/pair" && method === "POST") {
      const origin = req.headers.get("origin");
      if (origin && !deps.auth.isAllowedOrigin(origin)) {
        return errorResponse("forbidden_origin", "The request origin is not allowed.", 403);
      }
      const body = parseWith(z.object({ code: z.string().trim().min(1).max(20) }).strict(), await readJson(req, 10_000));
      const paired = deps.auth.pair(body.code, deps.clock.now());
      return withCors(json({ ok: true, expiresAt: paired.expiresAt }, 200, { "Set-Cookie": paired.cookie }), cors);
    }

    if (pathname === "/api/oauth/callback" && method === "GET") {
      try {
        const result = await deps.oauth.handleCallback({
          code: url.searchParams.get("code"),
          state: url.searchParams.get("state"),
          error: url.searchParams.get("error"),
          errorDescription: url.searchParams.get("error_description"),
        });
        if (result.ok) deps.events.emit("email.accounts.changed", { provider: result.provider ?? "unknown" });
        return new Response(oauthResultPage(result.title, result.message, result.ok), {
          status: 200,
          headers: {
            "Content-Type": "text/html; charset=utf-8",
            "Cache-Control": "no-store",
            "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'",
            "X-Frame-Options": "DENY",
            "X-Content-Type-Options": "nosniff",
          },
        });
      } catch (error) {
        deps.logger?.warn("oauth callback failed", { code: errorCode(error, "oauth_callback_error") });
        return new Response(oauthResultPage("Connection failed", "OpenEdith could not complete the authorization. Return to the HUD and try again.", false), {
          status: 500,
          headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'", "X-Frame-Options": "DENY" },
        });
      }
    }

    const auth = deps.auth.authenticate(req.headers, deps.clock.now());
    if (!auth.ok) {
      return withCors(errorResponse("unauthorized", auth.reason ?? "Authentication required.", 401), cors);
    }
    if ((method === "POST" || method === "PUT" || method === "PATCH" || method === "DELETE") && !deps.auth.verifyRequestOrigin(req.headers, auth)) {
      return withCors(errorResponse("forbidden_origin", "The request origin or X-EDITH-Client header is not allowed.", 403), cors);
    }

    let segments: string[];
    try {
      segments = pathname.split("/").filter(Boolean).map((part) => decodeURIComponent(part));
    } catch {
      throw new AppError("invalid_path", "The request path is malformed.", 400);
    }
    if (segments[0] !== "api") throw new AppError("not_found", "Endpoint not found.", 404);
    const [, resource, id, extra] = segments;
    const notFound = () => errorResponse("not_found", "Endpoint not found.", 404);

    // ---------- Pairing code, status, diagnostics ----------
    if (resource === "pairing" && id === "code" && method === "GET" && !extra) {
      return withCors(json(deps.auth.getPairingCode()), cors);
    }
    if (resource === "status" && method === "GET" && !id) {
      const bundle = await computeStatus(deps.status);
      return withCors(json(bundle.snapshot), cors);
    }
    if (resource === "diagnostics" && method === "GET" && !id) {
      const bundle = await computeStatus(deps.status);
      return withCors(json(buildDiagnosticReport(deps.status, bundle)), cors);
    }
    if (resource === "capabilities" && method === "GET" && !id) {
      const report = await deps.capabilities.get(url.searchParams.has("refresh"));
      return withCors(json(report), cors);
    }

    // ---------- Settings ----------
    if (resource === "settings" && method === "GET" && !id) return withCors(json(settingsEnvelope(deps)), cors);
    if (resource === "settings" && method === "PATCH" && !id) {
      const body = await readJson(req);
      if (!body || typeof body !== "object" || Array.isArray(body)) throw new AppError("invalid_settings", "Send a JSON object of settings to update.", 422);
      deps.settings.update(body);
      return withCors(json(settingsEnvelope(deps)), cors);
    }
    if (resource === "settings" && method === "PUT" && !id) {
      const body = await readJson(req);
      if (!body || typeof body !== "object" || Array.isArray(body)) throw new AppError("invalid_settings", "Send a full settings object.", 422);
      const candidate = "settings" in (body as Record<string, unknown>) ? (body as Record<string, unknown>).settings : body;
      deps.settings.replace(candidate);
      return withCors(json(settingsEnvelope(deps)), cors);
    }
    if (resource === "settings" && id === "reset" && method === "POST" && !extra) {
      deps.settings.reset();
      return withCors(json(settingsEnvelope(deps)), cors);
    }
    if (resource === "settings" && id === "export" && method === "GET" && !extra) {
      return withCors(json(deps.settings.exportDocument()), cors);
    }

    // ---------- Events (SSE) ----------
    if (resource === "events" && method === "GET" && !id) {
      const since = Number.parseInt(url.searchParams.get("since") ?? "0", 10);
      const stream = makeEventsStream(deps, req, Number.isFinite(since) ? since : 0);
      return withCors(sseResponse(stream), cors);
    }

    // ---------- Audio guard ----------
    if (resource === "audio" && id === "guard" && extra === "check" && method === "POST") {
      parseWith(z.object({ target: z.literal("speaker") }).strict(), await readJson(req, 10_000));
      const status = deps.guard.status();
      return withCors(json({ allowed: deps.guard.canPlay(), devMode: status.devMode, reason: status.reason }), cors);
    }

    // ---------- Conversation ----------
    if (resource === "conversation" && !extra) {
      if (id === "stream" && method === "POST") {
        const body = await readJson(req);
        const streamResponse = await handleConversationStream(deps, req, body);
        return withCors(streamResponse, cors);
      }
      if (id === "message" && method === "POST") {
        const body = parseWith(ChatBodySchema, await readJson(req));
        const outcome = await deps.conversation.handleText({ text: body.text, conversationId: body.conversationId, source: body.source ?? "text" });
        const bundle = await computeStatus(deps.status);
        return withCors(json({ outcome, conversationId: deps.machine.id, status: bundle.snapshot }), cors);
      }
      if (id === "cancel" && method === "POST") {
        deps.conversation.cancelActive();
        const bundle = await computeStatus(deps.status);
        return withCors(json({ status: bundle.snapshot, conversation: bundle.snapshot.conversation }), cors);
      }
      if (id === "stop-listening" && method === "POST") {
        deps.conversation.stopListening();
        const bundle = await computeStatus(deps.status);
        return withCors(json({ status: bundle.snapshot, conversation: bundle.snapshot.conversation }), cors);
      }
      if (id === "new" && method === "POST") {
        const created = deps.conversation.newConversation();
        const bundle = await computeStatus(deps.status);
        return withCors(json({ conversationId: created.conversationId, status: bundle.snapshot }), cors);
      }
      if (id === "speech-start" && method === "POST") {
        const body = parseWith(z.object({ mode: z.enum(["wake", "command"]).optional() }).strict(), await readJson(req, 10_000));
        const snapshot = deps.conversation.speechStart(body.mode);
        return withCors(json(snapshot), cors);
      }
    }

    if (resource === "conversations") {
      if (!id && method === "GET") {
        const limit = Number.parseInt(url.searchParams.get("limit") ?? "50", 10);
        return withCors(json({ conversations: deps.db.listConversations(Number.isFinite(limit) ? limit : 50) }), cors);
      }
      if (id && !extra && method === "GET") {
        const conversation = deps.db.getConversation(id);
        if (!conversation) throw new AppError("conversation_not_found", "Conversation not found.", 404);
        return withCors(json({ conversation, messages: deps.db.getMessages(id, 200) }), cors);
      }
      if (id && !extra && method === "DELETE") {
        if (deps.machine.id === id && deps.conversation.isTurnActive()) deps.conversation.cancelActive();
        const deleted = deps.db.deleteConversation(id);
        if (deleted && deps.machine.id === id) {
          deps.machine.setConversationId(deps.db.listConversations(1)[0]?.id ?? null);
          if (deps.machine.state !== "disabled") deps.machine.stopListening("conversation_deleted");
        }
        return withCors(json({ deleted }), cors);
      }
    }

    // ---------- Voice ----------
    if (resource === "voice") {
      if (id === "utterance" && method === "POST") {
        const body = parseWith(VoiceUtteranceSchema, await readJson(req, 19_000_000));
        const result = await deps.conversation.handleVoiceUtterance(body);
        return withCors(json(result), cors);
      }
      if (id === "transcribe" && method === "POST") {
        const body = parseWith(VoiceTranscribeSchema, await readJson(req, 19_000_000));
        const result = await deps.stt.transcribe({ audioBase64: body.audioBase64, mimeType: body.mimeType, language: body.language });
        return withCors(json({ text: result.text, provider: result.provider, language: result.language }), cors);
      }
      if (id === "synthesize" && method === "POST") {
        const body = parseWith(VoiceSynthSchema, await readJson(req, 100_000));
        const result = await deps.tts.synthesize(body.text, { provider: body.provider, voice: body.voice, speed: body.speed, pitch: body.pitch });
        const submission = deps.speechOutput.submitSynthesized(result, body.text, {
          conversationId: deps.machine.snapshot().conversationId ?? undefined,
        });
        const playback = await submission.completion;
        return withCors(
          json({
            ...result,
            artifactId: submission.artifact.id,
            authorization: submission.authorization,
            playback,
          }),
          cors,
        );
      }
      if (id === "voices" && method === "GET" && !extra) {
        return withCors(json(await deps.tts.voices()), cors);
      }
      if (id === "playback" && extra === "cancel" && method === "POST") {
        const body = parseWith(z.object({ artifactId: z.string().trim().min(1).max(120).optional() }).strict(), await readJson(req, 10_000));
        const cancelled = deps.speechOutput.cancel(body.artifactId);
        return withCors(json({ cancelled }), cors);
      }
      if (id === "profiles" && !extra) {
        if (method === "GET") {
          return withCors(
            json({
              profiles: deps.db.listVoiceProfiles().map((profile) => ({ id: profile.id, name: profile.name, createdAt: profile.createdAt })),
              backend: "unconfigured — no cloud speaker-verification provider is configured; no local speaker AI model is used",
            }),
            cors,
          );
        }
        if (method === "POST") {
          parseWith(VoiceProfileCreateSchema, await readJson(req, 19_000_000));
          throw new AppError(
            "speaker_enrollment_unavailable",
            "Voice enrollment needs a cloud speaker-embedding provider, and none is configured. OpenEdith does not install or run local speaker-recognition AI models. Use “Anyone can activate” or enable Guest mode. Speaker recognition is a convenience feature, never authentication for sensitive actions.",
            501,
          );
        }
        if (method === "DELETE") {
          const deleted = deps.db.clearVoiceProfiles();
          return withCors(json({ deleted }), cors);
        }
      }
      if (id === "profiles" && extra && method === "DELETE") {
        const deleted = deps.db.deleteVoiceProfile(extra);
        return withCors(json({ deleted }), cors);
      }
    }

    // ---------- Approvals and tools ----------
    if (resource === "approvals") {
      if (!id && method === "GET") return withCors(json({ approvals: deps.approvals.pending() }), cors);
      if (id && extra === "decision" && method === "POST") {
        const body = parseWith(z.object({ approve: z.boolean() }).strict(), await readJson(req, 10_000));
        const approval = deps.approvals.decide(id, body.approve);
        return withCors(json({ approval }), cors);
      }
    }
    if (resource === "tools" && method === "GET" && !id) {
      return withCors(json({ tools: deps.registry.descriptors() }), cors);
    }

    // ---------- Providers ----------
    if (resource === "providers") {
      if (!id && method === "GET") return withCors(json(await providerBundle(deps, false)), cors);
      if (id === "refresh" && method === "POST") {
        const bundle = await providerBundle(deps, true);
        deps.events.emit("provider.status", { providers: bundle.providers.map((provider) => ({ id: provider.id, status: provider.status })) });
        return withCors(json(bundle), cors);
      }
      if (id === "keys" && !extra && method === "POST") {
        const body = parseWith(z.object({ name: z.string().min(1).max(120), value: z.string().min(1).max(4000) }).strict(), await readJson(req, 20_000));
        if (!isAllowedSecretName(body.name)) throw new AppError("invalid_secret_name", `Secret name is not allowed. Allowed names: ${ALLOWED_SECRET_NAMES.join(", ")}.`, 422);
        await validateSecretValue(body.name, body.value);
        try {
          await deps.secrets.set(body.name, body.value.trim());
        } catch (error) {
          deps.logger?.warn("secret write failed", { name: body.name });
          throw new AppError("secret_store_error", `Could not write the credential to secure storage: ${redactString(errorMessage(error)).slice(0, 160)}`, 500);
        }
        deps.providerRegistry.invalidate();
        deps.capabilities.invalidate();
        return withCors(json({ ok: true, name: body.name, configured: (await deps.secrets.get(body.name)) !== null }), cors);
      }
      if (id === "keys" && extra === "delete" && method === "POST") {
        const body = parseWith(z.object({ name: z.string().min(1).max(120) }).strict(), await readJson(req, 10_000));
        if (!isAllowedSecretName(body.name)) throw new AppError("invalid_secret_name", "Secret name is not allowed.", 422);
        await deps.secrets.delete(body.name);
        deps.providerRegistry.invalidate();
        deps.capabilities.invalidate();
        const configured = (await deps.secrets.get(body.name)) !== null;
        return withCors(json({ ok: true, configured }), cors);
      }
      if (id === "test" && method === "POST") {
        const body = await readJson(req, 20_000);
        const result = await handleProviderTest(deps, body);
        deps.capabilities.invalidate();
        return withCors(json(result), cors);
      }
    }

    // ---------- Memory ----------
    if (resource === "memory") {
      if (!id && method === "GET") {
        const kind = url.searchParams.get("kind") ?? undefined;
        if (kind && !["fact", "preference", "task_context", "summary"].includes(kind)) throw new AppError("invalid_kind", "Unknown memory kind.", 422);
        const q = url.searchParams.get("q") ?? undefined;
        const limitRaw = Number.parseInt(url.searchParams.get("limit") ?? "200", 10);
        const memories = deps.memory.list({ q, kind, limit: Number.isFinite(limitRaw) ? limitRaw : 200 });
        return withCors(json({ memories, enabled: deps.settings.get().memoryEnabled }), cors);
      }
      if (!id && method === "POST") {
        const body = parseWith(MemoryCreateSchema, await readJson(req));
        const memory = deps.memory.remember(body.content, body.kind ?? "fact");
        deps.events.emit("memory.changed", { action: "created", id: memory.id });
        return withCors(json({ memory }), cors);
      }
      if (!id && method === "DELETE") {
        const deleted = deps.memory.clear();
        deps.events.emit("memory.changed", { action: "cleared", count: deleted });
        return withCors(json({ deleted }), cors);
      }
      if (id === "export" && method === "GET" && !extra) return withCors(json(deps.memory.export()), cors);
      if (id && !extra && method === "DELETE") {
        const deleted = deps.memory.delete(id);
        if (deleted) deps.events.emit("memory.changed", { action: "deleted", id });
        return withCors(json({ deleted }), cors);
      }
    }

    // ---------- Tasks and notifications ----------
    if (resource === "tasks") {
      if (!id && method === "GET") return withCors(json({ tasks: deps.db.listTasks(200) }), cors);
      if (!id && method === "POST") {
        const body = parseWith(TaskCreateSchema, await readJson(req));
        const task = deps.db.createTask({ kind: body.kind ?? "reminder", title: body.title, dueAt: new Date(Date.parse(body.dueAt)).toISOString() });
        deps.events.emit("task.updated", { taskId: task.id, status: task.status });
        return withCors(json({ task }), cors);
      }
      if (id && extra === "cancel" && method === "POST") {
        const task = deps.db.getTask(id);
        if (!task) throw new AppError("task_not_found", "Task not found.", 404);
        if (task.status === "completed" || task.status === "failed" || task.status === "cancelled") {
          throw new AppError("task_not_cancellable", `Task is already ${task.status}.`, 409);
        }
        const updated = deps.db.updateTask(id, { status: "cancelled" });
        deps.events.emit("task.updated", { taskId: id, status: "cancelled" });
        return withCors(json({ task: updated }), cors);
      }
    }
    if (resource === "notifications") {
      if (!id && method === "GET") return withCors(json({ notifications: deps.db.listNotifications(100) }), cors);
      if (id && extra === "read" && method === "POST") {
        return withCors(json({ ok: deps.db.markNotificationRead(id) }), cors);
      }
    }

    // ---------- Monitoring rules ----------
    if (resource === "rules") {
      if (!id && method === "GET") return withCors(json({ rules: deps.db.listRules() }), cors);
      if (!id && method === "POST") {
        const body = parseWith(RuleCreateSchema, await readJson(req));
        const keywords = body.keywords ?? [];
        const senders = body.senders ?? [];
        if (keywords.length === 0 && senders.length === 0) throw new AppError("invalid_rule", "Add at least one keyword or sender.", 422);
        if (!deps.db.getEmailAccount(body.accountId)) throw new AppError("email_account_not_found", "Select a connected email account for this rule.", 422);
        const rule = deps.db.createRule({
          name: body.name,
          enabled: body.enabled ?? true,
          accountId: body.accountId,
          keywords,
          senders,
          includeReplies: body.includeReplies ?? false,
          excludeTerms: body.excludeTerms ?? [],
          intervalMinutes: body.intervalMinutes ?? 15,
          quietHoursRespect: body.quietHoursRespect ?? true,
        });
        deps.events.emit("rule.updated", { ruleId: rule.id, status: "created" });
        return withCors(json({ rule }), cors);
      }
      if (id && method === "PATCH" && !extra) {
        const existing = deps.db.getRule(id);
        if (!existing) throw new AppError("rule_not_found", "Monitoring rule not found.", 404);
        const body = parseWith(RulePatchSchema, await readJson(req));
        if (body.accountId && !deps.db.getEmailAccount(body.accountId)) throw new AppError("email_account_not_found", "Select a connected email account for this rule.", 422);
        const merged = { ...existing, ...body };
        if (merged.keywords.length === 0 && merged.senders.length === 0) throw new AppError("invalid_rule", "Add at least one keyword or sender.", 422);
        const rule = deps.db.updateRule(id, body);
        deps.events.emit("rule.updated", { ruleId: id, status: "updated" });
        return withCors(json({ rule }), cors);
      }
      if (id && method === "DELETE" && !extra) {
        const deleted = deps.db.deleteRule(id);
        if (deleted) deps.events.emit("rule.updated", { ruleId: id, status: "deleted" });
        return withCors(json({ deleted }), cors);
      }
      if (id && extra === "run" && method === "POST") {
        const rule = deps.db.getRule(id);
        if (!rule) throw new AppError("rule_not_found", "Monitoring rule not found.", 404);
        const run = await deps.scheduler.runRule(rule, { manual: true });
        return withCors(json({ rule: run.rule, result: run.result }), cors);
      }
    }

    // ---------- Email ----------
    if (resource === "email") {
      if (id === "accounts" && method === "GET" && !extra) return withCors(json({ accounts: deps.email.listAccounts() }), cors);
      if (id === "accounts" && extra && method === "DELETE") {
        const deleted = await deps.email.disconnect(extra);
        if (deleted) deps.events.emit("email.accounts.changed", { action: "disconnected" });
        return withCors(json({ deleted }), cors);
      }
      if (id === "oauth" && segments[3] && segments[4] === "start" && method === "GET") {
        const provider = segments[3];
        if (provider !== "gmail" && provider !== "outlook") throw new AppError("invalid_provider", "OAuth provider must be gmail or outlook.", 422);
        try {
          const started = await deps.oauth.start(provider);
          return withCors(json({ authUrl: started.authUrl }), cors);
        } catch (error) {
          if (error instanceof OAuthError) throw new AppError(error.code, error.message, error.code === "oauth_not_configured" ? 503 : 502);
          throw error;
        }
      }
      if (id === "search" && method === "POST") {
        const body = parseWith(EmailSearchSchema, await readJson(req));
        const result = await deps.email.search({ accountId: body.accountId, query: body.query, readState: body.readState ?? "all", limit: body.limit ?? 25 });
        return withCors(json(result), cors);
      }
      if (id === "read" && method === "POST") {
        const body = parseWith(EmailReadSchema, await readJson(req));
        const message = await deps.email.read(body.accountId, body.messageId);
        return withCors(json({ message }), cors);
      }
      if (id === "diagnostics" && method === "GET" && !extra) {
        return withCors(json(await deps.email.diagnostics()), cors);
      }
      if (id === "attachments" && method === "POST" && !extra) {
        const body = parseWith(EmailReadSchema, await readJson(req));
        return withCors(json(await deps.email.attachments(body.accountId, body.messageId)), cors);
      }
      if (id === "threads" && method === "POST" && !extra) {
        const body = parseWith(EmailThreadsSchema, await readJson(req));
        return withCors(json(await deps.email.threads({ accountId: body.accountId, query: body.query, readState: body.readState ?? "all", limit: body.limit ?? 100 })), cors);
      }
      if (id === "drafts" && method === "POST" && !extra) {
        const body = parseWith(EmailDraftSchema, await readJson(req));
        const draft = await deps.email.createDraft(body);
        return withCors(json(draft), cors);
      }
    }

    // ---------- Calendar ----------
    if (resource === "calendar" && id === "upcoming" && method === "GET" && !extra) {
      const daysRaw = Number.parseInt(url.searchParams.get("days") ?? "7", 10);
      const accountId = url.searchParams.get("accountId") ?? undefined;
      // Local macOS Calendar is only read when explicitly requested (source=local); it may prompt for Automation.
      const local = url.searchParams.get("source") === "local";
      const result = await deps.calendar.upcoming({ accountId, days: Number.isFinite(daysRaw) ? daysRaw : 7, local });
      return withCors(json(result), cors);
    }

    const missing = notFound();
    return withCors(missing, cors);
  } catch (error) {
    if (error instanceof AppError) {
      return withCors(errorResponse(error.code, error.message, error.status, error.details), cors);
    }
    const code = errorCode(error, "internal_error");
    deps.logger?.error("api request failed", { method, path: pathname, code });
    return withCors(errorResponse("internal_error", "Internal server error.", 500), cors);
  }
}

