# Install, First Run, Upgrade, and Uninstall

OpenEdith is a development build (version 0.1.0). The repository and builds are private. Do not make the repository public without the owner's approval.

## macOS (Apple Silicon, primary target)

### Artifacts

Built locally by `bun run desktop:build`:

```text
apps/desktop/src-tauri/target/release/bundle/macos/OpenEdith.app
apps/desktop/src-tauri/target/release/bundle/dmg/OpenEdith_0.1.0_aarch64.dmg
```

The app is **ad-hoc signed** and **not notarized**. On the build machine it runs directly. If you copy it to another Mac, Gatekeeper may warn; do not bypass Gatekeeper. Signing and notarization need credentials supplied by the owner.

### Coexistence with OpenUltron

OpenEdith is designed to coexist with an existing OpenUltron installation:

| Item | OpenEdith | OpenUltron (must remain untouched) |
|---|---|---|
| App identity | `com.openedith.desktop` | existing identity |
| App name / bundle | `OpenEdith.app` | OpenUltron app |
| Data directory | `~/Library/Application Support/OpenEdith` | `~/.openjarvis` and other existing locations |
| Backend port | `127.0.0.1:21420` | existing service ports |
| HUD dev port | `127.0.0.1:21421` | — |
| OmniRoute combo | reads `edith-free` / `ultron-free` only, never writes or modifies combos | `ultron-free` remains as configured |

Before installing, check:

```bash
# OpenUltron still present
ls -d /Users/hobartwang/OpenUltron
# OpenEdith does not already own the app slot
ls -d /Applications/OpenEdith.app 2>/dev/null || echo "no existing OpenEdith.app"
# OpenEdith backend port is free
lsof -nP -iTCP:21420 -sTCP:LISTEN || echo "port 21420 is free"
```

Do not stop, reconfigure, or delete OpenUltron, its launch agents, or its OmniRoute combo.

The desktop shell does not spawn a second backend if a healthy OpenEdith backend is already listening on 21420. It identifies OpenEdith by the `/api/health` response.

### Install the development build

```bash
bun run desktop:build
# Copy the app into the user Applications folder (no sudo required if ~/Applications exists)
mkdir -p ~/Applications
rm -rf ~/Applications/OpenEdith.app
cp -R apps/desktop/src-tauri/target/release/bundle/macos/OpenEdith.app ~/Applications/
open ~/Applications/OpenEdith.app
```

You can also open the `.app` directly from the build folder or mount the DMG and drag OpenEdith to Applications. Do not enable launch-at-login unless you want it; it is off by default. The desktop shell always forces the development audio guard, so the installed build cannot produce sound.

### First run

1. The app starts its bundled backend sidecar on `http://127.0.0.1:21420` with data directory `~/Library/Application Support/OpenEdith`. The data directory and a per-install token are created automatically with user-only permissions.
2. The HUD pairs automatically inside the desktop app. In a browser HUD, enter the six-digit pairing code from the backend log (`logs/backend.log` in the data directory) or `GET /api/pairing/code` with the bearer token from `api-token`.
3. Open **Connections** to add free provider keys. Without keys, the app reports that no free cloud provider is online and keeps local features working.
4. Optional: enable the synthetic fixture mailbox for a demo by starting the backend with `EDITH_FIXTURES=1` (never used by the packaged app unless you set it explicitly).

Launch at login: toggle it in Settings. It stays off unless you enable it. The tray menu has **Show OpenEdith**, **Hide Window**, **Restart Backend**, and **Quit OpenEdith**. Closing the window hides it to the tray; Quit stops the managed backend child.

### Uninstall / rollback

```bash
# Quit OpenEdith from the tray menu first.
rm -rf ~/Applications/OpenEdith.app        # or /Applications/OpenEdith.app if installed there
rm -rf "$HOME/Library/Application Support/OpenEdith"
```

If you added a login item, turn **Launch at login** off before deleting the app. Remove stored keys from the macOS Keychain (service `com.openedith.desktop`) with Keychain Access, and revoke the corresponding keys at each provider. Rollback to a previous build means deleting the app and data directory and installing the older `.app`/DMG.

## Windows (build and installer)

Windows is a supported target, but the Windows build, installer, and runtime behavior **were not verified on Windows** during this milestone. The Tauri configuration includes NSIS packaging (`currentUser` install mode) and the CI workflow builds it on `windows-latest`.

On a Windows 10/11 x64 machine with Bun, Rust (MSVC toolchain), Visual Studio Build Tools (C++ workload), and WebView2:

```powershell
bun install
bun install --cwd apps/desktop
bun run typecheck
bun run test
bun run desktop:build
```

Expected output locations:

```text
apps\desktop\src-tauri\target\release\bundle\nsis\OpenEdith_0.1.0_x64-setup.exe
apps\desktop\src-tauri\target\release\bundle\msi\OpenEdith_0.1.0_x64_en-US.msi   (if the MSI target is built)
```

Windows data lives in `%APPDATA%\OpenEdith`; secrets use Windows Credential Manager; backend port and app identity are the same as macOS. Shell commands use PowerShell. Uninstall through **Installed apps** / **Add or remove programs**, then delete `%APPDATA%\OpenEdith` to remove local data. Windows signing is not configured.

## Upgrades and data compatibility

- Settings are versioned (`SETTINGS_VERSION`) and migrated on load; invalid values fall back to defaults with warnings.
- The SQLite schema is created/migrated at startup in `apps/server/src/storage/database.ts`.
- Back up the data directory before installing a new build if you want to keep conversations and memories.
- Upgrading from OpenUltron is not supported: OpenEdith is a separate application with its own data. Nothing is imported automatically, and OpenUltron data is never modified.

## Verification of the installed build

The build step and artifact checks in `bun run verify` confirm the `.app` and DMG exist and that the server binary and HUD are produced. Automated tests cover the backend and HUD logic. Launching the installed `.app`, pairing in the real WebView, Keychain access, live providers, and Windows behavior are human checks and were not verified by the automated suite.
