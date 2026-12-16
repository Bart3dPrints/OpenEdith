import { existsSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

const BLOCKED_SEGMENTS = new Set([
  ".ssh",
  ".gnupg",
  ".aws",
  ".kube",
  ".password-store",
  ".omniroute",
  ".openjarvis",
  "keychains",
  "cookies",
  "login data",
  "web data",
  "local state",
]);

const BLOCKED_SUFFIXES = [
  "/.config/gh/hosts.yml",
  "/library/messages",
  "/library/mail",
  "/library/keychains",
  "/library/application support/google/chrome",
  "/library/application support/braveSoftware",
  "/library/application support/firefox",
  "/library/application support/microsoft edge",
  "/appdata/roaming/mozilla",
  "/appdata/local/google/chrome",
  "/appdata/local/microsoft/edge",
];

export class PathGuard {
  private readonly roots: string[];
  private readonly home: string;

  constructor(private readonly options: { homeDir?: string; extraRoots?: string[]; appDataDir?: string } = {}) {
    this.home = resolve(options.homeDir ?? homedir());
    this.roots = [this.home, ...(options.extraRoots ?? []).map((root) => resolve(root))];
  }

  getHome(): string {
    return this.home;
  }

  allowedRoots(): string[] {
    return [...this.roots];
  }

  isInside(child: string, parent: string): boolean {
    const rel = relative(parent, child);
    return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
  }

  private nearestExisting(path: string): string {
    let current = path;
    for (let i = 0; i < 12; i++) {
      if (existsSync(current)) return current;
      const parent = dirname(current);
      if (parent === current) break;
      current = parent;
    }
    return current;
  }

  resolvePath(input: string): string {
    if (!input || input.includes("\0")) throw new Error("Path is empty or contains invalid characters");
    const expanded = input.startsWith("~") ? join(this.home, input.slice(1)) : input;
    const absolute = resolve(isAbsolute(expanded) ? expanded : join(this.home, expanded));
    const existing = this.nearestExisting(absolute);
    let real: string;
    try {
      real = realpathSync(existing);
    } catch {
      real = existing;
    }
    const remainder = relative(existing, absolute);
    const canonical = remainder ? resolve(real, remainder) : real;
    if (!this.roots.some((root) => this.isInside(canonical, root))) {
      throw new Error("Path is outside the allowed user folders");
    }
    // Also check the logical path in case the allowed root itself is a symlink.
    if (!this.roots.some((root) => this.isInside(absolute, root))) {
      throw new Error("Path is outside the allowed user folders");
    }
    if (this.options.appDataDir) {
      const appData = resolve(this.options.appDataDir);
      if (this.isInside(canonical, appData) || this.isInside(absolute, appData)) {
        throw new Error("Direct access to OpenEdith application data is blocked for tools");
      }
    }
    const lower = canonical.toLowerCase().replace(/\\/g, "/");
    for (const blocked of BLOCKED_SUFFIXES) {
      if (lower === blocked || lower.startsWith(`${blocked}/`)) throw new Error("Path is in a protected credential or personal-data location");
    }
    return canonical;
  }

  assertNotSensitive(input: string): string {
    const canonical = this.resolvePath(input);
    const parts = canonical.split(sep).map((part) => part.toLowerCase());
    if (parts.some((part) => BLOCKED_SEGMENTS.has(part))) {
      throw new Error("Path is in a protected credential or personal-data location");
    }
    const lower = canonical.toLowerCase().replace(/\\/g, "/");
    for (const blocked of BLOCKED_SUFFIXES) {
      if (lower === blocked || lower.startsWith(`${blocked}/`)) throw new Error("Path is in a protected credential or personal-data location");
    }
    if (basename(lower).startsWith(".env") || basename(lower).endsWith(".pem") || basename(lower).endsWith(".key") || /id_(rsa|ed25519|ecdsa)/.test(basename(lower))) {
      throw new Error("Path looks like a secret or key file and is protected");
    }
    return canonical;
  }
}
