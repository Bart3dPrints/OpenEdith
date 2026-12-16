# Test Matrix

All automated tests run without sound, without touching the real user data directory or Keychain, and (except the opt-in live check) without real network access. Backend tests use Bun's test runner; HUD tests use Vitest. Results are from the macOS run on 2026-12-16 for version 0.2.0.

## Automated test files and results

| Suite | File | Tests | Type | What it covers |
|---|---|---|---|---|
| Backend | `apps/server/tests/agent.test.ts` | — | Integration (mocked model, real tools) | Tool flow, untrusted prefix, approvals, hidden failures, invalid args, gating, collaboration, step limits, tool-call loop protection |
| Backend | `apps/server/tests/api.test.ts` | — | HTTP handler integration | Auth/pairing/CORS/Host, status/diagnostics, settings, keys, memory, tasks, rules, email fixture, conversation + SSE, voice endpoints, tools/approvals, OAuth config errors |
| Backend | `apps/server/tests/api-phase2.test.ts` | 6 | HTTP integration + fixtures | Capabilities report, live completion verified marker, voice voices/cancel, email diagnostics/threads/attachments/drafts + raw send route 404, calendar missing account, OAuth result escaping |
| Backend | `apps/server/tests/capabilities.test.ts` | 4 | Unit/integration | Capability status derivation, TTL/refresh/invalidate, honest unavailable/auth/permission statuses |
| Backend | `apps/server/tests/conversation.test.ts` | 22 | Integration with FakeClock | Follow-up boundaries, response-completion trigger, speech grace, unlimited, pause independence, barge-in, cancel, error recovery, watchdog, memory commands, dispose |
| Backend | `apps/server/tests/email.test.ts` | — | Unit + fixture | Query parser/expansions/exclusions/read state, Gmail query builder, fixture search, pagination/threads/attachments/drafts, honest states, diagnostics |
| Backend | `apps/server/tests/noise.test.ts` | 5 | Unit | RMS, noise floor, thresholds, condition classification |
| Backend | `apps/server/tests/providers.test.ts` | 26 | Unit + mocked HTTP | OmniRoute combo filtering/health semantics, free-only discovery, streaming/tool-call parsing, routing/classification, fallback, connection test marker/empty handling, STT adapters and error mapping |
| Backend | `apps/server/tests/security.test.ts` | 21 | Unit + integration | Permissions/approvals/fingerprints/expiry/cancel, auth/pairing/cookie rules, PathGuard, memory CRUD/commands/secrets |
| Backend | `apps/server/tests/speech-output.test.ts` | 11 | Unit (silent sinks) | Synthesis queue, playback authorization, blocked dev sink, completion events, cancellation, error recovery |
| Backend | `apps/server/tests/tools.test.ts` | — | Integration (real temp files) | File tools lifecycle, search/read/write/move/organize/delete, directory/document/spreadsheet creation, PathGuard enforcement, calendar/app/web/clipboard gating |
| Backend | `apps/server/tests/voice-guard.test.ts` | — | Unit + mocked HTTP | AudioOutputGuard, `play()` throws, pronunciations, WAV pitch shift, TTS silent output |
| Backend | `apps/server/tests/wake.test.ts` | 12 | Unit | Wake threshold, exact/remainder, longest phrase, typos, punctuation, negatives, sensitivity, history cap |
| HUD | `apps/hud/src/lib/format.test.ts` | 5 | Unit | Display formatting helpers |
| HUD | `apps/hud/src/lib/orbEngine.test.ts` | 6 | Unit | Orb state parameters, mic modulation, particle bounds/energy, reduced motion |
| HUD | `apps/hud/src/lib/sse.test.ts` | 6 | Unit | SSE frame parsing and stream helpers |
| HUD | `apps/hud/src/lib/voice.test.ts` | 25 | Unit | Noise/level, VAD hysteresis, WAV encoding, pre-roll, wake/command helpers, error classification, duplicate guard, no playback |

Totals observed: **backend 198 passed / 0 failed (13 files); HUD 43 passed / 0 failed (4 files).** Per-file counts omitted where not recorded individually; totals are from the final `bun run test` / `bun run verify` output.

## Non-test checks actually run

| Check | Command | Result |
|---|---|---|
| Typecheck (contracts, server, HUD) | `bun run typecheck` | PASS |
| Full verification pipeline | `bun run verify` | PASS (exit 0): typecheck, tests, build, secret scan 161 files, HUD static audio check 29 files / 0 playback APIs, artifacts present |
| HUD production build | inside verify | PASS: 2351 modules in 214 ms; chunk-size warning for 529.86 kB main JS (informational) |
| Server standalone binary | inside verify | PASS: 84.02 MB `apps/server/dist/edith-server` |
| Desktop app + DMG | `bun run desktop:build` | PASS: `OpenEdith.app` 94.47 MiB; `OpenEdith_0.2.0_aarch64.dmg` 43.16 MB verified |
| Live acceptance gate (no opt-in) | `bun run acceptance:live` | Exit 2, no network, prints instructions |
| Live acceptance (real OmniRoute) | `EDITH_LIVE_CHECK=1 bun run acceptance:live` | PASS (exit 0): 6 PASS, 0 FAIL, 1 UNVERIFIED (live fallback), 1 SKIPPED (TTS not configured) |
| Dependency audit | `bun audit` | 0 vulnerabilities (144 packages) |
| Browser visual QA | Playwright MCP against temporary dev backend + Vite | Reviewed 1440×900, 1024×768, 820×900; real live completion and live chat tool turn verified in UI; QA temp files/processes removed |

## Live vs mocked/synthetic

| Area | Automated coverage | Real-world status |
|---|---|---|
| Cloud chat, streaming, instruction, reasoning | Mocked tests + live check | **Live verified** via OmniRoute `ultron-free` |
| Function calling, result continuation, multistep tools | Mocked tests + live check | **Live verified** for `system_info` and `system_info` + `file_list`; HUD chat live tool turn |
| Provider failure/fallback live | Mocked tests only | Live fallback UNVERIFIED |
| Direct NVIDIA / OpenRouter / Groq keys | Mocked tests | Not configured; unverified live |
| Cloud STT / TTS | Mocked HTTP + unit | No speech credentials; unverified live |
| Speech output queue/authorization | Silent sinks + tests | Playback intentionally blocked; audible output untested |
| Email search/drafts/threads/attachments | Synthetic fixture mailbox | Real Gmail/Outlook OAuth and mailbox unverified |
| OAuth callback/result page | API tests + escaping | Real consent flow unverified |
| File tools | Real temp files in tests + live `file_list` | Verified inside home path guard |
| Shell tool | Approved `printf` in test | Other commands/platforms not exhaustively tested |
| Web research | Keyless live search returned 5 results | Multi-source research workflows not deeply evaluated |
| App launch/clipboard/screen capture/macOS Calendar | Gating/validation tests | Real desktop effects PENDING HUMAN |
| Microphone capture in HUD / installed WKWebView | Pure-logic tests + build | Real microphone PENDING HUMAN (permission + cloud STT key) |
| Speaker recognition | Blocked behavior tests | Unavailable (no cloud embedding provider; no fake enrollment) |
| Windows | CI workflow only | Unverified; not built or run on Windows |

## Commands

```bash
bun run typecheck
bun run test
bun run test:server
bun run test:hud
bun run build
bun run verify
bun run verify --skip-tests --skip-build
bun run acceptance:live                              # exit 2 without opt-in
EDITH_LIVE_CHECK=1 bun run acceptance:live           # real free-cloud check
bun run desktop:build
```
