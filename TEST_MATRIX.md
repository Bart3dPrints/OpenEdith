# Test Matrix

All automated tests listed here run without sound, without real network access, and without touching the real user data directory or Keychain. Backend tests use Bun's test runner; HUD tests use Vitest. Results are from the local macOS run on 2026-12-16.

## Automated test files and results

| Suite | File | Tests | Type | What it verifies |
|---|---|---|---|---|
| Backend | `apps/server/tests/wake.test.ts` | 12 | Unit | Threshold mapping, exact/remainder splits, longest phrase, typo tolerance, punctuation, negatives, sensitivity effect, start window, WakeDetector event/history cap |
| Backend | `apps/server/tests/noise.test.ts` | 5 | Unit | RMS of empty/steady/alternating signals, noise-floor adaptation only without speech, speech thresholds vs mode/sensitivity/gain, condition classification, invalid-value tolerance |
| Backend | `apps/server/tests/voice-guard.test.ts` | 14 | Unit + mocked HTTP | AudioOutputGuard cases, `play()` always throws, pronunciation replacement (whole-word, regex chars), pitch shifting samples/WAV/parsing, TTS synthesis (MP3, WAV + pitch, errors, validation, 503/422/429/502), TTS output always `playbackAllowed:false` |
| Backend | `apps/server/tests/security.test.ts` | 21 | Unit + integration (temp dirs) | Permission evaluation defaults/policies/high-risk rule; canonical JSON + fingerprints; approvals approve/deny/mismatch/expiry/cancel turn/cancel all/aborted signal; token persistence/auth; pairing cookie attributes/expiry/single-use/rate limit; cookie Origin + client header rules; PathGuard traversal/symlink/sensitive paths; memory CRUD/secret rejection/commands/disabled mode |
| Backend | `apps/server/tests/email.test.ts` | 16 | Unit + fixture | Query parser expansions, exclusions, operators, quoted values, read state, Gmail query builder, message filters; fixture mailbox connection, scout search (10 matches, newest first, older than ten), truncation/incomplete, unread/read counts, no_results, unknown account, read body, unknown message error, disconnect, no-fixture behavior, empty query rejection |
| Backend | `apps/server/tests/providers.test.ts` | 18 | Unit + mocked HTTP | OmniRoute combo filtering + offline fallback list; health online/unconfigured; NVIDIA/OpenRouter/Groq discovery filtering; paid/unknown provider rejection before fetch; streaming text/tool-call parsing; non-stream JSON; classifyTask; manual routing validation; fallback edith-free → ultron-free; all_providers_failed; STT unconfigured/off, Groq form upload, Deepgram header/URL, invalid base64 before fetch, 429/401 mapping |
| Backend | `apps/server/tests/agent.test.ts` | 12 | Integration (mocked model, real tool execution) | Simple reply + system prompt/request shape; `system_info` tool flow, untrusted prefix, SSE emitted events; approved `shell_run` runs only after approval; denied `shell_run` blocked + evidence; hidden failure appended + status failed; invalid arguments never execute; email/screen tool gating by settings + tool deny policy; planner/verifier collaboration + flagged verification; collaboration skipped for simple requests; maxAgentSteps partial/step_limit_reached; all-providers-failed outcome |
| Backend | `apps/server/tests/api.test.ts` | 22 | HTTP handler integration (mocked network, fixture email) | Health; 401; Host validation; pairing + cookie mutation rules; CORS preflight; 404; status/diagnostics (audio guard, fixture mode, providers); audio guard check; settings read/patch/validate/export/replace/reset; provider bundle free-only; key save/delete/name/base URL validation; provider test ok/paid/unknown; memory CRUD + secrets + kinds; tasks create/cancel/409/404; rules validation/create/patch/run/delete; email accounts/search/read/disconnect; conversation message + stream SSE + history/new/delete + cancel/stop; empty message + invalid JSON; voice utterance speaker-blocked/unconfigured + transcribe/synthesize 503 + strict schema; voice profiles 501; tools list + approvals; OAuth provider validation and missing config |
| Backend | `apps/server/tests/conversation.test.ts` | 15 | Integration with FakeClock | Default 30 s follow-up and timeout boundary; separate follow-up/end-of-speech settings; unlimited mode; speech before expiry cancels timer; wake/stop/cancel/disable transitions; timer starts after response completion; follow-up context + timer reset; local stop commands; memory commands local/not persisted; memory disabled ephemeral history; empty/too-long message + concurrent turn 409; cancelActive aborts in-flight turn; do-not-remember command not persisted + newConversation; speaking/barge-in; dispose clears timers |
| HUD | `apps/hud/src/lib/sse.test.ts` | 6 | Unit | SSE frame parsing and stream helpers |
| HUD | `apps/hud/src/lib/voice.test.ts` | 8 | Unit | Noise/level, wake/VAD pure helpers, no audio playback |
| HUD | `apps/hud/src/lib/format.test.ts` | 5 | Unit | Formatting helpers for HUD display |

Totals observed: **backend 135 passed / 0 failed (9 files, 1035 expect() calls); HUD 19 passed / 0 failed (3 files).**

## Non-test checks

| Check | Command | Result |
|---|---|---|
| Contracts typecheck | `bun run --cwd packages/contracts typecheck` | Passed |
| Server typecheck (src + tests + CLI) | `bun run --cwd apps/server typecheck` | Passed |
| HUD typecheck | `bun run --cwd apps/hud typecheck` | Passed |
| HUD production build | `bun run --cwd apps/hud build` | Passed (2348 modules, 758 ms Vite build) |
| Server standalone binary | `bun run --cwd apps/server build` | Passed (83.91 MB `apps/server/dist/edith-server`) |
| Verification pipeline | `bun run verify` | Typecheck, tests, build, secret scan, HUD audio static check, artifact checks (see `VERIFICATION_REPORT.md` for final run) |
| Desktop app + DMG | `bun run desktop:build` | Passed; `.app` 94.34 MiB; DMG 43.09 MB verified with `hdiutil verify` |
| Live acceptance CLI (gate) | `bun run acceptance:live` | Prints instructions and exits 2 without opt-in (no network) |
| Live acceptance (real providers) | `EDITH_LIVE_CHECK=1 ... bun run acceptance:live` | **Not run** — no credentials |

## Explicitly mocked / synthetic vs live

| Area | Automated coverage | Real-world status |
|---|---|---|
| Cloud LLM chat, streaming, tool calls | Mocked `fetch` returning SSE/JSON | Live not run (no keys) |
| Cloud STT / TTS HTTP | Mocked `fetch`; generated audio bytes | Live not run |
| Provider health/discovery | Mocked `fetch` | Local OmniRoute `/api/health` observed 200 earlier; `/v1/models` 401 |
| Email search/read | Synthetic fixture mailbox (`.test` addresses) | Real Gmail/Outlook not connected |
| OAuth | Missing-config error path via API | Real consent/callback not run |
| Shell tool | Real local `printf` command after approval in test | Other commands/platforms not tested |
| System info tool | Real `node:os` + `df` call | Verified in test |
| Microphone / wake audio | Transcribed text fixtures, synthetic PCM | Real microphone not tested |
| Desktop shell | Production build + DMG verify | GUI launch/tray/WebView pairing not tested |
| Windows | CI workflow definition only | Not built or run on Windows |

## Acceptance scenario coverage

See `ACCEPTANCE_CRITERIA.md` for scenario-by-scenario status (A wake, B conversation, C cloud AI, D email, E computer control, F HUD, G security, H platform) and the list of human-only checks.

## Commands

```bash
bun run typecheck            # all workspaces
bun run test                 # backend + HUD
bun run test:server          # backend only
bun run test:hud             # HUD only
bun run build                # contracts + HUD + server binary
bun run verify               # full pipeline
bun run verify --skip-tests --skip-build   # secret scan, HUD audio check, artifacts only
bun run acceptance:live      # credential-gated live check
bun run desktop:build        # macOS app + DMG
```
