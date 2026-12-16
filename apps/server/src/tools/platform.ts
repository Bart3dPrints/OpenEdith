import { platform } from "node:os";

export interface CommandResult {
  code: number;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  spawnError?: string;
}

const MAX_CAPTURE_BYTES = 1024 * 1024;

/** Environment for child processes: never pass EDITH tokens or API keys through. */
export function sanitizedEnv(extra: Record<string, string> = {}): Record<string, string> {
  const keys = ["PATH", "HOME", "USER", "LOGNAME", "LANG", "LC_ALL", "TMPDIR", "TEMP", "TMP", "SystemRoot", "WINDIR", "APPDATA", "LOCALAPPDATA", "COMSPEC", "PATHEXT", "USERPROFILE", "HOMEDRIVE", "HOMEPATH", "SHELL"];
  const env: Record<string, string> = {};
  for (const key of keys) {
    const value = process.env[key];
    if (value !== undefined) env[key] = value;
  }
  return { ...env, ...extra };
}

async function readLimited(stream: ReadableStream<Uint8Array> | null | undefined, maxBytes: number): Promise<string> {
  if (!stream) return "";
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      if (total + value.byteLength > maxBytes) {
        const remaining = Math.max(0, maxBytes - total);
        if (remaining > 0) chunks.push(value.subarray(0, remaining));
        total += remaining;
        await reader.cancel().catch(() => undefined);
        break;
      }
      chunks.push(value);
      total += value.byteLength;
    }
  } finally {
    reader.releaseLock();
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(merged);
}

export async function runCommand(
  command: string,
  args: string[],
  options: { cwd?: string; timeoutMs?: number; env?: Record<string, string>; maxBytes?: number; stdin?: string } = {},
): Promise<CommandResult> {
  const timeoutMs = Math.max(100, options.timeoutMs ?? 15_000);
  const maxBytes = options.maxBytes ?? MAX_CAPTURE_BYTES;
  let proc: ReturnType<typeof Bun.spawn>;
  try {
    proc = Bun.spawn([command, ...args], {
      cwd: options.cwd,
      env: sanitizedEnv(options.env),
      stdin: options.stdin !== undefined ? new Blob([options.stdin]) : "ignore",
      stdout: "pipe",
      stderr: "pipe",
    });
  } catch (error) {
    return { code: 127, stdout: "", stderr: "", timedOut: false, spawnError: (error as Error).message };
  }
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    try {
      proc.kill();
    } catch {
      // Process already exited.
    }
  }, timeoutMs);
  try {
    const [stdout, stderr, code] = await Promise.all([
      readLimited(proc.stdout as ReadableStream<Uint8Array>, maxBytes),
      readLimited(proc.stderr as ReadableStream<Uint8Array>, Math.min(maxBytes, 256 * 1024)),
      proc.exited,
    ]);
    return { code: timedOut ? 124 : code, stdout, stderr, timedOut };
  } finally {
    clearTimeout(timer);
  }
}

export function currentPlatform(): "darwin" | "win32" | "linux" | "other" {
  const value = platform();
  if (value === "darwin" || value === "win32" || value === "linux") return value;
  return "other";
}

export function isMac(): boolean {
  return currentPlatform() === "darwin";
}

export function isWindows(): boolean {
  return currentPlatform() === "win32";
}
