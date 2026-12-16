import { redactValue, redactString } from "./redact";

export interface Logger {
  debug(message: string, meta?: Record<string, unknown>): void;
  info(message: string, meta?: Record<string, unknown>): void;
  warn(message: string, meta?: Record<string, unknown>): void;
  error(message: string, meta?: Record<string, unknown>): void;
}

type LogLevel = "debug" | "info" | "warn" | "error";
type LogSink = (line: string) => void;

const LEVELS: Record<LogLevel, number> = { debug: 10, info: 20, warn: 30, error: 40 };

export class JsonLogger implements Logger {
  private verbose = false;

  constructor(
    private readonly sink: LogSink = (line) => process.stderr.write(`${line}\n`),
    private readonly scope = "openedith",
  ) {}

  setVerbose(value: boolean): void {
    this.verbose = value;
  }

  debug(message: string, meta?: Record<string, unknown>): void {
    if (this.verbose) this.write("debug", message, meta);
  }
  info(message: string, meta?: Record<string, unknown>): void {
    this.write("info", message, meta);
  }
  warn(message: string, meta?: Record<string, unknown>): void {
    this.write("warn", message, meta);
  }
  error(message: string, meta?: Record<string, unknown>): void {
    this.write("error", message, meta);
  }

  child(scope: string): JsonLogger {
    return new JsonLogger(this.sink, `${this.scope}.${scope}`);
  }

  private write(level: LogLevel, message: string, meta?: Record<string, unknown>): void {
    if (LEVELS[level] < (this.verbose ? 10 : 20)) return;
    const entry: Record<string, unknown> = {
      time: new Date().toISOString(),
      level,
      scope: this.scope,
      msg: redactString(message),
    };
    if (meta) entry.meta = redactValue(meta);
    this.sink(JSON.stringify(entry));
  }
}

export class MemoryLogger implements Logger {
  lines: Array<{ level: LogLevel; message: string; meta?: Record<string, unknown> }> = [];
  debug(message: string, meta?: Record<string, unknown>) { this.lines.push({ level: "debug", message, meta }); }
  info(message: string, meta?: Record<string, unknown>) { this.lines.push({ level: "info", message, meta }); }
  warn(message: string, meta?: Record<string, unknown>) { this.lines.push({ level: "warn", message, meta }); }
  error(message: string, meta?: Record<string, unknown>) { this.lines.push({ level: "error", message, meta }); }
  child(): MemoryLogger { return this; }
}
