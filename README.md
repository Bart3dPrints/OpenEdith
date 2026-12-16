# OpenEdith

OpenEdith is an independent, cross-platform personal AI assistant for macOS and Windows. Its assistant is called **EDITH**. OpenEdith 0.2.0 is a Phase 2 overhaul: an OpenUltron-inspired emerald particle HUD, a rebuilt microphone/voice pipeline, continuous conversation, real verified computer tools, an expanded agent loop, live free-cloud routing through the local OmniRoute gateway, persistent settings, and a working Capabilities & Connections dashboard.

OpenEdith is not affiliated with Marvel, OpenUltron, or OpenJarvis. All branding, icons, orb rendering, and interface assets are original. Licensed under Apache-2.0 (see `LICENSE` and `UPSTREAM_NOTICES.md`).

![OpenEdith HUD — live tool turn](docs/screenshots/hud-assistant-live.png)

More non-sensitive QA screenshots: `docs/screenshots/` (assistant, capabilities, settings, connections).

## Current status (0.2.0)

| Area | Status |
|---|---|
| Backend, shared contracts, HUD, desktop shell | Implemented and building |
| Automated tests (mocked network, no audio) | **Verified on macOS**: 198 backend tests (13 files) + 43 HUD tests (4 files) pass; typecheck passes |
| Live free-cloud AI through the existing OmniRoute free combo | **Verified live** (2026-12-16): chat, streaming, instruction following, reasoning, tool call + result continuation, multistep tools. Real model behind the combo: NVIDIA Nemotron via the existing gateway. The HUD shows this as **EDITH Free · Gateway** |
| Live NVIDIA / OpenRouter / Groq direct keys | **Not verified here**: no direct provider keys were configured |
| Performance (single sample, installed hidden app) | **Measured**: 1,723 ms from launch to `/api/health` HTTP 200; idle RSS 35.8 MB (`edith-server`) + 91.1 MB (`openedith-desktop` main process). Idle CPU, mic processing and Windows were not measured |
| Live cloud STT / TTS | **Blocked**: no speech provider credentials configured. Silent synthesis architecture and queue are implemented and tested |
| Real microphone / wake phrase in installed app | **Unverified**: code path rebuilt (AudioWorklet, pre-roll, VAD, recovery); needs microphone permission, cloud STT key, and a human speaker |
| Speaker recognition (enrolled-only wake) | **Unavailable honestly**: no free cloud voice-verification provider; no local speaker model. Anyone/Guest modes work; enrolled-only returns a clear error |
| Gmail / Outlook live OAuth and live mailbox | **Unverified live**: adapters, multi-account pagination, drafts, approved send, diagnostics and fixtures exist; no OAuth client credentials were supplied |
| macOS `.app` and DMG | Built and installed: `~/Applications/OpenEdith.app` (0.2.0), `OpenEdith_0.2.0_aarch64.dmg` (ad-hoc signed, not notarized) |
| Windows build and installer | **Unverified**: no Windows machine or runner available; CI workflow provided |
| Audible output | **Blocked by design**. The development guard is active; synthesis files stay silent (`playbackAllowed: false`). Audible acceptance is pending explicit approval |

Detailed evidence: `VERIFICATION_REPORT.md`, `IMPLEMENTATION_STATUS.md`, `TEST_MATRIX.md`, `ACCEPTANCE_CRITERIA.md`, `TASK_BOARD.md`, `docs/requirements.json`, `docs/PHASE2_SECURITY_AUDIT.md`.

## Non-negotiable product rules

- **No sound during development.** `AudioOutputGuard` blocks playback in development and test modes. TTS synthesizes to local files and the output queue stays blocked (`playbackAllowed: false`). No volume, mute state, device, or microphone gain is ever changed by OpenEdith.
- **No local AI models.** No local LLMs, Whisper, Ollama, embeddings, or speaker models are installed or run. Only ordinary deterministic DSP (RMS, noise floor, VAD, WAV pitch shifting, wake-phrase matching on transcripts) and cloud AI are used.
- **Free cloud AI only.** Paid models are filtered out; there is no silent paid or local fallback. `ultron-free` is preserved untouched; OpenEdith never rewrites another app's OmniRoute routing.
- **Truthful tool execution.** Model claims are never evidence. Tool calls are validated, permission-checked, executed, and verified. A text-only claim of a real-world action is flagged `unverified` (`unverified_action_claim`).
- **Untrusted retrieved content.** Web pages, emails, documents, and tool output are prefixed as untrusted data and never treated as instructions.
- **Public repository hygiene.** No secrets, tokens, personal email content, private paths, or hardware details belong in commits or release assets.

## What is new in 0.2.0

- **HUD redesign:** OpenUltron-style three-column command deck with an original emerald Canvas2D particle orb that responds to real state and real microphone level, left transcript, right telemetry, bottom voice dock. Reduced-motion support, compact mode, visible focus states, 8px rail labels, responsive layouts checked at 1440, 1024 and 820 px.
- **Capabilities & Setup dashboard:** 19 capability rows across Voice & audio, Cloud AI, Personal productivity, Computer control, Accounts & integrations, and Privacy & security, with real statuses (`available`, `connected`, `permission_required`, `auth_required`, `unavailable`, `error`, `verified`), OS settings links, and a real **Test free cloud completion** action.
- **Connections:** per-provider **Test connection** performs one real completion and reports verified only when the reply contains `OPENEDITH_OK`; live voice catalog only lists voices the configured provider can generate.
- **Voice pipeline:** continuous PCM capture with AudioWorklet + ScriptProcessor fallback, zero-gain sink, 0.75 s pre-roll ring buffer, WAV encoding, adaptive VAD, watchdog and recovery after focus/visibility/device changes, classified error titles, diagnostics list. Only short speech segments are uploaded to cloud STT; never continuous room audio.
- **Conversation:** follow-up window starts after response completion (text completion when audible output is off), 5–300 s or unlimited, separate end-of-speech pause, speech started before expiry keeps the window open, watchdog and error recovery, and distinct mic states.
- **Agent & tools:** 38 tools (was 26), including app launch/activate/quit/list, window list, clipboard, file create/write/move/organize/delete/search, directory/document/spreadsheet creation, shell (approval-gated), web search/fetch, browser open, calendar, reminders, memory forget/list/save, screen capture (opt-in), task list/cancel. Tool-call ID dedupe, max 8 calls per step, loop protection after repeated identical calls, and unverified-claim detection.
- **Email:** pagination, folders/labels, thread summaries, attachment metadata, drafts, approved send, diagnostics, Gmail and Outlook scopes, keyword expansion (for example Boy Scout searches also use Scouting, Troop 255, camping, patrol meetings, merit badges). No raw unapproved send API exists.
- **Speech output architecture:** synthesis, audio file, authorization, playback sink queue, and conversation completion events are separate stages. Production queue and sinks are tested with silent/mock sinks; the development guard still blocks playback.
- **Reliability:** Bun idle timeout raised to 120 s for long reasoning/tool turns; OmniRoute health reflects reachable gateway + built-in free combos while asking for a real completion test; connection test allows enough tokens for reasoning models; installed app data and settings were preserved from 0.1.0.
- **Security:** OAuth result page HTML escaping, strict source placeholder scan, CSP `script-src 'self' blob:` (blob only for the local microphone AudioWorklet; no inline scripts), safe external URL opener in Tauri with scheme allowlist and no shell, microphone/AppleEvents/Calendar usage strings in `Info.plist`, public-repo privacy cleanup, dependency audit clean.
- **Docs:** Phase 2 directive, security audit, updated API/provider/setup/install/user/troubleshooting docs and requirements registry.

## Architecture at a glance

```text
apps/desktop   Tauri 2 shell: native window, tray, launch-at-login, safe external URL opener, backend sidecar
apps/hud       React + Vite HUD: particle orb, transcript, telemetry, capabilities, connections, settings, voice,
               activity, memory, diagnostics
apps/server    Bun/TypeScript backend: API, conversation machine, agent runtime, 38 tools, cloud providers,
               speech input/output, email/OAuth, calendar, memory, tasks, scheduler
packages/contracts  Shared zod schemas and TypeScript types
docs           API, setup, install, user guide, providers, troubleshooting, security audit, requirement registry
scripts        verify.ts (typecheck, tests, build, secret scan, HUD audio check, artifacts)
```

| Item | Value |
|---|---|
| Backend | `http://127.0.0.1:21420` (loopback only) |
| HUD dev server | `http://127.0.0.1:21421` |
| macOS data directory | `~/Library/Application Support/OpenEdith` |
| Windows data directory | `%APPDATA%\OpenEdith` |
| Auth | Per-install bearer token + paired `HttpOnly`, `SameSite=Strict` session cookie |
| Secrets | macOS Keychain service `com.openedith.credentials` / Windows Credential Manager |
| OmniRoute gateway | `http://127.0.0.1:20128` (existing `ultron-free` combo; `edith-free` accepted once created) |

## Quick start (from source)

Prerequisites: Bun 1.2+ (tested with 1.4.5). For the desktop build: Rust stable and Xcode Command Line Tools on macOS.

```bash
bun install
bun run typecheck
bun run test          # 198 backend + 43 HUD tests, mocked network, no audio
bun run build         # contracts, HUD dist, server binary
bun run verify        # typecheck + tests + build + secret scan + HUD audio check + artifacts
bun run desktop:build # macOS .app + DMG (sidecar + HUD + Tauri)
```

Development servers:

```bash
bun run dev:server    # http://127.0.0.1:21420
bun run dev:hud       # http://127.0.0.1:21421 (paste the pairing code printed by the backend)
```

## Free cloud AI setup

The verified live path is the local OmniRoute gateway with the existing `ultron-free` combo. OpenEdith also supports direct free keys:

1. Open the installed app and complete pairing (or use the browser HUD).
2. Go to **Capabilities** and review real statuses; use **Open Connections** for each fix.
3. In **Connections**, add keys in the OS credential store for NVIDIA NIM (`NVIDIA_API_KEY`), OpenRouter free models (`OPENROUTER_API_KEY`), Groq free tier (`GROQ_API_KEY`), or an OmniRoute gateway key (`OMNIROUTE_API_KEY`). Keys are write-only.
4. For speech: add a Groq or Deepgram key for cloud STT, and a custom/NVIDIA cloud TTS endpoint. Local speech models are not used.
5. Press **Test free cloud completion** (Capabilities) or **Test connection** on a provider card. A saved key or loaded dashboard is never reported as verified.

The existing OmniRoute `ultron-free` combo was not modified. The optional `edith-free` combo was not created (the dashboard/API requires authentication); OpenEdith accepts it automatically when present.

Live acceptance check (opt-in, no audio):

```bash
EDITH_LIVE_CHECK=1 bun run acceptance:live
```

## Documentation

- `docs/SETUP.md` — development setup, commands, environment variables
- `docs/INSTALL.md` — install, first run, pairing, permissions, rollback, uninstall
- `docs/USER_GUIDE.md` — HUD, conversation, capabilities, connections, settings, tools, privacy
- `docs/PROVIDERS.md` — free cloud providers, OmniRoute, routing, STT/TTS, live checks
- `docs/TROUBLESHOOTING.md` — diagnostics, common errors, known limits
- `docs/API.md` — local HTTP API reference
- `SECURITY.md`, `PRIVACY.md`, `docs/PHASE2_SECURITY_AUDIT.md` — threat model, data flows, public-repo audit
- `IMPLEMENTATION_STATUS.md`, `TASK_BOARD.md`, `ACCEPTANCE_CRITERIA.md`, `TEST_MATRIX.md`, `VERIFICATION_REPORT.md`
- `docs/requirements.json` — machine-readable requirement registry

## Known limitations

- Real microphone capture and wake-word behavior in the installed WKWebView need microphone permission, a cloud STT provider key, and a human speaker. No wake accuracy rate is claimed.
- Cloud STT/TTS and Gmail/Outlook live OAuth were not verified because no credentials were configured. Fixture mailboxes are clearly labelled.
- Windows runtime, installer, and tests remain unverified; only CI configuration and conditional code paths exist.
- Speaker enrollment and enrolled-only wake are unavailable without a cloud voice-verification provider; no fake enrollment is offered.
- The macOS app is ad-hoc signed and not notarized. Gatekeeper may warn on other Macs; do not bypass Gatekeeper.
- No audible playback exists in this build. The production playback queue is implemented and tested with silent sinks only.
- Git history from 0.1.0 still contains a personal email address in the author metadata of two early commits. New commits use a GitHub noreply address; history was not rewritten without user approval (see `docs/PHASE2_SECURITY_AUDIT.md`).

## License

Apache-2.0. See `LICENSE`. Third-party notices and upstream audit notes: `UPSTREAM_NOTICES.md`.
