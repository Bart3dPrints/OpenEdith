# OpenEdith Architecture

## Overview

OpenEdith is a local-first desktop assistant. The assistant brain runs in a loopback-only Bun/TypeScript backend. A React HUD runs inside a Tauri WebView on macOS and Windows, or in a browser after pairing. All state-changing requests require a per-install token, a paired session cookie, and an allowed origin.

```text
┌─────────────────────────── Desktop shell (Tauri, Rust) ───────────────────────────┐
│ menu bar / tray · native notifications · launch-at-login · single instance        │
│ ┌──────────────────────────── React HUD (WebView) ─────────────────────────────┐  │
│ │ state orb · transcript · voice capture / VAD · tasks · approvals · settings  │  │
│ └───────────────────────────────┬──────────────────────────────────────────────┘  │
└─────────────────────────────────┼─────────────────────────────────────────────────┘
                                  │ loopback HTTP + streaming events (token/cookie)
┌─────────────────────────────────▼─────────────────────────────────────────────────┐
│ Bun backend (127.0.0.1:21420)                                                     │
│ API/auth ─ ConversationMachine ─ AgentRuntime ─ ModelRouter ─ Provider adapters   │
│                │                     │              │                              │
│                │                     ├─ ToolRegistry / PermissionManager           │
│                │                     │    ├─ files, apps, system, web, shell       │
│                │                     │    ├─ email, calendar, reminders, rules     │
│                │                     │    └─ screen, clipboard, notifications      │
│                ├─ VoiceService (cloud STT/TTS, transcript wake detection)          │
│                ├─ MemoryService · SettingsService · Scheduler                      │
│                └─ SQLite (conversations, memory, tasks, rules, audit)              │
│ Secure storage: macOS Keychain / Windows DPAPI · AudioOutputGuard (always on dev) │
└───────────────────────────────────────────────────────────────────────────────────┘
```

## Runtime boundaries

- `apps/server/src/core/` contains contracts, event bus, clock, errors, and redaction.
- `apps/server/src/settings/` owns the versioned settings schema, validation, persistence, migration, and change events.
- `apps/server/src/storage/` owns SQLite schema/migrations. Runtime data is stored in the OS application-data folder, never the repository.
- `apps/server/src/providers/` owns cloud provider adapters, model discovery, free-only filtering, model routing, and streaming/tool-call parsing.
- `apps/server/src/agent/` owns the agent loop, prompt assembly, tool registry, permissions, approvals, and verification.
- `apps/server/src/tools/` owns concrete tools with platform adapters. Tools never trust model arguments without schema validation.
- `apps/server/src/conversation/` owns the finite-state conversation machine and timer behavior.
- `apps/server/src/voice/` owns cloud STT/TTS adapters, transcript-based wake detection, noise classification helpers, and the audio guard.
- `apps/server/src/integrations/` owns email/calendar OAuth adapters, fixture providers for tests, and monitoring rules.
- `apps/server/src/memory/` owns memory extraction, retrieval, deletion, and export.
- `apps/server/src/api/` owns HTTP routes, authentication, SSE streams, and request validation.
- `apps/hud/` owns the React interface. It has no direct OS access; it uses the authenticated API.
- `apps/desktop/` owns native lifecycle, sidecar startup, tray/menu, notifications, and packaging.

## Shared contracts

`packages/contracts` exports TypeScript types and validation schemas shared by server and HUD: conversation states, event payloads, API shapes, settings metadata, and tool/approval records.

## Conversation lifecycle

The backend is authoritative for conversation state. Wake events and transcripts arrive from the HUD voice pipeline. The backend replies with state transitions, streamed text, tool events, approvals, and completion events. After a turn finishes and voice/text output completes, the machine enters `followup_listening` and starts one server-side timer. Speech-start cancels that timer without ending the listening window. Timer expiry returns to `standby`. All timers use an injectable clock for deterministic tests.

## Security model

- The server refuses non-loopback bind addresses.
- Every sensitive endpoint requires the install bearer token or a paired HttpOnly, SameSite=Strict session cookie. Mutating browser requests must include the HUD header and an allowed Origin.
- Secrets live in OS-protected storage, never in settings JSON, logs, or the HUD.
- Tools have risk levels. Medium/high-risk tools create a one-time approval bound to the tool and canonical arguments. Approvals expire and cannot be reused.
- Path tools reject credential locations. Web fetch rejects loopback/private/link-local targets and revalidates redirects.
- Tool and web/email content is wrapped as untrusted data in model prompts.
- `AudioOutputGuard` blocks audible output unless the build is explicitly released from development mode. The current mission keeps the guard active.

## Platform adapters

Computer-control tools use a small `PlatformAdapter` interface. macOS uses `open`, JXA/AppleScript, `mdfind`, `screencapture`, and shell helpers. Windows uses PowerShell, `Start-Process`, and process APIs. Unsupported actions return a structured `unsupported_platform` error instead of pretending to succeed.

## Packaging

The Tauri shell starts a Bun-compiled backend sidecar on loopback, reads the install token, and passes API connection details to the HUD through a Tauri command. On macOS the output is `OpenEdith.app` and a DMG; on Windows CI produces an NSIS installer. The app uses identifier `com.openedith.desktop`, data folder `OpenEdith`, and port `21420`, distinct from OpenUltron.
