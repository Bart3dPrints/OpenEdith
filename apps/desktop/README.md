# OpenEdith Desktop Shell

Tauri 2 shell for **OpenEdith** (`com.openedith.desktop`). It owns the native window, menu bar/tray, launch-at-login toggle, backend sidecar lifecycle, and packaging for macOS and Windows. It is separate from OpenUltron (`com.openultron.app`).

## What the shell does

- Starts the OpenEdith backend on `127.0.0.1:21420` if it is not already healthy. In release builds it launches the bundled `edith-server` sidecar; in debug builds it falls back to `bun run src/index.ts` in `apps/server`.
- Always starts the backend with `EDITH_ENV=development` and `EDITH_DEV_MODE=1`, and removes audible-output variables. The development audio guard stays active.
- Reads the per-install API token from the OpenEdith data directory and exposes it to the HUD only through the Tauri command `get_api_connection` → `{ baseUrl, token, devMode }`. The token is never logged.
- Tray menu: **Show OpenEdith**, **Hide Window**, **Restart Backend**, **Quit OpenEdith**. Left-clicking the tray icon shows the window. Closing the window hides it; Quit fully exits and stops the managed backend child.
- `set_launch_at_login({ enabled })` toggles the Tauri autostart plugin. Launch at login is off by default. `--hidden` starts in the tray without showing the window.
- No audio or notification plugins are included, so the shell cannot produce sound.

## Data and identity

| Item | Value |
|---|---|
| App name | `OpenEdith` |
| Bundle identifier | `com.openedith.desktop` |
| Data directory (macOS) | `~/Library/Application Support/OpenEdith` |
| Data directory (Windows) | `%APPDATA%\OpenEdith` |
| Backend port | `127.0.0.1:21420` |
| Tray autostart argument | `--hidden` |

`EDITH_DATA_DIR` overrides the data directory and is inherited by the backend sidecar.

## Prerequisites

- Bun 1.2+
- Rust stable with the host target (`aarch64-apple-darwin` on Apple Silicon, `x86_64-pc-windows-msvc` on Windows x64)
- macOS: Xcode Command Line Tools. Full Xcode is not required for the `.app` or the custom DMG builder.
- Windows: Visual Studio Build Tools with the C++ workload and WebView2 runtime. See `WINDOWS_BUILD.md`.

## Icons

Original artwork lives in `src-tauri/icon-source.svg` and `src-tauri/icon-source.png`. Desktop icon sets were generated with:

```bash
cd apps/desktop
bunx tauri icon src-tauri/icon-source.png
```

No OpenUltron, Marvel, or third-party artwork is used.

## Development

Build or run the HUD dev server first (port 21421), then run Tauri dev:

```bash
bun run --cwd apps/hud dev          # separate terminal
bun run --cwd apps/desktop tauri:dev
```

In debug builds the shell starts the backend from source using Bun. In production builds it requires a sidecar compiled with `build:sidecar`.

## Build (macOS)

From the repository root:

```bash
bun install
bun run --cwd apps/hud build
cd apps/desktop
bun install
bun run tauri:build
```

`tauri:build` runs the HUD build, `tauri build` (whose `beforeBuildCommand` runs `build:sidecar`), and the custom DMG builder.

Artifacts:

```text
apps/desktop/src-tauri/target/release/bundle/macos/OpenEdith.app
apps/desktop/src-tauri/target/release/bundle/dmg/OpenEdith_0.1.0_aarch64.dmg
```

### Why a custom DMG builder?

Tauri's default DMG script uses Finder AppleScript to arrange the disk-image window. In headless sessions and CI, Finder automation can time out. `scripts/build-dmg.ts` copies the signed `.app` and an `/Applications` symlink into a staging folder and runs `hdiutil create` / `hdiutil verify`. The result is deterministic and requires no Finder UI access. The staging folder is removed afterward.

### Signing and notarization

The app is **ad-hoc signed** (`signingIdentity: "-"`). No Developer ID certificate or notarization credentials are configured, so Gatekeeper may warn on other Macs. Do not bypass Gatekeeper; a future release should sign and notarize with credentials supplied by the user.

## Sidecar naming

`scripts/build-sidecar.ts` compiles `apps/server/src/index.ts` with `bun build --compile` and writes:

```text
src-tauri/binaries/edith-server-<rust-target-triple>
src-tauri/binaries/edith-server-<rust-target-triple>.exe   # Windows
```

Tauri's `externalBin: ["binaries/edith-server"]` copies the sidecar next to the main executable with the suffix stripped. At runtime the shell looks for `edith-server` (`edith-server.exe` on Windows) beside its own executable.

## Tauri commands

| Command | Arguments | Result |
|---|---|---|
| `get_api_connection` | — | `{ baseUrl: "http://127.0.0.1:21420", token: string, devMode: true }`; waits up to 18 s for backend health/token, retries a failed spawn |
| `set_launch_at_login` | `{ enabled: boolean }` | `null` or an error string |

## Windows

See `WINDOWS_BUILD.md`. Windows code paths are compiled conditionally, but Windows runtime behavior is not verified on the macOS development machine.

## Security notes

- `get_api_connection` returns the install token only to the app's own WebView. Never print or persist it elsewhere.
- The shell kills only the backend child it spawned. It never stops processes it did not start.
- If a healthy OpenEdith backend already owns port 21420, no second backend is spawned. A different service on the port is not accepted because the health probe requires an `OpenEdith` response body.
- The tray/menu actions are local only; no remote control endpoint is added.
