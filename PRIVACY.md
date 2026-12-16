# Privacy

OpenEdith runs on your computer. It does not include analytics, telemetry, crash reporting, advertising identifiers, or silent uploads. This document lists exactly what is stored locally and what can leave your computer.

## Data stored locally

All runtime data lives in the OpenEdith data directory, separate from the source repository:

- macOS: `~/Library/Application Support/OpenEdith`
- Windows: `%APPDATA%\OpenEdith`

| File / data | Contents | Notes |
|---|---|---|
| `edith.sqlite` | Conversations and messages, saved memories, voice profiles (metadata only), tasks, monitoring rules, notifications, email account metadata, pending OAuth state, tool runs, audit log | Created with directory mode 0700; messages are only stored when persistent memory is enabled |
| `settings.json` | Settings values (non-secret) | Versioned, validated with Zod; invalid values fall back to safe defaults with warnings |
| `api-token` | Per-install random API token | Mode 0600; required for local HUD connections; never logged |
| `logs/backend.log` (+ rotated `.1`) | Redacted operational logs | 5 MB rotation; secrets and tokens are redacted; no message content by default |
| `tts-cache/` | Silent TTS audio files produced by cloud synthesis | Mode 0600; never played in this build; safe to delete at any time |
| `screenshots/` | Screen captures, only when screen awareness is enabled and a capture tool runs | Never continuous; safe to delete at any time |

The database is not encrypted by the app. Rely on FileVault (macOS) or BitLocker (Windows) for at-rest protection. The database and caches are excluded from Git by `.gitignore` and never belong in the repository.

## Secret storage

API keys, OAuth client secrets, and tokens are stored in the operating system credential store:

- macOS: Keychain (service `com.openedith.desktop`)
- Windows: Windows Credential Manager
- Tests and live-check CLI: in-memory store only; live-check reads environment variables and writes nothing to the real data directory

Secrets are never written to `settings.json`, the SQLite database, logs, telemetry, or the frontend. The API only reports whether a secret is configured.

## Data that can leave your computer

OpenEdith sends data over the network only when a feature needs it:

| Action | Data sent | Destination | Control |
|---|---|---|---|
| Chat / tool use | Your messages, recent conversation history, relevant saved memories (when sharing is on), tool descriptions and tool results | The selected free cloud provider (via OmniRoute, NVIDIA NIM, OpenRouter, Groq, or your configured compatible endpoint) | You choose the message and provider. `memoryShareWithCloud` controls memory; `privacyAllowEmailToCloud` controls email content |
| Speech-to-text | Recorded audio for a single utterance | Configured cloud STT provider (Groq, Deepgram, NVIDIA, or compatible) | Only sent when you trigger voice input. Enable it in Connections by adding the provider key |
| Text-to-speech | Reply text | Configured cloud TTS endpoint (NVIDIA or custom compatible base URL) | Only when you request synthesis; audio is saved silently and never played in this build |
| Web search / fetch | Search query or URL | Brave Search, Tavily, or the requested public page | Only when the web tool runs; results are treated as untrusted data |
| Email OAuth / API | OAuth tokens and mailbox queries | Gmail or Microsoft Graph | Only after you connect an account. Email content reaches cloud models only if `privacyAllowEmailToCloud` is enabled |
| Provider discovery / health | None of your content; HTTP request to provider model-list or health endpoints | Free provider APIs and your OmniRoute gateway | Standard connectivity checks |

The local backend binds to `127.0.0.1`. Other devices on your network cannot connect unless you deliberately change configuration, and the API still requires authentication.

## Microphone and audio

- Wake-phrase matching runs on transcripts returned by cloud STT; the backend does not persist ambient audio.
- The HUD's `VoiceCapture` keeps samples in memory for level metering / voice activity; it does not record to disk.
- The backend writes TTS audio only as a silent file with `playbackAllowed: false`. Nothing is played.
- No microphone recording is uploaded unless you activate voice input and a cloud STT provider is configured.

## Memory and conversation controls

- **Persistent memory off**: `memoryEnabled: false` stops saving conversations and memories. Conversations stay in memory for the running process only.
- **Share memories with cloud models off**: `memoryShareWithCloud: false` keeps saved memories local and omits them from prompts.
- **Explicit commands**: "Remember this…", "What do you remember about me?", "Forget this", "Do not remember this", "memory status". Forget/do-not-remember commands delete matching rows from the SQLite memory table immediately.
- **HUD controls**: view, add, delete, and clear memories; export memories as JSON; clear all conversations.
- **Secrets refusal**: password-like strings, API keys, tokens, and private keys are rejected from memory.
- **Automatic extraction**: off by default (`memoryAutoExtract: false`). When enabled, the model may propose facts via the `memory_save` tool subject to the same secret checks.

## Deletion: what OpenEdith can and cannot delete

OpenEdith can delete: conversations and messages in its SQLite database, saved memories, tasks, rules, notifications, email account metadata, voice profile metadata, TTS cache files, logs, screenshots, and settings (reset). "Clear memories" and "Clear conversations" remove the rows from the database. SQLite may keep freed pages in the database file until vacuumed; deleting the database file removes all local records.

OpenEdith cannot delete:

- Copies held by cloud AI, search, STT, or TTS providers (subject to their retention policies).
- Copies in backups, Time Machine, iCloud/OneDrive backups, or file-system snapshots.
- Email stored in Gmail or Microsoft 365.
- Tokens or records held by the OAuth provider. Revoke access in your Google or Microsoft account settings and disconnect/delete OAuth client secrets in the HUD.
- Browser WebView caches or operating-system logs outside OpenEdith's data directory.

Revoking a provider key at the provider is always the definitive way to stop access.

## Email and personal data

- Synthetic fixture data uses `example.test` and `.test` addresses only and is never real email.
- Live email requires OAuth authorization with your own client credentials. OpenEdith does not request raw account passwords for Gmail or Outlook.
- Email search is scoped to the selected account; results identify the account and report incomplete pagination honestly.
- The project repository must never contain personal email, recordings, screenshots, databases, tokens, or machine-specific configuration. CI scans for secret patterns.

## Children and sensitive data

OpenEdith does not knowingly collect data from children. Do not store highly sensitive information (health records, financial credentials, government identifiers) in memories or prompts unless you accept the cloud provider's data handling terms. Memory secret checks are pattern-based and cannot catch every sensitive value.

## Changes

This document describes version 0.1.0. Any change that adds telemetry, a new outbound data flow, or a new third-party integration must update this file, `SECURITY.md`, and `docs/requirements.json`.
