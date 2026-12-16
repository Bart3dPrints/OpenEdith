import { chmodSync, existsSync, mkdirSync } from "node:fs";
import { join, resolve } from "node:path";

/**
 * Compile the Bun backend into a standalone sidecar binary for the current Rust
 * host triple (or --target=<triple>). Tauri's externalBin expects:
 *   binaries/edith-server-<target-triple>[.exe on Windows]
 */
function fail(message: string): never {
  console.error(`[build-sidecar] ${message}`);
  process.exit(1);
}

const desktopDir = resolve(import.meta.dir, "..");
const repoRoot = resolve(desktopDir, "..", "..");
const serverDir = join(repoRoot, "apps", "server");
const outDir = join(desktopDir, "src-tauri", "binaries");
const entry = join(serverDir, "src", "index.ts");

const explicitTarget = process.argv
  .find((arg) => arg.startsWith("--target="))
  ?.slice("--target=".length);

function hostTriple(): string {
  const rustc = Bun.spawnSync(["rustc", "-vV"], { stdout: "pipe", stderr: "pipe" });
  if (rustc.exitCode !== 0) fail("rustc is required to detect the target triple.");
  const output = rustc.stdout.toString();
  const match = output.match(/^host:\s*(\S+)/m);
  if (!match?.[1]) fail("Could not detect the Rust host triple.");
  return match[1];
}

const target =
  explicitTarget ||
  process.env.TAURI_ENV_TARGET_TRIPLE ||
  process.env.CARGO_BUILD_TARGET ||
  hostTriple();
const isWindows = target.includes("windows");
const binaryName = `edith-server-${target}${isWindows ? ".exe" : ""}`;
const outputPath = join(outDir, binaryName);

if (!existsSync(entry)) fail(`Backend entry not found at ${entry}`);
if (!existsSync(outDir)) mkdirSync(outDir, { recursive: true });

console.log(`[build-sidecar] target=${target}`);
console.log(`[build-sidecar] compiling ${entry} -> ${outputPath}`);

const build = Bun.spawnSync(
  ["bun", "build", "src/index.ts", "--compile", "--outfile", outputPath],
  {
    cwd: serverDir,
    stdout: "inherit",
    stderr: "inherit",
    env: {
      ...process.env,
      // Cross-compiling with Bun uses the target flag; local host builds omit it.
      NODE_ENV: "production",
    },
  },
);

if (build.exitCode !== 0) fail(`bun build --compile failed with exit code ${build.exitCode}`);
if (!existsSync(outputPath)) fail("Build reported success, but the sidecar binary is missing.");

if (!isWindows) {
  try {
    chmodSync(outputPath, 0o755);
  } catch {
    // Best effort on non-POSIX hosts.
  }
}

console.log(`[build-sidecar] wrote ${outputPath}`);
