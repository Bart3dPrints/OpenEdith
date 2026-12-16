import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, unlinkSync, copyFileSync, rmdirSync, writeFileSync } from "node:fs";
import { basename, dirname, join, relative, sep } from "node:path";
import { z } from "zod";
import type { PathGuard } from "../security/paths";
import { isMac, runCommand } from "./platform";
import type { ToolDefinition, ToolRegistry } from "./types";
import { blocked, complete, fail } from "./types";

const listSchema = z.object({ path: z.string().trim().max(4000).optional(), limit: z.number().int().min(1).max(200).optional() }).strict();
const searchSchema = z.object({
  query: z.string().trim().min(1).max(200),
  directory: z.string().trim().max(4000).optional(),
  limit: z.number().int().min(1).max(50).optional(),
  contains: z.string().trim().min(2).max(200).optional(),
}).strict();
const readSchema = z.object({ path: z.string().trim().min(1).max(4000), maxChars: z.number().int().min(100).max(50000).optional() }).strict();
const createSchema = z.object({ path: z.string().trim().min(1).max(4000), content: z.string().max(200_000) }).strict();
const writeSchema = createSchema;
const moveSchema = z.object({ source: z.string().trim().min(1).max(4000), destination: z.string().trim().min(1).max(4000) }).strict();
const deleteSchema = z.object({ path: z.string().trim().min(1).max(4000), recursive: z.boolean().optional() }).strict();
const directoryCreateSchema = z.object({ path: z.string().trim().min(1).max(4000) }).strict();
const documentCreateSchema = z.object({
  path: z.string().trim().min(1).max(4000),
  title: z.string().trim().max(200).optional(),
  content: z.string().trim().min(1).max(200_000),
  format: z.enum(["markdown", "text"]).optional(),
}).strict();
const spreadsheetCreateSchema = z.object({
  path: z.string().trim().min(1).max(4000),
  columns: z.array(z.string().max(200)).min(1).max(60),
  rows: z.array(z.array(z.union([z.string().max(2000), z.number(), z.boolean(), z.null()])).max(60)).max(2000),
  delimiter: z.enum([",", ";", "\t"]).optional(),
}).strict().refine((value) => value.rows.every((row) => row.length === value.columns.length), { message: "Every row must have the same number of cells as columns" });
const organizeSchema = z.object({
  moves: z.array(z.object({ source: z.string().trim().min(1).max(4000), destinationFolder: z.string().trim().min(1).max(4000) })).min(1).max(50),
}).strict();

function humanSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 ** 2) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 ** 3) return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
  return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
}

function guardCall(pathGuard: PathGuard, input: string, fn: () => string): string {
  try {
    return fn();
  } catch (error) {
    throw new Error(`Path rejected: ${(error as Error).message}`);
  }
}

function csvCell(value: string | number | boolean | null, delimiter: string): string {
  if (value === null) return "";
  const text = String(value);
  return /"/.test(text) || text.includes(delimiter) || /[\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export function buildCsv(columns: string[], rows: Array<Array<string | number | boolean | null>>, delimiter = ","): string {
  const lines = [columns.map((cell) => csvCell(cell, delimiter)).join(delimiter), ...rows.map((row) => row.map((cell) => csvCell(cell, delimiter)).join(delimiter))];
  return `${lines.join("\n")}\n`;
}

export function buildDocument(title: string | undefined, content: string, format: "markdown" | "text"): string {
  const body = content.trim();
  if (!title) return `${body}\n`;
  if (format === "text") return `${title}\n${body}\n`;
  const heading = body.startsWith("# ") ? body : `# ${title}\n\n${body}`;
  return `${heading}\n`;
}

export function escapeMdfindQuery(query: string): string {
  return query.replace(/[\\"]/g, " ").trim();
}

interface ContentMatch {
  path: string;
  line: number;
  snippet: string;
}

function searchFileContents(root: string, needle: string, limit: number, pathGuard: PathGuard): { matches: ContentMatch[]; scannedFiles: number; truncated: boolean } {
  const lower = needle.toLowerCase();
  const matches: ContentMatch[] = [];
  const queue: Array<{ dir: string; depth: number }> = [{ dir: root, depth: 0 }];
  let visited = 0;
  let scannedFiles = 0;
  let truncated = false;
  const skipDirs = new Set(["node_modules", ".git", "Library", "Applications", "Pictures", "Music", "Movies", ".cache", "dist", "target"]);
  while (queue.length > 0 && matches.length < limit && visited < 4000) {
    const current = queue.shift()!;
    visited++;
    let entries;
    try {
      entries = readdirSync(current.dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (matches.length >= limit || visited >= 4000) {
        truncated = true;
        break;
      }
      if (entry.isSymbolicLink()) continue;
      const full = join(current.dir, entry.name);
      try {
        pathGuard.assertNotSensitive(full);
      } catch {
        continue;
      }
      if (entry.isDirectory()) {
        if (current.depth < 5 && !entry.name.startsWith(".") && !skipDirs.has(entry.name)) queue.push({ dir: full, depth: current.depth + 1 });
        continue;
      }
      if (!entry.isFile()) continue;
      let stat;
      try {
        stat = statSync(full);
      } catch {
        continue;
      }
      if (stat.size === 0 || stat.size > 512 * 1024) continue;
      scannedFiles++;
      let buffer: Buffer;
      try {
        buffer = readFileSync(full);
      } catch {
        continue;
      }
      if (buffer.subarray(0, Math.min(buffer.length, 2048)).includes(0)) continue;
      const lines = buffer.toString("utf8").split(/\r?\n/);
      for (let index = 0; index < lines.length; index++) {
        const line = lines[index]!;
        if (!line.toLowerCase().includes(lower)) continue;
        matches.push({ path: full, line: index + 1, snippet: line.trim().slice(0, 240) });
        if (matches.length >= limit) {
          truncated = true;
          break;
        }
      }
    }
  }
  return { matches, scannedFiles, truncated };
}

function walkSearch(root: string, query: string, limit: number, pathGuard: PathGuard): string[] {
  const lower = query.toLowerCase();
  const results: string[] = [];
  const queue: Array<{ dir: string; depth: number }> = [{ dir: root, depth: 0 }];
  let visited = 0;
  while (queue.length > 0 && results.length < limit && visited < 2500) {
    const current = queue.shift()!;
    visited++;
    let entries;
    try {
      entries = readdirSync(current.dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (results.length >= limit) break;
      if (entry.name === "node_modules" || entry.name === ".git" || entry.name === "Library" && current.depth === 0) continue;
      const full = join(current.dir, entry.name);
      try {
        pathGuard.assertNotSensitive(full);
      } catch {
        continue;
      }
      const nameLower = entry.name.toLowerCase();
      if (nameLower.includes(lower)) results.push(full);
      if (entry.isDirectory() && !entry.isSymbolicLink() && current.depth < 4 && !entry.name.startsWith(".")) {
        queue.push({ dir: full, depth: current.depth + 1 });
      }
    }
  }
  return results;
}

function pathUnderRoot(pathGuard: PathGuard, candidate: string, root: string): boolean {
  return pathGuard.isInside(candidate, root);
}

export function registerFileTools(registry: ToolRegistry, pathGuard: PathGuard): void {
  const fileList: ToolDefinition<typeof listSchema> = {
    id: "file_list",
    title: "List folder contents",
    description: "List files and folders inside the user's home directory. Protected credential and personal-data folders are hidden.",
    risk: "low",
    parameters: { type: "object", properties: { path: { type: "string", description: "Folder path. Defaults to the home folder." }, limit: { type: "integer", minimum: 1, maximum: 200 } }, additionalProperties: false },
    schema: listSchema,
    platforms: ["all"],
    timeoutMs: 8000,
    summarize: (args) => ({ title: "List folder", summary: `List folder contents at ${args.path ?? "home"}.` }),
    async execute(args) {
      let dir: string;
      try {
        dir = guardCall(pathGuard, args.path ?? pathGuard.getHome(), () => pathGuard.assertNotSensitive(args.path ?? pathGuard.getHome()));
      } catch (error) {
        return blocked("path_blocked", (error as Error).message);
      }
      if (!existsSync(dir)) return fail("path_not_found", `Folder not found: ${dir}`);
      const stat = statSync(dir);
      if (!stat.isDirectory()) return fail("not_a_directory", `Not a folder: ${dir}`);
      const limit = args.limit ?? 80;
      const entries: Array<{ name: string; type: "file" | "directory" | "other"; sizeBytes?: number }> = [];
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = join(dir, entry.name);
        try {
          pathGuard.assertNotSensitive(full);
        } catch {
          continue;
        }
        const type = entry.isDirectory() ? "directory" : entry.isFile() ? "file" : "other";
        let sizeBytes: number | undefined;
        try {
          sizeBytes = entry.isFile() ? statSync(full).size : undefined;
        } catch {
          sizeBytes = undefined;
        }
        entries.push({ name: entry.name, type, sizeBytes });
      }
      entries.sort((a, b) => (a.type === b.type ? a.name.localeCompare(b.name) : a.type === "directory" ? -1 : 1));
      const returned = entries.slice(0, limit);
      return complete(
        `${dir}: ${entries.length} item${entries.length === 1 ? "" : "s"}${entries.length > returned.length ? `, showing first ${returned.length}` : ""}.`,
        { path: dir, entries: returned, total: entries.length, truncated: entries.length > returned.length },
        { verified: true, source: "filesystem readdir" },
      );
    },
  };

  const fileSearch: ToolDefinition<typeof searchSchema> = {
    id: "file_search",
    title: "Find files",
    description: "Find files by name and optionally by text content under a user folder. Uses Spotlight on macOS when available, with a bounded filesystem fallback. Protected directories and secret-like files are excluded. Returns real paths and line matches only.",
    risk: "low",
    parameters: {
      type: "object",
      properties: {
        query: { type: "string", description: "Part of the file or folder name." },
        directory: { type: "string", description: "Folder to search. Defaults to the user's home folder." },
        limit: { type: "integer", minimum: 1, maximum: 50 },
        contains: { type: "string", description: "Optional text to find inside UTF-8 files (case-insensitive)." },
      },
      required: ["query"],
      additionalProperties: false,
    },
    schema: searchSchema,
    platforms: ["all"],
    timeoutMs: 15000,
    summarize: (args) => ({ title: "Find files", summary: `Search for files matching “${args.query}”${args.directory ? ` in ${args.directory}` : ""}.` }),
    async execute(args) {
      let root: string;
      try {
        root = pathGuard.assertNotSensitive(args.directory ?? pathGuard.getHome());
      } catch (error) {
        return blocked("path_blocked", (error as Error).message);
      }
      if (!existsSync(root)) return fail("path_not_found", `Search folder not found: ${root}`);
      const limit = args.limit ?? 15;
      const query = escapeMdfindQuery(args.query);
      let results: string[] = [];
      let source = "filesystem walk";
      if (isMac()) {
        const spotlight = await runCommand("/usr/bin/mdfind", ["-onlyin", root, `kMDItemFSName == "*${query}*"c`], { timeoutMs: 6000, maxBytes: 256 * 1024 });
        if (spotlight.code === 0) {
          source = "Spotlight mdfind";
          for (const line of spotlight.stdout.split("\n").map((l) => l.trim()).filter(Boolean)) {
            try {
              const allowed = pathGuard.assertNotSensitive(line);
              if (!pathUnderRoot(pathGuard, allowed, root)) continue;
              if (!results.includes(allowed)) results.push(allowed);
            } catch {
              // Skip protected or out-of-root results.
            }
            if (results.length >= limit) break;
          }
        }
      }
      if (results.length === 0) {
        results = walkSearch(root, query, limit, pathGuard);
        source = source === "Spotlight mdfind" ? "Spotlight mdfind (no hits) + filesystem walk" : "filesystem walk";
      }
      let content:
        | { contains: string; matches: ContentMatch[]; scannedFiles: number; truncated: boolean; source: string }
        | undefined;
      if (args.contains) {
        const contentResult = searchFileContents(root, args.contains, Math.max(limit, 20), pathGuard);
        content = { contains: args.contains, matches: contentResult.matches, scannedFiles: contentResult.scannedFiles, truncated: contentResult.truncated, source: "bounded filesystem content scan" };
      }
      const contentCount = content?.matches.length ?? 0;
      if (results.length === 0 && contentCount === 0) {
        const noHits = makeNoResults(root, args.query, source);
        return {
          ...noHits,
          summary: args.contains
            ? `No files or file contents matching “${args.query}” / “${args.contains}” were found under ${root} (${content?.scannedFiles ?? 0} text files scanned).`
            : noHits.summary,
          data: { ...(noHits.data as Record<string, unknown>), ...(content ? { content } : {}) },
        };
      }
      const parts = [`Found ${results.length} path${results.length === 1 ? "" : "s"} matching “${args.query}” under ${root}.`];
      if (content) parts.push(`${content.matches.length} content match${content.matches.length === 1 ? "" : "es"} for “${content.contains}” across ${content.scannedFiles} scanned text files${content.truncated ? " (truncated)" : ""}.`);
      return complete(
        parts.join(" "),
        { query: args.query, directory: root, results, source, ...(content ? { content } : {}), noResults: results.length === 0 && contentCount === 0 },
        { verified: true, source, ...(content ? { contentScannedFiles: content.scannedFiles } : {}) },
      );
    },
  };

  function makeNoResults(root: string, query: string, source: string) {
    return {
      ok: true,
      status: "complete" as const,
      summary: `No files matching “${query}” were found under ${root}.`,
      data: { query, directory: root, results: [], source, noResults: true },
      evidence: { verified: true, source, queryScopedTo: root },
      durationMs: 0,
    };
  }

  const fileRead: ToolDefinition<typeof readSchema> = {
    id: "file_read",
    title: "Read text file",
    description: "Read a UTF-8 text file from the user's allowed folders. Protected credential folders and secret-like files are blocked.",
    risk: "low",
    parameters: { type: "object", properties: { path: { type: "string", description: "File path." }, maxChars: { type: "integer", minimum: 100, maximum: 50000 } }, required: ["path"], additionalProperties: false },
    schema: readSchema,
    platforms: ["all"],
    timeoutMs: 8000,
    summarize: (args) => ({ title: "Read file", summary: `Read text from ${args.path}.` }),
    async execute(args) {
      let file: string;
      try {
        file = pathGuard.assertNotSensitive(args.path);
      } catch (error) {
        return blocked("path_blocked", (error as Error).message);
      }
      if (!existsSync(file)) return fail("file_not_found", `File not found: ${file}`);
      const stat = statSync(file);
      if (!stat.isFile()) return fail("not_a_file", `Not a regular file: ${file}`);
      if (stat.size > 5 * 1024 * 1024) return fail("file_too_large", "File is larger than the 5 MB read limit.");
      const buffer = readFileSync(file);
      if (buffer.subarray(0, Math.min(buffer.length, 4096)).includes(0)) return fail("binary_file", "File appears to be binary and cannot be read as text.");
      const text = buffer.toString("utf8");
      const maxChars = args.maxChars ?? 20000;
      const truncated = text.length > maxChars;
      return complete(
        `Read ${Math.min(text.length, maxChars)} character${Math.min(text.length, maxChars) === 1 ? "" : "s"} from ${basename(file)}${truncated ? " (truncated)" : ""}.`,
        { path: file, content: text.slice(0, maxChars), bytes: buffer.byteLength, truncated },
        { verified: true, source: "filesystem read", bytesRead: buffer.byteLength },
      );
    },
  };

  const fileCreate: ToolDefinition<typeof createSchema> = {
    id: "file_create",
    title: "Create text file",
    description: "Create a new UTF-8 text file and its parent folders. Refuses to overwrite an existing file; overwriting requires the separate approved file_write tool.",
    risk: "medium",
    parameters: { type: "object", properties: { path: { type: "string", description: "New file path." }, content: { type: "string", description: "Text content." } }, required: ["path", "content"], additionalProperties: false },
    schema: createSchema,
    platforms: ["all"],
    timeoutMs: 10000,
    summarize: (args) => ({ title: "Create file", summary: `Create ${args.path} (${humanSize(Buffer.byteLength(args.content))}).` }),
    async execute(args) {
      let file: string;
      try {
        file = pathGuard.assertNotSensitive(args.path);
      } catch (error) {
        return blocked("path_blocked", (error as Error).message);
      }
      if (existsSync(file)) return fail("file_exists", `A file or folder already exists at ${file}. Use file_write with approval to overwrite it.`, "blocked");
      try {
        mkdirSync(dirname(file), { recursive: true, mode: 0o755 });
        writeFileSync(file, args.content, { encoding: "utf8", mode: 0o600, flag: "wx" });
      } catch (error) {
        return fail("write_failed", `Could not create file: ${(error as Error).message}`);
      }
      if (!existsSync(file)) return fail("verification_failed", "The file was written, but its existence could not be verified.", "unverified");
      const readBack = readFileSync(file, "utf8");
      const verified = readBack === args.content;
      if (!verified) return fail("verification_failed", "The created file contents did not match the requested content.", "unverified", { path: file });
      return complete(`Created ${file} (${humanSize(Buffer.byteLength(args.content))}) and verified its contents.`, { path: file, bytes: Buffer.byteLength(args.content), verified: true }, { verified: true, verification: "read-back content matched", exists: true });
    },
  };

  const fileWrite: ToolDefinition<typeof writeSchema> = {
    id: "file_write",
    title: "Write or overwrite file",
    description: "Create or overwrite a UTF-8 text file. This is a high-risk action because it can replace existing content and always needs explicit approval.",
    risk: "high",
    requiresApproval: true,
    parameters: { type: "object", properties: { path: { type: "string", description: "File path to write." }, content: { type: "string", description: "New text content." } }, required: ["path", "content"], additionalProperties: false },
    schema: writeSchema,
    platforms: ["all"],
    timeoutMs: 10000,
    summarize: (args) => ({ title: "Overwrite file", summary: `Overwrite ${args.path} with ${humanSize(Buffer.byteLength(args.content))} of new content.` }),
    async execute(args) {
      let file: string;
      try {
        file = pathGuard.assertNotSensitive(args.path);
      } catch (error) {
        return blocked("path_blocked", (error as Error).message);
      }
      const existed = existsSync(file);
      try {
        mkdirSync(dirname(file), { recursive: true, mode: 0o755 });
        writeFileSync(file, args.content, { encoding: "utf8", mode: 0o600 });
      } catch (error) {
        return fail("write_failed", `Could not write file: ${(error as Error).message}`);
      }
      const readBack = readFileSync(file, "utf8");
      if (readBack !== args.content) return fail("verification_failed", "The written contents did not match the requested content.", "unverified", { path: file });
      return complete(`${existed ? "Overwrote" : "Created"} ${file} and verified its contents.`, { path: file, bytes: Buffer.byteLength(args.content), overwrote: existed, verified: true }, { verified: true, verification: "read-back content matched" });
    },
  };

  const fileMove: ToolDefinition<typeof moveSchema> = {
    id: "file_move",
    title: "Move or rename file",
    description: "Move or rename a file or folder to a new path inside the allowed user folders. Refuses to overwrite an existing destination.",
    risk: "medium",
    parameters: { type: "object", properties: { source: { type: "string" }, destination: { type: "string" } }, required: ["source", "destination"], additionalProperties: false },
    schema: moveSchema,
    platforms: ["all"],
    timeoutMs: 12000,
    summarize: (args) => ({ title: "Move file", summary: `Move ${args.source} → ${args.destination}.` }),
    async execute(args) {
      let source: string;
      let destination: string;
      try {
        source = pathGuard.assertNotSensitive(args.source);
        destination = pathGuard.assertNotSensitive(args.destination);
      } catch (error) {
        return blocked("path_blocked", (error as Error).message);
      }
      if (!existsSync(source)) return fail("file_not_found", `Source not found: ${source}`);
      if (existsSync(destination)) return fail("destination_exists", `Destination already exists: ${destination}`);
      if (source === destination) return fail("same_path", "Source and destination are the same path.");
      try {
        if (!existsSync(dirname(destination))) mkdirSync(dirname(destination), { recursive: true, mode: 0o755 });
        try {
          renameSync(source, destination);
        } catch {
          copyFileSync(source, destination);
          rmSync(source, { recursive: true, force: false });
        }
      } catch (error) {
        return fail("move_failed", `Could not move item: ${(error as Error).message}`);
      }
      const verified = existsSync(destination) && !existsSync(source);
      if (!verified) return fail("verification_failed", "The move could not be fully verified.", "unverified", { source, destination });
      return complete(`Moved ${source} to ${destination} and verified the result.`, { source, destination, verified: true }, { verified: true, sourceGone: true, destinationExists: true });
    },
  };

  const fileDelete: ToolDefinition<typeof deleteSchema> = {
    id: "file_delete",
    title: "Delete file or folder",
    description: "Delete a file or folder. High-risk and irreversible; always requires one-time approval. Root folders, the home folder, and protected folders are refused.",
    risk: "high",
    requiresApproval: true,
    parameters: { type: "object", properties: { path: { type: "string" }, recursive: { type: "boolean", description: "Required to delete a non-empty folder." } }, required: ["path"], additionalProperties: false },
    schema: deleteSchema,
    platforms: ["all"],
    timeoutMs: 12000,
    summarize: (args) => ({ title: "Delete item", summary: `Delete ${args.path}${args.recursive ? " recursively" : ""}. This cannot be undone.` }),
    async execute(args) {
      let target: string;
      try {
        target = pathGuard.assertNotSensitive(args.path);
      } catch (error) {
        return blocked("path_blocked", (error as Error).message);
      }
      if (!existsSync(target)) return fail("file_not_found", `Item not found: ${target}`);
      const roots = [pathGuard.getHome(), ...pathGuard.allowedRoots()];
      if (roots.includes(target) || target === dirname(target)) return blocked("protected_path", "Refusing to delete a root or home folder.");
      const rel = relative(pathGuard.getHome(), target);
      if (!rel || rel.startsWith("..")) return blocked("protected_path", "Refusing to delete outside the home folder.");
      const parts = rel.split(sep);
      if (parts.length === 1 && ["Desktop", "Documents", "Downloads", "Library", "Pictures", "Movies", "Music", "Public"].includes(parts[0] ?? "")) {
        return blocked("protected_path", "Refusing to delete a top-level user folder.");
      }
      let stat;
      try {
        stat = lstatSync(target);
      } catch (error) {
        return fail("stat_failed", (error as Error).message);
      }
      try {
        if (stat.isDirectory()) {
          if (args.recursive) rmSync(target, { recursive: true, force: false });
          else rmdirSync(target);
        } else {
          unlinkSync(target);
        }
      } catch (error) {
        return fail("delete_failed", `Could not delete item: ${(error as Error).message}. A non-empty folder needs recursive=true.`);
      }
      if (existsSync(target)) return fail("verification_failed", "The delete command ran, but the item still exists.", "unverified");
      return complete(`Deleted ${target} and verified it no longer exists.`, { path: target, deleted: true, verified: true }, { verified: true, existsAfter: false });
    },
  };

  const directoryCreate: ToolDefinition<typeof directoryCreateSchema> = {
    id: "directory_create",
    title: "Create folder",
    description: "Create a folder (and missing parents) inside the user's allowed folders, then verify that it exists as a directory.",
    risk: "medium",
    parameters: { type: "object", properties: { path: { type: "string", description: "New folder path." } }, required: ["path"], additionalProperties: false },
    schema: directoryCreateSchema,
    platforms: ["all"],
    timeoutMs: 8000,
    summarize: (args) => ({ title: "Create folder", summary: `Create folder ${args.path}.` }),
    async execute(args) {
      let dir: string;
      try {
        dir = pathGuard.assertNotSensitive(args.path);
      } catch (error) {
        return blocked("path_blocked", (error as Error).message);
      }
      if (existsSync(dir)) {
        return statSync(dir).isDirectory()
          ? complete(`Folder already exists: ${dir}.`, { path: dir, created: false, existed: true, verified: true }, { verified: true, isDirectory: true })
          : fail("file_exists", `A file already exists at ${dir}.`, "blocked");
      }
      try {
        mkdirSync(dir, { recursive: true, mode: 0o755 });
      } catch (error) {
        return fail("mkdir_failed", `Could not create folder: ${(error as Error).message}`);
      }
      if (!existsSync(dir) || !statSync(dir).isDirectory()) return fail("verification_failed", "The folder could not be verified after creation.", "unverified");
      return complete(`Created folder ${dir} and verified it exists.`, { path: dir, created: true, verified: true }, { verified: true, isDirectory: true });
    },
  };

  function writeVerifiedText(file: string, content: string, label: string) {
    if (existsSync(file)) return fail("file_exists", `A file or folder already exists at ${file}. Choose a new path or use file_write with approval to overwrite it.`, "blocked");
    try {
      mkdirSync(dirname(file), { recursive: true, mode: 0o755 });
      writeFileSync(file, content, { encoding: "utf8", mode: 0o600, flag: "wx" });
    } catch (error) {
      return fail("write_failed", `Could not create ${label}: ${(error as Error).message}`);
    }
    let readBack: string;
    try {
      readBack = readFileSync(file, "utf8");
    } catch (error) {
      return fail("verification_failed", `The ${label} was written, but it could not be read back: ${(error as Error).message}`, "unverified");
    }
    if (readBack !== content) return fail("verification_failed", `The created ${label} contents did not match the requested content.`, "unverified", { path: file });
    return complete(`Created ${label} ${file} (${humanSize(Buffer.byteLength(content))}) and verified its contents.`, { path: file, bytes: Buffer.byteLength(content), verified: true }, { verified: true, verification: "read-back content matched", exists: true });
  }

  const documentCreate: ToolDefinition<typeof documentCreateSchema> = {
    id: "document_create",
    title: "Create document",
    description: "Create a new Markdown or plain-text document (for example notes, reports, or summaries) and verify its contents. Refuses to overwrite existing files.",
    risk: "medium",
    parameters: {
      type: "object",
      properties: {
        path: { type: "string", description: "New document path, for example ~/Documents/research-summary.md." },
        title: { type: "string", description: "Optional document title; Markdown documents get a level-one heading." },
        content: { type: "string", description: "Document body." },
        format: { type: "string", enum: ["markdown", "text"] },
      },
      required: ["path", "content"],
      additionalProperties: false,
    },
    schema: documentCreateSchema,
    platforms: ["all"],
    timeoutMs: 10000,
    summarize: (args) => ({ title: "Create document", summary: `Create ${args.format === "text" ? "text" : "Markdown"} document ${args.path} (${humanSize(Buffer.byteLength(args.content))}).` }),
    async execute(args) {
      let file: string;
      try {
        file = pathGuard.assertNotSensitive(args.path);
      } catch (error) {
        return blocked("path_blocked", (error as Error).message);
      }
      if (args.format === "text" && /\.md$/i.test(file)) return fail("invalid_arguments", "A .md path cannot use format=text. Use markdown or choose a .txt path.");
      const content = buildDocument(args.title, args.content, args.format ?? "markdown");
      const result = writeVerifiedText(file, content, "document");
      return result.ok ? complete(result.summary, { ...(result.data as Record<string, unknown>), title: args.title, format: args.format ?? "markdown" }, result.evidence) : result;
    },
  };

  const spreadsheetCreate: ToolDefinition<typeof spreadsheetCreateSchema> = {
    id: "spreadsheet_create",
    title: "Create CSV spreadsheet",
    description: "Create a CSV spreadsheet with a header row and typed rows, then verify the written file. Refuses to overwrite existing files. Suitable for Excel, Numbers, and Google Sheets.",
    risk: "medium",
    parameters: {
      type: "object",
      properties: {
        path: { type: "string", description: "New .csv file path." },
        columns: { type: "array", items: { type: "string" }, description: "Header labels." },
        rows: { type: "array", items: { type: "array" }, description: "Rows of cell values; each row must match the columns length." },
        delimiter: { type: "string", enum: [",", ";", "\t"], description: "Optional delimiter. Default is comma." },
      },
      required: ["path", "columns", "rows"],
      additionalProperties: false,
    },
    schema: spreadsheetCreateSchema,
    platforms: ["all"],
    timeoutMs: 10000,
    summarize: (args) => ({ title: "Create spreadsheet", summary: `Create CSV ${args.path} with ${args.columns.length} columns and ${args.rows.length} rows.` }),
    async execute(args) {
      let file: string;
      try {
        file = pathGuard.assertNotSensitive(args.path);
      } catch (error) {
        return blocked("path_blocked", (error as Error).message);
      }
      const content = buildCsv(args.columns, args.rows, args.delimiter ?? ",");
      const result = writeVerifiedText(file, content, "CSV spreadsheet");
      return result.ok ? complete(result.summary, { ...(result.data as Record<string, unknown>), columns: args.columns.length, rows: args.rows.length }, result.evidence) : result;
    },
  };

  const fileOrganize: ToolDefinition<typeof organizeSchema> = {
    id: "file_organize",
    title: "Organize files into folders",
    description: "Move one or more files into destination folders in a single verified batch. Always requires approval. Preflights every source and destination first so partial moves are avoided when possible; reports per-item evidence.",
    risk: "medium",
    requiresApproval: true,
    parameters: {
      type: "object",
      properties: {
        moves: {
          type: "array",
          minItems: 1,
          maxItems: 50,
          items: {
            type: "object",
            properties: { source: { type: "string" }, destinationFolder: { type: "string" } },
            required: ["source", "destinationFolder"],
            additionalProperties: false,
          },
          description: "Source files and the folder each should move into.",
        },
      },
      required: ["moves"],
      additionalProperties: false,
    },
    schema: organizeSchema,
    platforms: ["all"],
    timeoutMs: 30000,
    summarize: (args) => ({ title: "Organize files", summary: `Move ${args.moves.length} file${args.moves.length === 1 ? "" : "s"} into destination folders.` }),
    async execute(args) {
      const plan: Array<{ source: string; destination: string; folder: string }> = [];
      const problems: string[] = [];
      const plannedSources = new Set<string>();
      const plannedDestinations = new Set<string>();
      for (const move of args.moves) {
        try {
          const source = pathGuard.assertNotSensitive(move.source);
          const folder = pathGuard.assertNotSensitive(move.destinationFolder);
          if (!existsSync(source)) { problems.push(`Source not found: ${source}`); continue; }
          const stat = lstatSync(source);
          if (!stat.isFile()) { problems.push(`Not a regular file: ${source}`); continue; }
          if (existsSync(folder) && !statSync(folder).isDirectory()) { problems.push(`Destination folder is a file: ${folder}`); continue; }
          const destination = join(folder, basename(source));
          if (plannedSources.has(source)) { problems.push(`Source listed more than once: ${source}`); continue; }
          if (existsSync(destination) || plannedDestinations.has(destination)) { problems.push(`Destination already exists or is used twice: ${destination}`); continue; }
          plannedSources.add(source);
          plannedDestinations.add(destination);
          plan.push({ source, destination, folder });
        } catch (error) {
          problems.push((error as Error).message);
        }
      }
      if (problems.length > 0) return blocked("organize_preflight_failed", `Nothing was moved. ${problems.slice(0, 5).join(" | ")}`);
      const results: Array<{ source: string; destination: string; ok: boolean; detail?: string }> = [];
      for (const item of plan) {
        try {
          mkdirSync(item.folder, { recursive: true, mode: 0o755 });
          try {
            renameSync(item.source, item.destination);
          } catch {
            copyFileSync(item.source, item.destination);
            unlinkSync(item.source);
          }
          const ok = existsSync(item.destination) && !existsSync(item.source);
          results.push({ source: item.source, destination: item.destination, ok, detail: ok ? "moved and verified" : "verification failed" });
        } catch (error) {
          results.push({ source: item.source, destination: item.destination, ok: false, detail: (error as Error).message });
        }
      }
      const succeeded = results.filter((item) => item.ok);
      const failed = results.filter((item) => !item.ok);
      if (failed.length === 0) {
        return complete(`Moved and verified ${succeeded.length} file${succeeded.length === 1 ? "" : "s"}.`, { moved: succeeded, failed: [], verified: true }, { verified: true, count: succeeded.length });
      }
      if (succeeded.length > 0) {
        return { ok: true, status: "partial", summary: `Moved ${succeeded.length} of ${results.length} files; ${failed.length} failed: ${failed.map((item) => item.detail).slice(0, 3).join("; ")}`, data: { moved: succeeded, failed }, evidence: { verified: false, movedCount: succeeded.length, failedCount: failed.length }, error: { code: "organize_partial", message: "Some files could not be moved." }, durationMs: 0 };
      }
      return fail("organize_failed", `No files were moved: ${failed.map((item) => item.detail).slice(0, 3).join("; ")}`, "failed", { moved: [], failed });
    },
  };

  registry.register(fileList);
  registry.register(fileSearch);
  registry.register(fileRead);
  registry.register(fileCreate);
  registry.register(fileWrite);
  registry.register(fileMove);
  registry.register(fileDelete);
  registry.register(directoryCreate);
  registry.register(documentCreate);
  registry.register(spreadsheetCreate);
  registry.register(fileOrganize);
}
