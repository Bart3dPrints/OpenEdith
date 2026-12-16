import { existsSync, mkdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { isMac, isWindows, runCommand } from "./platform";
import type { ToolDefinition, ToolRegistry } from "./types";
import { blocked, complete, fail } from "./types";

const schema = z.object({}).strict();

export function registerScreenTool(registry: ToolRegistry, screenshotsDir: string): void {
  const screenCapture: ToolDefinition<typeof schema> = {
    id: "screen_capture",
    title: "Capture screen",
    description: "Capture the current screen to a local PNG in OpenEdith's data folder. Requires screen awareness enabled in settings and one-time approval. Never uploads or shares the image automatically.",
    risk: "high",
    requiresApproval: true,
    parameters: { type: "object", properties: {}, additionalProperties: false },
    schema,
    platforms: ["darwin", "win32"],
    timeoutMs: 12000,
    precheck: (_args, settings) => {
      if (!settings.screenAwareness) {
        return { ok: false, code: "screen_awareness_disabled", message: "Screen awareness is disabled in settings. Enable it before capturing the screen." };
      }
      return { ok: true };
    },
    summarize: () => ({ title: "Capture screen", summary: "Capture the current screen to a local PNG file. The image is not uploaded to any cloud service." }),
    async execute() {
      if (!isMac() && !isWindows()) return blocked("unsupported_platform", "Screen capture is implemented for macOS and Windows only.");
      mkdirSync(screenshotsDir, { recursive: true, mode: 0o700 });
      const filename = `capture-${new Date().toISOString().replace(/[:.]/g, "-")}.png`;
      const filePath = join(screenshotsDir, filename);
      let result;
      if (isMac()) {
        result = await runCommand("/usr/sbin/screencapture", ["-x", "-t", "png", filePath], { timeoutMs: 8000 });
      } else {
        const script = [
          "Add-Type -AssemblyName System.Windows.Forms",
          "Add-Type -AssemblyName System.Drawing",
          "$b = [System.Windows.Forms.SystemInformation]::VirtualScreen",
          "$bmp = New-Object System.Drawing.Bitmap($b.Width, $b.Height)",
          "$g = [System.Drawing.Graphics]::FromImage($bmp)",
          "$g.CopyFromScreen($b.Left, $b.Top, 0, 0, $bmp.Size)",
          "$bmp.Save($env:EDITH_SCREENSHOT_PATH, [System.Drawing.Imaging.ImageFormat]::Png)",
          "$g.Dispose(); $bmp.Dispose()",
        ].join("; ");
        result = await runCommand("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], { timeoutMs: 9000, env: { EDITH_SCREENSHOT_PATH: filePath } });
      }
      if (result.code !== 0) {
        const detail = (result.stderr || result.stdout || `exit ${result.code}`).trim().slice(0, 300);
        const permissionProblem = /not permitted|permission|denied|screen recording|could not create image/i.test(detail);
        return fail(permissionProblem ? "screen_permission_denied" : "screen_capture_failed", permissionProblem ? `macOS denied screen capture. Grant Screen Recording permission to OpenEdith in System Settings, then retry. (${detail})` : `Screen capture failed: ${detail}`);
      }
      if (!existsSync(filePath)) return fail("verification_failed", "The screen capture command finished, but no file was created.", "unverified");
      const size = statSync(filePath).size;
      if (size < 1000) return fail("verification_failed", "The screen capture file is unexpectedly small or empty; no image was verified.", "unverified", { filePath, bytes: size });
      return complete(`Captured the screen to ${filePath} (${Math.round(size / 1024)} KB). The image remains local and was not uploaded.`, { filePath, bytes: size, sharedWithCloud: false, verified: true }, { verified: true, fileExists: true, bytes: size, sharedWithCloud: false });
    },
  };
  registry.register(screenCapture);
}
