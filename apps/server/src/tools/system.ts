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
    description: "Read safe system information: OS version, architecture, CPU model/count, memory usage, load average, uptime, disk space, and battery status when available. Does not read serial numbers or user files.",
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
      let battery: { percent?: number; state?: string; detail?: string } | undefined;
      if (process.platform === "darwin") {
        const pmset = await runCommand("/usr/bin/pmset", ["-g", "batt"], { timeoutMs: 3000, maxBytes: 16 * 1024 });
        if (pmset.code === 0) {
          const percent = pmset.stdout.match(/(\d{1,3})%/);
          const state = pmset.stdout.match(/;\s*([a-z ]+?);/)?.[1]?.trim();
          battery = { percent: percent ? Number(percent[1]) : undefined, state, detail: pmset.stdout.trim().split("\n").slice(0, 3).join(" ").slice(0, 240) };
        }
      } else if (process.platform === "win32") {
        const ps = await runCommand("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", "Get-CimInstance Win32_Battery | Select-Object -First 1 EstimatedChargeRemaining,BatteryStatus | ConvertTo-Json -Compress"], { timeoutMs: 4000, maxBytes: 16 * 1024 });
        if (ps.code === 0 && ps.stdout.trim()) {
          try {
            const parsed = JSON.parse(ps.stdout.trim()) as { EstimatedChargeRemaining?: number; BatteryStatus?: number };
            battery = { percent: parsed.EstimatedChargeRemaining, state: parsed.BatteryStatus === 2 ? "charging" : parsed.BatteryStatus !== undefined ? "discharging" : undefined };
          } catch {
            battery = undefined;
          }
        }
      }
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
        usedMemoryBytes: totalMem - freeMem,
        loadAverage: os.loadavg().map((value) => Number(value.toFixed(2))),
        uptimeSeconds: Math.round(os.uptime()),
        disk,
        battery,
      };
      return complete(
        `${data.platform} ${data.release} (${data.arch}), ${data.cpuCount} logical CPUs, ${(totalMem / 1024 ** 3).toFixed(1)} GiB RAM (${(freeMem / 1024 ** 3).toFixed(1)} GiB free), uptime ${Math.round(os.uptime() / 3600)} h${disk?.availableKb ? `, ${(disk.availableKb / 1024 ** 2).toFixed(1)} GiB disk free` : ""}${battery?.percent !== undefined ? `, battery ${battery.percent}%` : ""}.`,
        data,
        { source: "node:os runtime query", diskQueried: Boolean(disk), batteryQueried: Boolean(battery), verifiedAt: new Date().toISOString() },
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
