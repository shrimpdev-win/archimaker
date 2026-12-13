<p align="center"><img src="src-tauri/icons/128x128.png" width="88" alt="ArchiMaker"></p>
<h1 align="center">ArchiMaker</h1>
<p align="center">An architectural AI visualization studio for Windows — generate renders from text, sketches, or 3D models, edit painted regions with original-pixel preservation, and export layered Photoshop PSD files.</p>

<p align="center">
  <a href="https://shrimpdev.win/en/programs/archimaker/"><img alt="Download on shrimpdev.win" src="https://img.shields.io/badge/Download-shrimpdev.win-0f6cbd"></a>
  <a href="https://github.com/shrimpdev-win/archimaker/actions/workflows/check.yml"><img alt="CI Checks" src="https://github.com/shrimpdev-win/archimaker/actions/workflows/check.yml/badge.svg"></a>
  <a href="LICENSE"><img alt="GPL-3.0-only" src="https://img.shields.io/badge/License-GPL--3.0-blue"></a>
  <a href="https://shrimpdev.win/en/programs/archimaker/"><img alt="Version v0.2.2" src="https://img.shields.io/badge/Version-v0.2.2-326d54"></a>
  <img alt="Tauri 2 · Rust · Next.js 16" src="https://img.shields.io/badge/Stack-Tauri%202%20%C2%B7%20Rust%20%C2%B7%20Next.js%2016-43556c">
  <img alt="Windows x64" src="https://img.shields.io/badge/Platform-Windows%20x64-0078d4">
  <img alt="EN · KO · ZH · JA" src="https://img.shields.io/badge/Languages-EN%20%C2%B7%20KO%20%C2%B7%20ZH%20%C2%B7%20JA-654e88">
</p>

<p align="center">
  <strong><a href="https://shrimpdev.win/en/programs/archimaker/">Official Website &amp; Windows Download (shrimpdev.win)</a></strong> · <a href="https://shrimpdev.win/ko/programs/archimaker/">한국어 다운로드 페이지</a>
</p>

**English** | [한국어](README.ko.md)

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/hero-en-dark.png">
  <source media="(prefers-color-scheme: light)" srcset="docs/screenshots/hero-en-light.png">
  <img src="docs/screenshots/hero-en-light.png" alt="ArchiMaker v0.2.2 Layer Separation workspace showing a modern residence split into editable layers with lighting timeline and PSD export" width="100%">
</picture>

## Why ArchiMaker?

Architectural visualization workflows often stall after a render is flattened into a single image: changing one tree, swapping materials, or handing off editable layers to Photoshop takes repetitive manual masking. ArchiMaker combines **text-to-render, 3D massing, structure control, mask editing, perspective-aware entourage placement, and layer separation into PSD** in one native Windows desktop workspace — with local gallery storage, Windows DPAPI key encryption, and zero developer relay servers.

## Key features

| Feature | How it works |
| --- | --- |
| **Layer Separation → PSD** | Splits a finished render into sky, building, ground, landscaping, people, and vehicle layers with visibility toggles, interactive time/lighting adjustments, optional background restoration, and local Photoshop PSD (`8BPS`) or per-layer PNG export. |
| **Mask Editing & Region Finder** | Brush (`B`), eraser (`E`), rectangle (`R`), and polygon (`P`) masks plus text-based region discovery (e.g., `"all windows"`, `"left street tree"`). Composites results back onto original pixels outside the mask so untouched areas never drift. |
| **3D Model → Image** | Place basic building masses or import `GLB`, `glTF`, and `OBJ` models with orbit controls, lens/height sliders, vertical correction, and clay/material/line-art/depth views passed directly into structure-controlled rendering. |
| **Text → Image & Camera Controls** | Design brief presets paired with a 7-axis camera & composition system (orbit widget, plan compass, optional composition guide attachment, and camera extraction from reference photos). |
| **Entourage Placement** | Click on the ground plane to place people, cyclists, vehicles, or trees scaled to the scene's horizon and eye height. |
| **Transform & Local Vertical Straightening** | Explore time of day, seasons, materials, and surroundings, or straighten tilted building verticals locally on your PC without calling any external AI service. |
| **Multilingual & Offline Gallery** | Built-in **English**, **한국어**, **简体中文**, and **日本語** UI, Light/Dark/System themes, local IndexedDB gallery with JSON backup/restore, and optional 4K upscaling on supported API models. |

| Mask editing with original-pixel preservation | 3D massing & camera studio |
| :---: | :---: |
| <img src="docs/screenshots/inpaint-en.png" width="420" alt="ArchiMaker mask editing workspace showing painted foliage mask and editing instructions"> | <img src="docs/screenshots/scene3d-en.png" width="420" alt="ArchiMaker 3D studio showing gable house massing, tree, scale figure, lens and vertical correction controls"> |

## Download and install

Download the official Windows x64 installer from the official website:

- **English**: [**Download ArchiMaker on shrimpdev.win**](https://shrimpdev.win/en/programs/archimaker/)
- **한국어**: [**개발새우(shrimpdev.win)에서 내려받기**](https://shrimpdev.win/ko/programs/archimaker/)
- **简体中文**: [在 shrimpdev.win 下载](https://shrimpdev.win/zh/programs/archimaker/) · **日本語**: [shrimpdev.win でダウンロード](https://shrimpdev.win/ja/programs/archimaker/)

Run `ArchiMaker_0.2.2_x64-setup.exe` (per-user install, no administrator elevation required, Windows 10/11 x64 + WebView2 Runtime). See [docs/release/blog-distribution-guide.md](docs/release/blog-distribution-guide.md) for SHA-256 verification, backup/restore, and uninstall notes.

### Keyboard shortcuts

| Shortcut | Action |
| --- | --- |
| `Ctrl+K` | Command palette (switch tools, provider, or theme) |
| `Ctrl+1` … `Ctrl+9` | Jump to tools on the left rail |
| `Ctrl+Enter` | Run current tool (generate / render / analyze) |
| `B` `E` `R` `P` / `[` `]` / `Ctrl+Z` | Masking: brush, eraser, rectangle, polygon / size / undo |
| `W` `E` `R` / `F` / `Del` | 3D studio: move, rotate, scale / fit view / delete |

## External AI services, billing & notice

- **Free app, bring your own AI provider**: ArchiMaker itself is free open-source software and requires no ArchiMaker account. AI generation, editing, and analysis run through **your own OpenAI or Google Gemini API key** (recommended) — provider billing, quotas, and terms apply directly to your account.
- **Optional local CLI mode**: Advanced users who already have signed-in official CLI tools (`codex` or `agy`) installed locally can optionally select CLI mode in Settings. ArchiMaker never reads CLI credential files directly, invokes only the official executable, and makes no guarantee regarding third-party subscription CLI terms or availability — review each provider's current terms before using CLI mode.
- **Unofficial client & architectural disclaimer**: ArchiMaker is an independent project unaffiliated with OpenAI or Google. Generated visuals and view shifts are conceptual visualization aids only and must not be relied upon for exact dimensions, structural verification, or building code compliance.

## Privacy and local data

- **Direct provider communication only**: No developer telemetry or proxy server. Prompts and attached inputs are sent directly to the AI provider you choose when you run an AI action.
- **Local-only operations**: Vertical perspective straightening, 3D viewport rendering, layer compositing, and PSD encoding execute locally on your PC.
- **Windows DPAPI key storage**: Direct API keys are encrypted per Windows user via DPAPI on the Rust backend and are never returned to the WebView.
- **Gallery backup**: Gallery history stays in local WebView2 storage (IndexedDB) and can be exported/imported as JSON from Gallery or Settings.

## Build from source and verify

Requirements on Windows x64: **Node.js 22+**, **pnpm 10.33+** (`corepack enable pnpm`), **Rust MSVC toolchain**, **Visual Studio Build Tools** (**Desktop development with C++** + Windows SDK), and **Microsoft Edge WebView2 Runtime**.

```powershell
pnpm install --frozen-lockfile
pnpm app:dev           # Run Next.js dev server + Tauri desktop window
pnpm app:build         # Build release binary + NSIS installer (src-tauri/target/release/bundle/nsis/)
```

Run the automated verification suite (uses synthetic fixtures only — no API keys or live AI calls required):

```powershell
pnpm lint
pnpm typecheck
pnpm test
pnpm build
pnpm release:check
cargo fmt --manifest-path src-tauri/Cargo.toml --check
cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets --locked -- -D warnings
cargo test --manifest-path src-tauri/Cargo.toml --locked --lib
```

## Documentation

| Topic | Document |
| --- | --- |
| Release history | [Changelog](CHANGELOG.md) |
| Install, SHA-256 & backup guide | [Distribution guide](docs/release/blog-distribution-guide.md) |
| Contributing guide | [Contributing](CONTRIBUTING.md) |
| Security & vulnerability reporting | [Security policy](SECURITY.md) |
| Third-party open-source & font notices | [Third-party notices](THIRD_PARTY_NOTICES.md) |

## License

Copyright © 2026 shrimpdev. ArchiMaker is licensed under the GNU General Public License v3.0 (`GPL-3.0-only`). See [LICENSE](LICENSE).
