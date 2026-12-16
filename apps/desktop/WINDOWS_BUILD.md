# OpenEdith Windows Build Notes

The desktop shell is cross-platform Tauri 2 code. Windows runtime behavior has **not** been verified on this Apple Silicon macOS machine. The following workflow is prepared for an actual Windows 11 runner.

## Prerequisites on Windows

- Windows 10/11 x64.
- Rust stable MSVC toolchain (`x86_64-pc-windows-msvc`).
- Visual Studio Build Tools with the C++ workload.
- Bun 1.2 or newer.
- WebView2 Runtime (included with current Windows 10/11).
- NSIS is downloaded automatically by Tauri's bundler.

## Build steps (PowerShell)

```powershell
bun install
bun run build:hud
Set-Location apps/desktop
bun install
bun run build:sidecar
bun run tauri:build
```

`build:sidecar` detects the Rust host triple on Windows (`x86_64-pc-windows-msvc`) and produces:

```text
src-tauri/binaries/edith-server-x86_64-pc-windows-msvc.exe
```

Tauri bundles it through `externalBin: ["binaries/edith-server"]`. The `tauri.windows.conf.json` file sets the bundle target to `nsis` with per-user install mode. Expected artifacts:

```text
src-tauri/target/release/openedith-desktop.exe
src-tauri/target/release/bundle/nsis/OpenEdith_0.1.0_x64-setup.exe
```

## Runtime behavior

- Data directory: `%APPDATA%\OpenEdith` (SQLite database, settings, API token). The sidecar receives the same `EDITH_DATA_DIR` if one is set.
- Backend: `127.0.0.1:21420`, loopback only.
- The Windows build creates no console window in release (`windows_subsystem = "windows"`) and starts the backend sidecar with `CREATE_NO_WINDOW`.
- Tray menu: Show OpenEdith, Hide Window, Restart Backend, Quit OpenEdith. Closing the window hides to the tray.
- Launch at login is off by default and only changes when `set_launch_at_login(true)` is called from the HUD setting.
- The shell always starts the backend with `EDITH_ENV=development` and `EDITH_DEV_MODE=1` and removes any `EDITH_ALLOW_AUDIBLE_OUTPUT` variable. Audible output stays blocked until a later release explicitly changes this.
- No notification or audio plugin is included, so the shell cannot play sounds.

## Signing limitation

No Windows code-signing certificate is configured. The NSIS installer will be unsigned and Windows SmartScreen may show a warning. Do not bypass SmartScreen or other OS controls. A future release should use an Authenticode certificate supplied by the user.

## Verification still required on Windows

1. Start the NSIS installer; check install and uninstall.
2. Launch OpenEdith; confirm the HUD loads and connects on `127.0.0.1:21420`.
3. Confirm tray icon/menu, close-to-tray, Restart Backend, and Quit.
4. Confirm the backend helper process ends when OpenEdith quits.
5. Confirm launch-at-login toggles and starts hidden (`--hidden`).
6. Run the backend automated suite on Windows.
