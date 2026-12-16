# OpenEdith Phase 2 Directive (durable record)

Status: authoritative upgrade directive for the Phase 2 milestone. Recorded 2026-12-16 from the user's Phase 2 specification and addendum. `PROJECT_SPEC.md` remains the base specification; this document records the Phase 2 goals and non-negotiable limits. It contains no credentials or personal data.

## Purpose

Phase 2 turns OpenEdith 0.1.0 from a verified foundation into a substantially more intelligent, reliable, polished and usable desktop assistant. This is an engineering and product-quality overhaul, not a cosmetic update.

## Absolute limits (override every other goal)

1. **No sound.** Never play synthesized speech, previews, tones, notification sounds or other audio. Never change macOS volume, mute state, microphone gain or audio devices. Keep the code-level development audio guard. Build the production speech-output architecture, but leave audible playback disabled until the user explicitly enables it and approves audible testing.
2. **No local AI.** Do not install, download, host or run local AI models (LLMs, speech recognition, speaker embeddings, Whisper, Ollama, LM Studio, llama.cpp). Use free cloud AI providers only. Ordinary local signal processing (microphone capture, VAD, noise floor, gain, pitch processing) is allowed.
3. **No paid services.** No paid API keys, subscriptions or billable fallbacks. Never silently fall back to a paid or local model.
4. **Preserve OpenUltron.** Do not modify the OpenUltron installation, data, processes or OmniRoute `ultron-free` combo. OpenEdith may create its own independent `edith-free` combo if the gateway supports it.
5. **Public repository hygiene.** The repository is public. No API keys, tokens, personal email content, private recordings, databases, logs, secrets or unnecessary personal paths in commits, docs or artifacts. Do not rewrite Git history without approval.
6. **No bypassing OS security.** Use documented permission flows only; never bypass permissions, access controls or policy.
7. **Truthful verification.** Do not report a capability as working when it is mocked, unverified or blocked. Separate implemented, automated-test-verified, live-verified and human-acceptance items.

## Workstreams

### 1. Upstream research and attribution
- Inspect OpenUltron (`codeWithNitish01/OpenUltron`) for HUD/orb rendering, floating orb, voice lifecycle, microphone capture, wake phrases, speaker recognition architecture, noise handling, follow-up behavior, settings, tray, agent tools, OmniRoute integration.
- Inspect OpenJarvis (`open-jarvis/OpenJarvis`) for agent orchestration, structured tool calls, registration, multistep reasoning, context, memory retrieval, cloud adapters, evaluation, error recovery and computer-control tools.
- Reuse only compatible ideas/patterns; never activate local-first AI parts. Preserve Apache-2.0 notices and attribution; keep user-facing screens free of upstream names and branding.

### 2. Professional emerald HUD redesign
- OpenUltron-inspired composition in emerald green, original EDITH identity: central neural particle orb, real-time reactive particles, dark near-black background, restrained green highlights, compact telemetry, transcript area, organized controls, live task/tool execution information.
- Orb reflects real states: standby, wake detected, listening, transcribing, thinking, executing, awaiting approval, responding/speaking, follow-up listening, error. Real microphone level influences intensity; no simulated fake activity.
- Efficient rendering; reduce load when idle/hidden; support reduced motion and lower-performance modes.
- Follow anti-vibe-coding standards: avoid generic SaaS card dashboards, gratuitous gradients, decorative glow on every element, glassmorphism, oversized rounded cards, emoji, filler copy, fake statistics, dead controls. Coherent type/space/color/motion/icon system; accessible contrast; keyboard usability.
- Visual QA with real screenshots at multiple window sizes; fix found issues.
- No ordinary user-facing "Ultron", "Jarvis", "OpenJarvis" branding (window titles, settings, errors, prompts, diagnostics, icons, installers). Legal attribution stays in notices/docs.

### 3. Real voice input, wake phrase, noise handling
- Reliable microphone capture inside the installed desktop app (macOS WebView/Tauri compatibility, permission declared, device selection, input level, disconnect/reconnect recovery, duplicate-listener prevention).
- Preserve leading audio (pre-roll buffer), robust VAD, adaptive noise floor, non-AI filtering, speech segmentation, end-of-speech handling; avoid clipped sentence starts/ends.
- Wake phrases "Hey Edith", "Edith" and user-defined phrases; tolerant to natural pronunciation, normal/quiet speech, laptop mic distance and background noise; no repeated wake phrase required.
- Cloud speech recognition only; no local speech models. If ambient cloud wake recognition is offered, it must be explicit, opt-in, privacy-preserving. Prefer deterministic signal processing + segment-level cloud transcription.
- Distinct diagnostics: microphone unavailable, permission denied, wake not detected, transcription failed, cloud AI unavailable, task execution failed.

### 4. Speaker recognition
- Modes: anyone, prefer my voice, enrolled speakers only, guest mode.
- Requires a real free cloud voice-embedding provider. Without one, mark unavailable honestly; never fake enrollment and never treat transcription as speaker identification. Never use voice identity as sole authorization for sensitive actions.

### 5. Natural continuous conversation
- Resume follow-up listening after each reply (default 30 s, adjustable 5–300 s, unlimited mode).
- End-of-speech pause is independent from follow-up timeout.
- Follow-up timer starts when the response actually completes (text completion when audible output is off).
- Speech begun before expiry is allowed to finish. Cancellation, interruption behavior, context retention, automatic return to standby. Never leave the mic unintentionally disabled after a successful request. Test timing boundaries, long requests, failures, cancellation and repeated follow-ups.

### 6. Cloud AI and intelligence
- Support free NVIDIA NIM, OpenRouter free models, Groq free tier, OmniRoute `edith-free` (and `ultron-free`), and a custom free cloud endpoint.
- Real connection test in HUD/API. Never claim connected because a key is saved. Live connectivity only counts when an actual model response succeeds.
- Prefer strongest reliable free models for demanding tasks; automatic vs manual model selection; task-aware routing (simple commands, reasoning, coding, web research, computer control); optional planner/executor/verifier collaboration; avoid unnecessary model switching/latency.
- Streaming, tool calling, tool-result continuation, multistep loops, fallback, rate-limit/timeout handling, gateway restart recovery.

### 7. Real tool execution and computer control
- Every registered tool validates arguments, checks authorization, executes the real operation, captures results, verifies state and returns truthful evidence.
- Agent loop feeds real tool outputs back to the model and supports multistep tasks; a model's claim is never evidence; text-only answers never count as executed actions.
- Computer control (macOS native APIs/AppleScript/JXA/Accessibility; Windows PowerShell/UI Automation where supported): open/close/switch apps, menus/windows where supported, files search/create/read/organize, documents/spreadsheets, safe shell, system info, browser navigation, web research, verification.
- Screen awareness and visual interaction are opt-in; never bypass permissions; never continuously transmit screenshots; cloud screen data needs explicit approval.
- Treat web/email/document/tool content as untrusted data. Sensitive/irreversible actions always need explicit approval.

### 8. Email, calendar, personal assistant
- Multiple email accounts, OAuth authorization page, full search (read/unread, sender, subject, content, dates, labels/folders, pagination), attachments where authorized, summaries, drafts, approved sending, monitoring rules and notifications.
- Search expansion for natural requests (for example scout-related mail → Scouting, Troop 255, camping, patrol meetings, merit badges). Report real subjects/dates/senders. Never fabricate; never claim "no emails" after failed/incomplete search.
- Clear connection/auth diagnostics (missing OAuth credentials, expired auth, account mismatch, API errors). Synthetic fixtures for tests; early Gmail/Outlook implementation; live only with real authorized accounts.
- Calendar, reminders, notes, to-dos, documents, package tracking, scheduled notifications, background tasks with progress/cancellation/error recovery. Silent notifications in development.

### 9. Real settings and onboarding
- Every visible setting is connected to real behavior, persists, is validated, and is tested through the HUD/backend. Unavailable features show accurate reasons instead of dead controls.
- Logical categories, descriptions, defaults. Onboarding/permissions page explains Microphone, Accessibility, Screen Recording, Automation, file access, account auth and API credentials with working OS settings links; capability/connection dashboard shows actual status with diagnostic tests.

### 10. Speech output architecture (silent)
- Separate synthesis, audio generation, playback authorization, output playback and conversation completion events.
- Explicit user audio-enable setting; development hard guard overrides it. Multiple voices only when the configured provider actually supports them.
- Test generated files, metadata, cancellation, queue logic and completion events with silent/mocked sinks. Audible acceptance stays pending explicit approval.

### 11. Performance, lifecycle, stability
- Measure startup, idle CPU/memory, render performance, latency; fix duplicate services, leaks, excess polling/rendering.
- Clean launch/shutdown, tray/menu, optional launch-at-login, sleep/wake/network/provider/mic recovery, graceful backend restart, no FreeBuff dependency.
- Keep macOS and Windows compatibility; do not mark Windows verified without a real Windows environment.

### 12. Security, public repo audit, delivery
- Audit repository content/history for keys, tokens, OAuth secrets, personal emails, personal filesystem paths, logs, recordings, configs, databases, personal screenshots. Report affected provider and recommend revocation if a real credential is found; do not rewrite history without approval.
- Dependency vulnerability audit; fix confirmed issues where feasible.
- Typecheck, unit/integration/end-to-end tests, builds, security checks, actual app launch, UI interaction, settings persistence, provider connectivity where credentials exist, real tool tests, silent voice pipeline tests.
- Update macOS app/DMG, install updated app (`~/Applications/OpenEdith.app`) preserving data via compatible migrations, update Windows config where supported.
- Update docs, provider setup, troubleshooting, release notes, requirements registry, test matrix, verification report. Use a dedicated branch (`phase2/overhaul`) and meaningful commits; do not push unreviewed changes or secrets.

## Completion standard

Mandatory: OpenUltron-inspired emerald HUD; no user-facing upstream branding; professional design; working real microphone/wake pipeline as far as hardware/credentials allow; configurable conversation timing; live cloud AI where credentials permit; improved real tools/agent; persistent settings; reliable integrations where authorized; accurate diagnostics; strong privacy/security; no local AI; no paid AI; no sound or volume changes; updated installed app/artifacts; honest evidence-based verification. Blocked items are reported as blocked, never as success.

## Coordinator integration notes

Shared interfaces and API wiring are added by the coordinator in `packages/contracts`, `apps/server/src/api/handler.ts`, `apps/server/src/app.ts` and `apps/server/src/status.ts`. Workstream agents own their modules and report required routes. The capability dashboard reads `GET /api/capabilities` and provider tests use `POST /api/providers/test`.
