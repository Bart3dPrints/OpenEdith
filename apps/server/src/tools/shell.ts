import { existsSync, statSync } from "node:fs";
import { z } from "zod";
import type { PathGuard } from "../security/paths";
import { isMac, isWindows, runCommand } from "./platform";
import type { ToolDefinition, ToolRegistry } from "./types";
import { blocked, complete, fail } from "./types";

const shellSchema = z
  .object({
    command: z.string().trim().min(1).max(2000),
    cwd: z.string().trim().max(4000).optional(),
    timeoutMs: z.number().int().min(1000).max(30000).optional(),
  })
  .strict();

const DANGEROUS: Array<{ pattern: RegExp; reason: string }> = [
  { pattern: /(^|[;&|]\s*)(sudo|doas|su)(\s|$)/i, reason: "privilege escalation" },
  { pattern: /\brm\s+-[a-z]*(rf|fr)[a-z]*\s+(\/|~|\$HOME|\.\.?|\*)(\s|$|\/\*)/i, reason: "recursive deletion of home, root, or wildcard paths" },
  { pattern: /\b(mkfs(\.\w+)?|fdisk|parted)\b/i, reason: "disk formatting or partitioning" },
  { pattern: /\bdiskutil\s+(erase\w*|partition\w*|zero\w*|secureErase\w*)/i, reason: "disk erasure" },
  { pattern: /\b(shutdown|reboot|halt|poweroff)\b/i, reason: "system power control" },
  { pattern: /\b(killall|pkill)\b/i, reason: "killing processes by name" },
  { pattern: /\b(curl|wget)\b[^|;\n]*\|\s*(sh|bash|zsh|python3?|node)\b/i, reason: "piping downloaded content into an interpreter" },
  { pattern: /\bchmod\s+-R\s+777\s+\//i, reason: "recursive world-writable permissions on root" },
  { pattern: />\s*\/dev\/(sd|disk|nvme)/i, reason: "writing directly to a block device" },
  { pattern: /\bdd\b[^\n]*\bof=\/dev\//i, reason: "raw device write" },
  { pattern: /\bformat\s+[a-z]:/i, reason: "Windows drive formatting" },
  { pattern: /\b(del|erase)\s+\/[fsq]/i, reason: "Windows destructive delete flags" },
  { pattern: /\brd\s+\/s\b|\brmdir\s+\/s\b/i, reason: "Windows recursive directory removal" },
  { pattern: /\bRemove-Item\b[^\n]*-(Recurse|r)\b[^\n]*(C:\\?|%SystemDrive%)\s*($|["'])/i, reason: "PowerShell recursive removal of a drive root" },
  { pattern: /\bSet-ExecutionPolicy\b|\bSet-MpPreference\b|\bDisable-NetFirewallRule\b|\bStop-Service\b/i, reason: "security or system service changes" },
  { pattern: /\breg\s+(delete|add)\b/i, reason: "Windows registry modification" },
  { pattern: /\bnet\s+user\b|\buseradd\b|\bpasswd\b/i, reason: "account modification" },
  { pattern: /:\(\)\s*\{/, reason: "fork bomb pattern" },
];

export function checkDangerousCommand(command: string): { blocked: boolean; reason?: string } {
  for (const item of DANGEROUS) {
    if (item.pattern.test(command)) return { blocked: true, reason: item.reason };
  }
  return { blocked: false };
}

export function registerShellTool(registry: ToolRegistry, pathGuard: PathGuard): void {
  const shellRun: ToolDefinition<typeof shellSchema> = {
    id: "shell_run",
    title: "Run shell command",
    description: "Run a terminal (macOS) or PowerShell (Windows) command after explicit one-time approval. Obvious destructive, privilege-escalating, and security-disabling commands are blocked. Captures exit code, stdout, and stderr.",
    risk: "high",
    requiresApproval: true,
    parameters: {
      type: "object",
      properties: {
        command: { type: "string", description: "Shell command to execute." },
        cwd: { type: "string", description: "Working directory inside the user's folders. Defaults to home." },
        timeoutMs: { type: "integer", minimum: 1000, maximum: 30000, description: "Timeout in milliseconds." },
      },
      required: ["command"],
      additionalProperties: false,
    },
    schema: shellSchema,
    platforms: ["darwin", "win32"],
    timeoutMs: 36000,
    precheck: (args) => {
      const danger = checkDangerousCommand(args.command);
      if (danger.blocked) return { ok: false, code: "dangerous_command_blocked", message: `Command blocked for safety (${danger.reason}).` };
      return { ok: true };
    },
    summarize: (args) => ({ title: "Run shell command", summary: `Run in ${args.cwd ?? "home"}: ${args.command}` }),
    async execute(args, ctx) {
      const danger = checkDangerousCommand(args.command);
      if (danger.blocked) return blocked("dangerous_command_blocked", `Command blocked for safety (${danger.reason}).`);
      let cwd: string;
      try {
        cwd = pathGuard.assertNotSensitive(args.cwd ?? pathGuard.getHome());
      } catch (error) {
        return blocked("path_blocked", (error as Error).message);
      }
      if (!existsSync(cwd) || !statSync(cwd).isDirectory()) return fail("invalid_cwd", `Working directory does not exist: ${cwd}`);
      if (!isMac() && !isWindows()) return blocked("unsupported_platform", "Shell execution is implemented for macOS and Windows only.");
      const timeoutMs = args.timeoutMs ?? 20_000;
      const started = performance.now();
      const result = isWindows()
        ? await runCommand("powershell.exe", ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", args.command], { cwd, timeoutMs, maxBytes: 512 * 1024 })
        : await runCommand("/bin/bash", ["-lc", args.command], { cwd, timeoutMs, maxBytes: 512 * 1024 });
      const durationMs = Math.round(performance.now() - started);
      if (result.spawnError) return fail("shell_spawn_failed", `Could not start shell: ${result.spawnError}`);
      const data = { command: args.command, cwd, exitCode: result.code, stdout: result.stdout.slice(0, 20000), stderr: result.stderr.slice(0, 8000), timedOut: result.timedOut, durationMs };
      if (result.timedOut) return fail("shell_timeout", `Command timed out after ${timeoutMs} ms and was terminated.`, "failed", data);
      if (result.code !== 0) {
        const detail = (result.stderr || result.stdout || "").trim().slice(0, 300);
        return { ...fail("shell_exit_nonzero", `Command exited with code ${result.code}${detail ? `: ${detail}` : ""}`, "failed", data), durationMs };
      }
      return {
        ...complete(`Command completed with exit code 0 in ${durationMs} ms.`, { ...data, verified: true }, { verified: true, exitCode: 0, source: isWindows() ? "PowerShell" : "bash", durationMs }),
        durationMs,
      };
    },
  };
  registry.register(shellRun);
  void ctxUnused;
}

const ctxUnused = undefined;
