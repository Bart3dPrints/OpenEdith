import { appendFileSync, existsSync, mkdirSync, renameSync, statSync } from "node:fs";
import { join } from "node:path";
import { APP_VERSION } from "@openedith/contracts";
import { AgentRuntime } from "./agent/runtime";
import { ToolExecutor } from "./agent/executor";
import { handleRequest, type ApiContext } from "./api/handler";
import { CapabilityService } from "./capabilities";
import { appPaths, ensureDataDir, loadConfig, type AppConfig, type AppPaths } from "./config";
import { ConversationMachine } from "./conversation/machine";
import { ConversationService } from "./conversation/service";
import { SystemClock, type Clock } from "./core/clock";
import { EventBus } from "./core/events";
import { JsonLogger, type Logger } from "./core/logger";
import { CalendarService } from "./integrations/calendar";
import { EmailService } from "./integrations/email/service";
import { OAuthService } from "./integrations/oauth";
import { BackgroundScheduler } from "./integrations/scheduler";
import { MemoryService } from "./memory/service";
import { ProviderRegistry } from "./providers/registry";
import { ModelRouter } from "./providers/router";
import { AuthService } from "./security/auth";
import { PathGuard } from "./security/paths";
import { ApprovalManager, PermissionManager } from "./security/permissions";
import { createSecretStore, type SecretStore } from "./security/secrets";
import { SettingsService } from "./settings/service";
import { AppDatabase } from "./storage/database";
import { computeStatus, type StatusDeps } from "./status";
import { registerBuiltinTools } from "./tools/index";
import { ToolRegistry } from "./tools/registry";
import { AudioOutputGuard } from "./voice/guard";
import { SpeechOutputService } from "./voice/output";
import { SpeechToTextService } from "./voice/stt";
import { TextToSpeechService } from "./voice/tts";
import { WakeDetector } from "./voice/wake";

export interface CreateAppOptions {
  env?: NodeJS.ProcessEnv;
  dataDir?: string;
  homeDir?: string;
  dbPath?: string;
  port?: number;
  fetchImpl?: typeof fetch;
  clock?: Clock;
  logger?: Logger;
  secrets?: SecretStore;
  /** Tests using FakeClock can disable automatic scheduler ticks in start(). */
  startScheduler?: boolean;
}

export interface AppInstance {
  config: AppConfig;
  paths: AppPaths;
  logger: Logger;
  services: {
    events: EventBus;
    db: AppDatabase;
    secrets: SecretStore;
    settings: SettingsService;
    auth: AuthService;
    guard: AudioOutputGuard;
    approvals: ApprovalManager;
    permissions: PermissionManager;
    providerRegistry: ProviderRegistry;
    router: ModelRouter;
    memory: MemoryService;
    wakeDetector: WakeDetector;
    stt: SpeechToTextService;
    tts: TextToSpeechService;
    speechOutput: SpeechOutputService;
    capabilities: CapabilityService;
    oauth: OAuthService;
    email: EmailService;
    calendar: CalendarService;
    registry: ToolRegistry;
    executor: ToolExecutor;
    runtime: AgentRuntime;
    machine: ConversationMachine;
    conversation: ConversationService;
    scheduler: BackgroundScheduler;
    status: StatusDeps;
  };
  fetch: (request: Request) => Promise<Response>;
  start(portOverride?: number): Promise<{ port: number; url: string }>;
  close(): Promise<void>;
}

function fileLogger(paths: AppPaths, verbose: boolean, fallback?: Logger): Logger {
  if (fallback) return fallback;
  const logFile = join(paths.logDir, "backend.log");
  // Simple one-generation rotation so logs stay bounded.
  try {
    if (existsSync(logFile) && statSync(logFile).size > 5 * 1024 * 1024) renameSync(logFile, `${logFile}.1`);
  } catch {
    // Best effort; logging must not block startup.
  }
  const sink = (line: string) => {
    try {
      process.stderr.write(`${line}\n`);
    } catch {
      // Ignore closed stderr.
    }
    try {
      appendFileSync(logFile, `${line}\n`, { encoding: "utf8", mode: 0o600 });
    } catch {
      // Ignore log write failures.
    }
  };
  const logger = new JsonLogger(sink, "openedith");
  if ("setVerbose" in logger && typeof (logger as JsonLogger).setVerbose === "function") (logger as JsonLogger).setVerbose(verbose);
  return logger;
}

export async function createApp(options: CreateAppOptions = {}): Promise<AppInstance> {
  const env = options.env ?? process.env;
  const config = loadConfig(env);
  if (typeof options.port === "number") {
    config.port = options.port;
    if (options.port > 0) {
      for (const origin of [`http://127.0.0.1:${options.port}`, `http://localhost:${options.port}`]) {
        if (!config.allowedOrigins.includes(origin)) config.allowedOrigins.push(origin);
      }
    }
  }
  if (options.dataDir) config.dataDir = options.dataDir;
  if (options.homeDir) config.homeDir = options.homeDir;
  const paths = appPaths(config.dataDir);
  if (config.dataDir !== ":memory:") {
    ensureDataDir(config.dataDir);
    for (const dir of [paths.logDir, paths.screenshotsDir, paths.ttsCacheDir]) {
      if (!existsSync(dir)) mkdirSync(dir, { recursive: true, mode: 0o700 });
    }
  }
  const logger = fileLogger(paths, config.logLevel === "debug", options.logger);
  const clock = options.clock ?? new SystemClock();
  const events = new EventBus();
  const db = new AppDatabase(options.dbPath ?? paths.databaseFile);
  const secrets = options.secrets ?? createSecretStore({ dataDir: config.dataDir, platform: config.platform, env, logger: logger as JsonLogger });
  const settings = new SettingsService(paths.settingsFile, events, logger);
  settings.load();
  const auth = new AuthService(paths.tokenFile, clock, config.allowedOrigins);
  // Development build mission: audio playback is always blocked while devMode is true.
  const guard = new AudioOutputGuard(config.devMode || config.env === "test", config.allowAudibleOutputEnv);
  const pathGuard = new PathGuard({ homeDir: config.homeDir, appDataDir: config.dataDir });
  const approvals = new ApprovalManager(clock, events, db, logger);
  const permissions = new PermissionManager(settings, approvals, db, clock);
  const providerRegistry = new ProviderRegistry(secrets, env, options.fetchImpl ?? fetch, clock, logger);
  const router = new ModelRouter(providerRegistry, clock, logger);
  const memory = new MemoryService(db, settings, logger);
  const wakeDetector = new WakeDetector(events);
  const stt = new SpeechToTextService({ secrets, settings, env, fetchImpl: options.fetchImpl });
  const tts = new TextToSpeechService({
    secrets,
    settings,
    guard,
    cacheDir: paths.ttsCacheDir,
    env,
    fetchImpl: options.fetchImpl,
  });
  const oauth = new OAuthService(secrets, db, { port: config.port, env, fetchImpl: options.fetchImpl });
  const email = new EmailService(db, oauth, secrets, { fixtures: config.fixtureMode, fetchImpl: options.fetchImpl, logger });
  const calendar = new CalendarService(db, oauth, options.fetchImpl ?? fetch);

  const registry = new ToolRegistry();
  registerBuiltinTools({
    registry,
    pathGuard,
    screenshotsDir: paths.screenshotsDir,
    secrets,
    env,
    db,
    memory,
    events,
    email,
    calendar,
  });
  const executor = new ToolExecutor(registry, permissions, settings, db, clock, logger);
  const runtime = new AgentRuntime({ router, registry, executor, settings, memory, events, logger });
  const machine = new ConversationMachine(clock, events, settings, logger);
  const conversation = new ConversationService({
    machine,
    db,
    settings,
    memory,
    runtime,
    approvals,
    stt,
    wakeDetector,
    events,
    clock,
    logger,
    guard,
  });
  conversation.init();
  // Production speech pipeline: synthesis files are submitted to a guarded queue.
  // In development the hard guard blocks every playback attempt, so nothing is audible.
  const speechOutput = new SpeechOutputService({ guard, settings, events, tts, clock, logger });
  const capabilities = new CapabilityService({
    platform: config.platform,
    settings,
    guard,
    providerRegistry,
    stt,
    tts,
    email,
    secrets,
    registry,
    clock,
    env,
  });
  const scheduler = new BackgroundScheduler({ db, settings, email, events, clock, logger });
  const status: StatusDeps = {
    config,
    machine,
    conversation,
    settings,
    permissions,
    providerRegistry,
    guard,
    stt,
    tts,
    executor,
  };
  const apiContext: ApiContext = {
    config,
    clock,
    logger,
    events,
    db,
    secrets,
    auth,
    settings,
    memory,
    guard,
    stt,
    tts,
    speechOutput,
    capabilities,
    wakeDetector,
    oauth,
    email,
    calendar,
    registry,
    executor,
    machine,
    conversation,
    approvals,
    permissions,
    providerRegistry,
    router,
    scheduler,
    status,
  };

  let server: ReturnType<typeof Bun.serve> | null = null;
  let closed = false;
  let started = false;

  const instance: AppInstance = {
    config,
    paths,
    logger,
    services: {
      events,
      db,
      secrets,
      settings,
      auth,
      guard,
      approvals,
      permissions,
      providerRegistry,
      router,
      memory,
      wakeDetector,
      stt,
      tts,
      speechOutput,
      capabilities,
      oauth,
      email,
      calendar,
      registry,
      executor,
      runtime,
      machine,
      conversation,
      scheduler,
      status,
    },
    fetch: (request: Request) => handleRequest(request, apiContext),
    async start(portOverride?: number) {
      if (started && server) return { port: server.port ?? config.port, url: `http://${config.host}:${server.port ?? config.port}` };
      const requestedPort = portOverride ?? config.port;
      server = Bun.serve({
        hostname: config.host,
        port: requestedPort,
        // Reasoning models and multi-step tool loops can stay quiet for longer than Bun's 10s default.
        idleTimeout: 120,
        fetch: (request) => handleRequest(request, apiContext),
        error(error) {
          logger.error("unhandled server error", { message: (error as Error).message.slice(0, 200) });
          return new Response(JSON.stringify({ error: { code: "internal_error", message: "Internal server error." } }), {
            status: 500,
            headers: { "Content-Type": "application/json; charset=utf-8" },
          });
        },
      });
      const boundPort = server.port ?? requestedPort;
      config.port = boundPort;
      oauth.setPort(boundPort);
      if (boundPort > 0) {
        for (const origin of [`http://127.0.0.1:${boundPort}`, `http://localhost:${boundPort}`]) {
          if (!config.allowedOrigins.includes(origin)) config.allowedOrigins.push(origin);
        }
      }
      started = true;
      if (options.startScheduler !== false) scheduler.start();
      logger.info("backend started", { host: config.host, port: boundPort, env: config.env, devMode: config.devMode, version: APP_VERSION });
      return { port: boundPort, url: `http://${config.host}:${boundPort}` };
    },
    async close() {
      if (closed) return;
      closed = true;
      try {
        scheduler.stop();
      } catch {
        // Continue closing.
      }
      try {
        approvals.cancelAll("shutdown");
      } catch {
        // Continue closing.
      }
      try {
        speechOutput.cancel();
      } catch {
        // Continue closing.
      }
      try {
        conversation.cancelActive();
      } catch {
        // Continue closing.
      }
      try {
        conversation.dispose();
      } catch {
        // Continue closing.
      }
      try {
        machine.dispose();
      } catch {
        // Continue closing.
      }
      if (server) {
        try {
          server.stop(true);
        } catch {
          // Server may not be running.
        }
        server = null;
      }
      try {
        db.close();
      } catch {
        // Ignore double close.
      }
    },
  };
  return instance;
}

export async function createAndStart(options: CreateAppOptions = {}): Promise<{ app: AppInstance; url: string; port: number }> {
  const app = await createApp(options);
  const info = await app.start();
  return { app, url: info.url, port: info.port };
}

export async function getStatus(app: AppInstance) {
  return computeStatus(app.services.status);
}
