# Engineering Decisions

| ID | Date | Decision | Reason | Consequence |
|---|---|---|---|---|
| D-001 | 2026-12-16 | Use Bun + TypeScript for backend and SQLite storage | Fast startup, built-in SQLite, cross-platform single-file builds, shared types with HUD | Backend runs with Bun, not Node |
| D-002 | 2026-12-16 | Use Tauri 2 + React/Vite for desktop and HUD | Proven cross-platform native shell with small footprint, tray/menu, notifications, packaging | Rust toolchain required for desktop builds |
| D-003 | 2026-12-16 | No local AI models; transcript-based cloud wake detection | User's mandatory update overrides original local wake-model plan | Wake detection requires a configured cloud STT provider; manual text always works |
| D-004 | 2026-12-16 | Default port 21420, dev HUD 21421, data folder `OpenEdith` | Coexist with OpenUltron port 8000 and its data directory | No shared files, ports, or app identifiers |
| D-005 | 2026-12-16 | Use `com.openedith.desktop` as desktop identifier | Distinct app identity and login item | OpenUltron identity remains untouched |
| D-006 | 2026-12-16 | Keep `AudioOutputGuard` active during development | Absolute no-sound rule | TTS can synthesize to files but the app never plays them in dev |
| D-007 | 2026-12-16 | Token + paired session cookie + strict Origin | Protect loopback API from local web/process abuse | Browser HUD requires pairing code shown in desktop/terminal |
| D-008 | 2026-12-16 | Free-only provider policy is enforced in code, not prompts | User requires no paid fallbacks | Paid OpenRouter models and non-free routes are excluded |
| D-009 | 2026-12-16 | Use deterministic fixture providers only in tests | Avoid fake production capabilities | Fixture servers are injected by tests and disabled in normal runtime |
| D-010 | 2026-12-16 | Apache-2.0 license with upstream notices | Align with upstream reuse requirements | Include LICENSE and UPSTREAM_NOTICES.md |
