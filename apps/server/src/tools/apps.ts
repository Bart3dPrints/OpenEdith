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
      'ObjC.import("AppKit"); var apps = $.NSWorkspace.sharedWorkspace.runningApplications; var out = []; for (var i = 0; i < apps.count; i++) { var a = apps.objectAtIndex(i); var n = ObjC.unwrap(a.localizedName); var b = ObjC.unwrap(a.bundleIdentifier); if (n) out.push({name: String(n), bundleId: b ? String(b) : "", pid: Number(a.processIdentifier) || undefined, active: Boolean(a.active)}); } JSON.stringify(out);';
    const result = await runCommand("/usr/bin/osascript", ["-l", "JavaScript", "-e", script], { timeoutMs: 7000 });
    if (result.code !== 0) return { apps: [], error: result.stderr.trim() || `osascript exited ${result.code}` };
    try {
      const parsed = JSON.parse(result.stdout.trim()) as Array<Record<string, unknown>>;
      return { apps: parsed.map((item) => ({ name: String(item.name ?? ""), bundleId: item.bundleId ? String(item.bundleId) : undefined, pid: typeof item.pid === "number" ? item.pid : undefined, active: Boolean(item.active) })).filter((item) => item.name) };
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
const appQuitSchema = z.object({ name: z.string().trim().min(1).max(120), bundleId: z.string().trim().max(160).optional() }).strict();
const windowsListSchema = z.object({}).strict();

export interface WindowInfo {
  app: string;
  title?: string;
  bounds?: { x: number; y: number; width: number; height: number };
  layer?: number;
}

/** On-screen windows. Native CoreGraphics API on macOS; Get-Process on Windows. */
export async function listWindows(): Promise<{ windows: WindowInfo[]; error?: string; permissionNote?: string }> {
  if (isMac()) {
    const script = [
      'ObjC.import("AppKit"); ObjC.import("CoreGraphics");',
      'try { ObjC.bindFunction("CGWindowListCopyWindowInfo", ["id", ["uint32", "uint32"]]); } catch (e) {}',
      'var raw = ObjC.deepUnwrap($.CGWindowListCopyWindowInfo(17, 0));',
      'var out = [];',
      'for (var i = 0; i < raw.length; i++) {',
      '  var w = raw[i];',
      '  if (Number(w.kCGWindowLayer) !== 0) continue;',
      '  var app = String(w.kCGWindowOwnerName || "");',
      '  if (!app || app === "Window Server") continue;',
      '  var b = w.kCGWindowBounds || {};',
      '  var width = Number(b.Width) || 0; var height = Number(b.Height) || 0;',
      '  if (width < 80 || height < 60) continue;',
      '  out.push({ app: app, title: w.kCGWindowName ? String(w.kCGWindowName) : undefined, bounds: { x: Number(b.X) || 0, y: Number(b.Y) || 0, width: width, height: height }, layer: Number(w.kCGWindowLayer) });',
      '}',
      'JSON.stringify(out.slice(0, 80));',
    ].join(" ");
    const result = await runCommand("/usr/bin/osascript", ["-l", "JavaScript", "-e", script], { timeoutMs: 7000 });
    if (result.code !== 0) return { windows: [], error: result.stderr.trim() || `osascript exited ${result.code}` };
    try {
      const parsed = JSON.parse(result.stdout.trim()) as WindowInfo[];
      const untitled = parsed.filter((item) => !item.title).length;
      return {
        windows: parsed,
        permissionNote: untitled > 0 ? "Some window titles are hidden by macOS until Screen Recording permission is granted to OpenEdith. Window owners and bounds are still real." : undefined,
      };
    } catch {
      return { windows: [], error: "Could not parse the on-screen window list." };
    }
  }
  if (isWindows()) {
    const result = await runCommand(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-Command", "Get-Process | Where-Object { $_.MainWindowTitle } | Select-Object ProcessName,MainWindowTitle | ConvertTo-Json -Compress"],
      { timeoutMs: 7000 },
    );
    if (result.code !== 0) return { windows: [], error: result.stderr.trim() || `PowerShell exited ${result.code}` };
    try {
      const raw = result.stdout.trim();
      const parsed = raw ? (JSON.parse(raw) as Array<Record<string, unknown>> | Record<string, unknown>) : [];
      const list = Array.isArray(parsed) ? parsed : [parsed];
      return { windows: list.map((item) => ({ app: String(item.ProcessName ?? ""), title: String(item.MainWindowTitle ?? "") })).filter((item) => item.app) };
    } catch {
      return { windows: [], error: "Could not parse the Windows window list." };
    }
  }
  return { windows: [], error: "Window listing is not implemented on this platform." };
}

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

  const appQuit: ToolDefinition<typeof appQuitSchema> = {
    id: "app_quit",
    title: "Quit application",
    description: "Ask a running application to quit gracefully, then verify that its process is gone. Always requires confirmation because unsaved work could be affected. Unsaved-document dialogs are never bypassed.",
    risk: "medium",
    requiresApproval: true,
    parameters: {
      type: "object",
      properties: { name: { type: "string", description: "Exact running application name, for example TextEdit." }, bundleId: { type: "string", description: "Optional macOS bundle identifier." } },
      required: ["name"],
      additionalProperties: false,
    },
    schema: appQuitSchema,
    platforms: ["darwin", "win32"],
    timeoutMs: 16000,
    summarize: (args) => ({ title: `Quit ${args.name}`, summary: `Ask application “${args.name}” to quit gracefully and verify it is no longer running.` }),
    async execute(args) {
      const before = await findApp(args.name, args.bundleId);
      if (!before) return fail("app_not_running", `“${args.name}” is not currently running.`);
      if (isMac()) {
        if (!SAFE_APP_NAME.test(args.name)) return blocked("invalid_app_name", "The application name contains characters that are not allowed.");
        if (args.bundleId && !SAFE_BUNDLE_ID.test(args.bundleId)) return blocked("invalid_bundle_id", "The bundle identifier contains characters that are not allowed.");
        const script =
          'function run(argv) { ObjC.import("AppKit"); var name = (argv[0] || "").toLowerCase(); var bundle = (argv[1] || "").toLowerCase(); var apps = $.NSWorkspace.sharedWorkspace.runningApplications; var found = null; for (var i = 0; i < apps.count; i++) { var a = apps.objectAtIndex(i); var n = String(ObjC.unwrap(a.localizedName) || ""); var b = String(ObjC.unwrap(a.bundleIdentifier) || "").toLowerCase(); if ((bundle && (b === bundle || b.indexOf(bundle + ".") === 0)) || (!bundle && n.toLowerCase() === name)) { found = a; break; } } if (!found) { return JSON.stringify({ ok: false, reason: "not_running" }); } var result = typeof found.terminate === "function" ? found.terminate() : found.terminate; return JSON.stringify({ ok: Boolean(result), name: String(ObjC.unwrap(found.localizedName) || name) }); }';
        const quit = await runCommand("/usr/bin/osascript", ["-l", "JavaScript", "-e", script, args.name, args.bundleId ?? ""], { timeoutMs: 6000 });
        if (quit.code !== 0) {
          const detail = (quit.stderr || quit.stdout || `exit ${quit.code}`).trim().slice(0, 300);
          return fail("quit_failed", `macOS could not ask “${args.name}” to quit: ${detail}`);
        }
        for (let i = 0; i < 24; i++) {
          const still = await findApp(args.name, args.bundleId);
          if (!still) return complete(`Quit ${before.name}${before.bundleId ? ` (${before.bundleId})` : ""} and verified it is no longer running.`, { app: before, quit: true, verified: true }, { verified: true, verification: "NSWorkspace runningApplications no longer lists the app", attempts: i + 1 });
          await sleep(250);
        }
        return fail("quit_unverified", `A graceful quit was requested, but “${args.name}” is still running. It may be waiting for a save dialog or ignoring the request.`, "unverified");
      }
      if (isWindows()) {
        if (!SAFE_APP_NAME.test(args.name)) return blocked("invalid_app_name", "The application name contains characters that are not allowed.");
        const ps = await runCommand(
          "powershell.exe",
          ["-NoProfile", "-NonInteractive", "-Command", "$p = Get-Process -Name $env:EDITH_APP_NAME -ErrorAction SilentlyContinue; if (-not $p) { exit 3 }; $p | ForEach-Object { [void]$_.CloseMainWindow() }; Start-Sleep -Milliseconds 1200; if (Get-Process -Name $env:EDITH_APP_NAME -ErrorAction SilentlyContinue) { exit 4 } else { exit 0 }"],
          { timeoutMs: 8000, env: { EDITH_APP_NAME: args.name } },
        );
        if (ps.code === 0) return complete(`Asked ${args.name} to close and verified the process is gone.`, { app: before, quit: true, verified: true }, { verified: true, verification: "Get-Process no longer lists the process" });
        if (ps.code === 4) return fail("quit_unverified", `A close request was sent, but “${args.name}” is still running. It may be waiting for a save dialog.`, "unverified");
        return fail("quit_failed", `Windows could not close “${args.name}”: ${(ps.stderr || `exit ${ps.code}`).trim().slice(0, 300)}`);
      }
      return blocked("unsupported_platform", "Quitting applications is not implemented on this platform.");
    },
  };

  const windowsList: ToolDefinition<typeof windowsListSchema> = {
    id: "windows_list",
    title: "List open windows",
    description: "List visible on-screen windows with their owning application, title when permitted, and bounds. Uses CoreGraphics on macOS and process window titles on Windows. Read-only.",
    risk: "low",
    parameters: { type: "object", properties: {}, additionalProperties: false },
    schema: windowsListSchema,
    platforms: ["darwin", "win32"],
    timeoutMs: 9000,
    summarize: () => ({ title: "List open windows", summary: "Read the list of visible windows and their owning applications." }),
    async execute() {
      const result = await listWindows();
      if (result.error) return fail("windows_list_failed", result.error);
      return complete(
        `${result.windows.length} visible window${result.windows.length === 1 ? "" : "s"} found.${result.permissionNote ? ` ${result.permissionNote}` : ""}`,
        { windows: result.windows, permissionNote: result.permissionNote },
        { verified: true, source: isMac() ? "CoreGraphics CGWindowListCopyWindowInfo" : "PowerShell Get-Process" },
      );
    },
  };

  registry.register(appList);
  registry.register(appLaunch);
  registry.register(appActivate);
  registry.register(appQuit);
  registry.register(windowsList);
}
