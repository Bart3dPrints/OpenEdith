# AI Provider and Integration Guide

OpenEdith uses **free cloud AI only**. It never installs, downloads, hosts, or runs local conversational LLMs or locally hosted speech models. If no free provider is available, it reports the real error instead of silently switching to a paid service or a local model.

## Supported free cloud providers

| Provider | Chat | STT (speech-to-text) | TTS (speech-to-speech) | Notes |
|---|---|---|---|---|
| OmniRoute gateway (local or HTTPS remote) | Yes, `edith-free` and `ultron-free` combos only | via configured provider | via configured provider | Default gateway `http://127.0.0.1:20128`; remote gateways must use HTTPS |
| NVIDIA NIM | Yes, filtered to text chat models | Yes, with a cloud STT base URL | Yes, with a cloud TTS base URL | Free API key with credit allowance; discovery removes embedding, speech, image, and audio models from the chat list |
| OpenRouter | Yes, only zero-price text models and `:free` suffix | No | No | Paid models are rejected |
| Groq | Yes, text chat models (speech models removed from chat list) | Yes (`whisper-large-v3-turbo`) | No | Free tier |
| OpenAI-compatible cloud endpoint | Yes | Yes | Yes | HTTPS only, public URL required, no loopback/local model endpoints |
| Deepgram | No | Yes (`nova-3`) | No | Free credit |

Model catalogs change. OpenEdith discovers models at runtime and filters them; no obsolete hardcoded model list is relied on. `edith-free` and `ultron-free` are always kept as OmniRoute combos even when discovery fails.

## OmniRoute

OpenEdith expects an OmniRoute gateway at `http://127.0.0.1:20128` by default (override with the `provider.omniroute.baseUrl` secret or `OMNIROUTE_BASE_URL` in live checks).

- Set an API key with the secret name `provider.omniroute.apiKey` if your gateway requires one. Without a key, discovery may return 401 and only the two built-in free combo entries are listed.
- **Do not overwrite or modify the existing `ultron-free` combo.** OpenEdith only reads it as a fallback candidate.
- OpenEdith prefers a combo named **`edith-free`**. Create that combo in your OmniRoute dashboard using free upstream providers, then confirm it appears in the model list. If `edith-free` is absent or fails, the router falls back to `ultron-free`.
- Remote OmniRoute gateways must use HTTPS. Plain HTTP is allowed only for `127.0.0.1`, `localhost`, and `::1`.
- Health: `GET /api/health` on the gateway feeds the "AI gateway" connection indicator. A running gateway does not guarantee a chat succeeds; use **Test provider** in Connections or the live check.

## Adding keys (HUD)

1. Open **Connections**.
2. Enter the key for the provider. The HUD sends it to `POST /api/providers/keys`; the backend stores it in macOS Keychain or Windows Credential Manager.
3. The key is never returned again. The UI shows configured/not configured.
4. Use **Test** to send a tiny real completion request through the free-only registry. Paid models fail with `model_not_allowed`.
5. Use **Refresh** to rediscover models after changing a key or starting the gateway.

Allowed secret names (anything else is rejected with 422):

```text
provider.omniroute.apiKey        provider.omniroute.baseUrl
provider.nvidia.apiKey           provider.nvidia.sttBaseUrl      provider.nvidia.ttsBaseUrl
provider.openrouter.apiKey
provider.groq.apiKey
provider.deepgram.apiKey
provider.openai-compatible.apiKey  provider.openai-compatible.baseUrl
provider.openai-compatible.sttBaseUrl  provider.openai-compatible.ttsBaseUrl
oauth.google.clientId            oauth.google.clientSecret
oauth.microsoft.clientId         oauth.microsoft.clientSecret
search.brave.apiKey              search.tavily.apiKey
```

Base URL validation:

- `provider.omniroute.baseUrl`: `http://` only on loopback; otherwise `https://`. No embedded credentials.
- Every other base URL: `https://` only and must pass the SSRF guard (public IP, no loopback, private, link-local, or metadata addresses). Local model endpoints such as `http://127.0.0.1:11434` are rejected.
- API key values are trimmed; empty values are rejected.

## Free-only filtering rules

The registry (`apps/server/src/providers/registry.ts`) filters discovered models before they can be selected:

- OmniRoute: combo entries only; `edith-free` and `ultron-free` are allowed, other combos and paid models are hidden. Requests for anything else fail with `model_not_allowed` before any network call.
- OpenRouter: requires zero prompt and completion price and text output, or the `:free` suffix with text output. Anything with non-zero price is removed.
- NVIDIA: removes ids matching embedding, whisper, parakeet, stable-diffusion, image, audio, vision-only generation, and similar non-chat models. Reasoning models such as DeepSeek R1 are marked as reasoning and tool-less where applicable.
- Groq: removes whisper/distil-whisper speech models from chat.
- OpenAI-compatible: only chat/text models, public HTTPS endpoint.
- Every model is marked `free: true`. There is no paid catalog and no paid fallback.

## Model routing

Routing modes: **Auto**, **Fast**, **Balanced**, **Reasoning**, **Tools**, **Coding**, **Manual**.

- Auto classifies the request: short greetings → fast; code/debug tasks → coding; analysis/trade-offs/long prompts → reasoning; action requests with tools → tools; other → balanced.
- Fast prefers smaller/faster free models; Reasoning prefers reasoning-capable models; Coding prefers code-capable free models; Tools prefers tool-capable models; Balanced uses the general order.
- Manual requires a `providerId:modelId` selection from the current free catalog. Missing selection → `manual_model_required`; unavailable or paid model → `manual_model_unavailable`.
- Each failed candidate produces a visible fallback event (`provider_fallback`) and the next free candidate is tried. If all fail, the turn fails with `all_providers_failed` and the last real errors. There is no silent fallback to paid or local models.
- **Reasoning effort** (auto/low/medium/high) and temperature are passed where the provider supports them.
- **Multi-model collaboration** (off by default): for long or complex requests, a bounded planner pass produces advisory notes, and after the main answer a single bounded verifier pass checks the answer against tool evidence. If the verifier flags an unsupported claim, the turn becomes `partial` and a verification note is appended. Planner/verifier failures never block the main answer.

## Speech-to-text (cloud only)

Configure in Connections and choose the provider in Settings:

- `auto` picks the first configured provider in order: Groq, Deepgram, NVIDIA, OpenAI-compatible.
- `off` disables speech recognition.

| Provider | Endpoint | Model | Auth |
|---|---|---|---|
| Groq | `https://api.groq.com/openai/v1/audio/transcriptions` | `whisper-large-v3-turbo` | `Authorization: Bearer <provider.groq.apiKey>` |
| Deepgram | `https://api.deepgram.com/v1/listen?model=nova-3&smart_format=true&language=<lang>` | `nova-3` | `Authorization: Token <provider.deepgram.apiKey>` |
| NVIDIA | `<provider.nvidia.sttBaseUrl>/audio/transcriptions` (or env `NVIDIA_STT_BASE_URL`) | `settings.sttModel` | Bearer NVIDIA key |
| OpenAI-compatible | `<provider.openai-compatible.sttBaseUrl>/audio/transcriptions` | `settings.sttModel` | Bearer key if set |

Audio is validated as base64 (data-URL prefixes accepted) before any network call. Errors are classified: `stt_unconfigured` (503), `empty_audio`/`invalid_audio` (400), `stt_auth_error` (502), `stt_rate_limited` (429), `stt_provider_error`/`stt_network_error`/`stt_timeout`. No local speech model is used.

Wake-word matching runs on the cloud transcript. Do not expect on-device wake detection without a network connection.

## Text-to-speech (cloud only, silent build)

- Providers: `nvidia` (requires `provider.nvidia.apiKey` and `provider.nvidia.ttsBaseUrl`), `openai-compatible` (requires `provider.openai-compatible.ttsBaseUrl` and optional key), or `auto` (tries NVIDIA then compatible).
- Endpoint: `<baseUrl>/audio/speech`, OpenAI-compatible JSON body with `model`, `input` (after pronunciation replacements), `voice`, `speed`, and `response_format`.
- Pitch: `0` requests MP3. Non-zero pitch requests WAV and applies ordinary local signal processing (resample + overlap-add) to 16-bit PCM WAV. If the provider does not return WAV, synthesis fails with `tts_pitch_unsupported` (422) instead of silently ignoring pitch.
- Pronunciation map replaces whole words (alphanumeric boundaries) case-insensitively, including words with symbols such as `C++`.
- Output is written to `tts-cache/` (mode 0600) and returned with `playbackAllowed: false`. **Nothing is played.**

## Gmail and Microsoft Outlook (OAuth)

OpenEdith uses OAuth 2.0 authorization code flow with PKCE where supported. It never asks for raw email passwords.

1. Create your own OAuth app with Google (Gmail API, scopes `openid email https://www.googleapis.com/auth/gmail.readonly` or your desired read scope) or Microsoft Entra (Microsoft Graph `Mail.Read`, `offline_access`, `User.Read`).
2. Register the redirect URI: `http://127.0.0.1:21420/api/oauth/callback` (the exact port must match the backend).
3. Add the client ID and secret as secrets: `oauth.google.clientId`, `oauth.google.clientSecret`, or `oauth.microsoft.clientId`, `oauth.microsoft.clientSecret`.
4. In the HUD, click **Connect Gmail** or **Connect Outlook**. The browser opens the provider consent page; the callback page confirms success.
5. Multiple accounts are supported; disconnect removes the account metadata and stored tokens.

Without client credentials, starting OAuth returns `oauth_not_configured` (503). OAuth callback handling is implemented and unit-tested at the error path; real consent flows were **not verified live** here because no client credentials were configured.

## Email search behavior

- Query parser handles operators `from:`, `to:`, `subject:`, `after:`, `before:`, `is:read`, `is:unread`, `in:`, `label:`, `folder:`, quoted phrases (including quoted operator values such as `subject:"camping trip"`), and `-` exclusions.
- Scout queries expand to Boy Scouts, Scouting, Troop 255, Patrol, Camping trip, Merit badges, and Court of Honor unless excluded.
- Broad searches paginate (Gmail `nextPageToken`, Graph pages) up to a bounded page count; results report `incomplete` when truncated or when more pages remain, and never claim "no results" for failed or incomplete searches.
- Each result identifies the account. Authentication failures, rate limits, wrong accounts, and provider errors are distinct error codes.
- Message bodies are returned on explicit read; list results include snippet and metadata.
- Fixture mode (`EDITH_FIXTURES=1`) provides a deterministic synthetic mailbox for tests and demos. It is never loaded in normal runtime.

## Web search and fetch

- Web search uses Brave Search (`search.brave.apiKey` / `BRAVE_SEARCH_API_KEY`) or Tavily (`search.tavily.apiKey` / `TAVILY_API_KEY`), both free-tier providers with their own keys.
- Web fetch and browser navigation use the SSRF guard: public HTTPS/HTTP URLs only; loopback, private, link-local, and metadata addresses are blocked. Results are treated as untrusted content.

## Live acceptance check

Real provider calls require opt-in and credentials:

```bash
export EDITH_LIVE_CHECK=1
export NVIDIA_API_KEY=...            # and/or OPENROUTER_API_KEY, GROQ_API_KEY
export OMNIROUTE_BASE_URL=http://127.0.0.1:20128   # optional; OMNIROUTE_API_KEY if needed
bun run acceptance:live
```

The script uses a temporary data directory, an in-memory secret store, and real network requests. It reports provider health, free models discovered, a streaming chat completion (latency, delta count, selected model), and a tool-calling round trip (`system_info` call → tool result continuation → final answer). It prints no API keys, never plays audio, and exits non-zero if no chat completion succeeds. Without `EDITH_LIVE_CHECK=1` it prints instructions and exits 2 without making requests.

During this milestone, no NVIDIA, OpenRouter, Groq, or OmniRoute API key was available, so live checks were **not run** and live provider behavior remains **unverified**.
