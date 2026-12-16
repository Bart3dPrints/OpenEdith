import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, symlinkSync } from "node:fs";
import { join, resolve } from "node:path";

/**
 * Build a compressed macOS DMG without Finder/AppleScript layout automation.
 * This is reliable in headless build sessions and CI. The .app has already been
 * built and ad-hoc signed by `tauri build`.
 */
function fail(message: string): never {
  console.error(`[build-dmg] ${message}`);
  process.exit(1);
}

if (process.platform !== "darwin") {
  console.log("[build-dmg] skipped: not macOS");
  process.exit(0);
}

const desktopDir = resolve(import.meta.dir, "..");
const tauriDir = join(desktopDir, "src-tauri");
const config = JSON.parse(readFileSync(join(tauriDir, "tauri.conf.json"), "utf8")) as {
  productName?: string;
  version?: string;
};
const productName = config.productName ?? "OpenEdith";
const version = config.version ?? "0.1.0";
const arch = process.arch === "arm64" ? "aarch64" : "x64";

const appPath = join(tauriDir, "target", "release", "bundle", "macos", `${productName}.app`);
const dmgDir = join(tauriDir, "target", "release", "bundle", "dmg");
const dmgPath = join(dmgDir, `${productName}_${version}_${arch}.dmg`);
const stagingDir = join(dmgDir, `.staging-${process.pid}`);

if (!existsSync(appPath)) fail(`App bundle not found at ${appPath}. Run the Tauri app build first.`);
if (!existsSync(dmgDir)) mkdirSync(dmgDir, { recursive: true });
rmSync(stagingDir, { recursive: true, force: true });
mkdirSync(stagingDir, { recursive: true });

try {
  cpSync(appPath, join(stagingDir, `${productName}.app`), { recursive: true, verbatimSymlinks: true });
  symlinkSync("/Applications", join(stagingDir, "Applications"));

  rmSync(dmgPath, { force: true });
  const create = Bun.spawnSync(
    [
      "/usr/bin/hdiutil",
      "create",
      "-volname",
      productName,
      "-srcfolder",
      stagingDir,
      "-ov",
      "-format",
      "UDZO",
      "-fs",
      "HFS+",
      dmgPath,
    ],
    { stdout: "pipe", stderr: "pipe" },
  );
  if (create.exitCode !== 0) {
    fail(`hdiutil create failed (${create.exitCode}): ${create.stderr.toString().trim() || create.stdout.toString().trim()}`);
  }

  const verify = Bun.spawnSync(["/usr/bin/hdiutil", "verify", dmgPath], { stdout: "pipe", stderr: "pipe" });
  if (verify.exitCode !== 0) {
    fail(`hdiutil verify failed (${verify.exitCode}): ${verify.stderr.toString().trim() || verify.stdout.toString().trim()}`);
  }

  const sizeMb = (statSync(dmgPath).size / (1024 * 1024)).toFixed(2);
  console.log(`[build-dmg] wrote ${dmgPath} (${sizeMb} MB, verified)`);
} finally {
  rmSync(stagingDir, { recursive: true, force: true });
}
