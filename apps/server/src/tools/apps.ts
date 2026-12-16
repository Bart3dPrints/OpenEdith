import { z } from "zod";
import { isMac, isWindows, runCommand } from "./platform";
import type { ToolDefinition, ToolRegistry } from "./types";
import { blocked, complete, fail } from "./types";

export interface RunningApp {
  name: string;
  bundleId?: string;
  pid?: number;
  active?: boolean;
}

const SAFE_APP_NAME = /^[A-Za-z0-9 ._()+\-]{1,120}$/;
const SAFE_BUNDLE_ID = /^[A-Za-z0-9.\-]{1,160}$/;

export async function listRunningApps(): Promise<{ apps: RunningApp[]; error?: string }> {
  if (isMac()) {
    const script =
      'ObjC.import("AppKit"); var apps = $.NSWorkspace.sharedWorkspace.runningApplications; var out = []; for (var i = 0; i < apps.count; i++) { var a = apps.objectAtIndex(i); var n = ObjC.unwrap(a.localizedName); var b = ObjC.unwrap(a.bundleIdentifier); if (n) out.push({name: String(n), bundleId: b ? String(b) : "", active: Boolean(a.active)}); } JSON.stringify(out);';
    const result = await runCommand("/usr/bin/osascript", ["-l", "JavaScript", "-e", script], { timeoutMs: 7000 });
    if (result.code !== 0) return { apps: [], error: result.stderr.trim() || `osascript exited ${result.code}` };
    try {
      const parsed = JSON.parse(result.stdout.trim()) as Array<Record<string, unknown>>;
      return { apps: parsed.map((item) => ({ name: String(item.name ?? ""), bundleId: item.bundleId ? String(item.bundleId) : undefined, active: Boolean(item.active) })).filter((item) => item.name) };
    } catch {
      return { apps: [], error: "Could not parse the running application list." };
    }
  }
  if (isWindows()) {
    const result = await runCommand(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-Command", "Get-Process | Where-Object { $_.ProcessName } | Select-Object ProcessName,Id,MainWindowTitle | ConvertTo-Json -Compress"],
      { timeoutMs: 7000 },
    );
    if (result.code !== 0) return { apps: [], error: result.stderr.trim() || `PowerShell exited ${result.code}` };
    try {
      const raw = result.stdout.trim();
      const parsed = raw ? (JSON.parse(raw) as Array<Record<string, unknown>> | Record<string, unknown>) : [];
      const list = Array.isArray(parsed) ? parsed : [parsed];
      return {
        apps: list
          .map((item) => ({ name: String(item.ProcessName ?? ""), bundleId: String(item.ProcessName ?? "").toLowerCase(), pid: Number(item.Id) || undefined }))
          .filter((item) => item.name),
      };
    } catch {
      return { apps: [], error: "Could not parse the Windows process list." };
    }
  }
  return { apps: [], error: "Application listing is not implemented on this platform." };
}

async function findApp(name: string, bundleId?: string): Promise<RunningApp | undefined> {
  const list = await listRunningApps();
  const lowerName = name.toLowerCase();
  const lowerBundle = bundleId?.toLowerCase();
  return list.apps.find((app) => {
    if (lowerBundle && app.bundleId?.toLowerCase() === lowerBundle) return true;
    if (lowerBundle && app.bundleId?.toLowerCase().startsWith(`${lowerBundle}.`)) return true;
    return app.name.toLowerCase() === lowerName || (app.bundleId?.toLowerCase() === `com.apple.${lowerName}` && !lowerBundle);
  });
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

const appListSchema = z.object({}).strict();
const appLaunchSchema = z.object({ name: z.string().trim().min(1).max(120), bundleId: z.string().trim().max(160).optional() }).strict();
const appActivateSchema = z.object({ name: z.string().trim().min(1).max(120) }).strict();

export function registerAppTools(registry: ToolRegistry): void {
  const appList: ToolDefinition<typeof appListSchema> = {
    id: "app_list",
    title: "List running applications",
    description: "List visible/running applications with their names and bundle IDs. Used to verify launches and find open apps.",
    risk: "low",
    parameters: { type: "object", properties: {}, additionalProperties: false },
    schema: appListSchema,
    platforms: ["all"],
    timeoutMs: 12000,
    summarize: () => ({ title: "List running applications", summary: "Read the running application list." }),
    async execute() {
      const result = await listRunningApps();
      if (result.error) return fail("app_list_failed", result.error);
      const userApps = result.apps.filter((app) => app.bundleId !== "com.apple.loginwindow" && !app.name.startsWith("com.apple."));
      return complete(`${userApps.length} running application processes found.`, { apps: userApps.slice(0, 80) }, { verified: true, source: isMac() ? "NSWorkspace" : "PowerShell Get-Process" });
    },
  };

  const appLaunch: ToolDefinition<typeof appLaunchSchema> = {
    id: "app_launch",
    title: "Launch application",
    description: "Launch an installed application by name (macOS) or process name (Windows), then verify that it is running.",
    risk: "low",
    parameters: {
      type: "object",
      properties: { name: { type: "string", description: "Application name, for example Calculator or TextEdit." }, bundleId: { type: "string", description: "Optional macOS bundle identifier." } },
      required: ["name"],
      additionalProperties: false,
    },
    schema: appLaunchSchema,
    platforms: ["darwin", "win32"],
    timeoutMs: 14000,
    summarize: (args) => ({ title: `Launch ${args.name}`, summary: `Launch application “${args.name}” and verify that it is running.` }),
    async execute(args) {
      if (isMac()) {
        if (!SAFE_APP_NAME.test(args.name)) return blocked("invalid_app_name", "The application name contains characters that are not allowed.");
        if (args.bundleId && !SAFE_BUNDLE_ID.test(args.bundleId)) return blocked("invalid_bundle_id", "The bundle identifier contains characters that are not allowed.");
        const launchArgs = args.bundleId ? ["-b", args.bundleId] : ["-a", args.name];
        const open = await runCommand("/usr/bin/open", launchArgs, { timeoutMs: 8000 });
        if (open.code !== 0) return fail("launch_failed", `macOS could not launch “${args.name}”: ${(open.stderr || open.stdout || `exit ${open.code}`).trim().slice(0, 300)}`);
        for (let i = 0; i < 20; i++) {
          const found = await findApp(args.name, args.bundleId);
          if (found) {
            return complete(`Launched ${found.name}${found.bundleId ? ` (${found.bundleId})` : ""} and verified it is running.`, { app: found, launched: true, verified: true }, { verified: true, verification: "NSWorkspace runningApplications contained the app", attempts: i + 1 });
          }
          await sleep(300);
        }
        return fail("launch_unverified", `The open command succeeded, but “${args.name}” did not appear in the running application list. The app may still be starting.`, "unverified");
      }
      if (isWindows()) {
        if (!SAFE_APP_NAME.test(args.name)) return blocked("invalid_app_name", "The application name contains characters that are not allowed.");
        const start = await runCommand(
          "powershell.exe",
          ["-NoProfile", "-NonInteractive", "-Command", "Start-Process -FilePath $env:EDITH_APP_NAME"],
          { timeoutMs: 8000, env: { EDITH_APP_NAME: args.name } },
        );
        if (start.code !== 0) return fail("launch_failed", `Windows could not launch “${args.name}”: ${(start.stderr || `exit ${start.code}`).trim().slice(0, 300)}`);
        await sleep(700);
        const found = await findApp(args.name);
        if (found) return complete(`Launched ${args.name} and verified the process is running.`, { app: found, launched: true, verified: true }, { verified: true, verification: "Get-Process returned the process" });
        return fail("launch_unverified", `Start-Process completed, but no matching process was found for “${args.name}”.`, "unverified");
      }
      return blocked("unsupported_platform", "Application launch is not implemented on this platform.");
    },
  };

  const appActivate: ToolDefinition<typeof appActivateSchema> = {
    id: "app_activate",
    title: "Bring application to front",
    description: "Bring a running application to the foreground and verify that it becomes the active application.",
    risk: "low",
    parameters: { type: "object", properties: { name: { type: "string", description: "Exact running application name." } }, required: ["name"], additionalProperties: false },
    schema: appActivateSchema,
    platforms: ["darwin"],
    timeoutMs: 12000,
    summarize: (args) => ({ title: `Activate ${args.name}`, summary: `Bring “${args.name}” to the foreground and verify it is active.` }),
    async execute(args) {
      if (!isMac()) return blocked("unsupported_platform", "Application activation is currently implemented for macOS only.");
      if (!SAFE_APP_NAME.test(args.name)) return blocked("invalid_app_name", "The application name contains characters that are not allowed.");
      const before = await findApp(args.name);
      if (!before) return fail("app_not_running", `“${args.name}” is not currently running. Launch it first.`);
      const open = await runCommand("/usr/bin/open", ["-a", args.name], { timeoutMs: 6000 });
      if (open.code !== 0) return fail("activate_failed", `Could not activate “${args.name}”: ${(open.stderr || open.stdout || `exit ${open.code}`).trim().slice(0, 300)}`);
      for (let i = 0; i < 12; i++) {
        const found = await findApp(args.name);
        if (found?.active) return complete(`${args.name} is active in the foreground.`, { app: found, verified: true }, { verified: true, verification: "NSWorkspace reported the app as active", attempts: i + 1 });
        await sleep(250);
      }
      return fail("activate_unverified", `“${args.name}” is running, but macOS did not report it as the active application.`, "unverified");
    },
  };

  registry.register(appList);
  registry.register(appLaunch);
  registry.register(appActivate);
}
