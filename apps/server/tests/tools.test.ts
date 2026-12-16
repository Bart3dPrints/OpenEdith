import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseLocalCalendarOutput } from "../src/integrations/calendar";
import { buildDocument, buildCsv, escapeMdfindQuery } from "../src/tools/files";
import { parseDuckDuckGoHtml } from "../src/tools/web";
import type { ToolResult } from "@openedith/contracts";
import { makeTestApp, type TestApp } from "./helpers";

const baseCtx = { turnId: "turn-tools-test", conversationId: "conv-tools-test", emit: () => undefined, onState: () => undefined };
let callCounter = 0;

async function runTool(ctx: TestApp, name: string, args: Record<string, unknown>): Promise<ToolResult> {
  return ctx.app.services.executor.execute({ id: `tools-test-${++callCounter}`, name, arguments: args }, baseCtx);
}

async function waitFor(check: () => boolean, timeoutMs = 3000): Promise<void> {
  const started = Date.now();
  while (!check()) {
    if (Date.now() - started > timeoutMs) throw new Error("Timed out waiting for condition");
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

describe("tool pure helpers", () => {
  test("buildCsv escapes commas, quotes, and newlines", () => {
    const csv = buildCsv(["Name", "Note"], [["Alice", 'Said "hello", then left'], ["Bob", "line1\nline2"]], ",");
    expect(csv).toBe('Name,Note\nAlice,"Said ""hello"", then left"\nBob,"line1\nline2"\n');
    expect(buildCsv(["A", "B"], [[1, true]], ";")).toBe("A;B\n1;true\n");
  });

  test("buildDocument adds a markdown heading only when needed", () => {
    expect(buildDocument("Research", "Body text", "markdown")).toBe("# Research\n\nBody text\n");
    expect(buildDocument("Research", "# Existing\n\nBody", "markdown")).toBe("# Existing\n\nBody\n");
    expect(buildDocument("Title", "Body", "text")).toBe("Title\nBody\n");
    expect(buildDocument(undefined, "Body", "markdown")).toBe("Body\n");
  });

  test("escapeMdfindQuery removes quotes and backslashes", () => {
    expect(escapeMdfindQuery('report "final" \\ 2026')).toBe("report  final    2026");
  });

  test("parseDuckDuckGoHtml extracts real links, unwraps redirects, and skips ads", () => {
    const html = `
      <div class="result results_links result--ad"><a class="result__a" href="https://duckduckgo.com/y.js?ad=1">Ad result</a></div>
      <div class="result results_links"><a class="result__a" href="//duckduckgo.com/l/?uddg=${encodeURIComponent("https://example.org/scouting-guide")}">Scouting <b>Guide</b></a><a class="result__snippet">A real snippet about <b>camping</b>.</a></div>
      <div class="result results_links"><a class="result__a" href="https://example.test/direct">Direct result</a><div class="result__snippet">Direct snippet</div></div>
    `;
    const results = parseDuckDuckGoHtml(html, 5);
    expect(results.length).toBe(2);
    expect(results[0]).toMatchObject({ title: "Scouting Guide", url: "https://example.org/scouting-guide", snippet: "A real snippet about camping.", source: "duckduckgo" });
    expect(results[1]).toMatchObject({ title: "Direct result", url: "https://example.test/direct", snippet: "Direct snippet" });
  });

  test("parseLocalCalendarOutput converts AppleScript epoch offsets and sorts future events", () => {
    const epochLocalMs = new Date(1970, 0, 1, 0, 0, 0, 0).getTime();
    const now = new Date();
    const futureStart = Math.floor((now.getTime() + 3_600_000 - epochLocalMs) / 1000);
    const pastStart = Math.floor((now.getTime() - 86_400_000 - epochLocalMs) / 1000);
    const output = [
      `Future meeting\t${futureStart}\t${futureStart + 1800}\tRoom 4`,
      `Old meeting\t${pastStart}\t${pastStart + 1800}\t`,
      "",
    ].join("\n");
    const events = parseLocalCalendarOutput(output, now);
    expect(events.length).toBe(1);
    expect(events[0]!.title).toBe("Future meeting");
    expect(events[0]!.location).toBe("Room 4");
    expect(Date.parse(events[0]!.start)).toBeGreaterThan(now.getTime());
    expect(events[0]!.accountEmail).toBe("macOS Calendar");
  });
});

describe("tool registry and real tool execution", () => {
  test("new Phase 2 tools are registered with correct risk and approval rules", async () => {
    const ctx = await makeTestApp();
    try {
      const tools = ctx.app.services.registry.descriptors();
      const byId = new Map(tools.map((tool) => [tool.id, tool]));
      for (const id of ["app_quit", "windows_list", "directory_create", "document_create", "spreadsheet_create", "file_organize", "web_research", "email_attachments", "email_threads", "email_draft_create", "email_send", "task_cancel"]) {
        expect(byId.has(id)).toBe(true);
      }
      expect(byId.get("email_send")?.risk).toBe("high");
      expect(byId.get("email_send")?.requiresApproval).toBe(true);
      expect(byId.get("file_organize")?.requiresApproval).toBe(true);
      expect(byId.get("app_quit")?.requiresApproval).toBe(true);
      expect(byId.get("windows_list")?.risk).toBe("low");
    } finally {
      await ctx.cleanup();
    }
  });

  test("document_create writes and verifies a markdown document; duplicate paths are blocked", async () => {
    const ctx = await makeTestApp();
    try {
      ctx.app.services.settings.update({ autoApproveMediumRisk: true });
      const path = join(ctx.home, "Documents", "summary.md");
      const result = await runTool(ctx, "document_create", { path, title: "Research Summary", content: "Finding 1\nFinding 2" });
      expect(result.ok).toBe(true);
      expect(result.status).toBe("complete");
      expect(result.evidence?.verified).toBe(true);
      const text = readFileSync(path, "utf8");
      expect(text).toContain("# Research Summary");
      expect(text).toContain("Finding 2");
      const duplicate = await runTool(ctx, "document_create", { path, title: "Again", content: "Other" });
      expect(duplicate.ok).toBe(false);
      expect(duplicate.error?.code).toBe("file_exists");
      expect(readFileSync(path, "utf8")).toContain("Finding 1");
    } finally {
      await ctx.cleanup();
    }
  });

  test("spreadsheet_create writes a verified CSV with quoting", async () => {
    const ctx = await makeTestApp();
    try {
      ctx.app.services.settings.update({ autoApproveMediumRisk: true });
      const path = join(ctx.home, "Documents", "budget.csv");
      const result = await runTool(ctx, "spreadsheet_create", {
        path,
        columns: ["Item", "Cost"],
        rows: [["Tents, group", 120], ["Patches \"new\"", 35.5]],
      });
      expect(result.ok).toBe(true);
      expect(result.status).toBe("complete");
      const csv = readFileSync(path, "utf8");
      expect(csv).toContain('"Tents, group",120');
      expect(csv).toContain('"Patches ""new""",35.5');
    } finally {
      await ctx.cleanup();
    }
  });

  test("directory_create and file_search find files by name and by content", async () => {
    const ctx = await makeTestApp();
    try {
      ctx.app.services.settings.update({ autoApproveMediumRisk: true });
      const dir = join(ctx.home, "Notes", "research-notes-xyz");
      const created = await runTool(ctx, "directory_create", { path: dir });
      expect(created.ok).toBe(true);
      expect(existsSync(dir)).toBe(true);
      const file = join(dir, "alpha-report.txt");
      const write = await runTool(ctx, "file_create", { path: file, content: "Line one\nUNIQUE-CONTENT-TOKEN-9876\nLine three" });
      expect(write.ok).toBe(true);
      const byName = await runTool(ctx, "file_search", { query: "alpha-report", directory: ctx.home });
      expect(byName.ok).toBe(true);
      expect((byName.data as { results: string[] }).results.some((item) => item.endsWith("alpha-report.txt"))).toBe(true);
      const byContent = await runTool(ctx, "file_search", { query: "no-such-name-xyz", contains: "unique-content-token-9876", directory: ctx.home });
      expect(byContent.ok).toBe(true);
      const content = (byContent.data as { content?: { matches: Array<{ path: string; line: number; snippet: string }>; scannedFiles: number } }).content;
      expect(content?.matches.length).toBe(1);
      expect(content?.matches[0]).toMatchObject({ path: file, line: 2 });
      expect(content?.matches[0]!.snippet).toContain("UNIQUE-CONTENT-TOKEN-9876");
    } finally {
      await ctx.cleanup();
    }
  });

  test("file_organize requires approval, then moves files and verifies the result", async () => {
    const ctx = await makeTestApp();
    try {
      ctx.app.services.settings.update({ autoApproveMediumRisk: true });
      const drop = join(ctx.home, "Inbox");
      mkdirSync(drop, { recursive: true });
      const first = join(drop, "receipt.txt");
      const second = join(drop, "notes.txt");
      writeFileSync(first, "receipt");
      writeFileSync(second, "notes");
      const targetA = join(ctx.home, "Organized", "Finance");
      const targetB = join(ctx.home, "Organized", "Reference");
      const pending = runTool(ctx, "file_organize", { moves: [{ source: first, destinationFolder: targetA }, { source: second, destinationFolder: targetB }] });
      await waitFor(() => ctx.app.services.approvals.pending().length === 1);
      const approval = ctx.app.services.approvals.pending()[0]!;
      expect(approval.tool).toBe("file_organize");
      expect(approval.risk).toBe("medium");
      expect(existsSync(first)).toBe(true);
      ctx.app.services.approvals.decide(approval.id, true);
      const result = await pending;
      expect(result.ok).toBe(true);
      expect(result.status).toBe("complete");
      expect(existsSync(first)).toBe(false);
      expect(existsSync(join(targetA, "receipt.txt"))).toBe(true);
      expect(existsSync(join(targetB, "notes.txt"))).toBe(true);
    } finally {
      await ctx.cleanup();
    }
  });

  test("dangerous shell commands are blocked before any approval request", async () => {
    const ctx = await makeTestApp();
    try {
      const result = await runTool(ctx, "shell_run", { command: "sudo rm -rf /" });
      expect(result.ok).toBe(false);
      expect(result.status).toBe("blocked");
      expect(result.error?.code).toBe("dangerous_command_blocked");
      expect(ctx.app.services.approvals.pending().length).toBe(0);
    } finally {
      await ctx.cleanup();
    }
  });

  test("reminder_create, tasks_list, and task_cancel work with verified state", async () => {
    const ctx = await makeTestApp();
    try {
      const dueAt = new Date(Date.now() + 3_600_000).toISOString();
      const created = await runTool(ctx, "reminder_create", { title: "Take out the recycling", dueAt });
      expect(created.ok).toBe(true);
      const taskId = (created.data as { task: { id: string } }).task.id;
      const listed = await runTool(ctx, "tasks_list", {});
      expect(listed.ok).toBe(true);
      expect((listed.data as { tasks: Array<{ id: string }> }).tasks.some((task) => task.id === taskId)).toBe(true);
      const cancelled = await runTool(ctx, "task_cancel", { id: taskId });
      expect(cancelled.ok).toBe(true);
      expect(cancelled.status).toBe("complete");
      expect(ctx.app.services.db.getTask(taskId)?.status).toBe("cancelled");
      const again = await runTool(ctx, "task_cancel", { id: taskId });
      expect(again.ok).toBe(false);
      expect(again.error?.code).toBe("task_not_cancellable");
    } finally {
      await ctx.cleanup();
    }
  });

  test("system_info reports real runtime data and disk details", async () => {
    const ctx = await makeTestApp();
    try {
      const result = await runTool(ctx, "system_info", {});
      expect(result.ok).toBe(true);
      const data = result.data as { platform: string; cpuCount: number; loadAverage: number[]; disk?: unknown; battery?: unknown };
      expect(data.platform).toBe(process.platform);
      expect(data.cpuCount).toBeGreaterThan(0);
      expect(Array.isArray(data.loadAverage)).toBe(true);
      if (process.platform === "darwin") {
        expect(data.disk).toBeDefined();
        expect("battery" in data).toBe(true);
      }
    } finally {
      await ctx.cleanup();
    }
  });
});
