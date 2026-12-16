# Verification Report

Date: 2026-12-16
Project: OpenEdith 0.2.0 (Phase 2 overhaul, branch `phase2/overhaul`)
Machine: macOS 26.6.2 (arm64). Hardware and disk details are intentionally omitted from this public repository.
Toolchain: Bun 1.4.5, rustc 1.99.1, Node v26.13.1, Swift 6.2.4

## Repository

| Item | Value |
|---|---|
| URL | https://github.com/Bart3dPrints/OpenEdith |
| Visibility | **PUBLIC** (user made the repository public before Phase 2) |
| Branch | `phase2/overhaul`, fast-forwarded to `main` after review; see `git log -1` for final commit |
| Base commit | `f52b78e` (0.1.0 docs/registry) |
| Remote | `origin` → `https://github.com/Bart3dPrints/OpenEdith.git` |

Repository hygiene: build outputs, dependencies, databases, logs, `.app`, `.dmg`, sidecar binaries, Tauri target directories, and screenshots outside `docs/screenshots/` are ignored. Only four non-sensitive QA screenshots are tracked under `docs/screenshots/`. `scripts/verify.ts` scanned 161 tracked text files for secret patterns with 0 real-secret findings and scans source files strictly (placeholder exemptions only in tests/fixtures/docs and for obvious placeholders).

## Automated checks actually run

| Command | Result | Detail |
|---|---|---|
| `bun run typecheck` | **PASS** | `packages/contracts`, `apps/server`, `apps/hud` all clean |
| `bun run test` | **PASS** | Backend: **197 pass / 0 fail**, 13 files (~0.5–0.6 s). HUD: **42 pass / 0 fail**, 4 files. Mocked network, `FakeClock`, in-memory secret store, synthetic fixtures, no audio |
| `bun run verify` | **PASS (exit 0)** | Typecheck, tests, build, secret scan (161 files), HUD static audio check (29 source/dist files, 0 playback APIs), artifacts present (server binary 84.02 MB, HUD `index.html`), notes for `.app` and DMGs |
| `bun run build` (inside verify) | **PASS** | HUD Vite build: 2351 modules, 214 ms (chunk-size warning only). Server: `bun build --compile` → 84.02 MB binary `apps/server/dist/edith-server` |
| `bun run desktop:build` | **PASS (exit 0)** | Final rebuild after last source fix: sidecar + HUD + Tauri release; `OpenEdith.app` 94.47 MiB; `OpenEdith_0.2.0_aarch64.dmg` 43.16 MB, verified in builder |
| `bun run acceptance:live` (no opt-in) | Exit 2 as designed | Prints credential instructions; makes no network requests |
| `EDITH_LIVE_CHECK=1 bun run acceptance:live` | **PASS (exit 0)** | **6 PASS, 0 FAIL, 1 UNVERIFIED, 1 SKIPPED** against live local OmniRoute `ultron-free`; see below |
| `bun audit` | **PASS** | 0 vulnerabilities in 144 packages (run earlier this Phase 2 turn) |

### Live cloud check details (real network/model calls)

Provider: existing local OmniRoute gateway at `http://127.0.0.1:20128/v1`, existing combo `ultron-free` (not modified). `/api/health` is OK; `/v1/models` returns HTTP 401 without a client key, so the gateway is reported online with built-in free combo `ultron-free`, and a real completion test is required for verification. The model serving behind the combo in these calls was an NVIDIA Nemotron model via the gateway.

| Check | Outcome | Evidence |
|---|---|---|
| Chat completion | PASS | `omniroute:ultron-free`, 104 ms (earlier run 1018 ms), reply `OPENEDITH_OK` |
| Streaming | PASS | Incremental delta(s) received (1–2 deltas on short replies) |
| Instruction following | PASS | Replied exactly `BANANA` |
| Reasoning | PASS | Correctly answered `240` to the train word problem |
| Tool calling + result continuation | PASS | `system_info` executed (2 steps, complete); final answer: darwin (macOS) with 15 logical CPUs |
| Multistep execution | PASS | `system_info` + `file_list` both executed in one bounded loop (2 steps, status complete) after separating the tool workspace from the app data directory |
| Model fallback | UNVERIFIED | Not exercised against live traffic; needs a failing live provider (mocked tests cover fallback) |
| Silent speech synthesis | SKIPPED | No cloud TTS provider configured. Audio guard active; no audio played |

Earlier failures fixed during this verification: connection test and live check used a 24-token budget, which reasoning models consumed as hidden reasoning and returned an empty completion; budgets raised to 320/400/800. Built-in fallback advertised a non-existent `edith-free` combo first, adding a failed attempt and latency; now only `ultron-free` is advertised until `edith-free` is discovered. Multistep live check failed with `path_blocked` because its tool folder was inside the app data directory (blocked by PathGuard); now the data directory and tool workspace are separate subdirectories and both are removed afterwards.

### Test files

Backend (13 files, 197 tests): `agent.test.ts`, `api.test.ts`, `api-phase2.test.ts` (6), `capabilities.test.ts` (4), `conversation.test.ts` (22), `email.test.ts`, `noise.test.ts`, `providers.test.ts` (26), `security.test.ts`, `speech-output.test.ts` (11), `tools.test.ts`, `voice-guard.test.ts`, `wake.test.ts`.

HUD (4 files, 42 tests): `format.test.ts` (5), `orbEngine.test.ts` (6), `sse.test.ts` (6), `voice.test.ts` (25).

## Browser HUD visual QA (Playwright, real dev backend + Vite)

A temporary QA backend was started on port 21530 with a throwaway data directory and `EDITH_FIXTURES=1`, paired through the real pairing screen, and inspected with Playwright at 1440×900, 1024×768 and 820×900. All QA temp processes and files were removed; `apps/hud/vite.qa.config.ts` was deleted.

Screens reviewed (saved non-sensitive copies in `docs/screenshots/`):
- **Assistant (1440×900):** three-column HUD, emerald particle orb, live user turn + EDITH answer with `System information · Complete` tool chip, `FOLLOW-UP WINDOW` countdown, right telemetry (model, Online gateway, audio guard blocked). Live model `omniroute:ultron-free` ran a real `system_info` tool call through the HUD.
- **Capabilities (1440×900):** populated rows with statuses, real live completion test returned `Live completion succeeded · omniroute:ultron-free · 884 ms · OPENEDITH_OK` and a toast; "10 ready · 9 need attention" after gateway came online; 820×900 reflow stacks rows and actions cleanly.
- **Settings (1440×900):** grouped schema-driven controls; toggling **Guest mode** in the browser produced `guestMode: true` in `GET /api/settings` (then toggled back). Top bar showed Microphone **Off** when local capture was off.
- **Connections (1440×900):** OmniRoute card Online, configured yes, 1 visible, real **Test connection** button, direct providers Not configured with key inputs.
- **Pairing screen (1440×900):** rendered cleanly after a backend restart showed the in-memory session had expired; pairing code flow succeeded again.

Issues found in screenshots and fixed:
1. Rail labels were 7 px and previously truncated; raised to 8 px with tighter spacing — all labels (`ASSISTANT`, `CONNECTIONS`, `CAPABILITIES`, `DIAGNOSTICS`) fit at 1440.
2. Telemetry and top bar showed microphone `active` while local capture was off during a text-turn follow-up window; `microphoneHealthForDisplay` now reports Off unless this window is actually capturing.
3. Capability detail said `OmniRoute (1 models)`; pluralization fixed.
4. Connections copy claimed only the `edith-free` combo and "local fallback"; reworded to the real policy (`ultron-free` now, `edith-free` once created).
5. No horizontal overflow at 1024×768 (`scrollWidth == innerWidth`); at 820 rail switches to icons and capability cards reflow.

Limitations: this was automated browser QA on Chromium via Playwright, not a human review of the installed WKWebView window. The pairing screen, tray, compact mode, and approval modal were not all clicked in this pass. No claim is made that the UI "looks right" to the user — human visual review is still recommended.

## Packaging and installation checks actually run

1. **Desktop build:** `bun run desktop:build` exit 0; `OpenEdith.app` 94.47 MiB, `Identifier=com.openedith.desktop`, `Signature=adhoc`, `Info.plist` version 0.2.0, includes `NSMicrophoneUsageDescription`, `NSAppleEventsUsageDescription`, `NSCalendarsUsageDescription`, `NSRemindersUsageDescription`, bundled `edith-server` and `openedith-desktop`.
2. **DMG:** `apps/desktop/src-tauri/target/release/bundle/dmg/OpenEdith_0.2.0_aarch64.dmg` — 43.16 MB, verified inside the builder (`hdiutil verify`). The old 0.1.0 DMG is also still present in the ignored build folder.
3. **Install preserving data:** copied final `OpenEdith.app` to `~/Applications/OpenEdith.app` (replacing 0.1.0). `~/Library/Application Support/OpenEdith` (api-token, `edith.sqlite`, `settings.json`, logs, screenshots, tts-cache) was kept; existing settings read back unchanged (`followUpSeconds: 30`, `endOfSpeechMs: 1200`, `maxAgentSteps: 6`, `voiceOutputEnabled: false`, `theme: emerald`, `guestMode: false`).
4. **Installed app hidden launch:** `open -na ~/Applications/OpenEdith.app --args --hidden`; `GET /api/health` → `{"status":"ok","app":"OpenEdith","version":"0.2.0"}`; `/api/status` → app 0.2.0, `devMode: true`, conversation state `standby`, `audioGuard.audibleAllowed: false`, connections backend online, AI gateway online, microphone ready (backend), speech provider unconfigured. Earlier API call on the same build returned 19 capability rows (7 available, 5 auth_required, 3 unavailable, 2 permission_required, 1 connected, 1 verified).
5. **Clean stop:** both installed-app processes terminated; 0 matching processes remained; port 21420 free. Launch-at-login not enabled. No sound played; no audio device, volume, or mute state changed. OpenUltron processes and files were not touched.
6. **Data safety note:** the earlier QA backend used `/tmp/edith-qa-data`, not the installed data directory. Live check uses a temporary folder `~/.openedith-live-check-*` inside the home directory and removes it in `finally`.

## Security and public-repository audit

Full report: `docs/PHASE2_SECURITY_AUDIT.md`. Summary:
- No real secrets, tokens, private keys, databases, or personal email content found in tracked files or full git history; `bun audit` 0 vulnerabilities (144 packages).
- Personal path/hardware details removed from tracked docs (`AGENTS.md`, `IMPLEMENTATION_STATUS.md`, `VERIFICATION_REPORT.md`, `docs/INSTALL.md`, `docs/SETUP.md`, `docs/requirements.json`).
- **Open privacy item:** commit author metadata on two 0.1.0 commits (`fc4ba55`, `f52b78e`) contains a personal email address in the public history. New commits use a GitHub noreply address. History was NOT rewritten without explicit user approval; consider enabling GitHub "Keep my email addresses private" and/or approving a history rewrite.
- Fixed: unescaped OAuth result message, Tauri CSP `script-src 'self'` (removed `'unsafe-inline'`), external URL linking via allowlisted Tauri command, strict source placeholder scan, broker/usage strings, no raw send-email API route.
- Residual/accepted: `safeFetch` DNS-rebinding TOCTOU gap documented; Keychain value passed as process argv; GitHub Actions pinned by tags not SHAs; GitHub secret scanning and Dependabot alerts disabled (API 404/403); `cargo audit` unavailable.

## Artifacts produced

| Artifact | Path | Size / check |
|---|---|---|
| macOS app bundle | `apps/desktop/src-tauri/target/release/bundle/macos/OpenEdith.app` | 94.47 MiB, ad-hoc signed, version 0.2.0 |
| macOS DMG | `apps/desktop/src-tauri/target/release/bundle/dmg/OpenEdith_0.2.0_aarch64.dmg` | 43.16 MB, verified |
| Installed app | `~/Applications/OpenEdith.app` | 0.2.0, ad-hoc signed, installed and smoke-tested |
| Server binary | `apps/server/dist/edith-server` | 84.02 MB |
| HUD production build | `apps/hud/dist/` | 2351 modules; `index.html` + hashed JS/CSS |
| Sidecar binary | `apps/desktop/src-tauri/binaries/edith-server-aarch64-apple-darwin` | gitignored, bundled into `.app` |
| QA screenshots | `docs/screenshots/hud-{assistant-live,capabilities,settings,connections}.png` | non-sensitive, tracked |
| Windows installer | — | **Not built** (no Windows environment; CI job defined) |

## Not verified / not run (explicit)

| Item | Why | What is needed |
|---|---|---|
| Real microphone capture, wake phrase "Hey Edith", speaking at normal speed/distance, background noise, device changes in installed WKWebView | Requires human speaker, microphone permission, and a cloud STT provider key | Configure Groq/Deepgram key or custom STT; grant microphone permission; human test |
| Cloud STT and cloud TTS live calls | No speech credentials configured | Add speech provider credentials; run `acceptance:live` with TTS/STT configured |
| Real Gmail/Outlook OAuth, live mailbox search/drafts/send | No OAuth client ID/secret or authorized account | Create Google/Microsoft OAuth apps, add client secrets, connect in Connections, run live checks |
| Direct NVIDIA/OpenRouter/Groq keys | No keys supplied | Add free keys in Connections; use Test connection |
| OmniRoute `edith-free` combo | Gateway dashboard/API requires auth; only `ultron-free` exists | Create `edith-free` in the OmniRoute dashboard from free upstreams |
| Speaker enrollment / enrolled-only wake | No free cloud voice-embedding provider; local speaker models forbidden | Integrate an authorized free cloud voice-verification provider or keep Anyone/Guest |
| App launch/menu/window control, Accessibility, clipboard, screen capture, Calendar AppleScript | Desktop side effects; not exercised automatically | Human check with OS permissions granted; screen awareness opt-in |
| Windows build, NSIS installer, Windows runtime tests | No Windows machine or runner | Run CI `desktop-windows` job or build on Windows 10/11 |
| GitHub Actions runs, secret scanning alerts, Dependabot | No observed runs; alert feeds 404/403 | Check Actions tab; enable security features in repository settings |
| Audio playback (real sound) | Forbidden during this mission; guard blocks it | Explicit user authorization for audible testing |
| Performance measurements (startup time, idle CPU/RAM, network latency) | Not measured; no fabricated numbers | Instrument on the target machine; note live completion latency 104–1018 ms for tiny prompts |
| Human review of the installed app's WKWebView HUD | Browser QA was automated Chromium; human acceptance pending | Open `~/Applications/OpenEdith.app` and review |

## Final status statement

OpenEdith 0.2.0 is implemented and verified on macOS for the scope that can be tested without external credentials, human speech, or audible output: 197 backend + 42 HUD tests, typecheck, production build, `bun run verify` exit 0, desktop app/DMG build, installed app hidden smoke test, live free-cloud chat/streaming/reasoning/tool/multistep checks through OmniRoute `ultron-free`, and automated browser visual QA with fixes applied. It is **partially verified overall** because real microphone/STT/TTS, live OAuth email, speaker recognition, Windows, audible output, and human acceptance remain blocked or pending, as listed above. No sound was played, no system audio setting was changed, and no local AI model was installed or run.
