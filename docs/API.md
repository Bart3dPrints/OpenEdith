# OpenEdith Local API (v1)

Base URL: `http://127.0.0.1:21420`. The server binds to loopback only.

## Authentication

- **Native shell / CLI:** `Authorization: Bearer <token>` read from the per-install token file (`api-token` in the OpenEdith data directory). The Tauri command `get_api_connection` returns `{ baseUrl, token }`.
- **Browser HUD:** submit the 6-digit pairing code to `POST /api/session/pair`. The server sets an `HttpOnly; SameSite=Strict` cookie. Browser requests must send `X-EDITH-Client: hud`. Vite dev uses a same-origin `/api` proxy to `127.0.0.1:21420`.
- Every mutating request from a paired browser session must have an allowed `Origin`: `http://127.0.0.1:21421`, `http://localhost:21421`, `http://127.0.0.1:21420`, `http://localhost:21420`, `tauri://localhost`, or `http://tauri.localhost`.
- Unauthenticated: `GET /api/health`, `POST /api/session/pair`, `OPTIONS` preflight.

Errors use `{ "error": { "code": string, "message": string, "details"?: unknown } }` with HTTP status 4xx/5xx.

## Core endpoints

| Method | Path | Body / Query | Response |
|---|---|---|---|
| GET | `/api/health` | — | `{ status: "ok", app: "OpenEdith", version, time }` |
| POST | `/api/session/pair` | `{ code: string }` | `{ ok: true, expiresAt }` + `Set-Cookie` |
| GET | `/api/status` | — | `StatusSnapshot` from `@openedith/contracts` |
| GET | `/api/pairing/code` | — (authenticated) | `{ code, expiresAt }` |
| GET | `/api/settings` | — | `{ settings, meta: SettingMeta[], version, updatedAt, warnings }` |
| PATCH | `/api/settings` | partial `Settings` | same settings envelope |
| PUT | `/api/settings` | `{ settings }` or full settings | same settings envelope |
| POST | `/api/settings/reset` | — | same settings envelope |
| GET | `/api/settings/export` | — | `{ app, exportedAt, settingsVersion, settings }` |
| GET | `/api/events?since=<id>` | SSE | `data: {"id":number,"type":string,"at":ISO,"data":object}\n\n` |
| GET | `/api/diagnostics` | — | `DiagnosticReport` (see contracts) plus `services.stt/tts/noise`, `audioGuard`, `warnings` |
| GET | `/api/capabilities?refresh=1` | optional refresh | `CapabilityReport`: `{ checkedAt, platform, capabilities: CapabilityItem[] }` (19 items); statuses `available`, `connected`, `permission_required`, `auth_required`, `unavailable`, `error`, `verified`. Cached 10 s; invalidated by provider key save/delete and provider test |
| POST | `/api/audio/guard/check` | `{ target: "speaker" }` | `{ allowed: boolean, devMode, reason }` (always blocks in development) |

### Settings envelope

`{ settings: Settings, meta: SettingMeta[], version: number, updatedAt: string, warnings: string[] }`

`SettingMeta.control` is one of `toggle | slider | select | text | tags | time | model | keyvalue`.

- `wakePhrases` → tags editor.
- `manualModel` → select from discovered free models (values `providerId:modelId`) or manual text.
- `ttsVoice` → select from `VOICE_PRESETS` (allow custom text if provider uses another voice).
- `ttsPronunciations` → key/value editor.
- `toolPolicies` is not in `SETTINGS_META`; the Settings screen renders a dedicated tool policy section using `GET /api/tools` and patches `toolPolicies` (record of tool id → `allow | ask | deny`).

## Conversation

### POST `/api/conversation/stream`

Request: `{ text: string, conversationId?: string, source?: "text" | "voice" | "followup" }`.

Response: `text/event-stream`. Each `data:` line is JSON `{ "event": ChatStreamEvent["event"], "data": object }`:

- `state`: `{ state, conversationId, followUpDeadline?, followUpMs }`
- `delta`: `{ text }` (incremental token text)
- `tool_start`: `{ callId, tool, title, argsPreview, risk }`
- `tool_result`: `{ callId, tool, ok, status, summary, error?, data? }`
- `approval`: `{ approval: ApprovalRecord }`
- `turn_complete`: `{ outcome: TurnOutcome, conversationId, activeModel? }`
- `status`: `StatusSnapshot`
- `error`: `{ code, message }`

If the model requires approval, the stream stays open while the approval is pending. The HUD sends the decision to `/api/approvals/:id/decision` and the stream continues.

### Other conversation endpoints

| Method | Path | Body | Response |
|---|---|---|---|
| POST | `/api/conversation/message` | `{ text, conversationId?, source? }` | `{ outcome: TurnOutcome, conversationId, status }` |
| POST | `/api/conversation/cancel` | — | `{ status }` |
| POST | `/api/conversation/stop-listening` | — | `{ status }` |
| POST | `/api/conversation/new` | — | `{ conversationId, status }` |
| POST | `/api/conversation/speech-start` | `{ mode?: "wake"\|"command" }` | `{ state, followUpDeadline?, followUpMs }` |
| GET | `/api/conversations?limit=50` | — | `{ conversations: ConversationSummary[] }` |
| GET | `/api/conversations/:id` | — | `{ conversation, messages: StoredMessage[] }` |
| DELETE | `/api/conversations/:id` | — | `{ deleted: boolean }` |

## Voice

### POST `/api/voice/utterance`

Request: `{ audioBase64: string, mimeType: string, durationMs?: number, mode?: "auto" | "wake" | "command", clientNoise?: { condition: string, rms: number, noiseFloor: number } }`.

Response: `VoiceUtteranceResult` from contracts: `{ text, provider, language?, wake: { detected, matchedPhrase?, confidence, remainder }, conversationState, handledAsCommand?, turn? }`.

Behavior by state:

- `standby` / `disabled`: wake detection on the transcript. A wake phrase with a command remainder runs the command immediately and also works without a second wake phrase. A wake phrase with no remainder enters `listening`.
- `listening` / `followup_listening`: the whole transcript is a command. `speech-start` should be called when audio recording begins so the follow-up timer is cancelled.
- `speaking`: only accepts a cancellation if barge-in is enabled; otherwise reports that speaking is active.
- Missing STT configuration returns a structured `stt_unconfigured` error, never a fake transcript.

### Other voice endpoints

| Method | Path | Body | Response |
|---|---|---|---|
| POST | `/api/voice/transcribe` | `{ audioBase64, mimeType, language? }` | `{ text, provider, language? }` |
| GET | `/api/voice/voices` | — | `{ provider, configured, availability, voices: [{ id, label?, provider }], detail }` — lists only voices the configured cloud provider can actually generate; empty when no TTS endpoint is configured |
| POST | `/api/voice/synthesize` | `{ text, provider?, voice?, speed?, pitch? }` | Submits the synthesized artifact to the speech output queue and awaits completion: `{ provider, voice, speed, pitch, mimeType, bytes, durationMsEstimate, audioBase64?, filePath?, artifactId, authorization, playback, playbackAllowed: false, guard }`; in development the blocked sink emits `voice.synthesis` / `speech.blocked` / `speech.completed` and never plays audio |
| POST | `/api/voice/playback/cancel` | `{ artifactId?: string }` | `{ cancelled: number }` — cancels queued/current speech output |
| GET | `/api/voice/profiles` | — | `{ profiles: [{ id, name, createdAt }], backend }` |
| POST | `/api/voice/profiles` | `{ name, sampleBase64, mimeType }` | `{ profile }` (cloud embedding/signature enrollment; returns structured unavailable error if no cloud voice-embedding provider) |
| DELETE | `/api/voice/profiles/:id` | — | `{ deleted: boolean }` |
| DELETE | `/api/voice/profiles` | — | `{ deleted: number }` |

Voice audio is held only in memory and never written to disk by default. Synthesis files are cache-only and are never played while the audio guard is active.

## Approvals and tools

| Method | Path | Body | Response |
|---|---|---|---|
| GET | `/api/approvals` | — | `{ approvals: ApprovalRecord[] }` |
| POST | `/api/approvals/:id/decision` | `{ approve: boolean }` | `{ approval }` |
| GET | `/api/tools` | — | `{ tools: ToolDescriptor[] }` |

Approval records shown to the HUD have sensitive argument keys redacted. High-risk tools always create a new one-time approval.

## Providers

| Method | Path | Body | Response |
|---|---|---|---|
| GET | `/api/providers` | — | `{ providers: ProviderHealth[], models: ProviderModel[], secretsBackend, audioGuard }` |
| POST | `/api/providers/refresh` | — | same as GET, force-refreshed |
| POST | `/api/providers/keys` | `{ name: string, value: string }` | `{ ok: true, name, configured: boolean }` (value never returned) |
| POST | `/api/providers/keys/delete` | `{ name: string }` | `{ ok: boolean, configured: boolean }` |
| POST | `/api/providers/test` | `{ providerId?: string, model?: string }` | Performs one real free-cloud completion (320-token budget for reasoning models): `{ ok, verified, model?, latencyMs?, textPreview?, error?: { code, message } }`. `verified` is true only when the trimmed reply is exactly `OPENEDITH_OK` (code fences/quotes/punctuation allowed); mentioning the marker in a sentence is not verified. A saved key or reachable gateway is not enough |

OmniRoute health note: `/api/health` OK plus `/v1/models` HTTP 401 with no client key reports `status: "online"` with built-in free combo `ultron-free` and asks for a real completion test; it is not reported as `auth_error`. Choose `ultron-free` unless `edith-free` is discoverable.

Allowed secret names: `provider.omniroute.apiKey`, `provider.omniroute.baseUrl`, `provider.nvidia.apiKey`, `provider.nvidia.sttBaseUrl`, `provider.nvidia.ttsBaseUrl`, `provider.openrouter.apiKey`, `provider.groq.apiKey`, `provider.deepgram.apiKey`, `provider.openai-compatible.apiKey`, `provider.openai-compatible.baseUrl`, `provider.openai-compatible.sttBaseUrl`, `provider.openai-compatible.ttsBaseUrl`, `oauth.google.clientId`, `oauth.google.clientSecret`, `oauth.microsoft.clientId`, `oauth.microsoft.clientSecret`, `search.brave.apiKey`, `search.tavily.apiKey`.

## Memory, tasks, notifications, rules

| Method | Path | Body | Response |
|---|---|---|---|
| GET | `/api/memory?q=&kind=` | — | `{ memories: MemoryRecord[], enabled: boolean }` |
| POST | `/api/memory` | `{ content, kind? }` | `{ memory: MemoryRecord }` |
| DELETE | `/api/memory/:id` | — | `{ deleted: boolean }` |
| DELETE | `/api/memory` | — | `{ deleted: number }` |
| GET | `/api/memory/export` | — | `{ exportedAt, memories }` |
| GET | `/api/tasks` | — | `{ tasks: TaskRecord[] }` |
| POST | `/api/tasks` | `{ title, dueAt, kind? }` | `{ task: TaskRecord }` |
| POST | `/api/tasks/:id/cancel` | — | `{ task: TaskRecord }` |
| GET | `/api/notifications` | — | `{ notifications: NotificationRecord[] }` |
| POST | `/api/notifications/:id/read` | — | `{ ok: boolean }` |
| GET | `/api/rules` | — | `{ rules: MonitoringRule[] }` |
| POST | `/api/rules` | rule fields (no id/timestamps) | `{ rule: MonitoringRule }` |
| PATCH | `/api/rules/:id` | partial rule fields | `{ rule: MonitoringRule }` |
| DELETE | `/api/rules/:id` | — | `{ deleted: boolean }` |
| POST | `/api/rules/:id/run` | — | `{ rule, result }` |

## Email

| Method | Path | Body | Response |
|---|---|---|---|
| GET | `/api/email/accounts` | — | `{ accounts: EmailAccountView[] }` |
| GET | `/api/email/oauth/:provider/start` | provider `gmail` or `outlook` | `{ authUrl? }` or structured error `oauth_not_configured` |
| DELETE | `/api/email/accounts/:id` | — | `{ deleted: boolean }` |
| POST | `/api/email/search` | `{ accountId?: string, query: string, readState?: "all"\|"read"\|"unread", limit?: number }` | `EmailSearchResult` |
| POST | `/api/email/read` | `{ accountId: string, messageId: string }` | `{ message: EmailMessage }` (token/approval rules apply) |
| GET | `/api/email/diagnostics` | — | `{ anyConnected, accounts: [{ id, provider, email, label, connected, hasRefreshToken, accessTokenCached, accessTokenExpiresAt?, expired, usable, canSend, missingScopes }], providers: [{ provider, configured, hasClientId, hasClientSecret, redirectUri, missing }] }` — OAuth config and account token state |
| POST | `/api/email/attachments` | `{ accountId: string, messageId: string }` | Attachment metadata list for the message; contents are not downloaded implicitly |
| POST | `/api/email/threads` | `{ accountId?: string, query: string (required), readState?: "all"\|"read"\|"unread", limit?: number }` | `{ status, query, expandedTerms, threadCount, threads, scanned, truncated, detail }` |
| POST | `/api/email/drafts` | `{ accountId: string, to: string[], cc?: string[], bcc?: string[], subject: string, body: string, inReplyTo?: string, threadId?: string }` | `EmailDraftResult` directly: `{ provider, accountId, draftId, to, subject, status: "draft_created", detail }` — creates a draft only |

There is intentionally **no raw unapproved send endpoint** (`POST /api/email/send` returns 404). Sending happens only through the approval-gated `email_send` tool so the user approves the exact action fingerprint first.

Email content is never sent to cloud models unless `privacyAllowEmailToCloud` is enabled. Fixture accounts exist only when the server is started with test fixtures enabled; normal runtime never fabricates email results.

## Calendar

| Method | Path | Body / Query | Response |
|---|---|---|---|
| GET | `/api/calendar/upcoming?days=7&accountId=&source=local` | `days` is clamped to 1–30 | `CalendarUpcomingResult`: `{ events, status: "ok"\|"partial"\|"no_account"\|"provider_error"\|"permission_error", detail, source? }`. Without a connected Gmail/Outlook account and without `source=local`, it returns `status: "no_account"` and **never triggers an OS prompt**. On macOS only, `source=local` (or `local=true` on the `calendar_upcoming` tool) explicitly reads local Calendar via AppleScript and may trigger an Automation/Calendar permission prompt. |

## SSE formats for the HUD

`GET /api/events`: raw `ServerEvent` JSON in each `data:` line. Event types include `conversation.state`, `conversation.turn`, `tool.started`, `tool.completed`, `approval.requested`, `approval.resolved`, `settings.changed`, `settings.reset`, `wake.detected`, `notification.created`, `task.updated`, `rule.updated`, `provider.status`, `provider_fallback`, `voice.synthesis`, `speech.blocked`, `speech.completed`, `collaboration`, `error`.

`POST /api/conversation/stream`: each `data:` line is `{ event, data }` as listed above. Comments (`: ping`) may occur; ignore them.
