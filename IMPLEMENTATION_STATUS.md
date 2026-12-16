# Implementation Status

Version: 0.1.0 (development build)
Last updated: 2026-12-16
Machine-readable registry: `docs/requirements.json`
Detailed evidence: `VERIFICATION_REPORT.md`, `TEST_MATRIX.md`, `ACCEPTANCE_CRITERIA.md`

Status vocabulary: **Not started**, **In progress**, **Implemented, unverified**, **Verified**, **Blocked**, **Failed**.

"Verified" means an automated check on this machine (Apple M5 Pro, macOS 26.6.2, arm64, Bun 1.4.5) actually ran and passed for the stated scope. Mocked-network tests are labeled as such. Live cloud, Windows, and human checks are not implied.

## Summary by area

| Area | Status | Evidence / limits |
|---|---|---|
| Shared contracts and settings schema | Verified | `bun run typecheck`; settings tests in `tests/api.test.ts` |
| Local API, auth, pairing, CORS, Host validation | Verified | 6 API shell tests; 4 auth tests in `tests/security.test.ts` |
| Audio output guard (silent build) | Verified | `tests/voice-guard.test.ts`; HUD static audio check in `scripts/verify.ts`; audible playback remains intentionally blocked |
| Conversation state machine and timing | Verified | 8 tests in `tests/conversation.test.ts` with `FakeClock` |
| Agent runtime, tool validation, approvals, evidence | Verified | 12 tests in `tests/agent.test.ts` (mocked model network; real `system_info` and approved `shell_run` execution) |
| Free-only provider registry, routing, fallback, STT adapters | Verified (mocked network) | 18 tests in `tests/providers.test.ts`; live provider calls **not run** (`Blocked` on credentials) |
| Memory service and commands | Verified | 7 tests in `tests/security.test.ts`; memory API test in `tests/api.test.ts` |
| Email query parsing and fixture mailbox | Verified (synthetic fixture) | 16 tests in `tests/email.test.ts`; real Gmail/Outlook OAuth **unverified live** |
| Monitoring rules, tasks, notifications API | Verified (fixture/mocked) | `tests/api.test.ts` rule run and task tests |
| Path guard, secret allowlist, URL validation | Verified | `tests/security.test.ts`, `tests/api.test.ts` |
| Noise analysis and wake-phrase matching (transcript based) | Verified (signal/transcript unit tests) | `tests/noise.test.ts`, `tests/wake.test.ts`; live microphone not tested |
| HUD build, typecheck, pure-logic tests | Verified | `bun run build:hud`, 19 Vitest tests; real browser pointer/keyboard interaction **unverified** |
| macOS desktop app and DMG | Verified build artifact | `bun run desktop:build`: `OpenEdith.app` (94.34 MiB) and `OpenEdith_0.1.0_aarch64.dmg` (43.09 MB, `hdiutil verify` passed); ad-hoc signed, not notarized |
| Installed app hidden launch and sidecar health | Verified (smoke test) | Launched `~/Applications/OpenEdith.app --hidden`; `/api/health` ok, `/api/status` devMode:true, audio guard blocked, standby; processes stopped cleanly | Visual WebView HUD interaction remains a human check |
| Windows build, installer, runtime | Blocked (unverified) | No Windows machine or runner available; CI workflow added but not executed |
| Live NVIDIA / OpenRouter / Groq / OmniRoute chat and function calling | Blocked | No provider credentials available; `bun run acceptance:live` prints instructions and exits 2 without opt-in |
| OmniRoute `edith-free` combo | Blocked | Gateway reachable at `127.0.0.1:20128/api/health`, but no API key and only `ultron-free` exists; `ultron-free` was not modified |
| Speaker recognition (enrolled-only wake) | Blocked (intentional) | No free cloud voice-embedding provider; POST profile returns 501 `speaker_enrollment_unavailable`, wake returns 409 unless guest mode |
| Private GitHub repository and push | Verified | `https://github.com/Bart3dPrints/OpenEdith`, private, `main` at implementation commit `fc4ba55`; see `VERIFICATION_REPORT.md` | GitHub Actions not yet executed on a runner |
| Human acceptance (audible output, real microphone, real OAuth, visual review) | Pending human | Listed in `ACCEPTANCE_CRITERIA.md` |

## Requirement status details

### Foundation

| ID | Requirement | Status | Implementation | Tests / evidence | Limitations |
|---|---|---|---|---|---|
| FND-01 | Private GitHub repository `OpenEdith` under `Bart3dPrints`, private throughout | Verified | Git repo, remote `origin` | `gh repo view --json isPrivate,visibility`: private; `main` pushed at implementation commit `fc4ba55` | Must remain private; CI runs not yet observed |
| FND-02 | Licenses, attribution, original branding | Verified | `LICENSE` (Apache-2.0), `UPSTREAM_NOTICES.md`, original `icon-source.svg`, emerald HUD | File review; no upstream source copied | — |
| FND-03 | Durable governance docs | Verified | `AGENTS.md`, `PROJECT_SPEC.md`, `ARCHITECTURE.md`, `DECISIONS.md`, this file, `TASK_BOARD.md`, `ACCEPTANCE_CRITERIA.md`, `TEST_MATRIX.md`, `VERIFICATION_REPORT.md` | Files present and consistent with code | — |
| FND-04 | CI workflows (lint, typecheck, tests, build, secret scan, dependency review, macOS/Windows artifacts) | Implemented, unverified | `.github/workflows/ci.yml`, `.github/workflows/dependency-review.yml` | YAML reviewed | Not executed on GitHub runners yet; Windows job unverified |
| FND-05 | Verification pipeline | Verified | `scripts/verify.ts`, `bun run verify` | Local run output in `VERIFICATION_REPORT.md` | Requires build artifacts for artifact step |
| FND-06 | Credential-gated live acceptance CLI | Verified (gate), Blocked (live run) | `apps/server/src/cli/live-check.ts`, `bun run acceptance:live` | Exits 2 with instructions without opt-in; typechecked | No credentials available for a real run |

### Audio, wake, speech

| ID | Requirement | Status | Implementation | Tests / evidence | Limitations |
|---|---|---|---|---|---|
| AUD-01 | Hard code-level audio output guard; no playback in dev/test; `play()` throws | Verified | `apps/server/src/voice/guard.ts`, desktop shell forces dev mode and strips audible env vars | `tests/voice-guard.test.ts` (4 guard cases); `/api/audio/guard/check` test | Audible playback is not implemented in this build |
| AUD-02 | Silent development mission: HUD has no playback APIs | Verified (static) | HUD source/dist; `scripts/verify.ts` static check | `verify.ts` scans 26 HUD files, 0 matches | `AudioContext` used only for input level metering; no runtime audible test performed (forbidden) |
| AUD-03 | Adaptive noise analysis (RMS, noise floor, thresholds, conditions) | Verified (unit) | `apps/server/src/voice/noise.ts` | `tests/noise.test.ts` (5 tests) | Condition labels are heuristic from level/VAD signals |
| AUD-04 | Wake phrases "Hey Edith"/"Edith", custom phrases, sensitivity, typo tolerance, duplicates avoided, bounded history | Verified (transcript logic) | `apps/server/src/voice/wake.ts`, `WakeDetector` | `tests/wake.test.ts` (12 tests) | Matching runs on cloud STT transcripts, not on-device audio; live microphone untested |
| AUD-05 | Cloud speech recognition adapters (Groq, Deepgram, NVIDIA, compatible) with validation and error taxonomy | Verified (mocked HTTP) | `apps/server/src/voice/stt.ts` | `tests/providers.test.ts` STT tests (5); API tests for 503 | No live STT call; browser capture untested with real microphone |
| AUD-06 | Cloud TTS with voice, speed, pitch, pronunciation, silent file output | Verified (mocked HTTP + signal processing) | `apps/server/src/voice/tts.ts` | `tests/voice-guard.test.ts` (11 tests) | No live TTS endpoint; pitch requires 16-bit WAV |
| AUD-07 | Speaker recognition (anyone / enrolled-only / guest mode / deletion) | Blocked | `apps/server/src/conversation/service.ts`, `settings`, voice profile routes | API test: POST profile 501, enrolled-only wake 409; guest mode bypass | No cloud speaker-embedding provider; no local speaker model allowed |
| AUD-08 | Microphone capture with level/VAD, wake history, visible activity/off control | Implemented, unverified | `apps/hud/src/lib/voice.ts`, `hooks/useVoice.ts`, `components/VoicePanel.tsx` | HUD pure-logic tests (voice.test.ts 8 tests); HUD build | Real browser/WebView microphone interaction not exercised here |

### Conversation

| ID | Requirement | Status | Implementation | Tests / evidence | Limitations |
|---|---|---|---|---|---|
| CONV-01 | Authoritative conversation state machine with distinct states | Verified | `apps/server/src/conversation/machine.ts` | `tests/conversation.test.ts` state transitions | UI orb rendering not visually verified |
| CONV-02 | Follow-up listening default 30 s, 5–300 s setting, starts after response completion, resets per interaction, speech before expiry wins | Verified | `ConversationMachine.onResponseComplete`, `onSpeechStarted` | 4 timing tests with `FakeClock` | Live audio timing depends on cloud STT latency |
| CONV-03 | End-of-speech pause separate from follow-up duration | Verified | `settings.endOfSpeechMs` (300–5000), snapshot | Timing test asserts independence | HUD slider UI not visually verified |
| CONV-04 | Unlimited conversation mode | Verified | `settings.unlimitedConversation`, machine | Test: no deadline/timer; 24 h advance stays listening | — |
| CONV-05 | Interruption/barge-in, cancellation, local stop commands | Verified | `ConversationService.speechStart`, `cancelActive`, `handleLocalCommand` | conversation tests (stop commands, cancel active, barge-in disabled/enabled) | No live audio interruption test |
| CONV-06 | Preserve context across follow-ups; ephemeral history when memory off | Verified | `ConversationService.history`, message storage | Tests verify model request history and SQLite messages | — |

### Cloud AI and agent

| ID | Requirement | Status | Implementation | Tests / evidence | Limitations |
|---|---|---|---|---|---|
| AI-01 | Free-cloud-only provider registry and filtering (OmniRoute combos, NVIDIA, OpenRouter zero-price/:free, Groq, compatible) | Verified (mocked network) | `apps/server/src/providers/registry.ts` | `tests/providers.test.ts` filtering tests | Live catalogs may change; discovery filters handle current fields |
| AI-02 | OmniRoute `edith-free` preference and `ultron-free` fallback without modifying existing combos | Verified (mocked) / Blocked (live) | Registry + router | Fallback test (edith-free 503 → ultron-free) | `edith-free` combo was not created in the installed OmniRoute; no API key available |
| AI-03 | Live NVIDIA/OpenRouter/Groq/OmniRoute chat, streaming, function calling | Blocked | Router + provider client | Live check script ready | No credentials supplied; not run |
| AI-04 | Routing modes Auto/Fast/Balanced/Reasoning/Tools/Coding/Manual with validation | Verified (mocked) | `apps/server/src/providers/router.ts` | `classifyTask` + manual routing tests | Routing quality against real models not measured live |
| AI-05 | Provider failure fallback, visible fallback events, all-failed error, no paid/local fallback | Verified (mocked) | `ModelRouter.chat` | Fallback and all-failed tests; agent all-failed test | Live rate-limit behavior unverified |
| AI-06 | Bounded multi-model planner/verifier collaboration | Verified (mocked) | `AgentRuntime.planIfEnabled`, `verifyIfEnabled` | 3 collaboration tests | Real model verifier accuracy unmeasured |
| AGT-01 | Typed tool registry, schema validation before permission/execution, platform checks | Verified | `tools/registry.ts`, `agent/executor.ts` | invalid-arguments test; tools endpoint test | 26 tools; platform availability tested for current OS only |
| AGT-02 | Permissions/approvals: low/medium/high, deny wins, high always asks, one-time SHA-256 fingerprint, 120 s expiry, cancel all/turn | Verified | `security/permissions.ts`, `agent/executor.ts` | 8 approval/permission tests; agent approval tests | — |
| AGT-03 | Verified tool execution outcomes (complete/partial/blocked/failed/unverified) and timeouts | Verified | `ToolExecutor`, `AgentRuntime` | system_info flow, approved shell_run, denial, unknown tool, step limit tests | Full tool adapters individually not all e2e tested (see below) |
| AGT-04 | Tool outputs treated as untrusted data | Verified | `agent/runtime.ts` UNTRUSTED prefix; prompt | test asserts prefix and role/tool_call_id | Prompt-level defense cannot guarantee model behavior; approval layer is the enforcement |
| AGT-05 | Tool evidence appended when model hides failure; status not complete | Verified | `AgentRuntime.runTurn` | hidden-failure and denial tests | — |
| AGT-06 | Bounded agent loop with `maxAgentSteps` and partial outcome | Verified | `AgentRuntime.runTurn` | step-limit test (2 steps → partial, `step_limit_reached`) | — |

### Computer control and integrations

| ID | Requirement | Status | Implementation | Tests / evidence | Limitations |
|---|---|---|---|---|---|
| CC-01 | Safe system information tool with verified output | Verified | `tools/system.ts` | agent tool-flow test checks platform/cpuCount | — |
| CC-02 | File tools (list, search, read, create, write, move, delete) with PathGuard | Implemented, unverified (tool e2e) / PathGuard Verified | `tools/files.ts`, `security/paths.ts` | PathGuard tests (7 cases) | File tool execution against real files not in automated tests |
| CC-03 | Launch/activate apps and open browser | Implemented, unverified | `tools/apps.ts`, `tools/web.ts` (`browser_open`) | Tool descriptors registered | macOS AppleScript/`open` behavior not exercised here |
| CC-04 | Clipboard read/write on explicit request | Implemented, unverified | `tools/clipboard.ts` | Registered descriptor | Not exercised (would touch user clipboard) |
| CC-05 | Web search/fetch with SSRF guard and untrusted results | Implemented, unverified (live) | `tools/web.ts`, `security/ssrf.ts` | Provider/SSRF URL validation tests via keys endpoint | No live Brave/Tavily keys; web fetch not exercised live |
| CC-06 | Screen capture opt-in, hidden from model unless enabled, files stored in app data | Verified (gating) / Implemented, unverified (capture) | `tools/screen.ts`, `agent/runtime.ts` | test: hidden by default, present when `screenAwareness` on | Real capture not exercised |
| CC-07 | Shell tool with approval, dangerous-command blocklist, timeouts, cwd guard | Verified (gated execution) | `tools/shell.ts` | approved/denied shell tests (`printf` actually executed) | Blocklist heuristics not exhaustively tested |
| INT-01 | Email query parsing, expansions, exclusions, read state, Gmail query building | Verified | `integrations/email/query.ts` | 6 parser tests | — |
| INT-02 | Multi-account email search, pagination, incomplete status, read, honest states | Verified (fixture) / Implemented, unverified (live Gmail/Outlook) | `integrations/email/service.ts`, `gmail.ts`, `outlook.ts` | 10 fixture service tests; API email test | Live OAuth and provider APIs unverified |
| INT-03 | OAuth 2.0 connect/disconnect for Gmail and Microsoft | Implemented, unverified live | `integrations/oauth.ts`, routes | API tests: invalid provider 422, missing config 503 | Real consent/callback flow not run |
| INT-04 | Monitoring rules: keywords/senders required, account check, patch/run/delete, quiet hours, silent notifications, dedupe | Verified (fixture/mocked) | `integrations/scheduler.ts`, API routes, DB | API rule test (create/patch/validation/run/delete) | Background scheduling over time not observed running |
| INT-05 | Calendar integration | Implemented, unverified | `integrations/calendar.ts`, `calendar_upcoming` tool | Registered descriptor | Live provider not verified |
| MEM-01 | Persistent memory CRUD, kinds, retrieval, secret rejection, explicit commands | Verified | `memory/service.ts`, `storage/database.ts` | 6 memory service tests; memory API test | Keyword retrieval, not semantic embeddings |
| MEM-02 | Memory disabled → ephemeral conversations; memory commands respect disabled | Verified | `ConversationService`, `MemoryService` | memory-disabled tests | Auto-extraction toggle implemented; behavior unverified with live model |
| MEM-03 | Export, delete one, clear all, not persisted for memory commands | Verified | memory routes/service | memory tests and API tests | Deletion limits documented in `PRIVACY.md` |

### HUD, security, release

| ID | Requirement | Status | Implementation | Tests / evidence | Limitations |
|---|---|---|---|---|---|
| HUD-01 | Original emerald/black HUD, real state visualization, transcript, tools, approvals, settings, diagnostics, memory, connections | Verified (build/typecheck) / Implemented, unverified (interaction) | `apps/hud/src/**` | `bun run build:hud`, 19 HUD tests, typecheck | No browser/WebView click-through or screenshots were taken |
| HUD-02 | Themes, reduced motion, compact mode, accessibility basics | Implemented, unverified (UI) | `styles.css`, Settings/App components | Settings persistence tested at API level | Visual review pending human |
| SEC-01 | Local API auth, pairing, cookie rules, CORS, Host validation, rate limit | Verified | `security/auth.ts`, `api/handler.ts` | 6 API shell tests + 4 auth tests | — |
| SEC-02 | Secrets: allowlist, OS store, no secret readback, base URL validation/SSRF | Verified (handler/store) | `security/secrets.ts`, `api/handler.ts`, `security/ssrf.ts` | API key tests (save/delete/invalid name/http remote/local URL) | Real Keychain/Credential Manager access unverified |
| SEC-03 | Prompt-injection defenses (untrusted tool prefix, email/screen tool gating) | Verified (mechanism) | `agent/runtime.ts`, `agent/prompt.ts` | agent tests assert tool gating and prefix | Model compliance not guaranteed; approvals enforce actions |
| SEC-04 | Redacted logs, no telemetry, no secrets in responses | Verified (code review + secret scan) | `core/redact.ts`, `core/logger.ts`, `scripts/verify.ts` | verify secret scan 130 files clean | No dedicated unit test for every redaction pattern |
| SEC-05 | Privacy controls: email/memory sharing toggles, screen awareness, path guard | Verified (gating) / Verified (PathGuard) | settings, runtime tool filtering, `security/paths.ts` | gating test + path guard tests | UI toggles not visually verified |
| PLT-01 | macOS standalone app, DMG, tray/menu, sidecar lifecycle, launch-at-login control | Verified (build) / Implemented, unverified (GUI runtime) | `apps/desktop/**` | Tauri build produced `.app` (94.34 MiB) and verified DMG (43.09 MB); ad-hoc signed | GUI launch, tray clicks, autostart toggle not exercised by automation |
| PLT-02 | Windows application, NSIS installer, Windows tests | Blocked (unverified) | `tauri.windows.conf.json`, CI `desktop-windows` job, conditional Rust/TS code | None executed on Windows | Must be built/tested on a real Windows 10/11 machine or CI runner |
| PLT-03 | Coexistence with OpenUltron (separate identity, data dir, ports, no modification) | Verified (static) | `tauri.conf.json`, config defaults | Read-only checks of `/Users/hobartwang/OpenUltron` and data paths; no OpenUltron commands executed | Installed app not launched alongside OpenUltron in this turn |
| REL-01 | Private GitHub repo, commits, branch, push, PR | Verified | Git, `gh` | Repo private; `main` pushed (`fc4ba55`); workflow docs committed | PR/branch protection not created; must remain private |
| REL-02 | CI runs green on GitHub | Not started (workflows added) | `.github/workflows/*` | — | No GitHub Actions run observed |

## Blocked and unverified summary

**Blocked external dependencies**

1. Live free-cloud provider verification (NVIDIA, OpenRouter, Groq, OmniRoute): no API keys were available.
2. OmniRoute `edith-free` combo: the local gateway has no API key and only `ultron-free`; OpenEdith intentionally does not create or alter gateway combos.
3. Windows build/installer/runtime: no Windows environment; CI job not executed.
4. Speaker enrollment: requires a cloud speaker-embedding provider; local speaker models are not permitted.

**Implemented but not exercised end to end**

- Real microphone capture and wake flow in browser/WebView.
- Real Gmail/Outlook OAuth consent and live mailbox search; live cloud STT/TTS.
- File, app, clipboard, screen, web, and calendar tools against real external systems.
- Installed desktop app GUI launch, tray menu actions, pairing inside WebView, Keychain access.
- HUD interactions (button clicks, settings sliders, theme switching, approval modal in a browser).
- GitHub Actions workflow execution.

**Human acceptance still required**

- Audible speech output (explicit approval needed before any playback is enabled or tested).
- Visual review of the HUD and desktop app.
- Real provider keys and live acceptance check (`bun run acceptance:live`).
- Windows verification on real hardware or a CI runner.
- OAuth client setup and real email account connection.
