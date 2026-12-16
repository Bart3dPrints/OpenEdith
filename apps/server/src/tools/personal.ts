import { z } from "zod";
import type { MemoryRecord } from "@openedith/contracts";
import type { MemoryService } from "../memory/service";
import type { AppDatabase } from "../storage/database";
import type { EventBus } from "../core/events";
import type { ToolDefinition, ToolRegistry } from "./types";
import { blocked, complete, fail } from "./types";

export function registerPersonalTools(registry: ToolRegistry, deps: { memory: MemoryService; db: AppDatabase; events: EventBus }): void {
  const saveSchema = z.object({ content: z.string().trim().min(2).max(2000), kind: z.enum(["fact", "preference", "task_context"]).optional() }).strict();
  const listSchema = z.object({ query: z.string().trim().max(300).optional(), kind: z.enum(["fact", "preference", "task_context", "summary"]).optional(), limit: z.number().int().min(1).max(50).optional() }).strict();
  const forgetSchema = z.object({ id: z.string().uuid().optional(), query: z.string().trim().min(1).max(500).optional() }).strict().refine((value) => Boolean(value.id || value.query), { message: "Provide an id or query" });
  const reminderSchema = z.object({ title: z.string().trim().min(1).max(160), dueAt: z.string().trim().min(1).max(80) }).strict();
  const tasksListSchema = z.object({}).strict();

  const memorySave: ToolDefinition<typeof saveSchema> = {
    id: "memory_save",
    title: "Save memory",
    description: "Save an explicit user fact or preference to persistent local memory. Use only when the user asks you to remember something. Secrets are rejected.",
    risk: "low",
    parameters: { type: "object", properties: { content: { type: "string", description: "The fact or preference to save." }, kind: { type: "string", enum: ["fact", "preference", "task_context"] } }, required: ["content"], additionalProperties: false },
    schema: saveSchema,
    platforms: ["all"],
    timeoutMs: 4000,
    summarize: (args) => ({ title: "Save memory", summary: `Save memory: ${args.content.slice(0, 140)}` }),
    async execute(args) {
      try {
        const saved = deps.memory.remember(args.content, args.kind ?? "fact", "explicit");
        return complete(`Saved to memory (${saved.kind}): ${saved.content}`, { memory: saved, verified: true }, { verified: true, memoryId: saved.id });
      } catch (error) {
        const code = (error as { code?: string }).code ?? "memory_save_failed";
        const message = (error as Error).message;
        return code === "memory_disabled" || code === "sensitive_memory_rejected" ? blocked(code, message) : fail(code, message);
      }
    },
  };

  const memoryList: ToolDefinition<typeof listSchema> = {
    id: "memory_list",
    title: "List saved memories",
    description: "List or search the user's saved local memories.",
    risk: "low",
    parameters: { type: "object", properties: { query: { type: "string" }, kind: { type: "string", enum: ["fact", "preference", "task_context", "summary"] }, limit: { type: "integer", minimum: 1, maximum: 50 } }, additionalProperties: false },
    schema: listSchema,
    platforms: ["all"],
    timeoutMs: 4000,
    summarize: (args) => ({ title: "List memories", summary: args.query ? `Search saved memories for “${args.query}”.` : "List saved memories." }),
    async execute(args) {
      const memories = deps.memory.list({ q: args.query, kind: args.kind, limit: args.limit ?? 20 });
      return complete(memories.length ? `Found ${memories.length} saved memor${memories.length === 1 ? "y" : "ies"}.` : "No saved memories matched.", { memories, enabled: deps.memory.isEnabled(), verified: true }, { verified: true, count: memories.length });
    },
  };

  const memoryForget: ToolDefinition<typeof forgetSchema> = {
    id: "memory_forget",
    title: "Delete saved memory",
    description: "Delete a saved memory by id or matching text. This is a medium-risk irreversible action. Only use when the user explicitly asks to forget something.",
    risk: "medium",
    parameters: { type: "object", properties: { id: { type: "string" }, query: { type: "string" } }, additionalProperties: false },
    schema: forgetSchema,
    platforms: ["all"],
    timeoutMs: 4000,
    summarize: (args) => ({ title: "Forget memory", summary: args.id ? `Delete saved memory ${args.id}.` : `Delete saved memories matching “${args.query}”.` }),
    async execute(args) {
      if (args.id) {
        const existing = deps.db.getMemory(args.id);
        if (!existing) return fail("memory_not_found", "No saved memory has that id.");
        const deleted = deps.memory.delete(args.id);
        const verified = deleted && deps.db.getMemory(args.id) === null;
        return verified ? complete(`Deleted memory: “${existing.content}”.`, { deleted: 1, verified: true }, { verified: true, existsAfter: false }) : fail("verification_failed", "The memory delete could not be verified.", "unverified");
      }
      const query = args.query!;
      const matches = deps.memory.list({ q: query, limit: 50 });
      let deleted = 0;
      for (const match of matches) if (deps.memory.delete(match.id)) deleted++;
      if (deleted === 0) return fail("memory_not_found", `No saved memory matched “${query}”. Nothing was deleted.`);
      return complete(`Deleted ${deleted} matching saved memor${deleted === 1 ? "y" : "ies"}.`, { deleted, verified: true }, { verified: true, deleted });
    },
  };

  const reminderCreate: ToolDefinition<typeof reminderSchema> = {
    id: "reminder_create",
    title: "Create reminder",
    description: "Create a local reminder. OpenEdith shows a silent in-app notification at the due time while it is running.",
    risk: "low",
    parameters: { type: "object", properties: { title: { type: "string" }, dueAt: { type: "string", description: "ISO 8601 date-time with timezone." } }, required: ["title", "dueAt"], additionalProperties: false },
    schema: reminderSchema,
    platforms: ["all"],
    timeoutMs: 4000,
    summarize: (args) => ({ title: "Create reminder", summary: `Remind the user: “${args.title}” at ${args.dueAt}.` }),
    async execute(args) {
      const due = Date.parse(args.dueAt);
      if (!Number.isFinite(due)) return fail("invalid_due_time", "dueAt must be a valid ISO 8601 date-time.");
      if (due <= Date.now()) return fail("due_time_in_past", "The reminder time must be in the future.");
      const task = deps.db.createTask({ kind: "reminder", title: args.title, dueAt: new Date(due).toISOString() });
      const stored = deps.db.getTask(task.id);
      if (!stored) return fail("verification_failed", "The reminder was created, but it could not be read back.", "unverified");
      deps.events.emit("task.updated", { taskId: stored.id, status: stored.status });
      return complete(`Reminder created for ${stored.dueAt}: “${stored.title}”.`, { task: stored, verified: true }, { verified: true, taskId: stored.id });
    },
  };

  const tasksList: ToolDefinition<typeof tasksListSchema> = {
    id: "tasks_list",
    title: "List tasks and reminders",
    description: "List pending, completed, and failed local reminders and background tasks.",
    risk: "low",
    parameters: { type: "object", properties: {}, additionalProperties: false },
    schema: tasksListSchema,
    platforms: ["all"],
    timeoutMs: 4000,
    summarize: () => ({ title: "List tasks", summary: "List scheduled reminders and tasks." }),
    async execute() {
      const tasks = deps.db.listTasks(50);
      return complete(tasks.length ? `${tasks.length} task${tasks.length === 1 ? "" : "s"} found.` : "No tasks are stored.", { tasks, verified: true }, { verified: true, count: tasks.length });
    },
  };

  const taskCancelSchema = z.object({ id: z.string().trim().min(1).max(120) }).strict();
  const taskCancel: ToolDefinition<typeof taskCancelSchema> = {
    id: "task_cancel",
    title: "Cancel task or reminder",
    description: "Cancel a pending, paused, or running local reminder/background task by id. Completed, failed, or already-cancelled tasks are not changed.",
    risk: "low",
    parameters: { type: "object", properties: { id: { type: "string", description: "Task id from tasks_list." } }, required: ["id"], additionalProperties: false },
    schema: taskCancelSchema,
    platforms: ["all"],
    timeoutMs: 4000,
    summarize: (args) => ({ title: "Cancel task", summary: `Cancel local task ${args.id}.` }),
    async execute(args) {
      const existing = deps.db.getTask(args.id);
      if (!existing) return fail("task_not_found", `No local task has id ${args.id}.`);
      if (existing.status === "completed" || existing.status === "failed" || existing.status === "cancelled") {
        return fail("task_not_cancellable", `Task ${args.id} is already ${existing.status} and was not changed.`);
      }
      const updated = deps.db.updateTask(args.id, { status: "cancelled" });
      if (!updated) return fail("verification_failed", "The task cancel could not be verified.", "unverified");
      const verified = deps.db.getTask(args.id)?.status === "cancelled";
      if (!verified) return fail("verification_failed", "The task was not marked cancelled.", "unverified");
      deps.events.emit("task.updated", { taskId: updated.id, status: "cancelled" });
      return complete(`Cancelled local task “${updated.title}” (${updated.id}).`, { task: updated, verified: true }, { verified: true, statusAfter: "cancelled" });
    },
  };

  registry.register(memorySave);
  registry.register(memoryList);
  registry.register(memoryForget);
  registry.register(reminderCreate);
  registry.register(tasksList);
  registry.register(taskCancel);
  void (undefined as unknown as MemoryRecord);
}
