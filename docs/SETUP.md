# Development Setup

## Prerequisites

| Tool | Version used here | Needed for |
|---|---|---|
| Bun | 1.4.5 (1.2+ required) | Backend, HUD, scripts, tests |
| Node.js | not required (Bun runs Vite/Vitest) | — |
| Rust stable | 1.99.1 here | Desktop shell only |
| Xcode Command Line Tools | macOS | Desktop shell only |
| Visual Studio Build Tools + WebView2 | Windows | Windows desktop shell only |

Verified on macOS 26.6.2 (arm64) with Bun 1.4.5 and Rust 1.99.1. Hardware details are intentionally omitted.

## Install and verify

```bash
git clone https://github.com/Bart3dPrints/OpenEdith.git
cd OpenEdith
bun install
bun install --cwd apps/desktop        # desktop shell dependencies (only needed for desktop builds)
bun run typecheck                     # contracts + server + HUD
bun run test                          # 197 backend tests (13 files) + 42 HUD tests (4 files); mocked network, no audio
bun run build                         # contracts, HUD dist, standalone server binary
bun run verify                        # full pipeline incl. secret scan, HUD audio check, artifacts
```

`bun run verify` accepts `--skip-tests` and `--skip-build` to reuse existing results while debugging.

## Run in development

Terminal 1 — backend:

```bash
bun run dev:server
# OpenEdith backend on http://127.0.0.1:21420
# Pairing code is printed by the backend and available at GET /api/pairing/code with the bearer token.
```

Terminal 2 — HUD:

```bash
bun run dev:hud
# Vite dev server on http://127.0.0.1:21421
```

Open `http://127.0.0.1:21421` in a browser, enter the six-digit pairing code from the backend log, and the HUD stores an `HttpOnly` session cookie. Alternatively run the desktop shell in development:

```bash
bun run --cwd apps/hud dev          # terminal 1
bun run --cwd apps/desktop tauri:dev  # terminal 2 (starts backend from source in debug builds)
```

## Environment variables

| Variable | Default | Meaning |
|---|---|---|
| `EDITH_HOST` | `127.0.0.1` | Backend bind address; loopback only by default |
| `EDITH_PORT` | `21420` | Backend port |
| `EDITH_DATA_DIR` | platform app-data dir | Overrides the data directory; `:memory:` is used by tests |
| `EDITH_ENV` | `development` | `development`, `production`, or `test` |
| `EDITH_DEV_MODE` | `1` in development | Keeps the audio output guard active; the desktop shell always forces it on |
| `EDITH_ALLOWED_ORIGINS` | loopback HUD origins | Extra comma-separated CORS origins (review before changing) |
| `EDITH_FIXTURES` | unset | `1` registers the synthetic `example.test` Scout mailbox for demos and tests |
| `EDITH_LOG_LEVEL` | `info` | `debug` enables verbose logs |
| `EDITH_LIVE_CHECK` | unset | `1` enables `bun run acceptance:live` (real network requests) |

Provider credentials for the runtime are stored through the HUD (OS credential store), not in `.env`. The live-check CLI reads the standard environment names (`NVIDIA_API_KEY`, `OPENROUTER_API_KEY`, `GROQ_API_KEY`, `DEEPGRAM_API_KEY`, `OMNIROUTE_API_KEY`, `OMNIROUTE_BASE_URL`, `OPENAI_COMPATIBLE_API_KEY`, `OPENAI_COMPATIBLE_BASE_URL`, `BRAVE_SEARCH_API_KEY`, `TAVILY_API_KEY`).

Never commit `.env`, keys, the data directory, or logs. `.gitignore` excludes them.

## Tests and fixtures

- Backend tests: `apps/server/tests/*.test.ts` — Bun test runner, `bun:test`, 13 files (197 tests). They use a temporary home directory, an in-memory SQLite database, a `FakeClock`, a `MemorySecretStore`, and a mocked `fetch` (`tests/helpers.ts`). No real network calls, no audio, no Keychain access. `tools.test.ts` exercises real temporary files inside a throwaway home directory.
- HUD tests: `apps/hud/src/lib/*.test.ts` — Vitest, 4 files (42 tests): formatting, SSE, orb engine, voice pipeline helpers (capture, VAD, WAV, pre-roll, recovery/error classification).
- Synthetic email fixture: 22 clearly fake messages from `*.example.test` / `@example.test`, enabled only with `EDITH_FIXTURES=1` or in tests.
- Audio fixtures: generated in-memory PCM/WAV data in `tests/voice-guard.test.ts` (never played).

See `TEST_MATRIX.md` for the mapping from tests to requirements.

## Build commands

```bash
bun run build                  # contracts typecheck + HUD dist + server binary (apps/server/dist/edith-server)
bun run desktop:build          # HUD + sidecar + Tauri release app + verified DMG (macOS)
bun run --cwd apps/desktop build:dmg   # only rebuild the DMG from an existing .app
```

`apps/desktop/scripts/build-sidecar.ts` compiles `apps/server/src/index.ts` with `bun build --compile` into `apps/desktop/src-tauri/binaries/edith-server-<target-triple>`.

## Repository layout

```text
apps/server/src/agent          agent runtime, tool executor, prompt, validation
apps/server/src/api            HTTP handler (all /api routes)
apps/server/src/conversation   finite-state machine and conversation service
apps/server/src/integrations   email (fixture, Gmail, Outlook), OAuth, scheduler, calendar, mail tools
apps/server/src/memory         memory service and explicit commands
apps/server/src/providers      free-only registry, router, OpenAI-compatible client, connection test
apps/server/src/capabilities   capability report and status service
apps/server/src/voice/output.ts  speech output queue, authorization, silent/blocked sinks, events
apps/server/src/security       auth, permissions/approvals, path guard, secrets, SSRF guard
apps/server/src/tools          typed tool registry and built-in tools
apps/server/src/voice          audio guard, noise analysis, wake matching, STT, TTS, speech output
apps/server/tests              automated backend tests
apps/hud/src                   React HUD components, hooks, libs
apps/desktop/src-tauri         Rust shell (tray, menu, sidecar, autostart)
packages/contracts             shared zod schemas and types
docs/                          user, setup, provider, troubleshooting, API docs
scripts/verify.ts              verification pipeline
```

## Rules for contributors

Read `AGENTS.md` first. Do not add local AI models, paid provider fallbacks, audible output, or automatic uploads. The repository is public: never commit secrets, personal paths, hardware details, or private email content. Run `bun run verify` before committing.
