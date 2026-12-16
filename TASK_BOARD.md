# Task Board

Status values: `todo`, `doing`, `done`, `blocked`. This board tracks engineering work for version 0.1.0 and the concrete next actions.

## Done (verified on macOS, mocked network where noted)

| ID | Task | Evidence |
|---|---|---|
| T-001 | Environment and upstream audit; preserve OpenUltron | Capability report in `VERIFICATION_REPORT.md`; no OpenUltron files changed |
| T-002 | Monorepo scaffold, shared contracts, settings schema, versioned storage | `packages/contracts`, `apps/server/src/storage`, typecheck |
| T-003 | Local API with bearer + cookie pairing, Host/Origin checks, strict schemas | `apps/server/tests/api.test.ts`, `tests/security.test.ts` |
| T-004 | Audio output guard and silent TTS output | `tests/voice-guard.test.ts`; `scripts/verify.ts` HUD static check |
| T-005 | Conversation state machine, follow-up timing, unlimited mode, barge-in, local commands | `tests/conversation.test.ts` |
| T-006 | Free-only provider registry, routing, fallback, cloud STT/TTS adapters | `tests/providers.test.ts`, `tests/voice-guard.test.ts` |
| T-007 | Agent runtime, tool execution, approvals, untrusted tool output, evidence, collaboration | `tests/agent.test.ts`, `tests/security.test.ts` |
| T-008 | Memory service and explicit commands | `tests/security.test.ts`, `tests/api.test.ts` |
| T-009 | Email query parser, fixture mailbox, search/read service, API rules | `tests/email.test.ts`, `tests/api.test.ts` |
| T-010 | Noise analysis and wake phrase matching | `tests/noise.test.ts`, `tests/wake.test.ts` |
| T-011 | HUD build, themes/settings views, pure-logic tests | `bun run build:hud`, 19 HUD tests |
| T-012 | Desktop shell, sidecar build, macOS `.app`, DMG | `bun run desktop:build`; DMG verified by `hdiutil verify` |
| T-013 | Verification script, live-check CLI, CI workflows | `scripts/verify.ts`, `apps/server/src/cli/live-check.ts`, `.github/workflows/` |
| T-014 | Documentation and governance set | `README.md`, `docs/*`, `IMPLEMENTATION_STATUS.md`, this board, `ACCEPTANCE_CRITERIA.md`, `TEST_MATRIX.md`, `VERIFICATION_REPORT.md`, `SECURITY.md`, `PRIVACY.md`, `CHANGELOG.md`, `docs/requirements.json` |
| T-015 | Full automated test pass | 135 backend + 19 HUD tests pass; typecheck passes |
| T-016 | Private GitHub repository, push, installed dev app smoke test | Private repo `https://github.com/Bart3dPrints/OpenEdith` pushed; `~/Applications/OpenEdith.app` launched hidden, health/status verified, processes stopped cleanly |

## Blocked (external dependency or explicit rule)

| ID | Task | Blocker | Next action |
|---|---|---|---|
| B-001 | Live NVIDIA / OpenRouter / Groq / OmniRoute chat, streaming, function-calling run | No free provider credentials were available | Set `EDITH_LIVE_CHECK=1` and provider env keys, then run `bun run acceptance:live` |
| B-002 | Create OmniRoute `edith-free` combo | Gateway `/v1/models` 401; only `ultron-free` exists; no key; must not modify existing combo | In the OmniRoute dashboard, add an `edith-free` combo from free upstreams; verify in Connections |
| B-003 | Real Gmail/Outlook OAuth and live email search | No OAuth client credentials | Create OAuth apps, add `oauth.*.clientId/clientSecret`, connect in HUD, run live checks with a test mailbox |
| B-004 | Windows build, installer, runtime tests | No Windows machine or runner available here | Run `desktop-windows` CI job or build on Windows 10/11 x64 with Bun, Rust MSVC, VS Build Tools, WebView2 |
| B-005 | Speaker enrollment / enrolled-only wake | No free cloud speaker-embedding provider; local speaker models are not permitted | Either integrate an authorized free cloud voice-verification provider or keep "Anyone"/guest mode; do not fake enrollment |
| B-006 | GitHub Actions execution results | Workflows written but not run on GitHub runners | Push and observe the first CI run; fix environment issues |

## Human acceptance (pending user)

| ID | Check | How |
|---|---|---|
| H-001 | Audible output | Explicitly authorize audio; then implement/enable a playback path outside the dev guard and test voice, speed, pitch, pronunciation, interruption |
| H-002 | Visual review of HUD and desktop app | Launch `~/Applications/OpenEdith.app`; check orb states, themes, compact mode, reduced motion, approval modal, diagnostics |
| H-003 | Real microphone capture and wake phrase at normal volume/distance | Configure cloud STT, grant microphone permission, test "Hey Edith" and custom phrases, review wake history |
| H-004 | Installed app coexistence with OpenUltron | Launch OpenEdith while OpenUltron runs; verify separate ports/data and that OpenUltron still works |
| H-005 | Real provider quality and latency | With keys: compare Auto/Fast/Reasoning/Coding modes, verify tool calling, measure latency and fallback |
| H-006 | Real email accounts and monitoring rules | Connect Gmail/Outlook, search older messages, verify incomplete/no_results distinctions, run a rule |
| H-007 | Desktop app launch-at-login toggle | Toggle in Settings, confirm login item is added/removed; leave off unless desired |
| H-008 | Windows acceptance | Install NSIS build on Windows 10/11, test tray, PowerShell tool, notifications, uninstall |

## Follow-ups (not required for 0.1.0 development build)

- Add browser/WebView end-to-end tests (Playwright) for HUD controls once a CI browser is available.
- Add dedicated tests for file, clipboard, app launch, screen capture, web search/fetch, and calendar tool adapters.
- Add unit tests for redaction patterns and SSRF guard ranges.
- Add OAuth adapter tests with a fake token endpoint (success path, refresh, revocation).
- Measure idle CPU/memory, startup time, wake latency, STT/TTS latency, and provider latency on the target laptop.
- Evaluate and document free cloud speaker-verification options if the user wants enrolled-only wake.
- Notarize and sign macOS builds with user-supplied Developer ID credentials; sign the Windows installer.
- Run `bun audit` / `cargo audit` in CI once dependency review is online.
