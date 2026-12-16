export * from "./settings";
export * from "./types";

export interface PairRequest {
  code: string;
}

export interface ChatRequest {
  text: string;
  conversationId?: string;
  source?: "text" | "voice" | "followup";
}

export interface ChatStreamEvent {
  event: "state" | "delta" | "tool_start" | "tool_result" | "approval" | "turn_complete" | "error" | "status";
  data: Record<string, unknown>;
}

export interface MemoryQuery {
  q?: string;
  kind?: string;
  limit?: number;
}

export interface SettingsExport {
  app: string;
  exportedAt: string;
  settingsVersion: number;
  settings: unknown;
}

export interface DiagnosticReport {
  generatedAt: string;
  appVersion: string;
  platform: string;
  arch: string;
  versions: Record<string, string>;
  services: unknown;
  providers: unknown;
  settingsHealth: { valid: boolean; errors: string[] };
  audioGuard: unknown;
}
