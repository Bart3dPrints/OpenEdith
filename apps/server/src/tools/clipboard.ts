import { z } from "zod";
import { isMac, isWindows, runCommand } from "./platform";
import type { ToolDefinition, ToolRegistry } from "./types";
import { blocked, complete, fail } from "./types";

const emptySchema = z.object({}).strict();
const writeSchema = z.object({ text: z.string().max(20_000) }).strict();

async function readClipboard(): Promise<{ ok: boolean; text?: string; error?: string }> {
  if (isMac()) {
    const result = await runCommand("/usr/bin/pbpaste", [], { timeoutMs: 4000 });
    if (result.code !== 0) return { ok: false, error: result.stderr.trim() || `pbpaste exited ${result.code}` };
    return { ok: true, text: result.stdout };
  }
  if (isWindows()) {
    const result = await runCommand("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", "[Console]::OutputEncoding = [Text.Encoding]::UTF8; Get-Clipboard -Raw"], { timeoutMs: 5000 });
    if (result.code !== 0) return { ok: false, error: result.stderr.trim() || `PowerShell exited ${result.code}` };
    return { ok: true, text: result.stdout.replace(/\r\n/g, "\n") };
  }
  return { ok: false, error: "Clipboard access is not implemented on this platform." };
}

export function registerClipboardTools(registry: ToolRegistry): void {
  const clipboardRead: ToolDefinition<typeof emptySchema> = {
    id: "clipboard_read",
    title: "Read clipboard",
    description: "Read the current text clipboard. Treated as sensitive because the clipboard may contain private text; requires approval by default.",
    risk: "medium",
    parameters: { type: "object", properties: {}, additionalProperties: false },
    schema: emptySchema,
    platforms: ["darwin", "win32"],
    timeoutMs: 8000,
    summarize: () => ({ title: "Read clipboard", summary: "Read the current text contents of the clipboard." }),
    async execute() {
      const result = await readClipboard();
      if (!result.ok) return fail("clipboard_read_failed", result.error ?? "Could not read clipboard");
      const text = (result.text ?? "").slice(0, 4000);
      return complete(text ? `Read ${text.length} characters from the clipboard.` : "The clipboard contains no text.", { text, length: result.text?.length ?? 0, truncated: (result.text?.length ?? 0) > 4000 }, { verified: true, source: isMac() ? "pbpaste" : "Get-Clipboard" });
    },
  };

  const clipboardWrite: ToolDefinition<typeof writeSchema> = {
    id: "clipboard_write",
    title: "Write clipboard",
    description: "Replace the text clipboard with new text and verify by reading it back.",
    risk: "low",
    parameters: { type: "object", properties: { text: { type: "string" } }, required: ["text"], additionalProperties: false },
    schema: writeSchema,
    platforms: ["darwin", "win32"],
    timeoutMs: 9000,
    summarize: (args) => ({ title: "Write clipboard", summary: `Copy ${args.text.length} characters to the clipboard.` }),
    async execute(args) {
      if (isMac()) {
        const write = await runCommand("/usr/bin/pbcopy", [], { timeoutMs: 4000, stdin: args.text });
        if (write.code !== 0) return fail("clipboard_write_failed", write.stderr.trim() || `pbcopy exited ${write.code}`);
      } else if (isWindows()) {
        const write = await runCommand("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", "$t = [Console]::In.ReadToEnd(); Set-Clipboard -Value $t"], { timeoutMs: 5000, stdin: args.text });
        if (write.code !== 0) return fail("clipboard_write_failed", write.stderr.trim() || `PowerShell exited ${write.code}`);
      } else {
        return blocked("unsupported_platform", "Clipboard access is not implemented on this platform.");
      }
      const readBack = await readClipboard();
      const expected = args.text.replace(/\r\n/g, "\n");
      if (!readBack.ok || (readBack.text ?? "").replace(/\r\n/g, "\n") !== expected) {
        return fail("verification_failed", "The clipboard write ran, but reading it back did not match the text.", "unverified");
      }
      return complete(`Copied ${args.text.length} characters to the clipboard and verified the content.`, { length: args.text.length, verified: true }, { verified: true, readBackMatched: true });
    },
  };

  registry.register(clipboardRead);
  registry.register(clipboardWrite);
}
