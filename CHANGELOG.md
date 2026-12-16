# Changelog

All notable changes to OpenEdith are recorded here. The format follows Keep a Changelog; versions use Semantic Versioning. OpenEdith is a free-cloud-only, silent-in-development personal assistant; the repository is public.

## [0.2.0] - 2026-12-16

### Added

- **Emerald particle HUD:** three-column command deck (transcript, central neural particle orb, system telemetry), Canvas2D `orbEngine` with real state/mic-level modulation, idle throttling and reduced-motion support, compact mode, 8 px legible rail labels, QA screenshots in `docs/screenshots/`.
- **Capabilities & first-time setup dashboard:** 19 real capability rows (`available`, `connected`, `permission_required`, `auth_required`, `unavailable`, `verified`) with OS settings links, refresh, and a live free-cloud completion test that reports the real model/latency/reply.
- **Connections:** per-provider *Test connection* through a real cloud completion (`OPENEDITH_OK` marker required for `verified: true`), live TTS voice catalog, clearly worded read-only Keychain status.
- **Voice input pipeline:** continuous AudioWorklet PCM capture with ScriptProcessor fallback, zero-gain sink, 0.75 s pre-roll ring buffer, WAV encoding, adaptive VAD, watchdog, automatic restart on listening state, visibility/focus recovery, device changes, classified error titles, diagnostic history (24 entries), no playback APIs in the HUD.
- **Continuous conversation:** follow-up window starts after the response actually completes (text completion when audible output is off), speech started before expiry keeps the window open, 1.5 s error recovery, 45 s speech watchdog, duplicate-transcription guard, `FOLLOWUP_SPEECH_GRACE_MS`.
- **Cloud AI:** `testProviderConnection`, routing classification for chat/coding/reasoning/web/computer tasks, performance-aware sticky model selection, streaming reasoning-aware connection test, OmniRoute live chat via existing `ultron-free` combo (verified chat, streaming, instruction following, reasoning, tool call + result continuation), 120 s Bun idle timeout for long reasoning turns.
- **Real tools (38 total):** `app_activate`, `app_launch`, `app_quit`, `app_list`, `windows_list`, `browser_open`, `calendar_upcoming`, `clipboard_read`, `clipboard_write`, `directory_create`, `document_create`, `spreadsheet_create`, `file_create`, `file_delete`, `file_list`, `file_move`, `file_organize`, `file_read`, `file_search`, `file_write`, `email_attachments`, `email_draft_create`, `email_read`, `email_search`, `email_send`, `email_threads`, `memory_forget`, `memory_list`, `memory_save`, `reminder_create`, `screen_capture`, `shell_run`, `system_info`, `task_cancel`, `tasks_list`, `web_fetch`, `web_research`, `web_search`; verified outcomes, PathGuard, approvals, untrusted tool output.
- **Agent loop:** tool-call ID dedupe, max 8 calls per step, loop protection after 3 identical calls, `unverified_action_claim` when a text-only answer claims a real-world action, planner/verifier collaboration.
- **Email:** pagination, folders/labels, thread summaries, attachment metadata, draft creation, approved send, `EmailService.diagnostics()`, Gmail compose and Outlook `Mail.ReadWrite`/`Mail.Send` scopes, synthetic attachment fixtures, new API routes (no raw send route).
- **Calendar:** connected-provider events plus optional macOS Calendar reader (explicit opt-in only: `source=local` on the API or `local=true` on the `calendar_upcoming` tool; may prompt for Automation/Calendar permission), with parser and `GET /api/calendar/upcoming`.
- **Speech output architecture:** `SpeechOutputService`, `SpeechPlaybackQueue`, `DevBlockedSink`, `NoopSink`, events `voice.synthesis`, `speech.blocked`, `speech.completed`, cancel endpoint; synthesis, file, authorization, playback and conversation completion are separate; playback remains blocked in development.
- **Settings:** every control wired to backend settings; HUD change observed by backend and persisted; new wake/voice/noise/follow-up/collaboration controls; honest notes for unavailable speaker verification.
- **Security & privacy:** OAuth result page escaping, strict placeholder scan in `scripts/verify.ts`, CSP `script-src 'self'` (no inline script), Tauri `open_external_url` command with scheme allowlist, `Info.plist` microphone/AppleEvents/Calendar usage descriptions, removed personal path/hardware details from tracked docs, public-repo audit (`docs/PHASE2_SECURITY_AUDIT.md`).
- **Tests:** `api-phase2.test.ts`, `capabilities.test.ts`, `speech-output.test.ts`, `tools.test.ts`, `orbEngine.test.ts`, extended voice/providers/conversation/agent/email tests; total 198 backend + 43 HUD passing.

### Fixed

- OmniRoute health no longer reports `auth_error` when only `/v1/models` requires a client key; built-in free combo remains usable and the UI asks for a real completion test.
- Connection test and live check allow enough tokens for reasoning models whose hidden reasoning consumed the small token budget and returned an empty completion.
- Built-in OmniRoute fallback lists only the existing `ultron-free` combo instead of advertising a non-existent `edith-free`.
- Top bar and telemetry no longer show microphone as active while local capture is off during a text-turn follow-up window.
- Live check file-tool scratch directory now stays inside PathGuard's allowed home root and is removed afterwards.
- Bun HTTP idle timeout raised from 10 s to 120 s for long model/tool turns.
- Removed unsupported claims from HUD copy (for example `edith-free` wording in Connections).
- **Post-audit fixes:** OAuth URLs with `&`/`%` are accepted by the Tauri opener (macOS `/usr/bin/open`; Windows `rundll32 url.dll,FileProtocolHandler`, no shell); the live completion marker must be the reply itself (a sentence that mentions `OPENEDITH_OK` is not verified) and the HUD shows green only for `ok && verified === true`; local macOS Calendar is never read implicitly; OmniRoute health accepts an auth-protected `/api/health` (401/403/404) and probes `/v1/models`; CSP adds `blob:` only for the local microphone AudioWorklet; HUD shows gateway combos as **EDITH Free · Gateway** / **EDITH Free**; API docs aligned with the server; capability cache invalidated when provider keys are saved or deleted; `docs/requirements.json` statuses normalized; screenshots refreshed.

### Known limitations

- Live cloud STT/TTS, live Gmail/Outlook OAuth, real microphone wake flow in the installed app, Windows build/runtime, speaker recognition and audible output remain unverified or blocked as documented in `VERIFICATION_REPORT.md`.
- `edith-free` OmniRoute combo was not created.
- macOS app is ad-hoc signed and not notarized.
- Git author metadata in two 0.1.0 commits still contains a personal email address; not rewritten without user approval.

## [0.1.0] - 2026-12-16

### Added

- **Architecture:** Bun/TypeScript backend (`apps/server`), shared Zod contracts (`packages/contracts`), React/Vite HUD (`apps/hud`), and Tauri 2 desktop shell (`apps/desktop`) with identity `com.openedith.desktop` and loopback backend on `127.0.0.1:21420`.
- **Local API:** authenticated loopback API with bearer token, one-time pairing code exchanged for an `HttpOnly`, `SameSite=Strict` 12-hour cookie, Origin allowlist, `X-EDITH-Client: hud` header for cookie mutations, Host header (DNS-rebinding) validation, strict request schemas, and CORS preflight handling. Documented in `docs/API.md`.
- **Audio guard:** hard `AudioOutputGuard` that blocks playback in development/test and always throws in `play()`; TTS writes silent files with `playbackAllowed: false`; desktop shell forces development guard and contains no audio plugins; `scripts/verify.ts` statically checks the HUD for playback APIs.
- **Conversation state machine:** standby, wake detected, listening, transcribing, thinking, executing tools, awaiting confirmation, follow-up listening, speaking, recovering from error, disabled; injectable clock; follow-up timer (default 30 s, 5–300 s) that starts after response completion; separate end-of-speech pause; unlimited conversation mode; timer cancellation when speech starts before expiry; barge-in handling; local stop commands; conversation context persistence and ephemeral history when persistent memory is off.
- **Cloud AI (free only):** provider registry for OmniRoute (`edith-free`/`ultron-free` combos only), NVIDIA NIM, OpenRouter (zero-price/`:free` text models only), Groq, and OpenAI-compatible cloud endpoints; runtime model discovery with filtering; health checks; streaming and non-streaming OpenAI-compatible chat; tool calls; manual and automatic routing modes; fallback across free candidates with visible fallback events; no paid or local fallback.
- **Agent runtime and tools:** typed tool registry with 26 built-in tool definitions across system, apps, files, clipboard, screen, web, shell, memory, tasks, email, and calendar; schema validation before permission checks; risk-based permissions (low auto, medium ask, high always ask with one-time SHA-256 action-fingerprint approvals, 120 s expiry); sandboxed timeouts and cancellation; untrusted-data prefix for tool results; verified outcomes (complete, partial, blocked, failed, unverified); tool evidence appended when the model hides failures; bounded multi-model planner/verifier collaboration; `maxAgentSteps` bound.
- **Memory:** SQLite-backed persistent memory with kinds, keyword retrieval, export, delete/clear, secret rejection, explicit commands (remember, what do you remember, forget, do not remember, memory status) that work without a model and are not persisted to the transcript.
- **Email and OAuth:** Gmail and Microsoft Outlook OAuth 2.0 adapters with PKCE/state, account storage, multi-account search, pagination, query parser with operators, quoted values, exclusions, read state, and scouting-term expansion; distinct search states (`ok`, `incomplete`, `no_results`, `no_account`, errors); synthetic fixture mailbox (22 messages from `example.test`, enabled only via `EDITH_FIXTURES=1`); monitoring rules with duplicate suppression and silent notifications.
- **Speech (cloud only):** cloud STT providers Groq (`whisper-large-v3-turbo`), Deepgram (`nova-3`), NVIDIA, and OpenAI-compatible endpoints with strict base64 validation and error classification; wake phrase matching on cloud transcripts with editable phrases, sensitivity, typo tolerance, and bounded wake history; speaker enrollment intentionally unavailable (no local speaker model; no cloud embedding provider) with clear 501/409 errors instead of fake behavior; cloud TTS with pronunciation replacements, speed, voice, WAV/MP3 output, and local pitch-shift signal processing for 16-bit WAV.
- **HUD:** original emerald-on-black interface with a state-driven orb, streaming transcript, tool detail expansion, approval modal, conversation list, memory management, connections, diagnostics, settings for all backend controls, five themes, reduced motion, compact mode, pairing screen, and silent-only voice controls.
- **Desktop shell:** native window, tray menu (show, hide, restart backend, quit), launch-at-login command (off by default), backend sidecar management with single-instance health probe, macOS `.app` and verified DMG builder, Windows NSIS configuration.
- **Settings:** one versioned, validated settings schema with metadata for UI controls, persistence, export/replace/reset endpoints, and change events.
- **Verification and docs:** 135 backend tests (Bun) and 19 HUD tests (Vitest) using mocked network, fake clock, memory secret store, and synthetic fixtures; `scripts/verify.ts`; credential-gated `acceptance:live` CLI; CI workflow for Ubuntu/macOS/Windows checks, macOS DMG, Windows installer build, secret scan, and dependency review; README, setup, install, user guide, provider guide, troubleshooting, API, security, privacy, and governance documents.

### Fixed

- Pending approvals now resolve as `cancelled`/`shutdown`/`denied` correctly instead of hanging when a turn is cancelled or the app shuts down.
- Quoted operator values in email queries (for example `subject:"camping trip"`) are tokenized as one term.
- `applyPronunciations` now handles words with symbol characters such as `C++`.
- Memory command parser accepts a colon directly after `remember`/`forget`/`do not remember` (for example `do not remember: …`).
- Memory retrieval no longer returns unrelated preference memories for arbitrary queries; preference/recency boosts apply only to memories with an actual term match.
- SQLite message history query no longer fails with `no such column: rowid` on nested ordering.
- `POST /api/providers/keys/delete` is no longer captured by the save-key route (previously returned 422 `invalid_request`).
- Synthetic fixture mailbox address no longer contains the word "scout", so scout searches match message content rather than every message's recipient header.

### Known limitations

- Live cloud provider calls, OAuth email connection, cloud STT, and cloud TTS were not verified with real credentials during this build.
- Windows runtime behavior, installer, and tests are unverified; only CI configuration and conditional code exist.
- macOS app is ad-hoc signed and not notarized.
- No audible playback exists in this build; audible acceptance testing is pending user approval.
- Speaker recognition is unavailable without a cloud speaker-embedding provider.
- Local data is protected by file permissions and OS disk encryption, not application-level encryption.
