# Acceptance Criteria

This file records the acceptance scenarios from the project directive (sections A–H) and the real status of each. **Verified** means an automated test or build check ran on this machine (macOS 26.6.2, arm64, Bun 1.4.5) and passed for the stated scope. Mocked-network tests are labeled. Live, Windows, and human checks are separate.

Legend: PASS (automated), PARTIAL (some sub-checks automated, others pending), PENDING HUMAN, BLOCKED (external dependency), FAIL (not met).

## A. Wake-word system

| Criterion | Status | Evidence |
|---|---|---|
| Detect default wake phrase ("Hey Edith", "Edith") | PASS (automated, transcript logic) | `tests/wake.test.ts` |
| Detect customized wake phrase | PASS (automated) | `tests/wake.test.ts` (multi-phrase, longest match, sensitivity) |
| Reject unrelated background speech | PASS (automated) | `tests/wake.test.ts` negative cases |
| Handle ordinary noise / classify conditions | PASS (automated unit) | `tests/noise.test.ts` quiet/keyboard/fan/ordinary/noisy classification; threshold adaptation |
| Sensitivity adjustment changes acceptance | PASS (automated) | "Edit" accepted at 0.65, rejected at 0.5 |
| Avoid duplicate triggers / bounded history | PASS (automated) | `WakeDetector` history cap test |
| Recover after audio device changes | PENDING HUMAN | Device selection and teardown exist in HUD `VoiceCapture`; real device changes not tested |
| Real microphone at normal volume/distance; 95% first-attempt target | PENDING HUMAN | Requires real microphone, cloud STT key, and human speech; not measured |

Note: wake matching runs on cloud STT transcripts. There is no on-device wake-word model (see local-AI restriction).

## B. Conversation

| Criterion | Status | Evidence |
|---|---|---|
| Continue after a response without repeating the wake word | PASS (automated) | `tests/conversation.test.ts` follow-up + context test; state enters `followup_listening` |
| Follow-up begins at 29 s and ends at 30 s default | PASS (automated) | `FakeClock` advances 28 999 ms / +1 s / +1 ms |
| Return to standby after inactivity | PASS (automated) | `followup_timeout` event and standby state |
| Unlimited conversation mode | PASS (automated) | No timer/deadline; state persists after 24 h advance |
| Interrupt or cancel a response | PASS (automated core) | `cancelActive` aborts in-flight turn → cancelled outcome, standby; speech-start conflict/ barge-in tested; real audio interruption pending human |
| Preserve conversational context | PASS (automated) | Model request includes prior user message; SQLite stores both turns |
| Separate end-of-speech delay from follow-up timeout | PASS (automated) | Changing `endOfSpeechMs` does not change follow-up deadline |
| Speech just before expiry wins | PASS (automated) | `onSpeechStarted` during follow-up cancels timer; state stays listening |
| Follow-up duration adjustable 5–300 s | PASS (automated via settings schema and timing tests) | Settings validation rejects out-of-range |

## C. Cloud AI

| Criterion | Status | Evidence |
|---|---|---|
| Actual NVIDIA chat completion | BLOCKED | No `NVIDIA_API_KEY` available; `acceptance:live` ready |
| Actual streaming response | PASS (mocked) / BLOCKED (live) | SSE parsing and delta tests in `tests/providers.test.ts`, `tests/agent.test.ts` |
| Actual function call and function-result continuation | PASS (mocked) / BLOCKED (live) | `system_info` tool flow and shell approval flow tests |
| Multistep tool execution | PASS (mocked) | multi-step loop, max steps partial test |
| Manual model switching | PASS (mocked) | Manual routing and validation tests; unknown/paid rejected |
| Automatic model routing | PASS (mocked) | `classifyTask` tests across modes |
| Provider failure and fallback | PASS (mocked) | edith-free 503 → ultron-free; fallback events; all-failed error |
| Free-only policy enforcement | PASS (automated) | Filtering tests; `model_not_allowed` before network call; URL validation |
| Real OmniRoute `edith-free` combo | BLOCKED | Gateway health 200 but `/v1/models` 401; only `ultron-free` exists; unchanged |
| Real rate-limit handling | BLOCKED (live) | Error mapping tested with mocked 429 |

## D. Email

| Criterion | Status | Evidence |
|---|---|---|
| Read and unread messages | PASS (fixture) | 9 unread / 13 read fixture tests; `is:read`/`is:unread` |
| Matching messages older than latest ten | PASS (fixture) | "scout" returns 10 matches including messages 11–45 days old; all 22 messages searched |
| Keyword and semantic variations | PASS (fixture) | Expansion to Boy Scouts, Scouting, Troop 255, Patrol, Camping trip, Merit badges, Court of Honor; exclusions honored |
| Multiple authorized accounts | PARTIAL | Account model, per-account search and OAuth adapters implemented; real multi-account not verified live |
| No matching messages | PASS (fixture) | `no_results` for "xylophone-quantum" |
| Authentication failure | PASS (mocked error mapping) / BLOCKED (live) | Service classifies auth errors; live Gmail/Outlook not run |
| Incomplete search | PASS (fixture) | limit 3 → `incomplete`, `truncated: true` |
| Pagination | PARTIAL | Gmail `nextPageToken`/Graph paging implemented; fixture page/limit logic tested; live paging unverified |
| No fabricated results | PASS (automated) | Empty results return `no_results` only after successful search; errors throw distinct codes |
| Real OAuth account connection | BLOCKED | No OAuth client credentials; `oauth_not_configured` (503) tested |

## E. Computer control and agent behaviour

| Criterion | Status | Evidence |
|---|---|---|
| Open a safe test application | PENDING HUMAN | `app_launch` implemented; not run here |
| Create a temporary test folder | PENDING HUMAN | `file_create` exists; tool e2e not automated |
| Find a known test file / verify contents | PARTIAL | `file_search`/`file_read` implemented; PathGuard tested; tool e2e pending |
| Retrieve system information | PASS (automated) | `system_info` tool flow returns real platform/CPU data in test |
| Cancel a running task | PASS (automated core) | `cancelActive` abort test; approvals cancel; task cancel API test |
| Deny an unauthorized sensitive action | PASS (automated) | `shell_run` denial test: blocked, evidence appended, command not executed |
| Verify failed actions are reported as failures | PASS (automated) | Unknown tool, invalid arguments, hidden failure, denied approval tests |
| Safe approved shell action executes and is verified | PASS (automated) | Approved `shell_run` runs `printf openedith-approved`; output returned to model |
| Screen capture opt-in gating | PASS (automated) | Hidden from tools unless `screenAwareness`; real capture pending human |

## F. HUD

| Criterion | Status | Evidence |
|---|---|---|
| Every visible setting connected to implementation | PARTIAL | Settings schema/meta drives controls; API PATCH/PUT/reset/export tested; every control not clicked in a browser |
| Theme changes | PARTIAL | Theme enum and persistence tested at API; visual switch not manually reviewed |
| Actual voice selection / speed / pitch affect synthesis | PASS (automated, mocked TTS) | TTS request body assertions for voice/speed/pronunciation; pitch WAV shift test |
| Actual follow-up duration / end-of-speech duration | PASS (automated backend) | Timing tests; HUD slider wiring not browser-tested |
| Actual model switching | PASS (automated backend) | Manual routing tests; HUD control not browser-tested |
| Settings persist across restart | PASS (automated backend) | `SettingsService` load/update/replace/reset tests in API test; real app restart pending human |
| Accurate task progress | PARTIAL | Task API + events tested; HUD Activity view not visually verified |
| Accurate error indicators | PARTIAL | Diagnostics API tested (warnings, audio guard, providers); HUD rendering not visually verified |
| HUD build and typecheck | PASS | `bun run build:hud`, typecheck; 19 Vitest tests |

## G. Security

| Criterion | Status | Evidence |
|---|---|---|
| Credentials absent from repository | PASS (automated scan) | `scripts/verify.ts` secret scan over 130+ files clean (placeholders allowed only in tests/docs) |
| Unauthorized requests rejected | PASS | 401 tests; 403 Host/Origin/client-header tests; pairing rate limit |
| Retrieved-content prompt injection rejected | PARTIAL | Untrusted-data prefix and system/policy rules tested; no model-behavior live test |
| Dangerous actions require appropriate approval | PASS | Permission + approval tests: high always asks, fingerprint binding, expiry, denial |
| Sensitive information redacted | PARTIAL | Redaction utilities used and tested indirectly; dedicated unit tests pending |
| Audio output guard blocks all development playback | PASS | Guard unit tests; `/api/audio/guard/check` returns `allowed:false`; TTS `playbackAllowed:false`; HUD static check |
| PathGuard blocks outside-home, symlink escape, sensitive files | PASS | 7 path guard tests |

## H. Platform and release

| Criterion | Status | Evidence |
|---|---|---|
| macOS build | PASS | `.app` (94.34 MiB) built by Tauri; server binary 83.91 MB; HUD dist built |
| macOS DMG installer | PASS | `OpenEdith_0.1.0_aarch64.dmg` (43.09 MB), `hdiutil verify` passed |
| macOS application launch / service startup / pairing in WebView | PENDING HUMAN | App installed; GUI launch check is human-visible and not automated |
| Coexistence with OpenUltron | PASS (static) / PENDING HUMAN (runtime) | Separate bundle id, data dir, port, app name; no OpenUltron files touched; runtime coexistence check is human |
| Windows build | BLOCKED | CI `desktop-windows` job defined, not executed; no Windows runner here |
| Windows installer | BLOCKED | NSIS config present; not built or verified |
| Windows automated tests on actual Windows runner | BLOCKED | CI matrix includes `windows-latest`; not yet run |
| Private GitHub repository, commits, branch, PR | Tracked in `VERIFICATION_REPORT.md` | Created and pushed during this milestone; visibility must remain private |
| Independent review | See final report | One auditor pass performed after implementation |

## Audio testing rule

All audio tests in this milestone are silent and synthetic: generated PCM/WAV samples for pitch shifting and level analysis, in-memory base64 audio validation, and mocked STT/TTS HTTP. No sound was played, and no system volume, mute, or output device was changed. **Audible user acceptance testing remains pending explicit user authorization.**

## Human-only checks still required

1. Launch `~/Applications/OpenEdith.app`, inspect the HUD visually, complete pairing, click every control, switch themes, toggle reduced motion and compact mode.
2. Verify tray menu actions and that Quit stops only the OpenEdith backend.
3. Confirm coexistence with running OpenUltron (OpenUltron still works; ports and data remain separate).
4. Provide free provider keys and run `EDITH_LIVE_CHECK=1 bun run acceptance:live`; verify live streaming and function calling.
5. Configure OAuth client credentials, connect Gmail/Outlook, test real search, pagination, and disconnect.
6. Test real microphone capture, voice wake phrase, sensitivity, device change recovery, and wake history.
7. Run the macOS real-time/performance measurements (startup, idle CPU/RAM, latency).
8. Build and install on Windows 10/11; test tray, PowerShell tool, notifications, Credential Manager, uninstall.
9. Explicitly authorize audible output before any playback is enabled or tested.
