# Contributing to ArchiMaker

## Development Environment

Install on Windows (x64):

- **Node.js** 22+ and **pnpm** 10.33+ (`corepack enable pnpm`)
- **Rust** (stable MSVC toolchain, including `rustfmt` and `clippy`)
- **Visual Studio Build Tools** with **Desktop development with C++** and Windows SDK
- **Microsoft Edge WebView2 Runtime**

Install dependencies and run locally:

```powershell
pnpm install --frozen-lockfile
pnpm app:dev
```

For UI-only preview in a browser (without desktop AI IPC):

```powershell
pnpm dev
```

## Verification Checks

Run the local checks before opening a pull request. Automated checks use synthetic fixtures and never require real API keys or live AI calls.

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

## Pull Requests

- Keep each pull request focused on a single change.
- Explain why the change is needed and list the exact commands you ran.
- Use synthetic or non-confidential images for any UI screenshots.
- Report security issues privately via [SECURITY.md](SECURITY.md).

By submitting a contribution, you agree to license it under the GNU General Public License version 3 only (`GPL-3.0-only`). See [LICENSE](LICENSE).

## 한국어 요약

Windows x64 환경에 Node.js 22+, pnpm 10.33+, Rust(MSVC), Visual Studio C++ 빌드 도구, WebView2를 준비한 뒤 `pnpm install --frozen-lockfile`로 의존성을 설치하세요. PR 전에는 `pnpm lint`, `pnpm typecheck`, `pnpm test`, `pnpm build`, `pnpm release:check`, `cargo clippy`, `cargo test --locked --lib` 통과 여부를 함께 적어 주세요. 모든 기여에는 프로젝트와 동일한 `GPL-3.0-only` 라이선스가 적용됩니다.
