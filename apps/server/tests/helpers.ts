import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp, type AppInstance } from "../src/app";
import { FakeClock } from "../src/core/clock";
import { MemoryLogger } from "../src/core/logger";
import { MemorySecretStore } from "../src/security/secrets";

export interface TestApp {
  app: AppInstance;
  home: string;
  dataDir: string;
  token: string;
  clock: FakeClock;
  secrets: MemorySecretStore;
  logger: MemoryLogger;
  cleanup(): Promise<void>;
}

export interface MakeTestAppOptions {
  fetchImpl?: typeof fetch;
  fixtures?: boolean;
  secrets?: Record<string, string>;
  env?: Record<string, string>;
}

export async function makeTestApp(options: MakeTestAppOptions = {}): Promise<TestApp> {
  // realpathSync avoids macOS /var -> /private/var symlink mismatches in PathGuard.
  const home = realpathSync(mkdtempSync(join(tmpdir(), "openedith-test-")));
  const dataDir = join(home, "Library", "Application Support", "OpenEdith");
  const clock = new FakeClock();
  const secrets = new MemorySecretStore(options.secrets ?? {});
  const logger = new MemoryLogger();
  const env: NodeJS.ProcessEnv = {
    EDITH_ENV: "test",
    EDITH_DEV_MODE: "1",
    EDITH_DATA_DIR: dataDir,
    ...(options.fixtures ? { EDITH_FIXTURES: "1" } : {}),
    ...(options.env ?? {}),
  };
  const app = await createApp({
    env,
    dataDir,
    homeDir: home,
    dbPath: ":memory:",
    port: 0,
    fetchImpl: options.fetchImpl,
    clock,
    logger,
    secrets,
    startScheduler: false,
  });
  const token = app.services.auth.getBearerToken();
  return {
    app,
    home,
    dataDir,
    token,
    clock,
    secrets,
    logger,
    async cleanup() {
      await app.close();
      rmSync(home, { recursive: true, force: true });
    },
  };
}

export interface ApiRequestOptions {
  method?: string;
  body?: unknown;
  rawBody?: string;
  headers?: Record<string, string>;
  token?: string | null;
}

export async function apiRequest(app: AppInstance, token: string | null, path: string, options: ApiRequestOptions = {}): Promise<Response> {
  const headers: Record<string, string> = { Host: "127.0.0.1:21420", ...(options.headers ?? {}) };
  const effectiveToken = options.token === undefined ? token : options.token;
  if (effectiveToken) headers.Authorization = `Bearer ${effectiveToken}`;
  let body: string | undefined;
  if (options.rawBody !== undefined) {
    body = options.rawBody;
    if (!headers["Content-Type"]) headers["Content-Type"] = "application/json";
  } else if (options.body !== undefined) {
    body = JSON.stringify(options.body);
    headers["Content-Type"] = "application/json";
  }
  const request = new Request(`http://127.0.0.1:21420${path}`, {
    method: options.method ?? "GET",
    headers,
    body,
  });
  return app.fetch(request);
}

export async function jsonOf<T = any>(response: Response): Promise<T> {
  return (await response.json()) as T;
}

export interface StreamFrame {
  event: string;
  data: Record<string, any>;
}

export function parseSseFrames(text: string): StreamFrame[] {
  return text
    .split(/\n\n+/)
    .map((block) =>
      block
        .split(/\n/)
        .filter((line) => line.startsWith("data:"))
        .map((line) => line.slice(5).trim())
        .join("\n"),
    )
    .filter(Boolean)
    .map((raw) => JSON.parse(raw) as StreamFrame);
}

export function parseRawSse(text: string): Array<Record<string, any>> {
  return text
    .split(/\n\n+/)
    .map((block) =>
      block
        .split(/\n/)
        .filter((line) => line.startsWith("data:"))
        .map((line) => line.slice(5).trim())
        .join("\n"),
    )
    .filter(Boolean)
    .map((raw) => JSON.parse(raw) as Record<string, any>);
}

export function jsonResponse(data: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json", ...headers },
  });
}

export function sseFromEvents(events: unknown[]): Response {
  const body = `${events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join("")}data: [DONE]\n\n`;
  return new Response(body, {
    status: 200,
    headers: { "Content-Type": "text/event-stream; charset=utf-8" },
  });
}

export function chatTextResponse(chunks: string[]): Response {
  return sseFromEvents([
    ...chunks.map((chunk) => ({ choices: [{ delta: { content: chunk }, finish_reason: null }] })),
    { choices: [{ delta: {}, finish_reason: "stop" }] },
  ]);
}

export function chatToolCallResponse(calls: Array<{ id?: string; name: string; arguments: Record<string, unknown> }>, text = ""): Response {
  const events: unknown[] = [];
  if (text) events.push({ choices: [{ delta: { content: text }, finish_reason: null }] });
  events.push({
    choices: [
      {
        delta: {
          tool_calls: calls.map((call, index) => ({
            index,
            id: call.id ?? `call_${index}`,
            type: "function",
            function: { name: call.name, arguments: JSON.stringify(call.arguments) },
          })),
        },
        finish_reason: "tool_calls",
      },
    ],
  });
  return sseFromEvents(events);
}

export interface FetchCall {
  url: string;
  init?: RequestInit;
  body: any;
  headers: Record<string, string>;
}

export interface MockFetch {
  fetchImpl: typeof fetch;
  calls: FetchCall[];
}

export function mockFetch(handler: (call: FetchCall) => Response | Promise<Response>): MockFetch {
  const calls: FetchCall[] = [];
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    let body: any = init?.body;
    if (typeof body === "string") {
      try {
        body = JSON.parse(body);
      } catch {
        // Keep the raw string body.
      }
    }
    const headers: Record<string, string> = {};
    if (init?.headers) {
      const raw = init.headers as Record<string, string>;
      for (const [key, value] of Object.entries(raw)) headers[key.toLowerCase()] = String(value);
    }
    const call: FetchCall = { url, init, body, headers };
    calls.push(call);
    return handler(call);
  }) as unknown as typeof fetch;
  return { fetchImpl, calls };
}

export interface ChatMockOptions {
  models?: unknown[];
  onChat?: (body: any, call: FetchCall, index: number) => Response | Promise<Response> | undefined;
}

/**
 * A deterministic fake network: OmniRoute health, a model catalog that contains
 * free combos plus a paid model, and a streaming chat endpoint.
 */
export function chatFetch(options: ChatMockOptions = {}): MockFetch {
  let chatIndex = 0;
  return mockFetch(async (call) => {
    if (call.url.endsWith("/api/health")) return jsonResponse({ status: "ok" });
    if (call.url.endsWith("/models")) {
      return jsonResponse({
        data: options.models ?? [{ id: "edith-free" }, { id: "ultron-free" }, { id: "gpt-4o" }],
      });
    }
    if (call.url.endsWith("/chat/completions")) {
      const custom = options.onChat?.(call.body, call, chatIndex);
      chatIndex++;
      if (custom) return await custom;
      return chatTextResponse(["Hello", " from EDITH."]);
    }
    return jsonResponse({ error: { message: `Unexpected URL ${call.url}` } }, 404);
  });
}

export function errorCodeOf(body: any): string | undefined {
  return body?.error?.code;
}
