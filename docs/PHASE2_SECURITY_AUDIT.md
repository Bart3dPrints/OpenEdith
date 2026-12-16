# OpenEdith Phase 2 — Security, Privacy, Branding and Dependency Audit

Date: 2026-12-16
Auditor: independent audit workstream (read-only; no commits, pushes or history rewrites by this auditor)
Repository: `https://github.com/Bart3dPrints/OpenEdith` — **PUBLIC** (confirmed with `gh repo view --json isPrivate,visibility`)
Branch: `phase2/overhaul` (working tree at audit time: commits `f52b78e` and `fc4ba55` plus in-progress Phase 2 edits by other workstreams)
Format: this report intentionally masks personal identifiers and contains no secret values.

## Commands run and actual results

| Check | Command | Result |
|---|---|---|
| Repository visibility | `gh repo view Bart3dPrints/OpenEdith --json isPrivate,visibility,url` | `visibility=PUBLIC`, `isPrivate=false`, issues enabled |
| GitHub secret scanning alerts | `gh api repos/Bart3dPrints/OpenEdith/secret-scanning/alerts` | HTTP 404 — **secret scanning is disabled** on this repository |
| GitHub Dependabot alerts | `gh api repos/Bart3dPrints/OpenEdith/dependabot/alerts` | HTTP 403 — **Dependabot alerts are disabled** on this repository |
| Built-in verification | `bun run verify --skip-tests --skip-build` | Exit 0; 148 text files scanned for secret patterns, 0 findings; 26 HUD files checked for playback APIs, 0 matches |
| JavaScript dependency audit | `bun audit` | **No vulnerabilities found** (checked 144 packages) |
| Rust dependency audit | `cargo audit --version` | Not available (`error: no such command: audit`); not installed per audit rules — **Rust crates were not vulnerability-scanned** |
| Git history secret patterns | `git log -p --all` grep for common key/token/private-key formats | 1 match, synthetic test value (`sk-…` placeholder used to test that memory rejects secrets, `apps/server/tests/security.test.ts:411`); 0 real credential patterns |
| Git history sensitive files | all historical paths in `git log --all --name-only` | No `.env`, `.sqlite`, `.db`, recordings, screenshots, logs, `.pem`, `.key` or `.p12` files; only source `apps/server/src/security/secrets.ts` matched the word "secret" in its filename |
| Tracked sensitive files / large files | `git ls-files`, sorted by size | 168 tracked files; largest are app icons and `Cargo.lock` (< 500 KB); icons are the only tracked binary images |
| Commit metadata | `git log --all --format='%an <%ae>'` | 2 commits, both authored under the public GitHub handle with a **personal email address** (masked) |
| Branding grep | `grep -rniE 'ultron|jarvis' apps packages scripts .github` + docs grep | No upstream names in user-facing HUD/desktop/server strings; only internal compatibility identifiers, tests and documentation (details below) |
| Audio / volume static check | repo grep for `afplay`, `say`, `set volume`, `speechSynthesis`, `new Audio`, `createOscillator`, `AudioContext.destination`, `mciSendString`, `playsound` | No playback or volume-control code found; only microphone analyser code that deliberately does not connect to `destination` (`apps/hud/src/lib/voice.ts:276`) and an unrelated "destination" file-path variable |

## Findings

Severity scale: High / Medium / Low / Info. Status is "Open" when the fix needs a file owned by another workstream or a user decision.

| # | Severity | Location | Finding | Recommended fix | Status |
|---|---|---|---|---|---|
| 1 | Medium (privacy) | Git commit metadata (`fc4ba55`, `f52b78e`) | Public commit history exposes a personal email address in the author field. No secret is exposed, but it is unnecessary personal information in a public repository. | Configure Git to use the GitHub noreply address for future commits (and enable "Keep my email addresses private" on GitHub). Rewriting the two existing commits is the only way to remove it from history; **do not rewrite history without explicit user approval**. | Open — user decision / future commits |
| 2 | Medium (privacy) | `AGENTS.md:10`, `IMPLEMENTATION_STATUS.md:124`, `VERIFICATION_REPORT.md:66`, `docs/INSTALL.md:35` (and earlier history) | Personal macOS home-directory path (`/Users/<user>/…`) appears in tracked docs. | Replace with `~/OpenUltron` (outside fenced shell blocks use `$HOME/OpenUltron`). The value remains in existing commits until an approved history rewrite. | Open — coordinator fix in next commit |
| 3 | Low (privacy) | `VERIFICATION_REPORT.md:5,66`, `IMPLEMENTATION_STATUS.md:10`, `docs/SETUP.md:13`, `docs/requirements.json:6` | Specific hardware details (exact Mac model, RAM, disk free space, exact OS build) are recorded. Not a credential, but unnecessary identity detail for a public repository. | Generalize to "Apple Silicon, macOS 26, arm64, Bun 1.4.5" style statements. | Open — coordinator fix |
| 4 | Medium (hardening) | `apps/server/src/integrations/oauth.ts` (`oauthResultPage`) + `apps/server/src/api/handler.ts:442` | `oauthResultPage(title, message, ok)` inserts `message` into HTML without escaping. Current callers either escape provider text or pass static/controlled markup (`<strong>` around an escaped email), so no confirmed XSS exists today, but the API is fragile. | Make plain text the default (escape inside `oauthResultPage`) and pass trusted markup only through an explicit option, or return structured title/message fields and escape once at the HTML boundary. | Open — coordinator fix |
| 5 | Low (SSRF hardening) | `apps/server/src/security/ssrf.ts` (`assertSafePublicUrl`, `safeFetch`) | The hostname is resolved and validated, then `fetch(current)` resolves it again. A DNS-rebinding attacker could return a public address during validation and a private address at connect time. Private IPs, loopback, metadata hosts and redirects to private URLs are otherwise blocked correctly. | Pin the connection to the validated IP (custom lookup/connect function or Undici dispatcher), or re-validate the connected peer address. Keep redirect validation. | Open — coordinator/hardening |
| 6 | Low (hardening) | `apps/desktop/src-tauri/tauri.conf.json:38` | Tauri CSP allows `script-src 'self' 'unsafe-inline'`. The Vite production build does not need inline scripts. | Remove `'unsafe-inline'` from `script-src` (keep it for `style-src` only if required) and re-test the packaged app. | Open — coordinator fix if build still loads |
| 7 | Low (hardening) | `apps/hud/src/components/ConnectionsView.tsx:646` | OAuth authorization link is rendered directly from the backend `authUrl` with `target="_blank" rel="noopener noreferrer"`. Server generates only fixed Google/Microsoft HTTPS URLs, but the HUD should not trust an arbitrary scheme. | Validate `new URL(authUrl).protocol === "https:"` (and expected host) before rendering the link. | Open — UI workstream/coordinator |
| 8 | Low (secret handling) | `apps/server/src/security/secrets.ts:121-135` | macOS Keychain writes pass the secret value as a command-line argument to `/usr/bin/security` (documented in code). Values can be briefly visible to same-user process inspection. Never logged; API never returns secret values. | Prefer `security -i` (interactive commands over stdin) or a native Keychain API to keep values out of `argv`. | Open — coordinator/hardening |
| 9 | Low (scanner coverage) | `scripts/verify.ts:105-106` | The secret scan skips any line containing words such as `example`, `placeholder`, `fake` or `dummy`. A real secret on a line with one of those words would be missed. | Limit placeholder exemptions to test/fixture paths and exact known fake literals; keep Gitleaks in CI as the second layer. | Open — coordinator fix |
| 10 | Medium (repo settings) | GitHub repository settings | Secret scanning and push protection are disabled, and Dependabot alerts are disabled. Free for public repositories. | Enable GitHub secret scanning, push protection, Dependabot alerts and Dependabot security updates in repository settings; add branch protection for `main`. | Open — user/coordinator action |
| 11 | Low (supply chain) | `.github/workflows/ci.yml`, `dependency-review.yml` | Third-party actions use version tags (`@v4`, `@v2`, `@v3`) rather than commit SHAs. Workflows declare `permissions: contents: read` (and `pull-requests: write` for dependency review), which is good. | Pin third-party actions to full commit SHAs for stronger supply-chain protection. | Open — optional hardening |
| 12 | Info (design risk) | `apps/server/src/agent/prompt.ts`, `apps/server/src/tools/*` | Prompt injection from web/email/tool output is mitigated by an "UNTRUSTED" prefix, tool filtering and the approval layer, but model compliance is not guaranteed. Approval remains the enforcement point for sensitive actions. | Keep all high-risk tools approval-gated; continue treating fetched/email content as data; never allow tool content to alter approval decisions. | Verified mechanism (design note) |
| 13 | Info (privilege model) | `apps/server/src/tools/shell.ts` | `shell_run` is high-risk, always requires one-time approval, checks a destructive-command blocklist and runs as the user. Blocklists are heuristic and cannot catch every destructive command. | Keep approval texts explicit about the exact command and working directory; consider removing `-l` login shell or documenting the residual risk. | Accepted design risk |

## Items verified clean

- **No real secrets in content or history.** No API keys, OAuth client secrets, private keys, tokens, cookies, databases or recordings are tracked. Test values are synthetic (`.test` domains, placeholder `sk-…` string in a rejection test). `bun run verify` and a full-history pattern scan found no real credentials. If a real credential is discovered later, revoke it at the provider first; deleting it from the latest commit is not sufficient.
- **No personal email contents or user data tracked.** Fixture mailbox uses `example.test` addresses and synthetic messages. Email OAuth tokens are stored through the OS credential store, not in SQLite or source.
- **Secret exposure in responses.** API handlers return only `{ configured: true }` booleans for secrets; logger redacts secret-looking values and sensitive keys (`apps/server/src/core/redact.ts`, `logger.ts`).
- **Local API security.** Loopback Host check, bearer/cookie auth, Origin + `X-EDITH-Client` checks on cookie mutations, strict request schemas and pairing rate limits remain in place; no unauthenticated mutating route observed.
- **Audio guard.** `AudioOutputGuard.play()` throws, development mode forces `audibleAllowed=false`, and the Tauri shell forces `EDITH_DEV_MODE=1` and strips audible-output environment variables (`apps/desktop/src-tauri/src/main.rs:179-184`). No audio playback or system-volume code exists in the HUD, server or desktop shell.
- **Shell/AppleScript injection surface (current code).** macOS app tools use static JXA scripts and regex-validated app names/bundle IDs (`apps/server/src/tools/apps.ts`); Windows launch/browser tools pass user values through environment variables rather than interpolated PowerShell. No user-controlled string interpolation into `osascript -e` scripts was found. New Phase 2 AppleScript/JXA or PowerShell tools must pass arguments via `argv`/environment variables, not string concatenation.
- **HUD rendering.** React text rendering is used for messages, tool output and email content; no `dangerouslySetInnerHTML`/`innerHTML` usage found. Only React-rendered text nodes display untrusted content.
- **Dependency audit.** `bun audit` reports 0 vulnerabilities in 144 npm packages at audit time. Rust crates were not scanned because `cargo audit` is not installed.
- **Workflow permissions.** CI uses `permissions: contents: read`; no `pull_request_target` trigger; Gitleaks and a built-in scan run in CI.

## Branding audit

User-facing surfaces (HUD, desktop menus/window titles/tray strings, installer metadata, server prompts, tool descriptions, errors, empty states) contain **no** `Ultron`, `OpenUltron`, `Jarvis` or `OpenJarvis` branding at audit time. Remaining occurrences are acceptable internal/legal contexts:

| Location | Context | Verdict |
|---|---|---|
| `apps/server/src/providers/registry.ts:19`, `router.ts:68` | `ultron-free` OmniRoute combo identifier (existing user gateway combo) | Internal compatibility — keep |
| `apps/server/tests/*` | Tests for the `ultron-free` fallback combo | Internal — keep |
| `apps/server/src/security/paths.ts:12` | `.openjarvis` listed as a protected/sensitive path | Internal safety rule — keep |
| `docs/PROVIDERS.md`, `docs/INSTALL.md`, `PROJECT_SPEC.md`, `README.md`, `UPSTREAM_NOTICES.md`, `IMPLEMENTATION_STATUS.md` | Coexistence rules with the existing OpenUltron installation; upstream attribution | Documentation/legal — keep, but fix personal path/hardware details per findings 2–3 |
| `apps/desktop/README.md:43` | "No OpenUltron, Marvel, or third-party artwork is used." | Developer doc — acceptable; ensure it stays true |
| `apps/hud/src/components/ConnectionsView.tsx:122` | Mentions "OmniRoute dashboard" (the local gateway product, not an upstream assistant brand) | Acceptable — gateway name |

**Attribution caution for Phase 2:** if any Phase 2 orb, HUD, voice or orchestration code is adapted from OpenUltron or OpenJarvis rather than written from scratch, update `UPSTREAM_NOTICES.md` with the exact files/commit and Apache-2.0 attribution before pushing. Do not copy upstream visual assets; keep upstream names out of user-facing screens.

## What could not be checked

- GitHub secret-scanning and Dependabot alert lists (both disabled on the repository; HTTP 404/403).
- Rust crate vulnerabilities (`cargo audit` unavailable; no tool installation performed).
- Built app bundle, DMG contents, installed `~/Applications/OpenEdith.app` binary, Keychain access at runtime, Tauri WebView CSP behaviour at runtime.
- Live OAuth, provider or email network flows (no credentials supplied).
- Windows runtime/installer behaviour.
- Git history rewrite (not performed; requires explicit user approval).
- Parallel Phase 2 workstream changes made after this audit snapshot; re-run `bun run verify`, `bun audit` and this history scan before the release commit and before merging `phase2/overhaul` to `main`.

## Bottom line

No exposed real credentials, private keys, recordings, databases or user data were found in the tracked files or Git history. The main privacy issues are the personal email address in public commit metadata, the personal home-directory path in four docs, and hardware details in status docs; the main hardening items are escaping in the OAuth result page, DNS-rebinding pinning in `safeFetch`, Tauri CSP tightening, personal-path cleanup and enabling GitHub secret scanning/Dependabot. None of these findings is a critical secret leak.

## Post-audit fixes (applied before release)

An independent review of the Phase 2 working tree (run before these fixes; details above describe that snapshot) found no exposed credentials. The actionable findings were fixed and re-tested in the release commit:

- **External URL opener (`open_external_url`):** now accepts `&` and `%` (required by OAuth URLs), still rejects whitespace/control chars and `"'\`|<>^`; macOS uses `/usr/bin/open` with the URL as one argument; Windows uses `rundll32.exe url.dll,FileProtocolHandler <url>` (no `cmd.exe` string parsing). The HUD fallback no longer treats `noopener`'s `null` return as failure.
- **CSP and AudioWorklet:** `script-src 'self' blob:` and `worker-src 'self' blob:` allow the local microphone AudioWorklet module loaded from a blob URL; remote scripts and inline scripts stay blocked.
- **Local macOS Calendar:** no longer invoked implicitly. Reading the local Calendar app requires an explicit request (`source=local` on the API, `local=true` on the `calendar_upcoming` tool) and the UI/docs say that macOS may prompt for Automation/Calendar permission.
- **Live completion verification:** `isMarkerReply` accepts only the reply itself (optional code fences/quotes/punctuation), not a sentence that mentions `OPENEDITH_OK`. The HUD shows green success only when `ok && verified === true`; an unverified reply gets a warning-style error with the reply text. Regression tests cover both cases.
- **API docs:** aligned with the server for `/api/capabilities`, `/api/email/threads`, `/api/email/drafts`, `/api/email/diagnostics`, `/api/calendar/upcoming` (days 1–30) and `/api/providers/test`. Capability cache is invalidated when provider keys are saved or deleted.
- **HUD branding:** the gateway free combo is shown as **EDITH Free · Gateway** (or **EDITH Free** for `edith-free`) in user-facing labels and toast/transcript tags; raw combo ids remain only in API values, config and legal docs. The backend health text no longer prints combo ids.
- **Gateway health:** during the final QA pass OmniRoute returned HTTP 401 on `/api/health` while `/v1/models` and chat worked. Health now treats 401/403/404 from `/api/health` as “gateway listening” and uses `/v1/models` with the configured key as the real probe (covered by a new test). The live HUD completion test then passed (`OPENEDITH_OK`).
- **Registry and docs:** capability row counts standardized to 19; `docs/requirements.json` statuses normalized to its own enum (59 Verified, 10 Implemented/unverified, 3 Blocked) with qualifiers kept in evidence; stale screenshots refreshed from the running HUD.

Residual items not changed in this milestone: personal email in two 0.1.0 commit objects (history rewrite needs explicit approval), GitHub secret scanning/Dependabot alerts disabled at repository level, `cargo audit` unavailable, and `safeFetch` DNS-rebinding pinning (loopback/localhost only usage documented).
