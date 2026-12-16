# Troubleshooting

Start with **Capabilities** (first-time setup and diagnostics) or **Diagnostics** in the HUD, or `GET /api/diagnostics` / `GET /api/capabilities` with the bearer token. Each capability row reports the real status (`available`, `connected`, `permission_required`, `auth_required`, `unavailable`, `error`, `verified`) and an action. Warnings never blame the cloud for a microphone problem.

## No sound is played

This is expected in the development build. `AudioOutputGuard` blocks all playback (`audibleAllowed: false`, `devMode: true`). TTS synthesis returns a silent file with `playbackAllowed: false`. Do not try to work around the guard; audible acceptance testing is pending explicit user approval.

## The HUD asks for a pairing code

- Desktop app: pairing is automatic; if the pairing screen appears, the backend did not answer within the 18 s wait. Use the tray menu **Restart Backend**.
- Browser HUD: read the six-digit code from the backend log (`logs/backend.log` in the data directory) or call `GET /api/pairing/code` with `Authorization: Bearer <api-token>`. The code is single-use and expires. Ten wrong attempts in a minute trigger `pair_rate_limited` (429); wait 60 seconds.
- Verify the backend is on `http://127.0.0.1:21420` and the HUD origin is `http://127.0.0.1:21421` (or the configured Tauri origin). Other origins get 403 `forbidden_origin`.
- Requests with a non-loopback `Host` header get 403 `invalid_host`. Use `127.0.0.1` or `localhost`.

## "No free cloud chat provider is online" / provider errors

- Add a free key in **Connections** (NVIDIA, OpenRouter, Groq) or start your OmniRoute gateway and set `provider.omniroute.baseUrl` if it is not `http://127.0.0.1:20128`.
- A gateway health endpoint answering does not prove chat works. Press **Test connection** in Connections or **Test free cloud completion** in Capabilities (real request, reports model/latency/reply; verified only on `OPENEDITH_OK`), or run `EDITH_LIVE_CHECK=1 bun run acceptance:live` (see `docs/PROVIDERS.md`).
- `model_not_allowed` means the model is not free or not an allowed combo. `manual_model_unavailable` means the manual selection is not in the free catalog. `all_providers_failed` means every free candidate failed; the message includes the last real errors.
- OmniRoute `/v1/models` may return 401 without a gateway API key while chat still serves `ultron-free` on loopback. OpenEdith reports the gateway online with built-in combo `ultron-free` and asks for a real completion test; `edith-free` appears only when created/discovered.
- `empty_completion` from a reasoning model: earlier connection tests used a tiny token budget that hidden reasoning consumed. Connection tests now allow 320 tokens (live check 400–800) before declaring an empty response.
- Remote OmniRoute URLs must be HTTPS. Plain HTTP is accepted only on loopback.
- A custom cloud base URL must be HTTPS and public; loopback or private addresses are rejected to prevent using local model servers.

## Voice input and speech recognition issues

| Symptom | Likely cause | Fix |
|---|---|---|
| `stt_unconfigured` (503) | No STT provider key or provider set to `off` | Add Groq, Deepgram, NVIDIA, or compatible STT key and choose the provider |
| `stt_auth_error` (502) | Wrong or expired STT key | Replace the key in Connections |
| `stt_rate_limited` (429) | Free-tier rate limit | Wait or switch provider |
| `invalid_audio` / `empty_audio` (400) | Empty or malformed recording | Check microphone permission and retry; the backend rejects invalid base64 before calling the provider |
| `microphone_permission_denied` | macOS/Windows denied microphone access to OpenEdith | Open **Capabilities → Open microphone settings**, enable OpenEdith for Microphone, then start the mic again |
| `microphone_disconnected` / `microphone_unavailable` | Selected input device vanished or none exists | Pick another input in the voice panel; the HUD restarts capture on device change |
| HUD says microphone capture is not supported | Browser/WebView lacks `getUserMedia` or AudioContext | Grant microphone permission; use the installed desktop app or a Chromium-based browser |
| No diagnostics or a stuck meter | Recorder paused, hidden window throttled, or upstream error | Open the **Calibration** panel and review the last 24 diagnostics entries; the HUD auto-restarts the mic when listening resumes |
| Microphone shows `Off` during a follow-up window after a text turn | Local capture is not active; the backend voice session is waiting | This is intentional and honest; enable the microphone to speak follow-ups |
| Wake phrase ignored | Transcript differs or sensitivity is low | Check wake history in the voice panel; raise **wake sensitivity**; ensure the phrase is in **Wake phrases** |
| "Enrolled-speaker-only activation is enabled…" (409) | No cloud speaker-verification provider exists | Switch Speaker recognition to **Anyone** or enable **Guest mode** |
| Speech during reply rejected with `speaking_active` | Barge-in is disabled | Enable **Interruption (barge-in)** or wait for the reply |
| Speech recognition error after a cloud failure | Provider problem, not the microphone | Diagnostics separates `connections.speechProvider` from provider health |

The wake detector matches cloud STT transcripts, not raw audio. It does not work offline and does not use a local wake-word model.

## Wake words and follow-up timing

- Wake phrases, wake sensitivity, end-of-speech pause, follow-up duration, unlimited conversation mode, and interruption are independent settings in **Wake & audio** / **Conversation**.
- Follow-up listening default is 30 seconds (range 5–300). It starts only after the response fully completes. If you start speaking before it expires, the timer is cancelled and you can finish. Each completed interaction resets it.
- Unlimited conversation mode keeps the state in `followup_listening` with no deadline until you say stop/cancel/goodbye or disable listening.
- To return to wake-word standby immediately: say "stop listening", "goodbye", "end conversation", or press Cancel.

## Tool approvals

- High-risk tools always ask, even if a tool policy says allow. Medium-risk tools ask unless auto-approve is on. Deny policies always win.
- Approvals expire after 120 seconds and are bound to the exact tool + arguments. If the model changes arguments, the old approval does not apply.
- Cancelling the turn or quitting resolves pending approvals as cancelled; nothing executes.
- `dangerous_command_blocked` comes from the shell safety filter (privilege escalation, disk formatting, destructive deletes, pipe-to-shell, etc.). This is a guardrail, not a sandbox.

## File tools say "outside allowed folders" or "protected"

`PathGuard` allows files only inside your home directory (and configured app roots for specific tools). It resolves symlinks and rejects:

- paths outside home,
- symlinks pointing outside home,
- credential and secret locations (`~/.ssh`, `~/.aws`, `~/.gnupg`, `.env*`, `*.pem`, `*.key`, keychains),
- the OpenEdith application data directory.

Use a path inside Documents, Desktop, or a project folder under home. The OS temporary directory (`/tmp`, `/var/folders/...`) is intentionally outside the allowed root, so `file_list` on such a path returns `path_blocked`. The live check creates its tool workspace under a temporary hidden folder in your home directory and deletes it afterwards; the app data directory stays blocked from tools.

## Memory problems

- `sensitive_memory_rejected` (422): content looks like a password, API key, token, or private key. Rephrase without the secret.
- `memory_disabled` (409): persistent memory is off. Enable it in Memory & privacy or use ephemeral conversation.
- "Forget" finds nothing: try a distinctive word from the memory; deletion matches stored content by term.
- "Do not remember" does not delete anything automatically unless the content matches an existing memory; use "Forget …" to delete.

## Email and OAuth

- `no_account`: no mailbox connected. Use fixture mode for demos (`EDITH_FIXTURES=1`) or connect Gmail/Outlook.
- `oauth_not_configured` (503): add your own OAuth client ID/secret in Connections and register the redirect URI `http://127.0.0.1:21420/api/oauth/callback`.
- `incomplete` search status: more pages remain or the result limit was reached; narrow the query or raise the limit. This is not "no results".
- `email_account_unavailable` (404): reading a message with no valid account. `email_provider_error` (502): provider rejected the request (for example an unknown message id).
- Fixture account addresses end in `.test`; they are synthetic and never contain real email.

## Settings rejected

Invalid values return 422 `invalid_settings` or `invalid_request` with details. Examples: follow-up outside 5–300 s, end-of-speech outside 300–5000 ms, unknown theme, non-integer agent steps, unknown fields. Reset with **Settings → Reset** or `POST /api/settings/reset`.

## Build and packaging

- `bun run build` needs Bun 1.2+; server binary appears at `apps/server/dist/edith-server`.
- `bun run desktop:build` needs Rust stable and Xcode Command Line Tools on macOS. The sidecar must exist in `apps/desktop/src-tauri/binaries/` (the build script creates it).
- DMG creation uses `hdiutil` directly (no Finder automation) and writes `OpenEdith_0.2.0_aarch64.dmg`.
- macOS Gatekeeper warnings on other Macs are expected: the app is ad-hoc signed and not notarized. Do not bypass Gatekeeper; obtain proper signing credentials for distribution.
- Windows: no Windows verification was performed in this milestone. CI defines `desktop-windows`; run it or build on Windows 10/11 with Visual Studio Build Tools and WebView2.

## Diagnostics and logs

- Logs: `logs/backend.log` in the data directory (rotated at 5 MB). Logs are redacted; never paste API keys or tokens into reports.
- Reset to a clean state: quit the app, delete the data directory, and relaunch. This deletes conversations, memories, settings, keys stored in the app's data directory, and caches. Keychain entries must be removed separately.
- `bun run verify` checks typecheck, tests, build, secret scan, HUD audio static check, and artifacts.
