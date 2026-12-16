export type AppMode = "browser" | "tauri";

export interface ConnectionInfo {
  mode: AppMode;
  baseUrl: string;
  token?: string;
}

export class ApiError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly status = 0,
    public readonly details?: unknown,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

let connection: ConnectionInfo = { mode: "browser", baseUrl: "" };

export function detectTauri(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

export async function initConnection(): Promise<ConnectionInfo> {
  if (detectTauri()) {
    try {
      const { invoke } = await import("@tauri-apps/api/core");
      const info = await invoke<{ baseUrl: string; token: string }>("get_api_connection");
      if (!info?.baseUrl || !info?.token) throw new Error("The desktop shell did not return API connection details.");
      connection = { mode: "tauri", baseUrl: info.baseUrl.replace(/\/+$/, ""), token: info.token };
      return connection;
    } catch (error) {
      throw new ApiError(
        "desktop_connection_failed",
        `Could not connect to the OpenEdith backend through the desktop shell: ${(error as Error).message || "unknown error"}`,
      );
    }
  }
  connection = { mode: "browser", baseUrl: "" };
  return connection;
}

export function getConnection(): ConnectionInfo {
  return connection;
}

export async function tauriInvoke<T>(command: string, args?: Record<string, unknown>): Promise<T | null> {
  if (!detectTauri()) return null;
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke<T>(command, args);
}

const EXTERNAL_URL_PATTERN = /^(?:https:\/\/|x-apple\.systempreferences:|ms-settings:)/i;

/** Open an allowlisted external link or OS settings page. Uses the native opener inside Tauri. */
export async function openExternalUrl(url: string): Promise<boolean> {
  const target = url.trim();
  if (!EXTERNAL_URL_PATTERN.test(target)) return false;
  if (detectTauri()) {
    try {
      await tauriInvoke<null>("open_external_url", { url: target });
      return true;
    } catch {
      // Fall through to a regular webview window if the native opener is unavailable.
    }
  }
  // window.open with noopener returns null even on success, so open first and remove the opener explicitly.
  try {
    const opened = window.open(target, "_blank");
    if (!opened) return false;
    try {
      opened.opener = null;
    } catch {
      // Cross-origin or hardened window; it is already isolated.
    }
    return true;
  } catch {
    return false;
  }
}

export function buildUrl(path: string): string {
  if (/^https?:\/\//i.test(path)) return path;
  return `${connection.baseUrl}${path.startsWith("/") ? path : `/${path}`}`;
}

function headersFor(extra?: HeadersInit): Record<string, string> {
  const headers: Record<string, string> = { "X-EDITH-Client": "hud" };
  if (connection.token) headers.Authorization = `Bearer ${connection.token}`;
  if (extra) {
    if (extra instanceof Headers) {
      extra.forEach((value, key) => {
        headers[key] = value;
      });
    } else if (Array.isArray(extra)) {
      for (const [key, value] of extra) headers[key] = value;
    } else {
      Object.assign(headers, extra);
    }
  }
  return headers;
}

async function parseError(response: Response): Promise<ApiError> {
  let code = `http_${response.status}`;
  let message = `Request failed with HTTP ${response.status}.`;
  let details: unknown;
  try {
    const body = (await response.json()) as { error?: { code?: string; message?: string; details?: unknown } };
    if (body?.error) {
      code = body.error.code ?? code;
      message = body.error.message ?? message;
      details = body.error.details;
    }
  } catch {
    try {
      const text = await response.text();
      if (text.trim()) message = text.trim().slice(0, 500);
    } catch {
      // Keep the fallback message.
    }
  }
  return new ApiError(code, message, response.status, details);
}

export interface RequestOptions {
  method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  body?: unknown;
  signal?: AbortSignal;
  headers?: HeadersInit;
}

export async function apiRequest<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const headers = headersFor(options.headers);
  const init: RequestInit = {
    method: options.method ?? "GET",
    headers,
    signal: options.signal,
    credentials: connection.mode === "browser" ? "include" : "omit",
  };
  if (options.body !== undefined) {
    headers["Content-Type"] = "application/json";
    init.body = JSON.stringify(options.body);
  }
  let response: Response;
  try {
    response = await fetch(buildUrl(path), init);
  } catch (error) {
    if ((error as Error).name === "AbortError") throw error;
    throw new ApiError("network_error", `Could not reach the OpenEdith backend at ${connection.baseUrl || "this origin"}. Is the server running?`);
  }
  if (!response.ok) throw await parseError(response);
  if (response.status === 204) return undefined as T;
  const contentType = response.headers.get("content-type") ?? "";
  if (!contentType.includes("application/json")) {
    const text = await response.text();
    if (!text) return undefined as T;
    throw new ApiError("unexpected_response", `Unexpected non-JSON response from ${path}.`, response.status);
  }
  return (await response.json()) as T;
}

export async function apiStream(path: string, options: RequestOptions = {}): Promise<Response> {
  const headers = headersFor({ Accept: "text/event-stream", ...(options.headers ?? {}) });
  if (options.body !== undefined) headers["Content-Type"] = "application/json";
  let response: Response;
  try {
    response = await fetch(buildUrl(path), {
      method: options.method ?? "GET",
      headers,
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
      signal: options.signal,
      credentials: connection.mode === "browser" ? "include" : "omit",
    });
  } catch (error) {
    if ((error as Error).name === "AbortError") throw error;
    throw new ApiError("network_error", `Could not reach the OpenEdith backend at ${connection.baseUrl || "this origin"}. Is the server running?`);
  }
  if (!response.ok) throw await parseError(response);
  if (!response.headers.get("content-type")?.includes("text/event-stream")) {
    throw new ApiError("invalid_stream", `The server did not return an event stream for ${path}.`, response.status);
  }
  return response;
}

export async function pairBrowserSession(code: string): Promise<{ ok: true; expiresAt: string }> {
  if (connection.mode !== "browser") throw new ApiError("not_browser", "Pairing is only for the browser HUD.");
  let response: Response;
  try {
    response = await fetch(buildUrl("/api/session/pair"), {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-EDITH-Client": "hud" },
      body: JSON.stringify({ code: code.trim() }),
      credentials: "include",
    });
  } catch {
    throw new ApiError("network_error", "Could not reach the OpenEdith backend. Make sure it is running on 127.0.0.1:21420.");
  }
  if (!response.ok) throw await parseError(response);
  return (await response.json()) as { ok: true; expiresAt: string };
}

export function saveBlob(filename: string, data: unknown): void {
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export async function downloadApiJson(path: string, filename: string): Promise<void> {
  const data = await apiRequest<unknown>(path);
  saveBlob(filename, data);
}

export function describeError(error: unknown): string {
  if (error instanceof ApiError) return error.message;
  if (error instanceof Error) return error.message;
  return String(error);
}

export function errorCode(error: unknown): string {
  if (error instanceof ApiError) return error.code;
  return "unknown_error";
}
