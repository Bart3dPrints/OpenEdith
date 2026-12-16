import { existsSync, mkdirSync, readFileSync, writeFileSync, chmodSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import type { Logger } from "../core/logger";

export interface SecretStore {
  get(name: string): Promise<string | null>;
  set(name: string, value: string): Promise<void>;
  delete(name: string): Promise<boolean>;
  describe(): string;
}

export const ALLOWED_SECRET_NAMES = [
  "provider.omniroute.apiKey",
  "provider.omniroute.baseUrl",
  "provider.nvidia.apiKey",
  "provider.nvidia.sttBaseUrl",
  "provider.nvidia.ttsBaseUrl",
  "provider.openrouter.apiKey",
  "provider.groq.apiKey",
  "provider.deepgram.apiKey",
  "provider.openai-compatible.apiKey",
  "provider.openai-compatible.baseUrl",
  "provider.openai-compatible.sttBaseUrl",
  "provider.openai-compatible.ttsBaseUrl",
  "oauth.google.clientId",
  "oauth.google.clientSecret",
  "oauth.microsoft.clientId",
  "oauth.microsoft.clientSecret",
  "search.brave.apiKey",
  "search.tavily.apiKey",
] as const;

export function isAllowedSecretName(name: string): boolean {
  return (ALLOWED_SECRET_NAMES as readonly string[]).includes(name);
}

const ENV_MAP: Record<string, string> = {
  "search.brave.apiKey": "BRAVE_SEARCH_API_KEY",
  "search.tavily.apiKey": "TAVILY_API_KEY",
  "provider.nvidia.apiKey": "NVIDIA_API_KEY",
  "provider.openrouter.apiKey": "OPENROUTER_API_KEY",
  "provider.omniroute.apiKey": "OMNIROUTE_API_KEY",
  "provider.groq.apiKey": "GROQ_API_KEY",
  "provider.deepgram.apiKey": "DEEPGRAM_API_KEY",
  "provider.openai-compatible.apiKey": "OPENAI_COMPATIBLE_API_KEY",
  "provider.openai-compatible.baseUrl": "OPENAI_COMPATIBLE_BASE_URL",
  "provider.openai-compatible.sttBaseUrl": "OPENAI_COMPATIBLE_STT_BASE_URL",
  "provider.openai-compatible.ttsBaseUrl": "OPENAI_COMPATIBLE_TTS_BASE_URL",
  "provider.nvidia.sttBaseUrl": "NVIDIA_STT_BASE_URL",
  "provider.nvidia.ttsBaseUrl": "NVIDIA_TTS_BASE_URL",
  "oauth.google.clientId": "GOOGLE_OAUTH_CLIENT_ID",
  "oauth.google.clientSecret": "GOOGLE_OAUTH_CLIENT_SECRET",
  "oauth.microsoft.clientId": "MICROSOFT_OAUTH_CLIENT_ID",
  "oauth.microsoft.clientSecret": "MICROSOFT_OAUTH_CLIENT_SECRET",
};

export function envNameForSecret(name: string): string | undefined {
  return ENV_MAP[name];
}

export class MemorySecretStore implements SecretStore {
  private readonly values = new Map<string, string>();
  constructor(initial: Record<string, string> = {}) {
    for (const [key, value] of Object.entries(initial)) this.values.set(key, value);
  }
  async get(name: string): Promise<string | null> {
    return this.values.get(name) ?? null;
  }
  async set(name: string, value: string): Promise<void> {
    this.values.set(name, value);
  }
  async delete(name: string): Promise<boolean> {
    return this.values.delete(name);
  }
  describe(): string {
    return "in-memory test store";
  }
}

abstract class CliSecretStore implements SecretStore {
  constructor(protected readonly env: NodeJS.ProcessEnv = process.env) {}
  abstract describe(): string;
  protected abstract readPersistent(name: string): Promise<string | null>;
  protected abstract writePersistent(name: string, value: string): Promise<void>;
  protected abstract deletePersistent(name: string): Promise<boolean>;

  async get(name: string): Promise<string | null> {
    const envKey = envNameForSecret(name);
    if (envKey && this.env[envKey]) return this.env[envKey]!;
    try {
      return await this.readPersistent(name);
    } catch {
      return null;
    }
  }

  async set(name: string, value: string): Promise<void> {
    const clean = value.trim();
    if (!clean) throw new Error("Secret value cannot be empty");
    await this.writePersistent(name, clean);
  }

  async delete(name: string): Promise<boolean> {
    try {
      return await this.deletePersistent(name);
    } catch {
      return false;
    }
  }
}

class MacKeychainSecretStore extends CliSecretStore {
  private readonly service = "com.openedith.credentials";
  constructor(private readonly account: string, env: NodeJS.ProcessEnv = process.env) {
    super(env);
  }
  describe(): string {
    return `macOS Keychain (${this.service})`;
  }
  private async run(args: string[]): Promise<{ code: number; stdout: string; stderr: string }> {
    const proc = Bun.spawn(["/usr/bin/security", ...args], { stdout: "pipe", stderr: "pipe", stdin: "ignore" });
    const [stdout, stderr, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
    return { code, stdout, stderr };
  }
  protected async readPersistent(name: string): Promise<string | null> {
    const result = await this.run(["find-generic-password", "-a", `${this.account}:${name}`, "-s", this.service, "-w"]);
    if (result.code !== 0) return null;
    return result.stdout.replace(/\n$/, "");
  }
  protected async writePersistent(name: string, value: string): Promise<void> {
    // macOS `security` has no stdin/argument-file mode for -w. The value is never logged.
    const result = await this.run(["add-generic-password", "-U", "-a", `${this.account}:${name}`, "-s", this.service, "-w", value]);
    if (result.code !== 0) throw new Error(`Keychain write failed (exit ${result.code})`);
  }
  protected async deletePersistent(name: string): Promise<boolean> {
    const result = await this.run(["delete-generic-password", "-a", `${this.account}:${name}`, "-s", this.service]);
    return result.code === 0;
  }
}

class WindowsDpapiSecretStore extends CliSecretStore {
  constructor(private readonly dir: string, env: NodeJS.ProcessEnv = process.env) {
    super(env);
  }
  describe(): string {
    return "Windows DPAPI (current user)";
  }
  private fileFor(name: string): string {
    const safe = name.replace(/[^a-zA-Z0-9._-]/g, "_");
    return join(this.dir, `${safe}.dpapi`);
  }
  private async powershell(script: string, stdin?: string): Promise<{ code: number; stdout: string }> {
    const proc = Bun.spawn(["powershell.exe", "-NoLogo", "-NoProfile", "-NonInteractive", "-Command", script], {
      stdout: "pipe",
      stderr: "pipe",
      stdin: stdin === undefined ? "ignore" : new Blob([stdin]),
    });
    const [stdout, code] = await Promise.all([new Response(proc.stdout).text(), proc.exited]);
    return { code, stdout: stdout.trim() };
  }
  protected async readPersistent(name: string): Promise<string | null> {
    const file = this.fileFor(name);
    if (!existsSync(file)) return null;
    const cipher = readFileSync(file, "utf8").trim();
    const script = `$s = ConvertTo-SecureString $env:EDITH_CIPHER; $b = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($s); try { [Runtime.InteropServices.Marshal]::PtrToStringAuto($b) } finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($b) }`;
    process.env.EDITH_CIPHER = cipher;
    try {
      const result = await this.powershell(script);
      return result.code === 0 && result.stdout ? result.stdout : null;
    } finally {
      delete process.env.EDITH_CIPHER;
    }
  }
  protected async writePersistent(name: string, value: string): Promise<void> {
    if (!existsSync(this.dir)) mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    const script = `$s = ConvertTo-SecureString $env:EDITH_SECRET -AsPlainText -Force; ConvertFrom-SecureString $s`;
    process.env.EDITH_SECRET = value;
    try {
      const result = await this.powershell(script);
      if (result.code !== 0 || !result.stdout) throw new Error("DPAPI write failed");
      const file = this.fileFor(name);
      writeFileSync(file, result.stdout, { encoding: "utf8", mode: 0o600 });
    } finally {
      delete process.env.EDITH_SECRET;
    }
  }
  protected async deletePersistent(name: string): Promise<boolean> {
    const file = this.fileFor(name);
    if (!existsSync(file)) return false;
    unlinkSync(file);
    return true;
  }
}

class FileFallbackSecretStore extends CliSecretStore {
  constructor(private readonly dir: string, env: NodeJS.ProcessEnv = process.env) {
    super(env);
  }
  describe(): string {
    return "file fallback (mode 0600; only for non-Keychain environments)";
  }
  private fileFor(name: string): string {
    return join(this.dir, `${name.replace(/[^a-zA-Z0-9._-]/g, "_")}.secret`);
  }
  protected async readPersistent(name: string): Promise<string | null> {
    const file = this.fileFor(name);
    if (!existsSync(file)) return null;
    return readFileSync(file, "utf8").trim() || null;
  }
  protected async writePersistent(name: string, value: string): Promise<void> {
    if (!existsSync(this.dir)) mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    const file = this.fileFor(name);
    writeFileSync(file, value, { encoding: "utf8", mode: 0o600 });
    try {
      chmodSync(file, 0o600);
    } catch {
      // Best effort.
    }
  }
  protected async deletePersistent(name: string): Promise<boolean> {
    const file = this.fileFor(name);
    if (!existsSync(file)) return false;
    unlinkSync(file);
    return true;
  }
}

export function createSecretStore(options: { dataDir: string; platform?: NodeJS.Platform; env?: NodeJS.ProcessEnv; logger?: Logger }): SecretStore {
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  if (env.EDITH_USE_MEMORY_SECRETS === "1") return new MemorySecretStore();
  if (platform === "darwin") return new MacKeychainSecretStore(env.USER || "user", env);
  if (platform === "win32") return new WindowsDpapiSecretStore(join(options.dataDir, "secrets"), env);
  options.logger?.warn("Using 0600 file fallback for secrets; OS keychain is unavailable on this platform");
  return new FileFallbackSecretStore(join(options.dataDir, "secrets"), env);
}
