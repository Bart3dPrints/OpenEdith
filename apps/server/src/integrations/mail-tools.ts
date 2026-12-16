import { AppError } from "../core/errors";

export const MAIL_TOOL_IDS = ["email_search", "email_read", "calendar_upcoming"] as const;

export function isMailTool(id: string): boolean {
  return (MAIL_TOOL_IDS as readonly string[]).includes(id);
}

export function mailToolBlockedMessage(id: string): string {
  if (id === "calendar_upcoming") return "Calendar tools are not available because calendar integration is not configured.";
  return "Email tools are hidden from cloud models because “Share email content with cloud models” is disabled in settings. You can still use the Mail panel in Connections, or enable that setting and try again.";
}

export function asAppError(error: unknown): AppError {
  if (error instanceof AppError) return error;
  return new AppError("integration_error", error instanceof Error ? error.message : "Integration error", 502);
}
