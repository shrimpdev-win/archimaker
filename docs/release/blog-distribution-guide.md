# ArchiMaker 0.2.1 다운로드와 설치 안내

ArchiMaker는 텍스트, 스케치, 사진, 3D 모델을 바탕으로 건축 설계안을 시각화하는 Windows 앱입니다. 이미지 생성·분석, 마스크 편집, 구조 제어 렌더, 갤러리 보관을 한곳에서 할 수 있습니다. 수직선 보정만 선택하면 PC 안에서 처리됩니다. 구도 가이드와 시점 이동은 AI가 추정하므로 숨은 면, 치수, 창 배치가 원본과 달라질 수 있습니다. 정확한 설계 판단에는 원본 도면을 사용하세요.

이전 버전에서는 브라우저에서 화면 이동·갤러리 저장·마스크 합성·수직 보정을 자동 검사했습니다. 구독 CLI와 직접 API의 실제 이미지 품질은 공급자와 모델 설정에 따라 달라질 수 있습니다.

## 설치 전 확인

- **환경** — Windows 10 또는 11 64비트(x64), Microsoft Edge WebView2 Runtime. 3D 보기는 WebGL을 사용할 수 있는 그래픽 환경이 필요합니다.
- **인터넷** — AI 실행과 최초 로그인에 필요합니다. WebView2가 없는 PC에서는 인터넷에 연결한 후 Microsoft의 Evergreen Bootstrapper로 설치하세요. [Microsoft WebView2 다운로드](https://developer.microsoft.com/en-us/microsoft-edge/webview2/)
- **준비할 계정 및 비용 안내** — ArchiMaker 프로그램 자체는 **무료**입니다. 다만 AI 이미지 생성·분석 비용은 사용자가 직접 등록한 OpenAI 또는 Google Gemini API 프로젝트(종량제 과금) 또는 기존 구독 CLI 한도에서 직접 청구됩니다. API 콘솔에서 월 사용 한도(Usage Limit)를 먼저 설정하시길 권장합니다. 본 앱은 OpenAI·Google과 무관한 비공식 서드파티 애플리케이션입니다.

## 다운로드 파일 확인과 설치

1. 이 게시물에 첨부된 `ArchiMaker_0.2.1_x64-setup.exe`를 내려받습니다. 아래 명령은 다운로드한 파일이 있는 폴더의 PowerShell에서 실행합니다.
2. 결과의 SHA-256을 게시물에 표시된 **같은 버전·같은 파일명**의 값과 대조합니다. 값이 다르면 실행을 중단하고 배포처에 문의하세요.
3. 서명 상태와 게시자를 확인한 뒤 설치 파일을 실행합니다. 현재 Windows 사용자 계정으로 마법사를 완료하고 시작 메뉴에서 ArchiMaker를 엽니다.

```powershell
Get-FileHash -Algorithm SHA256 -LiteralPath '.\ArchiMaker_0.2.1_x64-setup.exe'
Get-AuthenticodeSignature -LiteralPath '.\ArchiMaker_0.2.1_x64-setup.exe' | Select-Object Status, SignerCertificate
```

미서명이거나 다운로드 평판이 아직 쌓이지 않은 파일은 SmartScreen이 **‘Windows의 PC 보호’**를 표시할 수 있습니다. `NotSigned`는 게시자 서명이 없다는 뜻입니다. 출처·해시·서명 상태를 확인할 수 없으면 창을 닫으세요. 회사나 학교에서 실행이 차단되면 관리자에게 확인하세요. [Microsoft SmartScreen 안내](https://learn.microsoft.com/en-us/windows/apps/package-and-deploy/smartscreen-reputation)

> **ArchiMaker 0.2.1 다운로드 검증 정보 (2026-12-13 빌드 · GNU GPL v3.0 · API 사용 보호·다국어·레이어 편집·최신 API 모델)**
> - 설치 파일: `ArchiMaker_0.2.1_x64-setup.exe`
> - 크기: `10,475,234` 바이트 (9.99 MiB)
> - SHA-256: `888F91B9F335050CF8440EE84F534B55F8B54B283562FDDE62BE6D695E372DF9`
> - Authenticode 서명: `NotSigned` (미서명 — 위 SmartScreen 안내를 확인하고 SHA-256 일치 여부를 대조하세요)
> *(공식 다운로드: [https://shrimpdev.win/ko/programs/archimaker/](https://shrimpdev.win/ko/programs/archimaker/) · 코드 서명을 적용해 재배포할 경우 `pnpm release:check`로 해시와 서명 상태를 다시 갱신합니다.)*

## 1분 빠른 시작

1. 홈의 **AI 연결 시작하기**를 누르거나 설정에서 OpenAI 또는 Gemini를 선택하세요.
2. **OpenAI**는 OpenAI 플랫폼의 API keys에서 프로젝트 키를 생성합니다. **Gemini**는 Google AI Studio의 API keys에서 사용할 프로젝트를 골라 키를 생성합니다. 해당 프로젝트에서 사용할 모델과 결제·할당량도 확인하세요. [OpenAI 키 관리](https://platform.openai.com/api-keys) · [Google AI Studio 키 관리](https://aistudio.google.com/apikey)
3. 선택한 공급자의 API 키 입력란에 붙여넣고 **저장**한 뒤 연결 테스트를 실행합니다. 자동 모드는 등록한 키를 우선 사용합니다. 키는 공급자 사이트에서도 다시 관리할 수 있습니다.
4. 이미지 생성 화면에서 “중정이 있는 2층 벽돌 주택, 오후 자연광”처럼 용도와 장면을 입력하고 한 장을 생성해 보세요. 결과를 클릭하면 확대할 수 있습니다.

**구독 CLI 사용** — 이미 로그인한 Codex 또는 Antigravity CLI가 있으면 설정에서 해당 공급자의 CLI 모드를 선택하세요. 설치 후 앱을 다시 열고 연결 상태를 확인합니다. 자동 검색이 실패하면 설정의 실행 파일 선택을 사용하세요. 구독 한도와 API 프로젝트 사용량은 각각 관리됩니다. [Codex CLI 안내](https://developers.openai.com/codex/cli/) · [Antigravity CLI 안내](https://antigravity.google/docs/cli-getting-started?app=antigravity)

## 업그레이드·백업·복원·제거

- **0.1.0·0.1.1에서 업데이트** — 이전 버전에는 갤러리 전체를 JSON으로 내보내는 기능이 없습니다. 먼저 보존할 이미지를 열어 파일로 저장하고, 필요한 프롬프트와 설정을 따로 기록하세요. 기존 앱을 닫고 같은 Windows 계정에서 새 설치기를 실행합니다. 업데이트 전에 앱 데이터나 WebView2 프로필을 지우면 갤러리가 사라질 수 있습니다. 설치 후 설정의 버전과 갤러리를 확인하세요.
- **0.2.0 백업** — 갤러리나 설정의 정보 화면에서 **갤러리 백업**을 선택합니다. JSON에는 이미지와 작업 정보가 담기므로 설계 파일과 같은 기준으로 보관하세요. 갤러리에 저장하지 못했다는 안내가 보이면 해당 결과부터 개별 이미지 파일로 저장하세요.
- **복원** — 같은 화면에서 **백업 복원**을 누르고 내보낸 JSON을 선택합니다. 완료 후 추가된 항목, 건너뛴 중복·잘못된 항목 수를 확인하세요. PNG로 따로 보관한 이미지는 다시 도구에 올릴 수 있습니다. API 키는 새 PC에서 직접 등록하세요.
- **제거** — 백업을 확인하고 설정에서 저장한 API 키를 삭제한 다음 Windows **설정 → 앱 → 설치된 앱**(Windows 10은 **앱 및 기능**)에서 ArchiMaker를 제거합니다. 직접 내보낸 파일은 보관한 위치에서 관리하세요. 키의 사용 권한을 완전히 회수하려면 공급자 사이트에서도 폐기하세요.

## 내 설계 자료가 처리되는 곳

| 작업 | 처리·보관 범위 |
|---|---|
| 이미지 생성·분석·AI 편집 | 선택한 공급자에 프롬프트와 작업에 필요한 참조 이미지, 마스크 가이드, 구도 가이드 또는 3D 화면 렌더를 보냅니다. 고객 도면을 사용할 때는 전송 권한을 확인하세요. |
| 로컬 수직 보정·갤러리 | 수직 보정만 선택한 작업은 PC에서 처리합니다. 갤러리는 앱의 WebView2 저장소(IndexedDB), 화면 설정은 로컬 설정에 보관합니다. 백업 JSON과 내보낸 이미지는 사용자가 선택한 위치에 남습니다. |
| API 키 | 앱은 Windows 사용자 계정에 연결된 DPAPI로 키를 암호화해 보관합니다. 직접 API를 사용할 때 네이티브 모듈이 공급자의 HTTPS 요청을 인증합니다. 로컬 키 삭제와 공급자 사이트의 키 폐기는 별개입니다. |
| 구독 CLI | 이미 설치된 공식 CLI의 로그인 상태를 사용합니다. CLI 작업 파일, 공급자의 대화·이용 기록과 앱의 갤러리는 각기 관리됩니다. 갤러리에서 지운 뒤에도 직접 저장한 파일이나 공급자 기록은 남을 수 있습니다. |

서비스에 전송한 데이터의 처리 조건은 이용하는 상품과 계정 설정에 따라 달라집니다. [OpenAI 데이터 제어 안내](https://platform.openai.com/docs/guides/your-data) · [Gemini API 서비스 약관](https://ai.google.dev/gemini-api/terms)

## 자주 묻는 질문

| 증상 | 확인할 사항 |
|---|---|
| 키를 저장했는데 인증이 실패해요 | 공급자와 프로젝트를 확인하고 공백 없이 다시 입력하세요. 키가 폐기되었거나 선택한 모델의 권한·결제가 준비되지 않았는지 공급자 콘솔에서 확인합니다. 문의에 키 원문을 첨부하지 마세요. |
| 시작할 때 빈 창이 보여요 | 앱을 닫고 WebView2 Runtime 설치·업데이트를 완료한 뒤 다시 여세요. 관리 PC에서는 Microsoft 다운로드 주소가 허용되어 있는지도 확인하세요. |
| 사용량 한도 또는 503이 표시돼요 | 한도 오류는 선택한 API 프로젝트 또는 구독의 사용량과 갱신 시각을 확인하세요. 503은 공급자가 일시적으로 요청을 처리하기 어려운 경우이므로 잠시 후 한 번 다시 시도하세요. |
| 3D 모델이 하얗거나 열리지 않아요 | GLB·glTF·OBJ를 사용하세요. glTF의 외부 .bin·텍스처, OBJ의 MTL·텍스처를 함께 선택하세요. Draco·meshopt 압축 모델은 압축을 해제해 다시 내보내세요. |
| 갤러리 저장이나 백업이 실패해요 | 앱을 닫기 전에 미저장 결과를 파일로 저장하세요. 다른 앱 창을 닫고 디스크 공간을 확인한 뒤 백업을 다시 시도합니다. 복원 시에는 원본 백업을 보존하고 건너뛴 항목 수를 확인하세요. |

## 라이선스 및 사용권 안내

ArchiMaker는 **GNU General Public License v3.0 (`GPL-3.0-only`)** 오픈소스 라이선스로 제공합니다.
- **자유로운 사용·연구·수정·재배포**: 개인 및 업무·상업적 환경에서 무료로 설치·사용할 수 있으며, 수정·재배포 시에는 동일한 `GPL-3.0-only` 조건으로 소스 코드를 공개해야 합니다.
- **공식 배포처**: Windows 설치 파일은 [개발새우 공식 페이지](https://shrimpdev.win/ko/programs/archimaker/)에서 내려받으세요. 소스 코드는 [GitHub 저장소](https://github.com/shrimpdev-win/archimaker)에 공개되어 있습니다.
- **면책**: 본 소프트웨어는 어떠한 보증 없이 **있는 그대로(AS IS)** 제공되며, AI 결과물의 설계·시공 판단 및 기밀 도면 외부 전송에 대한 책임은 사용자에게 있습니다.

번들에 포함된 외부 오픈소스 라이브러리와 Pretendard 글꼴(SIL OFL 1.1)에는 각 원저작권자의 라이선스가 별도로 적용되며, 설정의 정보 화면에서 오프라인으로 확인할 수 있습니다. [GNU GPL v3.0 전문](../../LICENSE) · [제3자 고지](../../THIRD_PARTY_NOTICES.md)
