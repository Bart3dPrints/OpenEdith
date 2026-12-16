const SECRET_PATTERNS: RegExp[] = [
  /\b(sk-[A-Za-z0-9_-]{12,})\b/g,
  /\b(nvapi-[A-Za-z0-9_-]{8,})\b/g,
  /\b(gsk_[A-Za-z0-9_-]{8,})\b/g,
  /\b(xox[baprs]-[A-Za-z0-9-]{8,})\b/g,
  /\b(gh[pousr]_[A-Za-z0-9]{12,})\b/g,
  /\b(AIza[A-Za-z0-9_-]{20,})\b/g,
  /\b(Bearer\s+)[A-Za-z0-9._~+/=-]{8,}/gi,
  /\b((?:api[_-]?key|token|secret|password|authorization|refresh[_-]?token)["']?\s*[:=]\s*["']?)([^"'\s,;}]+)/gi,
];

const SENSITIVE_KEY = /(api[_-]?key|token|secret|password|authorization|cookie|credential|private[_-]?key)/i;

export function redactString(input: string): string {
  let output = input;
  for (const pattern of SECRET_PATTERNS) {
    output = output.replace(pattern, (...args: string[]) => {
      if (pattern.source.includes("Bearer")) return `${args[1]}[redacted]`;
      if (pattern.source.includes("?:") && args.length >= 3) return `${args[args.length - 3] ?? ""}[redacted]`;
      return "[redacted]";
    });
  }
  return output;
}

export function redactValue(value: unknown, depth = 0): unknown {
  if (depth > 6) return "[truncated]";
  if (typeof value === "string") return redactString(value);
  if (typeof value === "number" || typeof value === "boolean" || value === null) return value;
  if (value === undefined) return undefined;
  if (Array.isArray(value)) return value.slice(0, 80).map((item) => redactValue(item, depth + 1));
  if (typeof value === "object") {
    const result: Record<string, unknown> = {};
    for (const [key, child] of Object.entries(value as Record<string, unknown>).slice(0, 80)) {
      result[key] = SENSITIVE_KEY.test(key) ? "[redacted]" : redactValue(child, depth + 1);
    }
    return result;
  }
  return String(value);
}

export function redactArgs(args: Record<string, unknown>): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(args)) {
    if (SENSITIVE_KEY.test(key)) result[key] = "[redacted]";
    else if (typeof value === "string" && value.length > 400) result[key] = `${value.slice(0, 400)}…`;
    else result[key] = redactValue(value);
  }
  return result;
}
