# Task Board

Version 0.2.0. Status values: `done`, `blocked`, `human`. Board reflects actual evidence in `VERIFICATION_REPORT.md`; no blocked item is marked done.

## Done (verified on macOS; mocked network where labeled)

| ID | Task | Evidence |
|---|---|---|
| P2-001 | Durable Phase 2 directive and addendum recorded | `docs/PHASE2_DIRECTIVE.md` |
| P2-002 | Upstream audit of OpenUltron and OpenJarvis (local clones), legal attribution preserved, no upstream user-facing branding | `UPSTREAM_NOTICES.md`; HUD/UI uses EDITH/OpenEdith only |
| P2-003 | Emerald particle HUD redesign (three-column layout, Canvas2D orb, state/mic modulation, compact/reduced-motion, 8 px legible rail) | `apps/hud/src/components/{NeuralOrb,AssistantView,Rail,TopBar,StatusPanel,StateOrb}.tsx`, `lib/orbEngine.ts`, `orbEngine.test.ts` (6); QA screenshots `docs/screenshots/` |
| P2-004 | Capabilities / first-time setup dashboard with real statuses and live completion test | `apps/server/src/capabilities.ts`, `capabilities.test.ts` (4), `CapabilitiesView.tsx`; live HUD test `OPENEDITH_OK · omniroute:ultron-free · 884 ms` |
| P2-005 | Connections provider test + live voice catalog | `providers/connection-test.ts`, `voice/tts.ts` voices, `ConnectionsView.tsx`, `api-phase2.test.ts` |
| P2-006 | Voice capture pipeline rebuild (AudioWorklet/fallback, pre-roll, WAV, VAD, watchdog, recovery, diagnostics, classified errors) | `lib/voice.ts`, `hooks/useVoice.ts`, `VoicePanel.tsx`, `voice.test.ts` (25) |
| P2-007 | Continuous conversation timing, grace, recovery, speech watchdog, text-completion trigger | `conversation/machine.ts`, `conversation/service.ts`, `conversation.test.ts` (22) |
| P2-008 | Live free-cloud AI via OmniRoute `ultron-free`: chat, stream, instruction, reasoning, function call, result continuation, multistep | `EDITH_LIVE_CHECK=1 bun run acceptance:live` → 6 PASS, 0 FAIL, 1 UNVERIFIED, 1 SKIPPED; HUD live tool turn |
| P2-009 | Connection-test and live-check reasoning token budget fix; OmniRoute health/fallback combo corrections | `connection-test.ts`, `providers/openai-compatible.ts`, `registry.ts`, `providers.test.ts` |
| P2-010 | 38 real tools + agent loop hardening (dedupe, 8 calls/step, loop protection, unverified claim detection) | `tools/*`, `agent/runtime.ts`, `tools.test.ts`, `agent.test.ts`; live `system_info` + `file_list` |
| P2-011 | Email expansion (pagination, folders/labels, threads, attachments metadata, drafts, approved send, diagnostics, Gmail/Outlook scopes) | `integrations/email/*`, `oauth.ts`, `email.test.ts`, `api-phase2.test.ts`; no raw send route |
| P2-012 | Calendar API + macOS Calendar fallback parser | `integrations/calendar.ts`, `/api/calendar/upcoming`, missing-account test |
| P2-013 | Silent speech-output architecture (synthesis/authorization/queue/sinks/events/cancel) | `voice/output.ts`, `speech-output.test.ts` (11); guard remains blocked |
| P2-014 | Settings wiring and HUD↔backend persistence check | Guest mode toggled in HUD observed as `true` in backend settings; API tests; honest unavailable notes |
| P2-015 | Security and public-repo audit, doc privacy cleanup, OAuth escaping, CSP, allowlisted external opener, usage strings | `docs/PHASE2_SECURITY_AUDIT.md`, `scripts/verify.ts`, `main.rs`, `tauri.conf.json`, `Info.plist`, tracked docs cleaned |
| P2-016 | Browser visual QA at 1440/1024/820 with fixes | Playwright MCP against temp backend; no overflow at 1024; issues fixed (rail labels, mic indicator, pluralization, copy) |
| P2-017 | Automated verification | `bun run verify` exit 0; 198 backend + 43 HUD tests; secret scan 161 files clean; HUD audio check 29 files 0 playback APIs |
| P2-018 | Desktop build, DMG and installed-app update preserving data | `OpenEdith.app` 94.47 MiB; `OpenEdith_0.2.0_aarch64.dmg` 43.16 MB verified; `~/Applications/OpenEdith.app` 0.2.0 hidden launch, health/status/audio guard verified, processes stopped, port free |
| P2-019 | Docs, registry, report, task board, screenshots updated | `README.md`, `CHANGELOG.md`, `IMPLEMENTATION_STATUS.md`, `VERIFICATION_REPORT.md`, `ACCEPTANCE_CRITERIA.md`, `TEST_MATRIX.md`, `TASK_BOARD.md`, `docs/*` |
| P2-020 | Independent audit and public branch/main push | `freebuff-auditor` review recorded in final report; changes committed on `phase2/overhaul` and pushed to public repository |

## Blocked (external dependency or explicit rule)

| ID | Task | Blocker | Next action |
|---|---|---|---|
| B-001 | Live cloud STT and TTS | No Groq/Deepgram/NVIDIA/custom speech credentials | Add speech credentials in Connections; run `EDITH_LIVE_CHECK=1 bun run acceptance:live`; verify voice catalog |
| B-002 | OmniRoute `edith-free` combo | Gateway catalog/dashboard requires auth; only existing `ultron-free` exists and was preserved untouched | Create `edith-free` in the OmniRoute dashboard from free upstreams; OpenEdith accepts it automatically |
| B-003 | Real Gmail/Outlook OAuth and live email search/drafts/send | No OAuth client ID/secret or authorized account | Create Google/Microsoft OAuth apps; add secrets; connect in Connections; test with a real mailbox |
| B-004 | Direct NVIDIA / OpenRouter / Groq live keys | No direct keys supplied | Add free keys; use Test connection |
| B-005 | Windows build, NSIS installer, Windows runtime tests | No Windows machine/runner available here | Run `desktop-windows` CI job or build on Windows 10/11 x64 |
| B-006 | Speaker enrollment / enrolled-only wake | No free cloud voice-embedding provider; local speaker models forbidden | Integrate an authorized free cloud voice-verification provider or keep Anyone/Guest |
| B-007 | GitHub Actions runs, secret scanning alerts, Dependabot alerts | No observed CI runs; alert feeds return 404/403 (disabled) | Enable repository security features; check Actions results; fix runner-specific issues |
| B-008 | `cargo audit` | Not installed/available in this environment | Run in CI or local cargo-audit-enabled environment |
| B-009 | Git history personal email in two 0.1.0 commits | History rewrite needs explicit user approval; not done | User may enable GitHub email privacy and approve history rewrite separately |

## Human acceptance (pending user)

| ID | Check | How |
|---|---|---|
| H-001 | Audible output | Explicitly authorize audio before any playback is enabled/tested; then validate voices, speed, barge-in |
| H-002 | Installed app visual review | Launch `~/Applications/OpenEdith.app`; check emerald HUD, orb states, themes, compact mode, reduced motion, approval modal, tray, pairing |
| H-003 | Real microphone and wake phrase | Configure cloud STT, grant Microphone permission, test "Hey Edith"/custom phrases at normal speed, quiet speech, distance, background noise, device changes |
| H-004 | Runtime coexistence with OpenUltron | Launch both; confirm separate ports/data and OpenUltron still works |
| H-005 | Live provider quality comparison | With keys, compare Auto/Fast/Reasoning modes, latency, tool selection, fallback |
| H-006 | Live email + calendar + desktop tools | Connect accounts; grant Accessibility/Automation/Calendar permissions; test real search, drafts, approved send, app/window control, clipboard, screen capture |
| H-007 | Startup at login and tray lifecycle | Toggle login item, test Show/Hide/Restart Backend/Quit, leave off unless desired |
| H-008 | Windows acceptance | Install NSIS build on Windows 10/11; test tray, PowerShell tool, notifications, Credential Manager, uninstall |
| H-009 | Performance measurements | Partial: startup (1,723 ms to /api/health 200) and idle RSS (35.8 MB server + 91.1 MB desktop main) measured once on the installed hidden app (`VERIFICATION_REPORT.md` Packaging #7); idle CPU, renderer frames, mic processing, network latency profiling and Windows still open |
