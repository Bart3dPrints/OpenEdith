import type { EventBus } from "../core/events";
import type { CalendarService } from "../integrations/calendar";
import type { EmailService } from "../integrations/email/service";
import type { MemoryService } from "../memory/service";
import type { SecretStore } from "../security/secrets";
import type { PathGuard } from "../security/paths";
import type { AppDatabase } from "../storage/database";
import { registerAppTools } from "./apps";
import { registerClipboardTools } from "./clipboard";
import { registerFileTools } from "./files";
import { registerMailTools } from "./integrations";
import { registerPersonalTools } from "./personal";
import { registerScreenTool } from "./screen";
import { registerShellTool } from "./shell";
import { registerSystemTools } from "./system";
import type { ToolRegistry } from "./registry";
import { registerWebTools } from "./web";

export interface BuiltinToolOptions {
  registry: ToolRegistry;
  pathGuard: PathGuard;
  screenshotsDir: string;
  secrets: SecretStore;
  env?: NodeJS.ProcessEnv;
  db: AppDatabase;
  memory: MemoryService;
  events: EventBus;
  email?: EmailService;
  calendar?: CalendarService;
}

export function registerBuiltinTools(options: BuiltinToolOptions): void {
  registerSystemTools(options.registry);
  registerAppTools(options.registry);
  registerFileTools(options.registry, options.pathGuard);
  registerClipboardTools(options.registry);
  registerScreenTool(options.registry, options.screenshotsDir);
  registerWebTools(options.registry, options.secrets, options.env);
  registerShellTool(options.registry, options.pathGuard);
  registerPersonalTools(options.registry, { memory: options.memory, db: options.db, events: options.events });
  registerMailTools(options.registry, { email: options.email, calendar: options.calendar });
}
