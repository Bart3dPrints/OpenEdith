# Implementation Status

Version: 0.2.0 (Phase 2 overhaul)
Last updated: 2026-12-16
Machine-readable registry: `docs/requirements.json`
Detailed evidence: `VERIFICATION_REPORT.md`, `TEST_MATRIX.md`, `ACCEPTANCE_CRITERIA.md`, `docs/PHASE2_SECURITY_AUDIT.md`

Status vocabulary: **Not started**, **In progress**, **Implemented, unverified**, **Verified**, **Blocked**, **Failed**.

"Verified" means an automated check on the build machine (macOS 26.6.2, arm64, Bun 1.4.5, rustc 1.99.1) actually ran and passed for the stated scope. Mocked-network tests are labeled as such. Live cloud AI through the local OmniRoute gateway was verified live on 2026-12-16. Hardware details are intentionally omitted from this public repository.

## Summary by area

| Area | Status | Evidence / limits |
|---|---|---|
| Shared contracts and settings schema | Verified | `bun run typecheck`; settings tests; 47 controls wired through the backend settings service |
| Local API, auth, pairing, CORS, Host validation | Verified | API/security tests + new Phase 2 API tests (`api-phase2.test.ts`, 6 tests) |
| Audio output guard (silent build) | Verified | Guard tests, `/api/audio/guard/check`, HUD static check (29 files, 0 playback APIs); audible playback remains blocked |
| Speech output architecture | Verified with silent/mock sinks | `speech-output.test.ts` (queue, authorization, cancellation, completion, blocked sink); real cloud TTS unavailable without credentials |
| Conversation state machine and timing | Verified | `conversation.test.ts` with `FakeClock` (response completion, follow-up grace, error recovery, watchdog) |
| Live cloud AI via OmniRoute `ultron-free` | **Verified live** | `EDITH_LIVE_CHECK=1 bun run acceptance:live`: chat, streaming, instruction following, reasoning (240), tool call + continuation (`system_info`), multistep (`system_info` + `file_list`) all PASS; GUI chat turn executed `system_info` and returned real CPU/platform |
| Direct NVIDIA / OpenRouter / Groq keys | Blocked (no keys) | Adapters, filtering, connection test and mocked tests pass; no direct keys supplied |
| OmniRoute `edith-free` combo | Blocked (no gateway auth) | Only `ultron-free` exists; left untouched. `edith-free` is accepted automatically when created in OmniRoute |
| Agent runtime, tool validation, approvals, evidence | Verified | `agent.test.ts`, `tools.test.ts`, `api-phase2.test.ts`; 38 tools; loop protection; `unverified_action_claim` |
| Computer-control tools | Verified (safe subset live/mocked) | File tools, system info, shell approval, app/web/clipboard/calendar gating tested; live `system_info` + `file_list` ran through real model; app launch/browser/clipboard/calendar OS actions not exercised on the user desktop |
| Web research | Verified (live keyless search) | `web_search` returned 5 results during build; `web_fetch` SSRF guard; results treated as untrusted |
| Memory service and commands | Verified | `security.test.ts`, `api.test.ts`; keyword retrieval, export/delete, secret rejection |
| Email parsing, fixtures, drafts, attachments, threads | Verified (fixture/mocked) | `email.test.ts`, `api-phase2.test.ts`; Gmail/Outlook live OAuth and live mailbox unverified |
| Monitoring rules, tasks, notifications API | Verified (fixture/mocked) | API tests; background scheduling over time not observed |
| Path guard, secret allowlist, URL validation | Verified | `security.test.ts`, `api.test.ts`; `safeFetch` DNS-rebinding gap documented |
| Noise analysis and wake-phrase matching | Verified (signal/transcript unit tests) | `noise.test.ts`, `wake.test.ts`; live microphone/wake accuracy not measured |
| HUD redesign, orb, Capabilities, Connections, Settings | Verified via browser QA + tests | 42 Vitest tests; Playwright QA at 1440×900, 1024×768, 820×900; real live completion and real chat turn through HUD; screenshots in `docs/screenshots/`; human visual acceptance still recommended |
| Installed macOS app and DMG | Verified build + smoke test | `OpenEdith.app` 94.47 MiB, `OpenEdith_0.2.0_aarch64.dmg` 43.16 MB (hdiutil verified); installed at `~/Applications/OpenEdith.app`, launched hidden, health 0.2.0, audio guard blocked, conversation standby, data preserved, processes stopped |
| Windows build, installer, runtime | Blocked (unverified) | No Windows machine/runner; CI workflow exists but not run |
| Speaker recognition (enrolled-only wake) | Blocked (honest) | No free cloud voice-verification provider; no local speaker model. Anyone/Guest work; enrolled-only returns 409 `speaker_verification_unavailable`; capability row shows Unavailable |
| Public GitHub repository and Phase 2 branch | Verified | Repository is public; work is on `phase2/overhaul`, fast-forwarded to `main` after review. GitHub secret scanning/Dependabot alerts disabled |
| Human acceptance (audible output, real mic, live OAuth/STT/TTS, Windows) | Pending human/external | Listed in `ACCEPTANCE_CRITERIA.md` |

## Phase 2 requirement details

### Voice, wake, speaker, conversation

| ID | Requirement | Status | Evidence | Limitations |
|---|---|---|---|---|
| P2-VOICE-01 | Real continuous microphone capture in HUD: AudioWorklet + fallback, zero-gain sink, pre-roll ring buffer, WAV encoding, VAD, watchdog | Implemented, unverified (real mic) | `apps/hud/src/lib/voice.ts`, `hooks/useVoice.ts`, `voice.test.ts` (25 tests), HUD static no-audio check | Real microphone capture in installed WKWebView needs mic permission and human test |
| P2-VOICE-02 | Recovery after focus/visibility/device changes, diagnostics, classified errors, duplicate guard | Verified (logic/build) | `useVoice.ts`, `VoicePanel.tsx`, HUD tests | Not exercised with real hardware |
| P2-SPK-01 | Speaker modes: anyone, guest, enrolled-only with honest unavailability | Verified (blocked behavior) | `conversation/service.ts` returns 409 with explanation; capability row `unavailable` | No cloud voice-embedding provider; enrollment returns 501; no fake enrollment |
| P2-CONV-01 | Follow-up starts after response completion, 5–300 s or unlimited, separate pause, speech before expiry wins, error recovery, text completion when audio blocked | Verified | `conversation.test.ts` (22 tests), `FOLLOWUP_SPEECH_GRACE_MS`, watchdog | Real audio timing not measured |

### Cloud AI and intelligence

| ID | Requirement | Status | Evidence | Limitations |
|---|---|---|---|---|
| P2-AI-01 | Live cloud chat, streaming, instruction following, reasoning | **Verified live** | `acceptance:live`: omniroute:ultron-free, 104–1018 ms, OPENEDITH_OK, stream deltas, BANANA, 240 | Depends on local OmniRoute running; `/v1/models` needs a key, chat works on loopback with existing combo |
| P2-AI-02 | Live function calling, result continuation, multistep tool execution | **Verified live** | `system_info` round trip (2 steps, complete); `system_info` + `file_list` both executed, complete; HUD chat executed `system_info` | More complex tool plans not exhaustively evaluated |
| P2-AI-03 | Connection test with real completion, verified marker, latency, preview | Verified | `connection-test.ts`, `providers.test.ts`, `api-phase2.test.ts`, HUD test returned `Live completion succeeded · omniroute:ultron-free · 884 ms · OPENEDITH_OK` | — |
| P2-AI-04 | Task-aware routing, manual selection, sticky model, performance tracking, reasoning-aware token budget | Verified (mocked/unit + live) | `router.ts`, `providers.test.ts` | Live model quality comparisons across multiple providers not measured (one live provider) |
| P2-AI-05 | Planner/verifier collaboration optional | Verified (mocked) | `agent.test.ts` | Real verifier accuracy not measured |
| P2-AI-06 | `edith-free` combo | Blocked | Not created; gateway dashboard requires auth | Create in OmniRoute dashboard from free upstreams |

### Tools, computer control, personal assistant

| ID | Requirement | Status | Evidence | Limitations |
|---|---|---|---|---|
| P2-TOOLS-01 | 38 typed tools, validation, permissions, verified outcomes, evidence | Verified | `tools.test.ts`, `agent.test.ts`, `api-phase2.test.ts` | OS-specific app/menu/UI automation requires Accessibility permission; not exercised on desktop |
| P2-TOOLS-02 | Agent loop: dedupe, max 8 calls/step, loop protection, no false completion from text claims | Verified | `agent.test.ts`, live tool round trips | — |
| P2-TOOLS-03 | Files: temp folder/file create, read, write, search, list, move, organize, delete (guarded) | Verified (tests + live `file_list`) | `tools.test.ts` creates/reads/searches/moves/deletes in temp home dir | PathGuard confines to home; `/tmp` is rejected by design |
| P2-TOOLS-04 | Apps, windows, clipboard, shell, screen capture, calendar, reminders, tasks, web research, browser open | Verified (gating/validation) / live subset | `tools.test.ts`, `agent.test.ts`, live keyless web search | Launching apps/browser, clipboard, screen capture, macOS calendar not exercised automatically |
| P2-EMAIL-01 | Pagination, folders/labels, thread summaries, attachments metadata, drafts, approved send, diagnostics, Gmail/Outlook scopes | Verified (fixture/mocked) | `email.test.ts`, `api-phase2.test.ts` (no raw send route, 404) | Live OAuth/mailbox not connected |
| P2-CAL-01 | Calendar upcoming via API + macOS fallback | Verified (missing-account path) / unverified live | `api-phase2.test.ts` returns no OS prompt without account | Real macOS Calendar read not exercised |
| P2-UI-01 | Capabilities dashboard with real statuses, actions, live test | Verified (API + browser) | 19 rows returned and rendered; HUD live completion test verified | Some rows depend on future credentials |
| P2-UI-02 | Every visible setting wired and persistent | Verified (spot-check through HUD + API tests) | Toggling Guest mode in HUD changed backend `guestMode` to true; API tests cover validation/PATCH/reset | Not every one of 47 controls clicked in browser |
| P2-SEC-01 | Public repo audit, secret scan, OAuth escaping, CSP, safe opener, usage strings | Verified | `docs/PHASE2_SECURITY_AUDIT.md`, `bun run verify`, `bun audit` | Personal email in two 0.1.0 commit author fields remains; GitHub alert feeds disabled; history rewrite not done |

## Blocked and unverified summary

**Blocked external dependencies**
1. Live cloud STT and TTS: no Groq/Deepgram/NVIDIA/custom speech credentials configured.
2. OmniRoute `edith-free` combo: requires authenticated dashboard/API action; `ultron-free` preserved untouched.
3. Gmail/Outlook live OAuth and mailbox: no OAuth client ID/secret and no authorized live account connected.
4. Windows build/installer/runtime: no Windows environment available; CI job not executed.
5. Speaker recognition: requires a free cloud voice-embedding provider; local speaker models are not permitted.
6. GitHub Actions execution, secret scanning, Dependabot alerts: workflows exist but no CI runs observed; alert features disabled on the repository.
7. `cargo audit`: not installed/available in this environment.

**Implemented but not exercised end to end**
- Real microphone capture, wake phrase, permission prompt, device-change recovery, and wake accuracy in the installed app.
- Live cloud STT/TTS synthesis through a real speech provider.
- Real Gmail/Outlook consent, search, drafts, approved send, attachments.
- macOS app launch/activate/menu control, clipboard, screen capture, Calendar AppleScript read on real desktop permissions.
- Tray menu clicks, launch-at-login toggle, and WebView pairing inside the installed app (browser HUD pairing was exercised).
- Idle CPU, renderer frame cost, microphone processing cost and Windows performance were not measured. Startup time and idle memory were measured once (hidden installed app: 1,723 ms to `/api/health` HTTP 200; idle RSS 35.8 MB server, 91.1 MB desktop main process) and are recorded in `VERIFICATION_REPORT.md`.

**Human acceptance still required**
- Audible output (explicit approval needed before enabling or testing).
- Human visual review of the installed app HUD at the user's preferred sizes.
- Real speech session with cloud STT key and microphone permission (wake phrase at normal speed/distance, interrupts, follow-up timing).
- OAuth client setup, real mailbox tests, Windows test, and final provider quality comparisons.
