import { homedir, hostname, arch, platform as osPlatform } from "node:os";
import { join, resolve } from "node:path";
import { mkdirSync, chmodSync, existsSync } from "node:fs";
import { DEFAULT_PORT, DEV_HUD_PORT, APP_VERSION, API_VERSION } from "@openedith/contracts";

export interface AppConfig {
  appName: "OpenEdith";
  version: string;
  apiVersion: string;
  env: "development" | "production" | "test";
  devMode: boolean;
  allowAudibleOutputEnv: boolean;
  dataDir: string;
  host: "127.0.0.1";
  port: number;
  hudDevPort: number;
  allowedOrigins: string[];
  fixtureMode: boolean;
  platform: NodeJS.Platform;
  arch: string;
  hostname: string;
  homeDir: string;
  logLevel: "debug" | "info" | "warn" | "error";
}

export function defaultDataDir(env: NodeJS.ProcessEnv = process.env, home = homedir(), platform = process.platform): string {
  if (env.EDITH_DATA_DIR?.trim()) return resolve(env.EDITH_DATA_DIR.trim());
  if (platform === "darwin") return join(home, "Library", "Application Support", "OpenEdith");
  if (platform === "win32") return join(env.APPDATA || join(home, "AppData", "Roaming"), "OpenEdith");
  return join(env.XDG_DATA_HOME || join(home, ".local", "share"), "openedith");
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const envName = env.EDITH_ENV === "production" ? "production" : env.EDITH_ENV === "test" ? "test" : "development";
  const devMode = envName === "test" ? true : env.EDITH_DEV_MODE !== "0";
  const port = Number.parseInt(env.EDITH_PORT ?? String(DEFAULT_PORT), 10);
  const safePort = Number.isFinite(port) && port > 1024 && port < 65536 ? port : DEFAULT_PORT;
  const explicitOrigins = (env.EDITH_ALLOWED_ORIGINS ?? "")
    .split(",")
    .map((origin) => origin.trim())
    .filter(Boolean);
  const loopbackOrigins = new Set([
    `http://127.0.0.1:${safePort}`,
    `http://localhost:${safePort}`,
    `http://127.0.0.1:${DEV_HUD_PORT}`,
    `http://localhost:${DEV_HUD_PORT}`,
    "tauri://localhost",
    "http://tauri.localhost",
    "https://tauri.localhost",
    ...explicitOrigins.filter((o) => /^(https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?|tauri:\/\/localhost|https?:\/\/tauri\.localhost)$/.test(o)),
  ]);
  const dataDir = defaultDataDir(env);
  return {
    appName: "OpenEdith",
    version: APP_VERSION,
    apiVersion: API_VERSION,
    env: envName,
    devMode,
    allowAudibleOutputEnv: env.EDITH_ALLOW_AUDIBLE_OUTPUT === "1",
    dataDir,
    host: "127.0.0.1",
    port: safePort,
    hudDevPort: DEV_HUD_PORT,
    allowedOrigins: [...loopbackOrigins],
    fixtureMode: env.EDITH_FIXTURES === "1",
    platform: osPlatform(),
    arch: arch(),
    hostname: hostname(),
    homeDir: homedir(),
    logLevel: (env.EDITH_LOG_LEVEL as AppConfig["logLevel"]) || (envName === "test" ? "warn" : "info"),
  };
}

export function ensureDataDir(dataDir: string): void {
  if (!existsSync(dataDir)) mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  try {
    chmodSync(dataDir, 0o700);
  } catch {
    // Best effort on filesystems that do not support POSIX modes.
  }
}

export function appPaths(dataDir: string) {
  return {
    dataDir,
    settingsFile: join(dataDir, "settings.json"),
    databaseFile: join(dataDir, "edith.sqlite"),
    tokenFile: join(dataDir, "api-token"),
    logDir: join(dataDir, "logs"),
    screenshotsDir: join(dataDir, "screenshots"),
    ttsCacheDir: join(dataDir, "tts-cache"),
    fixturesDir: join(dataDir, "fixtures"),
  };
}

export type AppPaths = ReturnType<typeof appPaths>;
