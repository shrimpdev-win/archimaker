# Security Policy

## Reporting a Vulnerability

Please email **shrimpdev0001@gmail.com** privately instead of opening a public issue. Include the ArchiMaker version, Windows version, affected workflow, reproduction steps using synthetic or non-confidential files, and the observed impact. Never attach real API keys, OAuth tokens, client drawings, or unredacted personal paths/emails.

## Security and Data Model

- **No developer telemetry or relay server.** ArchiMaker communicates directly with the external AI provider you configure (`api.openai.com` or `generativelanguage.googleapis.com`), or invokes your locally installed official CLI (`codex` or `agy`) as a child process.
- **Local-only processing when AI is not called.** Vertical perspective straightening, 3D viewport rendering, layer compositing, and PSD encoding run locally on your PC. Your gallery and layer projects are stored locally in the app's WebView2 storage (IndexedDB).
- **Encrypted API key storage.** Direct API keys are stored strictly on the Rust backend using Windows DPAPI (current-user scope) and are never returned in plaintext to the WebView.
- **No access to CLI credential files.** When using subscription CLI modes, ArchiMaker never reads `~/.codex/auth.json` or `~/.gemini/*oauth*` directly; it only runs the official CLI executable with read-only / deny-rule constraints.
- **Strict WebView boundary.** Production builds enforce a strict Content Security Policy (`tauri.conf.json`), restrict file writes to user-confirmed native save dialogs, and restrict external links to an explicit official URL allowlist.
