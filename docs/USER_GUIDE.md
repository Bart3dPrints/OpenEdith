# User Guide

OpenEdith is a desktop personal assistant with a futuristic emerald-on-black HUD. The assistant is called EDITH. This guide covers the installed app and the browser HUD.

## First connection

- **Desktop app:** the HUD connects to the bundled backend automatically (`http://127.0.0.1:21420`) and never shows the token.
- **Browser HUD:** open the HUD URL (dev: `http://127.0.0.1:21421`), get the six-digit pairing code from the backend log or `GET /api/pairing/code` with the bearer token, and enter it. The session lasts 12 hours.

The top bar shows connection health: backend, AI gateway, microphone, speech provider, and active tools. Errors show as toasts and in **Diagnostics**.

## Layout and views

- **Command deck layout:** left **Transcript**, central **emerald particle orb** (original Canvas2D renderer), right **System** telemetry, bottom voice dock and composer, top clock/status chips.
- **Rail / navigation:** Assistant, Activity, Memory, Connections, Capabilities, Settings, Diagnostics.
- **State orb:** reflects real backend state (Standby, Wake detected, Listening, Transcribing, Thinking, Executing, Awaiting approval, Responding, Follow-up window, Error) and real microphone input level. It does not animate randomly; it lowers rendering while idle or hidden and honours reduced motion.
- **Capabilities:** first-time setup and diagnostics hub with 19 capability rows and real statuses (`available`, `connected`, `permission_required`, `auth_required`, `unavailable`, `error`, `verified`). Each row explains what is missing and links to Connections, Settings, or the relevant macOS/Windows settings page. **Test free cloud completion** sends one real prompt and reports the real model, latency, and reply (verified only when the reply is `OPENEDITH_OK`).
- **Compact mode:** a small window layout for keeping EDITH visible while working.
- **Themes:** Emerald (default), Ocean, Crimson, Amber, and Mono. **Reduced motion** disables non-essential animation. Both settings apply immediately and persist.

## Talking to EDITH

### Text

Type in the composer and press Enter. Replies stream into the transcript. Each turn shows the model that answered, tool steps with expandable details (arguments preview, status, summary, errors), and honest overall status (complete, partial, blocked, failed, unverified).

### Voice input (cloud speech-to-text)

OpenEdith does not bundle a local speech model. Voice input needs a free cloud STT provider configured in **Connections**:

- Groq (`whisper-large-v3-turbo`)
- Deepgram (`nova-3`)
- NVIDIA (cloud STT base URL + key)
- Any HTTPS OpenAI-compatible cloud STT base URL

The HUD captures continuous PCM audio locally (AudioWorklet with ScriptProcessor fallback, zero-gain sink, 0.75 s pre-roll ring buffer, adaptive voice activity detection) and uploads **only short speech segments**, never continuous room audio. The backend forwards a segment only to the configured STT provider. Ready toggles and thresholds are shown in the bottom voice dock; **Calibration** opens the detailed voice panel with input meter, noise floor, threshold, pre-roll, wake sensitivity, device selection, and the last 24 recognition diagnostics. Errors are classified as microphone unavailable, permission denied, recorder error, transcription failed, cloud AI unavailable, or task execution failed instead of one generic cloud error. Without a provider, the HUD says speech recognition is not configured and does not upload audio.

Wake phrases:

- Default: **"Hey Edith"** and **"Edith"** (editable in Settings).
- Matching runs on the cloud STT transcript with tolerance for small transcription errors (for example "Hey Edithh") and respects **wake sensitivity**. It is not an on-device audio wake engine.
- If the transcript after the wake phrase already contains a request, it is handled immediately.
- Wake history (accepted and rejected attempts with confidence) appears in the voice/wake panel.

Speaker recognition: **Anyone can activate** is the default. **Enrolled speakers only** is blocked with a clear message because no free cloud voice-verification provider is implemented; OpenEdith will not run a local speaker model or pretend enrollment works. Guest mode bypasses this restriction. Speaker identity is never used to authorize sensitive actions.

### Conversation flow and timing

1. Wake phrase → listening.
2. Request is transcribed → thinking → tools (if needed) → reply.
3. After the reply completes, follow-up listening starts automatically. The default is **30 seconds** (adjustable 5–300 s). You can speak again without repeating the wake word.
4. If no speech arrives, the state returns to standby.
5. **Unlimited conversation mode** keeps follow-up listening active until you stop it.
6. **End-of-speech pause** (default 1200 ms, 300–5000 ms) is separate from follow-up duration: it decides when your sentence is finished.
7. The follow-up window starts when the response actually completes (text completion when audible output is off), not when generation begins. If you start speaking just before it expires, a short grace period lets you finish and keeps the window open.
8. Every completed follow-up resets the timer and keeps the conversation context. Provider errors recover to standby after about 1.5 s; a 45 s speech watchdog prevents a stuck "speaking" state.

Stop commands, handled locally without calling a model: **stop listening**, **stop speaking**, **cancel**, **goodbye**, **end conversation**.

If **Interruption (barge-in)** is enabled, speech during a response cancels the active turn; if disabled, a new speech turn is rejected with `speaking_active` until the response finishes.

**No sound is played in this build.** Synthesis, audio artifact, playback authorization, output queue, and completion events are separate stages (`/api/voice/synthesize`, `/api/voice/playback/cancel`, `voice.synthesis` / `speech.blocked` / `speech.completed` events). TTS synthesis writes a silent file and returns `playbackAllowed: false`; the development audio guard blocks playback through `DevBlockedSink`. Text replies and follow-up timing work normally with voice output disabled. **Test free cloud completion** in Capabilities/Connections proves a real model reply; per-model calls are not required.

## Approvals and safe tool use

- Low-risk tools (system info, memory list, file listing inside home, web search) run without asking.
- Medium-risk tools (create file/folder, reminders) ask by default; you can enable **Auto-approve medium-risk tools**.
- High-risk tools (shell commands, file overwrite/move/delete, app launch, screen capture where configured) always ask, one time per exact action. The approval dialog shows the tool, the exact arguments, and risk.
- Approving applies only to that exact action. Changing arguments or reusing the approval fails. Requests expire after two minutes. Cancelling resolves the approval as cancelled.
- Denied actions are never executed; if the model claims success anyway, OpenEdith appends the tool evidence and marks the turn blocked/failed.
- Destructive shell commands (privilege escalation, disk formatting, recursive home deletion, pipe-to-shell downloads, etc.) are blocked even before approval.

## Memory

- Explicit commands work even without a cloud provider:
  - "Remember that I prefer oat milk in coffee" → saved as a preference.
  - "What do you remember about me?" → lists saved memories.
  - "Forget oat milk" → deletes matching memories.
  - "Do not remember: …" → refuses to store and deletes matches if present.
  - "memory status" → shows memory settings and count.
- Passwords, API keys, tokens, and private keys are refused.
- **Persistent memory** off: no conversations or memories are saved to SQLite; chat history is ephemeral.
- **Share relevant memories with cloud models** off: memories stay local and are not included in prompts.
- The **Memory** view lets you add, delete, clear, and export memories. Export produces JSON.
- Conversation history: conversations are listed; you can open one, start a new conversation, or delete a conversation from the HUD (or via the API).
- Automatic fact extraction is off by default; when on, the model can save facts through the `memory_save` tool, subject to the same secret checks.

## Email, calendar, and monitoring rules

- **Fixture mode** (`EDITH_FIXTURES=1` or tests): a synthetic `family.mailbox@example.test` account with 22 messages from `*.example.test`. Searching "scout" expands to Boy Scouts, Scouting, Troop 255, Patrol, Camping trip, Merit badges, and Court of Honor and returns 10 matching messages across the mailbox, not only the latest ten.
- **Real accounts:** connect Gmail or Outlook through OAuth in **Connections** (the authorization page opens in your default browser through an allowlisted OS opener). This needs your own OAuth client ID/secret stored first (see `docs/PROVIDERS.md`). OpenEdith never asks for your raw email password. Multiple accounts are supported; each search resolves or uses the selected account.
- Email search reports distinct states: `ok`, `incomplete` (truncated or more pages remain), `no_results`, `no_account`, and errors such as auth/rate-limit/provider failures. Email tools also cover thread summaries, folder/label views, attachment metadata, draft creation, and approved send. There is no raw send API: sending always requires one-time approval of the exact message.
- Email content is hidden from cloud models unless **Share email content with cloud models** is enabled. With it off, email tools are not offered to the model.
- **Monitoring rules:** choose an account, keywords and/or senders, optional exclusions and interval (5–1440 min), quiet-hours respect, and enable/pause. Rule runs produce notifications (silent — `silent: true`) and suppress duplicates. You can run a rule manually, edit it, pause it, or delete it. Rules need at least one keyword or sender and a connected account.
- **Calendar:** `calendar_upcoming` and `GET /api/calendar/upcoming` read connected provider calendars. On macOS you can also read the local Calendar app explicitly: pass `local=true` to the tool or `source=local` to the API; macOS may then ask for Automation/Calendar permission. Without a connected account or that explicit request they return a clear not-connected state and never prompt the OS. Reminders and tasks are also available as tools.

## Tasks and notifications

Create reminders or background tasks with a title and due time. The **Activity** view lists pending, running, completed, failed, and cancelled tasks; you can cancel a task while it is pending or running. Cancelling an already finished task returns a clear error. Task state is stored in SQLite and survives restarts.

## Settings

All settings live in one versioned backend schema with validation and change events; the HUD reads and writes that store. Invalid values are rejected with a clear message (HTTP 422) instead of breaking services. Settings persist in `settings.json` in the data directory. You can export settings as JSON, replace them, or reset to defaults.

Groups include:

- **Wake & audio:** wake phrases (tags), wake sensitivity, speaker recognition, microphone selection, noise handling mode/sensitivity, STT provider/language, end-of-speech pause, follow-up duration, unlimited conversation, interruption (barge-in).
- **Voice output:** voice provider, voice, speaking speed, pitch, pronunciation map, response length, voice output enabled. Playback is blocked by the audio guard in this build; synthesis settings still affect the generated audio file.
- **Conversation:** maximum agent steps (1–12), response length.
- **Cloud AI:** routing mode (auto, fast, balanced, reasoning, tools, coding, manual), manual model, reasoning effort, multi-model collaboration.
- **Memory & privacy:** persistent memory, share memories with cloud, automatic extraction, share email content with cloud, screen awareness, privacy controls.
- **Tools & integrations:** per-tool policies (allow/ask/deny), auto-approve medium risk, background tasks, monitoring rules, quiet hours.
- **Interface:** theme, reduced motion, compact mode.
- **System:** launch at login (desktop shell; off by default), diagnostics, reset.

## Activity and diagnostics

- **Activity** shows audit events, tool runs, and scheduled tasks/notifications.
- **Diagnostics** shows app version, platform, audio guard status (`devMode`, `audibleAllowed: false`), STT/TTS configuration details, noise analysis, provider health, warnings, settings health, and fixture/dev-mode flags. Warnings distinguish missing provider keys, offline OmniRoute, missing STT/TTS, and the blocked enrolled-only wake mode. A cloud-provider error is never reported as a microphone error, and microphone/STT problems are reported as such.

## Keyboard and accessibility

- All controls are standard HTML buttons/inputs with labels; nav items expose full names to assistive technology and visible 8 px labels; focus order follows the layout.
- Reduced-motion mode removes non-essential animation, including orb motion.
- Themes include a monochrome high-contrast option.
- The approval dialog is modal and traps attention until approved, denied, or expired.

## Known limitations for users

- This build is silent. Do not expect spoken replies.
- Live AI replies need at least one free provider key or a running OmniRoute gateway. On the build machine, chat/streaming/reasoning/tool calling/multistep worked live through the existing OmniRoute `ultron-free` combo, shown in the HUD as **EDITH Free · Gateway** (the raw combo id stays in the local API and legal docs). Without a provider, EDITH reports the real connectivity error.
- Cloud STT/TTS, live Gmail/Outlook OAuth, live calendar sync, speaker enrollment, real microphone wake flow in the installed app, and Windows behavior are not verified in this milestone. Speaker recognition is shown as unavailable instead of faking enrollment.
- Screen capture is opt-in and never continuous; captures are not sent to cloud models without a separate approval.
- Settings and conversations are kept on upgrade; installed 0.2.0 preserved the 0.1.0 data directory.
