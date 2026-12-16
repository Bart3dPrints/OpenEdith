# OpenEdith

OpenEdith is an independent, cross-platform personal AI assistant for macOS and Windows. Its assistant is called **EDITH**. The project is a successor to OpenUltron, with a new architecture, a new emerald-on-black HUD, a Tauri 2 desktop shell, a Bun/TypeScript backend, and a free-cloud-only AI policy.

OpenEdith is not affiliated with Marvel. All branding, icons, and interface assets are original. The project is licensed under Apache-2.0 (see `LICENSE` and `UPSTREAM_NOTICES.md`).

## Current status (0.1.0 development build)

| Area | Status |
|---|---|
| Backend, shared contracts, HUD, desktop shell | Implemented and building |
| Automated tests (mocked network, no audio) | **Verified on macOS**: 135 backend tests + 19 HUD tests pass |
| Typecheck (contracts, server, HUD) | **Verified on macOS** |
| macOS `.app` and DMG | Built locally by `bun run desktop:build` (ad-hoc signed, not notarized) |
| Live free-cloud provider calls (NVIDIA, OpenRouter, Groq, OmniRoute) | **Not verified here**: no provider credentials were available during this build |
| Windows build and installer | **Unverified**: no Windows machine or runner was available; CI workflow is provided |
| Audible output | **Blocked by design** in this build. The code-level audio guard forbids playback. Audio acceptance testing is pending explicit user approval |
| Speaker recognition (enrolled-only wake) | **Blocked**: no free cloud voice-embedding provider is implemented. The API returns 501/409 and never runs a local speaker model |

`IMPLEMENTATION_STATUS.md`, `VERIFICATION_REPORT.md`, and `docs/requirements.json` contain the full, requirement-by-requirement status.

## Non-negotiable product rules

- **No sound during development.** No audible output is played. `AudioOutputGuard` blocks playback in development and test modes. TTS only writes silent files to the cache and reports `playbackAllowed: false`.
- **No local AI models.** OpenEdith never installs, downloads, hosts, or runs local LLMs or locally hosted speech AI models. Lightweight local signal processing (RMS, noise floor, VAD, pitch shifting of WAV data) and normal app execution are allowed.
- **Free cloud AI only.** Paid APIs are rejected. Provider discovery removes non-free models. There is no silent fallback to paid or local models.
- **Truthful tool execution.** Model claims are never treated as evidence. Tool calls are schema-validated, permission-checked, executed, and verified. Failures are appended to the answer as tool evidence.
- **Preserve OpenUltron.** OpenEdith uses its own app identity (`com.openedith.desktop`), data directory, ports, and database.

## Architecture at a glance

```text
apps/desktop   Tauri 2 shell: native window, tray, launch-at-login toggle, backend sidecar
apps/hud       React + Vite HUD: state orb, transcript, approvals, settings, memory, diagnostics
apps/server    Bun/TypeScript backend: API, conversation machine, agent runtime, providers, tools, memory, email
packages/contracts  Shared zod schemas and TypeScript types
docs           API, setup, install, user, provider, troubleshooting, and requirement registry
scripts        verify.ts (typecheck, tests, build, secret scan, HUD audio check, artifacts)
```

Key runtime defaults:

| Item | Value |
|---|---|
| Backend | `http://127.0.0.1:21420` (loopback only) |
| HUD dev server | `http://127.0.0.1:21421` |
| macOS data directory | `~/Library/Application Support/OpenEdith` |
| Windows data directory | `%APPDATA%\OpenEdith` |
| Auth | Per-install bearer token + paired `HttpOnly`, `SameSite=Strict` session cookie |
| Database | SQLite (`bun:sqlite`) in the data directory |
| Secrets | macOS Keychain / Windows Credential Manager (in-memory store only in tests) |

See `ARCHITECTURE.md` and `docs/API.md` for details.

## Quick start (from source)

Prerequisites: Bun 1.2 or newer (tested with 1.4.5). For the desktop app, also Rust stable and Xcode Command Line Tools on macOS.

```bash
bun install
bun run typecheck
bun run test          # 135 backend tests + 19 HUD tests, mocked network, no audio
bun run build         # contracts, HUD dist, server binary
bun run verify        # typecheck + tests + build + secret scan + HUD audio check + artifacts
```

Run the backend and browser HUD in development:

```bash
bun run dev:server    # http://127.0.0.1:21420
bun run dev:hud       # http://127.0.0.1:21421  (paste the pairing code printed by the backend)
```

Build the macOS desktop app and DMG:

```bash
bun run desktop:build
# apps/desktop/src-tauri/target/release/bundle/macos/OpenEdith.app
# apps/desktop/src-tauri/target/release/bundle/dmg/OpenEdith_0.1.0_aarch64.dmg
```

The desktop shell starts its own backend sidecar (or uses a healthy OpenEdith backend already on port 21420) and always forces the silent development guard. Launch-at-login is off by default and is never enabled by the build.

## Add free cloud providers

1. Open the app and complete pairing.
2. Go to **Connections** in the HUD.
3. Add keys for free providers: NVIDIA NIM (`NVIDIA_API_KEY`), OpenRouter (`OPENROUTER_API_KEY`), Groq (`GROQ_API_KEY`), or an OmniRoute gateway (`OMNIROUTE_API_KEY`, default `http://127.0.0.1:20128`).
4. Keys are stored in the OS credential store and are never shown again or written to logs.

For OmniRoute, OpenEdith only uses the free combos `edith-free` and `ultron-free`. It never changes the existing `ultron-free` combo. `docs/PROVIDERS.md` explains routing, discovery filtering, STT, and TTS configuration.

Verify live provider connectivity with real requests (opt-in, credential-gated, no audio):

```bash
EDITH_LIVE_CHECK=1 NVIDIA_API_KEY=... bun run acceptance:live
```

## Documentation

- `docs/SETUP.md` — development setup, commands, environment variables
- `docs/INSTALL.md` — install, first run, pairing, rollback, uninstall
- `docs/USER_GUIDE.md` — HUD, conversation, memory, approvals, tasks, rules
- `docs/PROVIDERS.md` — free cloud providers, OmniRoute, routing, STT, TTS, live checks
- `docs/TROUBLESHOOTING.md` — diagnostics, common errors, known limits
- `docs/API.md` — local HTTP API reference
- `SECURITY.md`, `PRIVACY.md` — threat model, data flows, deletion limits
- `IMPLEMENTATION_STATUS.md`, `TASK_BOARD.md`, `ACCEPTANCE_CRITERIA.md`, `TEST_MATRIX.md`, `VERIFICATION_REPORT.md`
- `docs/requirements.json` — machine-readable requirement registry

## Known limitations

- Live cloud provider requests, real OAuth email connections, and real speech-to-text were not verified here because no credentials were provided.
- Windows runtime behavior, the Windows installer, and Windows tests are not verified. Only a CI workflow and conditional code paths exist.
- Speaker enrollment and enrolled-only wake need a cloud speaker-verification provider and are intentionally disabled with clear errors.
- The macOS app is ad-hoc signed and not notarized. Gatekeeper may warn on other Macs. Do not bypass Gatekeeper.
- No audible output is available in this development build. A release-mode guard exists, but audible acceptance testing remains pending user approval.

## License

Apache-2.0. See `LICENSE`. Third-party notices and upstream audit notes: `UPSTREAM_NOTICES.md`.
