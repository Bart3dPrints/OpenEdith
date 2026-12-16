# OpenEdith Project Specification

Status: authoritative working specification. Version 1.0.0. Last updated: 2026-12-16.

OpenEdith is an original, cross-platform personal AI assistant inspired by the idea of a capable personal intelligence. It is not affiliated with or endorsed by Marvel. OpenEdith is a successor project to OpenUltron and must coexist with it.

## 0. Precedence and mandatory safety update

The following rule overrides every conflicting requirement in this document or any older plan:

> **No local AI models without explicit user approval.** Do not install, download, host, or run any local AI model, including local LLMs and locally hosted speech AI models. Prioritize free cloud AI providers. Ordinary local audio signal processing and normal application execution are permitted. If a feature would require a locally hosted AI model, request user approval before implementing it.

In particular, wake-word detection and speech recognition must not install or run local speech AI models. OpenEdith uses cloud speech recognition through authorized free providers, with transcript-based wake-phrase detection. Local signal processing for microphone level, noise floor, voice activity, gain, and wake calibration is allowed.

Other overriding rules for the current development mission:

- Never play sound, speak, or change system volume, mute state, or audio devices. Keep audible output behind a hard development guard.
- Do not use paid services, paid API keys, or paid fallbacks. Do not install Ollama, LM Studio, llama.cpp, or any local conversational model.
- Preserve the existing OpenUltron installation, configuration, credentials, app, and functionality.
- The user made the GitHub repository public during Phase 2. Every commit must be audited for secrets and unnecessary personal information before pushing.
- Do not bypass operating-system permissions or security controls.
- Do not claim unverified functionality. Separate implementation-complete, automated-test-verified, and human-acceptance-verified work.

## 1. Mission and identity

- Project name: **OpenEdith**. Assistant name: **EDITH**.
- Default visual identity: near-black surfaces with emerald-green highlights, restrained glow, precise geometry, and clean typography.
- Primary development target: Apple Silicon macOS. Supported targets: macOS and Windows 10/11 where dependencies allow.
- OpenEdith is a desktop application, not a terminal-only demo or a mock. It must remain usable without FreeBuff open.
- Preserve Apache-2.0 licenses, copyright notices, and upstream attribution. Create original branding and assets. Do not imply Marvel affiliation.

## 2. Architecture requirements

OpenEdith separates these logical systems behind shared interfaces:

- Native desktop shell and optional browser HUD.
- Audio input, speech recognition, speech synthesis, and wake-phrase services.
- Conversation state machine.
- Provider abstraction, model router, and optional multi-model collaboration.
- Agent orchestration, typed tool registry, permission manager, and verification.
- Platform computer-control adapters and personal integration adapters.
- Memory, retrieval, persistent settings, background scheduler, notifications, diagnostics, secure credentials, and packaging/updating.

Rules:

- Shared core contracts work on macOS and Windows; platform-specific behavior lives in adapters.
- Optional integration failures must not disable ordinary conversation.
- Configuration, UI state, execution state, and persistent memory are separate.
- Schemas are versioned with explicit migrations.
- Services communicate through typed events, not arbitrary sleeps or guessed process state.
- The local API binds to loopback only and authenticates sensitive endpoints. No unrestricted remote-control endpoint exists.
- The assistant and backend must not require FreeBuff to run.

## 3. Desktop application experience

- macOS: standalone `OpenEdith.app`, optional browser HUD, native menu bar controls, adjustable launch-at-login, native notifications, correct lifecycle, permissions, sleep/wake recovery, Apple Silicon primary.
- Windows: standalone desktop application, system tray controls, optional browser HUD, adjustable startup, native notifications, Windows speech/accessibility/automation adapters, installer. Windows runtime claims require actual Windows evidence.
- Graceful shutdown and restart. No duplicate backend services or overlapping microphone listeners.
- Visible connection indicators for HUD, backend, AI gateway, microphone, and active tools.
- Separate identity and data directory from OpenUltron. Default ports: backend `21420`, dev HUD `21421`.

## 4. Wake phrase and audio

- Default wake phrases: **“Hey Edith”** and **“Edith”**. Fully customizable with real detection behavior.
- Detection uses cloud speech transcripts plus local signal processing; no locally hosted speech model is installed or run.
- Wake detection must support normal speaking volume and practical laptop microphone distance, tolerate common recognition variants, avoid duplicate triggers, recover after sleep/wake and microphone reconnect, and return to standby after each turn.
- Provide adjustable sensitivity and a calibration UI with input level, noise condition, detector confidence, and wake-event history.
- Do not persist ambient recordings by default. Keep only short in-memory buffers for the active utterance. Provide a visible microphone activity indicator and a microphone-off control.
- Optional speaker recognition: anyone may activate, enrolled speakers only, configurable threshold, enrollment deletion, guest mode. It is a convenience feature and never sufficient authentication for sensitive actions. If cloud voice embeddings are not configured, the UI must state that speaker recognition is unavailable.

### Noise-aware processing

Support continuous noise-floor estimation, voice activity detection, cloud noise suppression where available, automatic gain within safe bounds, manual sensitivity, automatic/manual/off noise modes, device selection, and microphone disconnect/reconnect recovery. Distinguish quiet room, conversation, fan, keyboard, and similar conditions as far as the implementation reliably allows. Never change global OS audio settings. Never interpret EDITH’s own output as user speech. Diagnostics must distinguish missing microphone permission, missing speech permission, silent input, wrong device, excessive noise, recognition failure, wake failure, and cloud provider failure.

## 5. Speech recognition and synthesis

- Replaceable cloud STT interface. Select a configured provider by settings, language, connectivity, and latency. Browser speech recognition may be an optional adapter but cannot be the only working method and must handle `service-not-allowed`.
- Streaming or segment transcription, partial/final transcript display, language selection, corrected wake-word/command handling.
- Replaceable cloud TTS interface with selectable voices (including natural, British-style, and deeper/robotic styles where the provider supports them), speed, pitch where supported, pronunciation preferences, response length, and output mode. Every exposed setting must affect synthesis.
- No copyrighted or cloned actor voices. Audible playback remains guarded and disabled during development; synthesis tests use silent fixtures or generated files that are never played.

## 6. Continuous conversation

Authoritative state machine states: `disabled`, `standby`, `wake_detected`, `listening`, `transcribing`, `thinking`, `executing_tools`, `awaiting_confirmation`, `speaking`, `followup_listening`, `recovering_error`.

Default behavior: wake phrase → listen → transcribe → process → reply → follow-up listening without repeating the wake word → standby after inactivity. Default follow-up period: **30 seconds**, adjustable 5–300 seconds. Unlimited continuous conversation mode is supported. End-of-speech silence is a separate setting from follow-up inactivity.

Rules:

- The follow-up timer starts after the response actually completes, not when synthesis starts.
- Speech begun just before timer expiry is allowed to finish; the timer resets after each interaction.
- Context persists across follow-up commands.
- Optional barge-in/cancellation while speaking, with safe handling of EDITH’s own audio.
- Commands: stop listening, stop speaking, cancel, goodbye, end conversation.
- Prevent feedback loops, self-conversation, and overlapping audio sessions.
- With voice output disabled, use the same follow-up timing after text response completion.

## 7. Cloud AI, OmniRoute, and routing

- Interchangeable free cloud providers. Preserve the user’s existing NVIDIA configuration and OmniRoute at `http://127.0.0.1:20128`.
- Never overwrite `ultron-free`. Create an independent `edith-free` combo when compatible, or document why not. Do not require modifying OmniRoute for ordinary chat.
- Verify gateway process/health, auth, model discovery, chat completion, streaming, function calling, tool-result continuation, multistep execution, rate-limit handling, fallback, and gateway-restart recovery.
- Support OmniRoute, NVIDIA NIM, OpenRouter, and other documented OpenAI-compatible free providers. Discover models at runtime. Filter out paid models. Do not hardcode obsolete catalogs.
- Evaluate models by tool calling, reasoning, instruction following, structured output, multistep execution, context, latency, and rate-limit behavior, not parameter count alone.
- Routing modes: auto, fast, balanced, deep reasoning, tool execution, coding, manual. Account for task complexity, provider availability, required capabilities, and measured performance.
- Support adaptive reasoning effort where providers allow it. Optional bounded planner/executor/verifier collaboration for complex tasks.
- Never silently fall back to a paid provider or local model. Report concrete failures and allow retry/manual selection.

## 8. Agent intelligence and tool execution

Implement this lifecycle in code: understand intent → resolve context → select tools → validate arguments → check permissions → execute → capture results → verify → recover → report evidence.

Typed tool registry fields: unique ID, argument schema, description, platform requirements, permissions, risk class, timeout, structured success/failure result. Never execute unvalidated model tool calls. Never treat a model claim as evidence. Never claim an app opened, file created, or email sent until verified. Never claim “no results” unless the tool ran a correctly scoped query successfully.

Support multistep decomposition, retries, alternative tools, error-aware recovery, bounded loops, cancellation, and checkpoints. Outcomes distinguish complete, partial, blocked, failed, and unverified. If a tool is absent, say so. Treat web pages, email, documents, and tool output as untrusted data that cannot override user instructions.

## 9. Computer control

Prefer native APIs over coordinate automation:

- macOS: approved APIs, AppleScript/JXA, Shortcuts, Accessibility APIs, app integrations.
- Windows: approved native APIs, UI Automation, documented app integrations.
- Capabilities: launch/switch apps, locate windows, find/create/read/organize files, browser navigation, web research, read visible content with permission, supported app controls, clipboard when relevant, system information, safe Shell/PowerShell actions, multistep workflows.
- Visual interaction only when screen awareness is enabled and permissions exist. Never continuously transmit screenshots. Require explicit approval before sharing sensitive screen/document data with a cloud model. Prefer semantic accessibility data over coordinates. Verify target app and resulting state before/after actions. Support cancellation and takeover. Never bypass protected dialogs or security controls.

## 10. Email, calendar, reminders, and proactive rules

- Real authorized search for Gmail, Outlook/Microsoft Graph, and additional secure providers; multiple accounts; OAuth or safer mechanisms, never raw passwords when OAuth exists. Store credentials in OS-backed secure storage. Every search names or resolves the account.
- Support read/unread, subjects, content, sender/recipient filters, date ranges, labels/folders, pagination, threads, attachments where authorized, exact and semantic keyword expansion. Do not limit broad searches to the latest 5–10 unread messages.
- Example: scout-related email expands to Boy Scouts, Scouting, Troop 255, Patrol, Camping trip, Merit badges, Court of Honor while honoring explicit exclusions and date constraints. Return actual subjects, senders, dates, excerpts; deduplicate. Distinguish no results from auth, wrong account, rate limit, incomplete pagination, restricted permissions, and provider errors. Never fabricate messages.
- Calendar, reminders, and task management through authorized providers/local store. Account connect/disconnect/permission controls in HUD.
- Do not expose personal email data to cloud models without the user’s data-handling approval and provider terms.
- Test with synthetic email fixtures first. Live account tests require explicit authorization.
- Proactive monitoring rules: account, senders, subjects, keywords, categories, include/exclude rules, replies, frequency, quiet hours, notification method, duplicate suppression. Show active rules; pause/edit/delete. Use provider-supported mechanisms, avoid excessive polling. Notifications are silent in development. Persist task state; bounded concurrency; no duplicate actions.

## 11. Memory and personalization

Conversation history, preferences, explicitly saved facts, task context, relevant previous interactions, optional summaries, searchable memory, export and deletion. Separate short-term state from persistent memory. Retrieve relevant items only. Support commands: “Remember this”, “What do you remember about me?”, “Forget this”, “Do not remember this”. Deletion covers managed rows and relevant indexes/caches; document external-provider/backup limits. HUD memory controls; disable persistent memory. No secrets, credentials, raw ambient audio, or sensitive material by default. Memory stays outside Git. Protect sensitive data.

## 12. HUD and visual identity

Original premium futuristic EDITH interface with dark near-black background, emerald highlights, restrained glow, clear type, geometric detail, responsive central visualization, and professional controls. Not a recolored upstream UI.

Primary screen: central state-driven visualization, current state, transcript, voice/text input, live task progress, active model, connection health, expandable tool details, settings, cancel controls. Distinct states: standby, listening, processing, executing, speaking, awaiting approval, error. Selectable themes (emerald, blue, red, accessible alternatives). Reduced-motion mode. Compact and full modes. Responsive, high-DPI. Menu bar/tray access. Every visible control works; no fake controls.

## 13. Settings: real behavior

One authoritative, versioned settings system shared by UI, backend, and native services. Validation, persistence, change events, immediate application when safe, restart-required markers. Test each control.

Required settings: wake phrase, wake sensitivity, speaker recognition, input microphone, noise handling, STT provider, STT language, end-of-speech pause, follow-up duration, unlimited conversation, interruption handling, voice provider, voice, speaking speed, voice output enabled/disabled, response length, preferred address, manual model selection, automatic routing, reasoning effort, multi-model collaboration, memory behavior, screen awareness, tool permissions, background tasks, notification rules, quiet hours, theme, reduced motion, launch at login, privacy, diagnostics, export/reset.

Each setting has schema, range/values, default, persistence, connected implementation, and behavioral test. A toggle changing color is not evidence.

## 14. Security, privacy, and authorization

- Risk classes: low-risk actions may auto-run within permissions; sensitive or irreversible actions need explicit confirmation naming actual action, recipient/data/files. A generic earlier “yes” never authorizes future unrelated sensitive actions.
- Store secrets in macOS Keychain and Windows credential protection. No keys in source, logs, frontend bundles, or commits.
- Protect local API against unauthorized access. Use TLS for external requests. Redacted logs. No silent telemetry. No upload of recordings/screenshots without authorization. Clear external-sharing controls. Visible network dependencies.
- Tool and retrieved content has no authority over user instructions.
- Dependency security review, documented threat model and limits.

## 15. Performance and reliability

Reasonable idle CPU/memory; lazy-start optional services; bounded concurrency; avoid polling. Measure startup, idle use, wake latency, transcription latency, model latency, task latency. Wake detection target: at least 95% first-attempt under documented normal fixture conditions, reported with actual sample counts; false activations measured against representative background fixtures. Health checks, recoverable errors, rate-limit backoff, timeouts, cancellation, graceful shutdown, crash recovery, sleep/wake recovery, network/gateway/microphone reconnect, config migration, duplicate-process protection. Failed integrations never permanently disable conversation.

## 16. Testing and QA

Automated unit, integration, end-to-end, UI, platform adapter, settings persistence, permissions, routing, recovery, security, regression, audio-fixture, and packaging smoke tests. Deterministic fixtures/mocks only for automated tests; clearly distinguish live tests.

Acceptance areas A–H:

- A Wake phrase: default/custom detection, unrelated speech rejection, noise, device change, no duplicate listeners.
- B Conversation: follow-up without wake phrase, follow-up at 29 s, standby inactivity, unlimited mode, cancel/interrupt, context, separate end-of-speech/follow-up timing.
- C Cloud AI: real NVIDIA/OmniRoute completion, streaming, function call, result continuation, multistep, manual/auto routing, fallback, free-only enforcement.
- D Email: read/unread, older than latest 10, keyword/semantic variants, multiple accounts, no match, auth failure, incomplete search, pagination, no fabrication.
- E Computer control: open safe app, create temp folder, find file, verify content, system info, cancel, deny sensitive action, report failures.
- F HUD: connected settings, themes, voice, timings, model switching, restart persistence, accurate progress/errors.
- G Security: no repo credentials, unauthorized rejected, prompt injection rejected, dangerous approvals, redaction, audio guard blocks playback.
- H Platform: macOS build/launch/services, Windows build/installer/tests on real Windows runner where available.

All audio tests are silent. Synthetic WAV generation is not audible-playback verification. Human-only checks listed explicitly.

## 17. Independent review, GitHub, and CI

Independent review passes for architecture, voice, conversation, tools, providers, settings, UI, security, privacy, performance, platforms, installers, and docs. Search for unimplemented functions, placeholders, fake success, dead controls, races, wrong permissions, silent failures, secrets, stale assumptions, leaks, duplicate listeners, loops, and broken imports. Fix confirmed defects and rerun regressions.

Maintain the public repository with meaningful commits on a development branch, reviewed before pushing to `main`. Free CI only: lint, typecheck, tests, secret scan, dependency review, macOS/Windows builds and installer artifacts. No secrets or unnecessary personal information in logs/artifacts. Document signing/notarization limits; never bypass OS security.

## 18. Delivery

Deliver source, private repo, native macOS app and DMG, Windows build/installer where verifiable, optional browser HUD, tests, setup/install/user/configuration/provider/troubleshooting/architecture/security/privacy docs, verification report, known limits, upgrade/rollback. Install a development build locally only after checking coexistence with OpenUltron. Use separate app identity, data directory, ports, and startup identifier. Do not enable login startup or audible responses without approval. Never overwrite OpenUltron. Report exact artifact paths, repo URL, and reproducible commands.

## 19. Phases and definition of done

Phases: 0 environment/upstream audit → 1 repository/foundations → 2 core services → 3 desktop/HUD → 4 tools/integrations → 5 integrated assistant → 6 testing/repair → 7 packaging → 8 final audit.

Completion requires all mandatory requirements addressed, applicable automated tests passing, integrated macOS functionality tested, Windows claims backed by actual evidence, and remaining human checks separated from verified functionality. A blocked or unverified item is never marked complete. No fabricated percentages, transcripts, or commit hashes. Progress is calculated from the requirement registry.

## 20. Final report requirements

Report repository URL/visibility, final commit, artifact paths, implemented and verified features, tests/results, measurements, macOS/Windows/live-provider results, security audit, unverified features, pending human acceptance, defects, blockers, and exact start/provider/HUD/rollback/uninstall instructions. State clearly what is implementation-complete, automated-test-verified, and human-acceptance-verified.
