<p align="center"><img src="src-tauri/icons/128x128.png" width="88" alt="ArchiMaker"></p>
<h1 align="center">ArchiMaker</h1>
<p align="center">텍스트·스케치·3D 모형으로 건축 이미지를 만들고, 원하는 부분만 원본 픽셀을 지키며 수정한 뒤 레이어가 살아 있는 포토샵(PSD)으로 저장하는 Windows 건축 설계 AI 스튜디오입니다.</p>

<p align="center">
  <a href="https://shrimpdev.win/ko/programs/archimaker/"><img alt="shrimpdev.win 다운로드" src="https://img.shields.io/badge/Download-shrimpdev.win-0f6cbd"></a>
  <a href="https://github.com/shrimpdev-win/archimaker/actions/workflows/check.yml"><img alt="CI Checks" src="https://github.com/shrimpdev-win/archimaker/actions/workflows/check.yml/badge.svg"></a>
  <a href="LICENSE"><img alt="GPL-3.0-only" src="https://img.shields.io/badge/License-GPL--3.0-blue"></a>
  <a href="https://shrimpdev.win/ko/programs/archimaker/"><img alt="Version v0.2.1" src="https://img.shields.io/badge/Version-v0.2.1-326d54"></a>
  <img alt="Tauri 2 · Rust · Next.js 16" src="https://img.shields.io/badge/Stack-Tauri%202%20%C2%B7%20Rust%20%C2%B7%20Next.js%2016-43556c">
  <img alt="Windows x64" src="https://img.shields.io/badge/Platform-Windows%20x64-0078d4">
  <img alt="EN · KO · ZH · JA" src="https://img.shields.io/badge/Languages-EN%20%C2%B7%20KO%20%C2%B7%20ZH%20%C2%B7%20JA-654e88">
</p>

<p align="center">
  <strong><a href="https://shrimpdev.win/ko/programs/archimaker/">공식 사이트 및 Windows 다운로드 (shrimpdev.win)</a></strong> · <a href="https://shrimpdev.win/en/programs/archimaker/">English Download Page</a>
</p>

[English](README.md) | **한국어**

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/hero-ko-dark.png">
  <source media="(prefers-color-scheme: light)" srcset="docs/screenshots/hero-ko-light.png">
  <img src="docs/screenshots/hero-ko-light.png" alt="ArchiMaker v0.2.1 레이어 분해 화면 — 건축 렌더를 건물·지면·하늘 레이어로 나누고 조명 타임라인과 PSD 저장을 지원" width="100%">
</picture>

## 왜 ArchiMaker인가요?

한 장으로 합쳐진 건축 렌더에서 나무 하나만 옮기거나 창호 재료를 바꾸고, 포토샵 후속 작업용 레이어로 나누는 일은 손이 많이 갑니다. ArchiMaker는 **텍스트 생성, 3D 매스 모형, 구조 제어, 마스킹 편집, 점경 배치, 레이어 분해 → PSD 내보내기**를 하나의 Windows 데스크톱 앱에 모았습니다. 중계 서버 없이 내 PC에서 갤러리를 보관하고 Windows DPAPI로 API 키를 암호화합니다.

## 주요 기능

| 기능 | 설명 |
| --- | --- |
| **레이어 분해 → PSD** | 건축 이미지를 하늘·건물·지면·조경·사람·차량 레이어로 나누어 켜고 끄며 확인하고, 시간대·조명·날씨 편집과 선택적 배경 복원 뒤 한글 레이어 이름의 포토샵 PSD(`8BPS`) 또는 레이어별 PNG로 저장합니다. |
| **마스킹 편집 & 말로 영역 찾기** | 브러시(`B`)·지우개(`E`)·사각형(`R`)·다각형(`P`) 선택과 말로 영역 찾기("창문 전부", "왼쪽 가로수")를 지원합니다. 마스크 밖 원본 픽셀을 그대로 보존해 합성합니다. |
| **3D 모델 → 이미지** | 기본 매스 배치 또는 `GLB`·`glTF`·`OBJ` 불러오기, 렌즈·눈높이·수직 보정, 클레이·재질·선화·깊이 보기를 그대로 구조 제어 렌더에 전달합니다. |
| **텍스트 → 이미지 & 카메라·구도** | 설계 의도·건물 유형·양식·조명 프리셋과 7개 축 카메라·구도(궤도 위젯, 평면 나침반, 구도 가이드 첨부, 참고 사진 구도 추출)를 제공합니다. |
| **엔투라지(점경) 배치** | 바닥을 클릭하면 장면의 지평선과 눈높이에 맞는 원근 크기로 사람·자전거·차·나무를 자연스럽게 그려 넣습니다. |
| **이미지 변환 & 로컬 수직 보정** | 시간대·계절·재질·주변 환경 변환과 외부 전송 없이 PC 안에서 처리되는 수직선 보정을 지원합니다. |
| **4개 언어 & 오프라인 갤러리** | 한국어·English·简体中文·日本語 화면, 라이트·다크·시스템 테마, JSON 백업·복원이 가능한 로컬 갤러리, 지원 API 모델에서의 4K 업스케일을 제공합니다. |

| 원본 픽셀을 보존하는 마스킹 편집 | 3D 매스 모형 & 카메라 스튜디오 |
| :---: | :---: |
| <img src="docs/screenshots/inpaint-ko.png" width="420" alt="ArchiMaker 마스킹 편집 화면 — 칠한 조경 마스크와 편집 지시"> | <img src="docs/screenshots/scene3d-ko.png" width="420" alt="ArchiMaker 3D 스튜디오 화면 — 박공 주택 매스, 수목, 사람, 렌즈 및 수직 보정"> |

## 다운로드 및 설치

공식 Windows x64 설치 파일은 개발새우 공식 사이트에서 내려받을 수 있습니다.

- **한국어**: [**개발새우(shrimpdev.win)에서 내려받기**](https://shrimpdev.win/ko/programs/archimaker/)
- **English**: [**Download ArchiMaker on shrimpdev.win**](https://shrimpdev.win/en/programs/archimaker/)
- **简体中文**: [在 shrimpdev.win 下载](https://shrimpdev.win/zh/programs/archimaker/) · **日本語**: [shrimpdev.win でダウンロード](https://shrimpdev.win/ja/programs/archimaker/)

`ArchiMaker_0.2.1_x64-setup.exe`를 실행하면 관리자 권한 없이 현재 Windows 계정에 설치됩니다(Windows 10/11 x64, WebView2 Runtime 필요). SHA-256 확인, 백업·복원, 제거 절차는 [배포 및 설치 안내](docs/release/blog-distribution-guide.md)를 참고하세요.

### 단축키

| 단축키 | 동작 |
| --- | --- |
| `Ctrl+K` | 명령 팔레트 (도구 이동·AI 공급자·테마 전환) |
| `Ctrl+1` … `Ctrl+9` | 왼쪽 레일의 도구 바로 열기 |
| `Ctrl+Enter` | 현재 도구 실행 (생성·렌더·분석) |
| `B` `E` `R` `P` / `[` `]` / `Ctrl+Z` | 마스킹: 브러시·지우개·사각형·다각형 / 크기 / 실행 취소 |
| `W` `E` `R` / `F` / `Del` | 3D 스튜디오: 이동·회전·크기 / 화면 맞춤 / 삭제 |

## 외부 AI 연결·비용 및 유의 사항

- **무료 오픈소스 앱, 외부 AI 별도 연결**: ArchiMaker 자체는 무료이며 별도 회원 가입이 필요 없습니다. AI 이미지 생성·편집·분석은 사용자가 직접 등록한 **OpenAI 또는 Google Gemini API 키**(권장)로 실행되며, 공급자의 요금과 사용 한도가 적용됩니다.
- **선택적 로컬 CLI 모드**: 이미 로그인된 공식 CLI(`codex` 또는 `agy`)가 설치된 환경에서는 설정에서 CLI 모드를 선택할 수 있습니다. ArchiMaker는 CLI 자격 증명 파일을 직접 읽지 않으며 공식 실행 파일만 호출합니다. 서드파티 앱에서의 CLI 연동 허용 범위는 각 공급자의 최신 약관을 확인한 뒤 본인 책임하에 사용해 주세요.
- **비공식 앱 및 건축 실무 면책**: ArchiMaker는 OpenAI·Google과 무관한 독립 프로젝트입니다. 생성 이미지와 시점 이동 결과는 시각화 참고용이며 실제 치수·구조·건축법규를 보장하지 않습니다.

## 개인정보 보호와 데이터 처리

- **개발자 서버 없음**: 별도 분석·원격 측정·중계 서버가 없습니다. AI 기능을 실행할 때만 입력 문구와 첨부 자료가 선택한 공급자로 직접 전송됩니다.
- **이 PC에서만 처리되는 기능**: 수직 보정, 3D 뷰어 렌더, 레이어 합성, PSD 인코딩은 외부 전송 없이 로컬에서 처리됩니다.
- **Windows DPAPI 키 암호화**: 등록한 API 키는 Rust 백엔드에서 현재 Windows 계정 전용 DPAPI로 암호화해 보관하며 화면(WebView)으로 되돌려 보내지 않습니다.
- **로컬 갤러리 백업**: 작업 기록은 앱 로컬 저장소(IndexedDB)에 저장되며 JSON 백업·복원으로 다른 PC에 옮길 수 있습니다.

## 소스에서 빌드 및 검증

Windows x64 환경에 **Node.js 22+**, **pnpm 10.33+**(`corepack enable pnpm`), **Rust MSVC 툴체인**, **Visual Studio C++ 빌드 도구**(Windows SDK 포함), **WebView2 런타임**이 필요합니다.

```powershell
pnpm install --frozen-lockfile
pnpm app:dev           # Next.js 개발 서버 + Tauri 데스크톱 창 실행
pnpm app:build         # 릴리스 바이너리 + NSIS 설치 파일 빌드 (src-tauri/target/release/bundle/nsis/)
```

자동 검증 명령(합성 픽스처만 사용하며 실제 API 키나 외부 AI 호출 없이 실행됩니다):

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

## 문서

| 항목 | 링크 |
| --- | --- |
| 버전별 변경 기록 | [Changelog](CHANGELOG.md) |
| 설치·SHA-256·백업 안내 | [배포 및 설치 안내](docs/release/blog-distribution-guide.md) |
| 기여 안내 | [Contributing](CONTRIBUTING.md) |
| 보안 정책 및 취약점 제보 | [Security policy](SECURITY.md) |
| 제3자 오픈소스 및 글꼴 고지 | [제3자 고지](THIRD_PARTY_NOTICES.md) |

## 라이선스

Copyright © 2026 shrimpdev. ArchiMaker는 GNU General Public License v3.0 (`GPL-3.0-only`) 라이선스로 배포됩니다. [LICENSE](LICENSE)
