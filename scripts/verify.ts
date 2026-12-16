#!/usr/bin/env bun
/**
 * OpenEdith verification pipeline.
 *
 * Runs: typecheck -> automated tests -> build -> secret scan -> HUD audio static check -> artifact check.
 * Use flags to skip slow steps while debugging: --skip-tests, --skip-build.
 * This script never plays audio and never writes outside the repository (except the OS temp folder).
 */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";

const root = resolve(import.meta.dir, "..");
const args = new Set(process.argv.slice(2));
const skipTests = args.has("--skip-tests");
const skipBuild = args.has("--skip-build");

const failures: string[] = [];
const notes: string[] = [];

function section(title: string): void {
  console.log(`\n=== ${title} ===`);
}

function run(label: string, command: string[], cwd = root): boolean {
  console.log(`[verify] ${label}: ${command.join(" ")}`);
  const result = Bun.spawnSync(command, { cwd, stdout: "inherit", stderr: "inherit", env: process.env });
  if (result.exitCode !== 0) {
    failures.push(`${label} failed (exit ${result.exitCode})`);
    return false;
  }
  return true;
}

section("Typecheck");
run("typecheck", ["bun", "run", "typecheck"]);

if (!skipTests) {
  section("Automated tests (mocked network; no audio)");
  run("tests", ["bun", "run", "test"]);
} else {
  notes.push("Tests skipped by flag.");
}

if (!skipBuild) {
  section("Build");
  run("build", ["bun", "run", "build"]);
} else {
  notes.push("Build skipped by flag.");
}

// ---------------------------------------------------------------------------
// Secret scan
// ---------------------------------------------------------------------------
section("Secret scan");
const SKIP_DIRS = new Set(["node_modules", ".git", "dist", "target", "build", ".freebuff", "binaries", "gen", "coverage"]);
const SKIP_EXTENSIONS = [".png", ".jpg", ".jpeg", ".webp", ".ico", ".icns", ".dmg", ".lock", ".exe", ".zip", ".gz", ".woff", ".woff2", ".ttf", ".mp3", ".wav", ".ogg", ".pdf"];
const SECRET_PATTERNS: Array<{ name: string; pattern: RegExp }> = [
  { name: "OpenAI-style key", pattern: /\bsk-(?:proj-|live-|test-)?[A-Za-z0-9_-]{24,}/ },
  { name: "NVIDIA API key", pattern: /\bnvapi-[A-Za-z0-9_-]{20,}/ },
  { name: "Groq API key", pattern: /\bgsk_[A-Za-z0-9]{30,}/ },
  { name: "GitHub token", pattern: /\bgh[pousr]_[A-Za-z0-9]{30,}/ },
  { name: "Google API key", pattern: /\bAIza[0-9A-Za-z_-]{30,}/ },
  { name: "Anthropic-style key", pattern: /\bsk-ant-[A-Za-z0-9_-]{24,}/ },
  { name: "private key block", pattern: /-----BEGIN (?:RSA |EC |OPENSSH |DSA )?PRIVATE KEY-----/ },
  { name: "AWS access key id", pattern: /\bAKIA[0-9A-Z]{16}\b/ },
  { name: "Slack token", pattern: /\bxox[baprs]-[A-Za-z0-9-]{20,}/ },
  { name: "hard-coded bearer token", pattern: /Bearer\s+[A-Za-z0-9._-]{32,}/ },
];

const scannedFiles: string[] = [];
function scanDir(dir: string): void {
  let entries: string[];
  try {
    entries = readdirSync(dir);
  } catch {
    return;
  }
  for (const entry of entries) {
    const full = join(dir, entry);
    let info;
    try {
      info = statSync(full);
    } catch {
      continue;
    }
    if (info.isDirectory()) {
      if (!SKIP_DIRS.has(entry)) scanDir(full);
      continue;
    }
    if (info.size > 2_000_000) continue;
    if (SKIP_EXTENSIONS.some((ext) => entry.endsWith(ext))) continue;
    let text: string;
    try {
      text = readFileSync(full, "utf8");
    } catch {
      continue;
    }
    scannedFiles.push(full);
    const rel = relative(root, full);
    // Placeholder exemptions apply only to tests, fixtures and documentation, and only
    // when the line itself is clearly a placeholder. Source files are always scanned strictly.
    const placeholderContext = /(^|\/)(tests?|__tests__|fixtures?)\//.test(rel) || rel.endsWith(".md");
    const lines = text.split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i]!;
      for (const rule of SECRET_PATTERNS) {
        if (rule.pattern.test(line)) {
          if (placeholderContext && /example|placeholder|your[_-]?key|REDACTED|test-token|fake|dummy/i.test(line)) continue;
          failures.push(`Secret scan: possible ${rule.name} in ${rel}:${i + 1}`);
        }
      }
    }
  }
}
scanDir(root);
console.log(`[verify] scanned ${scannedFiles.length} text files for secret patterns`);

// ---------------------------------------------------------------------------
// HUD silent-output static check
// ---------------------------------------------------------------------------
section("HUD no-audio static check");
// Playback-only patterns. AudioContext is allowed for microphone level metering in
// VoiceCapture (local input signal processing); audible output is still forbidden.
const HUD_AUDIO_PATTERNS = [
  /new\s+Audio\s*\(/,
  /\.play\s*\(/,
  /<audio\b/i,
  /createOscillator\s*\(/,
  /createMediaStreamDestination\s*\(/,
  /speechSynthesis\b/,
  /SpeechSynthesisUtterance/,
];
let hudFiles = 0;
for (const base of [join(root, "apps/hud/src"), join(root, "apps/hud/dist")]) {
  const walk = (dir: string): void => {
    let entries: string[];
    try {
      entries = readdirSync(dir);
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = join(dir, entry);
      const info = statSync(full);
      if (info.isDirectory()) {
        walk(full);
        continue;
      }
      if (!/\.(ts|tsx|js|jsx|html)$/.test(entry)) continue;
      // Test files are allowed to assert that audio APIs are absent.
      if (/\.test\./.test(entry)) continue;
      hudFiles++;
      const text = readFileSync(full, "utf8");
      for (const pattern of HUD_AUDIO_PATTERNS) {
        if (pattern.test(text)) failures.push(`HUD audio static check: forbidden audio/playback API matched ${pattern} in ${relative(root, full)}`);
      }
    }
  };
  walk(base);
}
console.log(`[verify] checked ${hudFiles} HUD source/build files for audio playback APIs`);

// ---------------------------------------------------------------------------
// Artifact checks
// ---------------------------------------------------------------------------
section("Artifacts");
function checkFile(path: string, label: string, executable = false): void {
  const full = join(root, path);
  if (!existsSync(full)) {
    failures.push(`Artifact missing: ${label} (${path}). Run "bun run build".`);
    return;
  }
  const info = statSync(full);
  if (info.size === 0) {
    failures.push(`Artifact is empty: ${label} (${path})`);
    return;
  }
  if (executable && process.platform !== "win32" && (info.mode & 0o111) === 0) {
    failures.push(`Artifact is not executable: ${label} (${path})`);
    return;
  }
  console.log(`[verify] ${label}: ${(info.size / (1024 * 1024)).toFixed(2)} MB (${path})`);
}
checkFile("apps/server/dist/edith-server", "server binary", true);
checkFile("apps/hud/dist/index.html", "HUD index.html");

if (process.platform === "darwin") {
  const app = "apps/desktop/src-tauri/target/release/bundle/macos/OpenEdith.app";
  const dmgDir = "apps/desktop/src-tauri/target/release/bundle/dmg";
  if (existsSync(join(root, app))) {
    notes.push(`macOS app bundle present: ${app}`);
  } else {
    notes.push(`macOS app bundle not built yet: ${app} (run "bun run desktop:build")`);
  }
  if (existsSync(join(root, dmgDir))) {
    const dmgs = readdirSync(join(root, dmgDir)).filter((name) => name.endsWith(".dmg"));
    for (const dmg of dmgs) notes.push(`macOS DMG present: ${join(dmgDir, dmg)}`);
  }
}

section("Summary");
for (const note of notes) console.log(`[verify] note: ${note}`);
if (failures.length > 0) {
  for (const failure of failures) console.error(`[verify] FAIL: ${failure}`);
  process.exit(1);
}
console.log("[verify] all checks passed");
