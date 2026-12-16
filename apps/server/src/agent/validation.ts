import { z } from "zod";

export const ToolResultSchema = z.object({
  ok: z.boolean(),
  status: z.enum(["complete", "partial", "blocked", "failed", "unverified"]),
  summary: z.string().max(4000),
  data: z.unknown().optional(),
  evidence: z.record(z.string(), z.unknown()).optional(),
  error: z.object({ code: z.string(), message: z.string(), retryable: z.boolean().optional() }).optional(),
  durationMs: z.number().nonnegative(),
});
