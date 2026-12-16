import os from "node:os";
import { z } from "zod";
import { runCommand } from "./platform";
import type { ToolDefinition, ToolRegistry } from "./types";
import { complete, fail } from "./types";

const emptySchema = z.object({}).strict();

export function registerSystemTools(registry: ToolRegistry): void {
  const systemInfo: ToolDefinition<typeof emptySchema> = {
    id: "system_info",
    title: "System information",
    description: "Read safe system information: OS version, architecture, CPU model/count, memory, uptime, and disk space. Does not read serial numbers or user files.",
    risk: "low",
    parameters: { type: "object", properties: {}, additionalProperties: false },
    schema: emptySchema,
    platforms: ["all"],
    timeoutMs: 8000,
    summarize: () => ({ title: "System information", summary: "Read OS, CPU, memory, uptime, and disk information." }),
    async execute() {
      const cpus = os.cpus();
      const totalMem = os.totalmem();
      const freeMem = os.freemem();
      let disk: { filesystem?: string; sizeKb?: number; availableKb?: number; mount?: string } | undefined;
      if (process.platform === "darwin" || process.platform === "linux") {
        const df = await runCommand("df", ["-kP", os.homedir()], { timeoutMs: 4000 });
        if (df.code === 0) {
          const line = df.stdout.trim().split("\n").pop();
          const parts = line?.split(/\s+/) ?? [];
          disk = { filesystem: parts[0], sizeKb: Number(parts[1]) || undefined, availableKb: Number(parts[3]) || undefined, mount: parts[5] };
        }
      } else if (process.platform === "win32") {
        const ps = await runCommand("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", "Get-PSDrive -Name ($env:SystemDrive.TrimEnd(':')) | Select-Object Used,Free | ConvertTo-Json -Compress"], { timeoutMs: 5000 });
        if (ps.code === 0) {
          try {
            const parsed = JSON.parse(ps.stdout.trim()) as { Used?: number; Free?: number };
            disk = { sizeKb: parsed.Used && parsed.Free ? Math.round((parsed.Used + parsed.Free) / 1024) : undefined, availableKb: parsed.Free ? Math.round(parsed.Free / 1024) : undefined, mount: process.env.SystemDrive };
          } catch {
            disk = undefined;
          }
        }
      }
      const data = {
        platform: process.platform,
        release: os.release(),
        version: os.version(),
        arch: os.arch(),
        hostname: os.hostname(),
        cpuModel: cpus[0]?.model?.trim() ?? "unknown",
        cpuCount: cpus.length,
        totalMemoryBytes: totalMem,
        freeMemoryBytes: freeMem,
        uptimeSeconds: Math.round(os.uptime()),
        disk,
      };
      return complete(
        `${data.platform} ${data.release} (${data.arch}), ${data.cpuCount} logical CPUs, ${(totalMem / 1024 ** 3).toFixed(1)} GiB RAM, ${(freeMem / 1024 ** 3).toFixed(1)} GiB free.`,
        data,
        { source: "node:os runtime query", diskQueried: Boolean(disk), verifiedAt: new Date().toISOString() },
      );
    },
  };

  registry.register(systemInfo);
  return;
}

export function registerNoop(): void {
  // Placeholder avoided intentionally.
  void fail;
}
