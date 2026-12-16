# Acceptance Criteria

Version 0.2.0. Verified means an automated check or build check ran on the build machine (macOS 26.6.2, arm64, Bun 1.4.5, rustc 1.99.1) and passed for the stated scope. Mocked-network tests are labeled. Live, Windows, and human checks are separate.

Legend: PASS (automated), LIVE PASS (real cloud call), PARTIAL, PENDING HUMAN, BLOCKED, FAIL.

## Phase 2 mandatory acceptance

| Criterion | Status | Evidence |
|---|---|---|
| OpenUltron-inspired emerald HUD | PASS (visual QA automated) | Three-column command deck + Canvas2D particle orb; Playwright screenshots reviewed at 1440/1024/820; `docs/screenshots/`; human review pending |
| No ordinary user-facing upstream branding | PASS (static review) | Public screens use EDITH/OpenEdith only; legal attribution stays in `UPSTREAM_NOTICES.md`/licenses |
| Professional, non-vibe-coded design | PASS (reviewed + fixed) | Rail labels 8 px and untruncated, no overflow at 1024, consistent tokens, focus styles, reduced motion, restrained glow except the orb |
| Real working microphone input | PENDING HUMAN | Capture pipeline rebuilt (AudioWorklet/fallback, pre-roll, VAD, WAV, watchdog, recovery); 25 HUD voice tests; no real mic session run |
| Functional wake phrase pipeline | PARTIAL | Transcript matching, sensitivity, typo tolerance, custom phrases tested; live wake requires cloud STT key + human speech |
| Configurable conversation timing | PASS | 22 conversation tests with `FakeClock`; follow-up 5–300 s or unlimited, separate end-of-speech pause, response-completion trigger, grace period, recovery |
| Live cloud AI connectivity where credentials permit | **LIVE PASS** | OmniRoute `ultron-free`: chat, streaming, instruction following, reasoning, tool call + result continuation, multistep tool loop; HUD chat executed `system_info` |
| Improved agent intelligence and tool execution | PASS (tested + live subset) | 38 tools, verified outcomes, loop protection, `unverified_action_claim`, approvals; live `system_info` + `file_list`; 198 backend tests |
| Functional persistent settings | PASS (spot-checked via HUD) | Toggling Guest mode in HUD changed backend setting; API tests cover PATCH/validate/export/replace/reset; all 47 controls schema-driven; installed data preserved |
| Reliable personal integrations where authorized | PARTIAL | Email fixtures: pagination, threads, attachments metadata, drafts, approved send, diagnostics; live OAuth/mailbox not connected; calendar missing-account path tested |
| Accurate diagnostics | PASS | Capabilities dashboard 19 rows from real backend checks; live completion test; reset/void follow-up tripwire voice; classified error diagnostics in voice panel |
| Strong privacy and security | PASS with documented residuals | Secret scan 0 findings, `bun audit` 0, OAuth escaping, CSP, safe opener, usage strings; personal email in 0.1.0 history remains (not rewritten); see `docs/PHASE2_SECURITY_AUDIT.md` |
| No unauthorized local AI | PASS | No local models installed/downloaded; no Ollama/Whisper/speaker models; speech code is cloud-only + deterministic DSP |
| No paid AI services | PASS | Free-only registry, combo allowlist, model filters; no paid fallback |
| No audio playback during development | PASS | Guard active (`audibleAllowed: false`); TTS `playbackAllowed: false`; HUD static check 29 files 0 playback APIs; no sound played |
| No volume or system audio changes | PASS (by rule/behavior) | No audio-control code invoked during work; no volume/mute/device commands run |
| Updated installed app and build artifacts | PASS | `~/Applications/OpenEdith.app` 0.2.0; `OpenEdith_0.2.0_aarch64.dmg` 43.16 MB verified; hidden launch smoke test passed; data preserved |
| Honest evidence-based verification | PASS | `VERIFICATION_REPORT.md`, `TEST_MATRIX.md`, `docs/PHASE2_SECURITY_AUDIT.md`; blocked/unverified listed explicitly |

## Addendum: computer control and personal assistant

| Criterion | Status | Evidence |
|---|---|---|
| Open/close/switch applications, windows, menus, UI elements, type/scroll | PARTIAL | `app_launch`, `app_activate`, `app_quit`, `app_list`, `windows_list` registered and validation-tested; macOS Accessibility/AppleEvents actions not exercised with desktop permissions |
| Files: search, read, create, organize; docs and spreadsheets | PASS (tests + live `file_list`) | `tools.test.ts` temp-folder lifecycle; `document_create`, `spreadsheet_create`; live `file_list` + `system_info` |
| Safe Terminal/PowerShell operations | PASS (gated tests) | `shell_run` approval-gated, dangerous-command blocklist, timeouts, cwd guard; approved `printf` ran; Windows PowerShell unverified |
| System info | PASS (live + tests) | Live model called `system_info`, summarized platform + CPU count |
| Browser use / web research | PARTIAL | `web_search` keyless live search returned 5 results; `web_fetch` with SSRF guard; `browser_open` registered; full multi-source research workflow with a live model not fully evaluated |
| Screen awareness opt-in | PASS (gating) / PENDING HUMAN (capture) | Tool hidden unless `screenAwareness` enabled and approval required; real capture not run |
| Multistep autonomous execution | PASS (bounded) | Live 2-tool loop complete; max agent steps, cancel, planner/verifier collaboration mocked tests; long open-ended goals not exhaustively evaluated |
| Email: multi-account search, read/unread, dates, labels/folders, pagination, attachments metadata, threads, drafts, approved send, monitoring rules | PARTIAL | Fixture/mocked tests and API tests pass; live Gmail/Outlook not connected; no raw send endpoint |
| Internet research with real source links | PARTIAL | Live keyless search verified; report cites only fetched results by prompt design; not evaluated across many queries |
| Personal productivity: calendar, reminders, notes/to-do, documents, package tracking, scheduled tasks, background research | PARTIAL | Reminders, tasks, calendar upcoming (missing-account path), documents, spreadsheets, scheduler/rules exist; package tracking not implemented as a dedicated tool; live Calendar/cross-app checks pending |
| Permissions and first-time setup interface | PASS (UI/build) / PARTIAL (OS flows) | Capabilities rows with actionable buttons opening OS settings via allowlisted `open_external_url`; usage strings added to Info.plist; real OS permission dialogs not clicked in automation |
| Capability and connection dashboard | PASS | 19 capability rows; per-provider real completion test; live HUD test returned `OPENEDITH_OK`; statuses never derived only from tool descriptors |
| Explicit approval for sensitive/irreversible actions | PASS (tests) | Risk policy, high-risk always asks, fingerprint-bound one-time approval, expiry, deny/cancel; email send and file delete require approval |
| No fabricated execution/completion | PASS | Prompt rule + `unverified_action_claim`; tool evidence appended; live checks report UNVERIFIED/SKIPPED honestly |
| No audio, no local AI, preserve OpenUltron | PASS | See above; `ultron-free` and OpenUltron untouched |

## A–H original criteria (status carried forward or updated)

- **A. Wake:** transcript matching/noise/sensitivity/duplicate tests PASS; real microphone at normal distance/speed PENDING HUMAN; cloud STT BLOCKED (no key).
- **B. Conversation:** follow-up timing, unlimited mode, pause independence, speech-before-expiry, cancellation, context PASS; real audio timing PENDING HUMAN.
- **C. Cloud AI:** live chat/streaming/instruction/reasoning/function calling/multistep **LIVE PASS** via OmniRoute; direct NVIDIA/OpenRouter/Groq keys BLOCKED (no keys); `edith-free` BLOCKED; live fallback UNVERIFIED; free-only policy PASS.
- **D. Email:** fixture search/read/unread/pagination/limit/exclusions/scout expansion/no_results/incomplete PASS; real OAuth live BLOCKED; drafts/attachments/threads/diagnostics PASS (fixture).
- **E. Computer control:** system info live PASS; temp files/search/live tool tests PASS; shell approval PASS; app launch/clipboard/screen capture/macOS Calendar PENDING HUMAN; benchmarks not measured.
- **F. HUD:** build/typecheck/tests PASS; capabilities/connections/settings views QA'd in Chromium; real settings persistence spot-checked; human review of installed WKWebView pending; all 47 controls not individually clicked.
- **G. Security:** auth/pairing/rate limit/Host/Origin PASS; secret scan clean; path guard PASS; untrusted tool output prefix PASS; CSP tightened; residual items in `docs/PHASE2_SECURITY_AUDIT.md`.
- **H. Platform:** macOS app/DMG build PASS; installed 0.2.0 hidden smoke PASS; Windows BLOCKED; GitHub Actions not run; independent auditor review recorded in final report.

## Audio rule and human checks still required

No sound was played; no volume, mute, output device, or microphone gain was changed. All audio-related tests are silent/synthetic or mocked.

1. Open `~/Applications/OpenEdith.app`, review the installed HUD visually, pair, and check compact mode, reduced motion, approval modal, and tray actions.
2. Configure a free cloud STT key, grant Microphone permission, and test "Hey Edith" / custom phrases, noise, speed/distance, interrupts, and follow-up timing.
3. Connect a live Gmail/Outlook account with your own OAuth client and verify real searches, pagination, threads, drafts, and approved send.
4. Optionally create `edith-free` in OmniRoute; test direct NVIDIA/OpenRouter/Groq keys with Test connection.
5. Build and test on Windows 10/11; run GitHub Actions.
6. Grant Accessibility/Automation/Calendar permissions if you want EDITH to control apps, menus, clipboard, screen capture, or local Calendar.
7. Explicitly authorize audible output before any playback is enabled or tested.
