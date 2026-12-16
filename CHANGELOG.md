# Changelog

All notable changes to OpenEdith are recorded here. The format follows Keep a Changelog; versions use Semantic Versioning. OpenEdith 0.1.0 is a private development build.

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
