# autojs-macro

AI-powered Android UI automation & macro agent built on **AutoJs6** (Mozilla Rhino JS Engine) and **Google Gemini REST API**.

별도의 네이티브 안드로이드 앱 빌드 없이, **AutoJs6** 앱 하나로 순수 JavaScript 코드에서 자연어 기반 AI 탐색, 내부 스크롤 수집·입력, 정수 정산 계산, 그리고 재사용 가능한 로컬 고속 매크로 재생까지 수행합니다.

---

## 핵심 기능 (5대 MVP 목표)

1. **자연어 기반 AI 매크로 실행 (Agent Mode):** Gemini Structured JSON API(`GET /v1beta/models` 최신 모델 자동 조회 + 실패 시 `gemini-2.5-flash` / `gemini-2.5-flash-lite` / `gemini-3-flash-preview` / `gemini-2.5-pro` 기본 프리셋 폴백)가 현재 앱 UI 트리를 분석해 13종 Action DSL로 탐색·실행합니다.
2. **화면 인식 최적화 & 온디맨드 Vision 폴백:** AutoJs6 `UiObject`와 Android 기본 `AccessibilityNodeInfo`(`getWindows()` + `getRootInActiveWindow()` 폴백)를 모두 지원하며, 자기 패키지 오버레이와 시스템 UI를 제외한 경량 UI 트리 압축, PII 자동 마스킹, 무-OpenCV Android `Bitmap` 기반 온디맨드 화면 캡처 폴백을 제공합니다. Android 14+(API 34+)에서는 `AccessibilityService.takeScreenshotOfWindow()`로 플로팅 창 숨김·`MediaProjection` 팝업 없이 대상 앱 윈도우만 직접 캡처하고, Android 9~13 또는 캡처 실패 시 기존 오버레이 숨김 + `MediaProjection`으로 자동 폴백합니다.
3. **상태 안정화 & 조기 종료 대기 (`waiter.js`):** 고정 `sleep()` 대신 구조 해시(FNV-1a) 2회 안정화, 로딩 인디케이터 차단, `expectedSelector` 출현+좌표 안정화 조기 종료를 지원합니다.
4. **내부 스크롤 엔진 & 화이트리스트 정수 연산기:** `RecyclerView`/`ScrollView`의 중복·동명이인(복합키) 방지 스캔, 70%→30% overlap 스와이프 폴백, Stale Node 방지 재조회, 총합 검증과 함께 `eval()` 없이 동작하는 정수 $O(N \log N)$ Water-filling 균등 정산 알고리즘을 내장합니다.
5. **매크로 컴파일 & 로컬 고속 재생 (Replay + Self-Healing):** 성공 트레이스에서 휘발성 `nodeIndex`를 완전 제거해 `schemaVersion: 1` 파라미터화 매크로로 저장하고, 반복 실행 시 API 호출 없이 고속 재생하며 예외 상황에서만 단발 `ai_heal`을 수행합니다.
6. **4상태 오버레이 UI & 전체화면 지원 (`floating_panel.js`):** 화면 가장자리 도킹 탭(`[● AI]`), 3탭 패널(`AI 명령` / `매크로` / `화면 분석` + 전체화면 토글·상태 유지), 상단 중앙 실시간 실행 HUD(`[■ 중단]`), 결과 알림 배너를 상황에 맞게 자동 전환합니다.

---

## 설치 및 실행 가이드 (Android 9 ~ 16 + AutoJs6)

### 1. 프로젝트 배포
1. 안드로이드 기기에 [AutoJs6](https://github.com/SuperMonster003/AutoJs6) 6.x를 설치합니다.
2. 본 저장소의 런타임 파일(`project.json`, `main.js`, `floating_service.js`, `updater.js`, `src/`)을 기기의 AutoJs6 스크립트 폴더로 복사합니다. (`project.json`의 `ignore` 목록에 따라 `tests/`, `docs/`, `scripts/`, `logs/` 등은 패키징 시 자동 제외됩니다.)
3. AutoJs6에서 프로젝트를 열고 `main.js`를 실행합니다.

### 2. Android 13~16 필수 권한 설정
`main.js` 설정 화면의 **1. 필수 권한 체크** 카드에서 아래 항목을 활성화합니다.
* **접근성 서비스 (필수):** Android 13+ 사이드로드 APK 환경에서 접근성이 차단된 경우, 먼저 **`설정 > 앱 > AutoJs6 > 우측 상단 ⋮ > 제한된 설정 허용`** 을 활성화한 뒤 접근성 서비스를 켜세요.
* **다른 앱 위에 표시 (필수):** 대상 앱 위에 매크로 패널, 실행 HUD, 민감 액션 승인 다이얼로그를 표시하는 데 필요합니다.
* **배터리 최적화 제외 (권장):** 백그라운드 실행 엔진(`floating_service.js`)과 접근성 서비스의 강제 종료를 방지합니다.
* **화면 캡처 (선택 / 온디맨드):** 앱 시작 시 강제 요청하지 않으며, UI 트리 텍스트가 비어 있는 화면에서만 요청합니다. 거부 시 세션 내 캐싱되어 반복 팝업 없이 UI 트리 전용 모드로 자동 폴백합니다.

### 3. API 키·모델 설정 및 매크로 사용
1. `main.js`의 **2. Gemini API 키 (로컬 보안 저장소)** 카드에서 키를 입력하고 저장합니다. (키는 기기 로컬 `autojs_macro_secrets` 저장소에만 격리 보관됩니다.)
2. **3. AI 모델 및 안전 설정** 카드에서 기본 탐색 모델, `thinkingLevel` / `thinkingBudget`, PII 마스킹, `Stop-before-pay` 안전 모드를 확인하고 저장합니다. (모델 선택 변경 시 즉시 자동 저장되며 앱 업데이트 후에도 유지됩니다.)
3. `main.js` 최상단 **매크로 실행** 버튼을 누르면 백그라운드 엔진이 시작되고 화면 가장자리에 **`[● AI]`** 도킹 탭이 나타납니다.
4. 대상 앱으로 이동한 뒤 **`[● AI]`** 탭을 눌러 3탭 패널을 엽니다:
   * **`AI 명령` 탭:** 자연어로 작업을 지시하고 `▶ AI 자동 실행`으로 실행합니다. 하단 빨간 **`종료`** 버튼을 누르면 `"종료하시겠습니까?"` 확인 후 매크로를 종료합니다.
   * **`매크로` 탭:** AI 실행 성공 시 자동 저장된 매크로 목록을 조회하고 API 호출 없이 재실행·새로고침·삭제할 수 있습니다.
   * **`화면 분석` 탭:** 현재 대상 앱 화면에서 AI가 읽을 수 있는 UI 요소 트리와 실행 기록을 확인·복사할 수 있습니다.
   * **상단 헤더 아이콘:** 왼쪽부터 **`⚙`**(메인 설정 화면 열기), **전체화면 전환**(확대/축소 복원, 작업 실행 후 복귀 시에도 상태 유지), **`─`**(가장자리 `[● AI]` 탭으로 최소화)를 제공합니다.
5. 작업 실행 중에는 패널이 상단 중앙의 **실행 HUD**로 축소되며, 빨간 **`■ 중단`** 버튼으로 진행 중인 워커만 안전하게 취소할 수 있습니다.

---

## 디렉토리 구조

```text
autojs-macro/
├── project.json                    # AutoJs6 프로젝트 매니페스트 및 ignore 규칙
├── main.js                         # 메인 UI (매크로 실행/종료, 권한·API·모델 설정, 앱 업데이트)
├── floating_service.js             # 백그라운드 서비스 루트 진입점 (src/ui/floating_service.js 실행)
├── updater.js                      # 비상 복구/독립 롤백 스크립트
├── docs/MVP_DESIGN.md              # 초기 MVP 상세 설계서
├── scripts/
│   ├── check_rhino_compat.js       # AutoJs6 / Rhino ES5·기본 ES6 및 금지 API 정적 검사
│   ├── bump_version.js             # project.json 버전 범프 유틸리티
│   └── package_release.js          # 배포용 ZIP, manifest.json, SHA256SUMS 생성기
├── .github/workflows/
│   ├── development.yml             # devel 브랜치 검증 및 rolling Pre-release 배포 워크플로우
│   └── production.yml              # main 브랜치 수동 정식 릴리즈 워크플로우
├── src/
│   ├── adapters/autojs_adapter.js  # AutoJs6 전역 API 래퍼 (DI / Mock 지원)
│   ├── config/settings.js          # secrets / config 분리 로컬 저장소 (Rhino/Java 타입 강제 변환 포함)
│   ├── utils/logger.js             # 키/PII 자동 마스킹 + 용량 순환 JSONL 로거
│   ├── safety/guardrails.js        # CancellationToken, 민감 키워드, 차단 앱 목록
│   ├── perception/
│   │   ├── ui_dumper.js            # UiObject/AccessibilityNodeInfo 순회, 경량 압축, PII 마스킹, FNV-1a 해시
│   │   └── vision_capture.js       # 온디맨드 무-OpenCV Bitmap 캡처, 오버레이 숨김/복원
│   ├── primitives/
│   │   ├── waiter.js               # 화면 안정화, expectedSelector 조기 종료, 사전/사후 조건
│   │   ├── actions.js              # 클릭 폴백, 다단계 입력(setText->PASTE), 클립보드 원복
│   │   ├── scroll_engine.js        # 복합키 스크롤 수집, overlap 스와이프, 입력 후 합계 검증
│   │   └── compute_sandbox.js      # 화이트리스트 정수 연산기 (Water-filling 포함, eval 금지)
│   ├── ai/
│   │   ├── schemas.js              # 13종 Action DSL & Macro JSON(schemaVersion: 1) 검증기
│   │   ├── prompts.js              # 슬라이딩 히스토리, 최신 1스텝 트리, 힐링/컴파일 프롬프트
│   │   └── gemini_client.js        # x-goog-api-key 헤더, thinkingConfig, 백오프 재시도, Call.cancel()
│   ├── core/
│   │   ├── agent_runner.js         # Observe-Settle-Think-Act 루프, Stuck 감지기, healStep
│   │   ├── macro_compiler.js       # 성공 트레이스 -> nodeIndex 없는 파라미터화 매크로 변환
│   │   └── macro_player.js         # 로컬 고속 재생기 (retry / ai_heal / abort + 안전 최우선)
│   ├── store/macro_repo.js         # 로컬 매크로 JSON CRUD (경로 순회 차단)
│   ├── updater/ota_updater.js      # GitHub Release OTA 확인·SHA-256 검증·백업/롤백
│   └── ui/
│       ├── floating_service.js     # 독립 백그라운드 엔진 (싱글톤, broadcast, 안전 취소)
│       ├── floating_drag.js        # 드래그·가장자리 자석 스냅·안전 영역 좌표 계산 순수 로직
│       ├── floating_panel.js       # 4상태 오버레이 (도킹 탭, 3탭/전체화면 패널, 실행 HUD, 결과 배너)
│       └── confirm_dialog.js       # 명시적 민감 액션 승인 및 사용자 입력 다이얼로그
└── tests/                          # PC(Node.js) 단위 테스트 스위트 (126개 테스트)
```

---

## 보안 및 안전장치 원칙

* **비밀 정보 격리:** Gemini API 키는 `storages.create("autojs_macro_secrets")`에만 저장되며, HTTP 요청 시 URL 쿼리(`?key=`)가 아닌 **`x-goog-api-key` 헤더**로만 전송합니다.
* **동적 코드 실행 금지:** Rhino 엔진 보안을 위해 `eval()` / `new Function()`을 일절 사용하지 않으며, 연산은 화이트리스트(`water_fill_equalize`, `equal_split`, `sum`, `diff`)만 허용합니다.
* **PII 및 로그 마스킹:** 화면 전송 및 로컬 JSONL 트레이스 기록 시 API 키, Bearer 토큰, 주민등록번호, 카드번호, 전화번호, 계좌번호를 자동 마스킹합니다.
* **안전 최우선 실행:** 금융·인증서 차단 패키지(`blockedPackages`), 한·영 16개 민감 키워드 감지, **`Stop-before-pay` 기본 모드**(결제/송금 직전 정지), 자동 승인 타이머 금지, 그리고 백그라운드 서비스를 살려두는 안전 워커 취소(`CancellationToken` + `worker.interrupt()`)를 적용했습니다.

---

## PC 단위 테스트 실행 (Node.js)

Node.js 18+ (CI 기준 Node 26 LTS) 환경에서 별도 외부 패키지 설치 없이 내장 테스트 러너 및 Rhino 호환성 검사를 실행할 수 있습니다.

```bash
node scripts/check_rhino_compat.js
node --test tests/*.test.js
```

---

## CI/CD 및 AutoJs6 원버튼 업데이트

* **Development 채널 (`devel` 브랜치 자동 배포):**
  * `devel` 브랜치 PR/Push 시 GitHub Actions(`.github/workflows/development.yml`, Node 26 LTS)가 Rhino 호환성 검사 및 전체 단위 테스트를 실행합니다.
  * `devel` 푸시가 검증을 통과하면 런타임 전용 ZIP + `manifest.json`을 패키징해 단일 롤링 Pre-release(`development` 태그)에 배포합니다.
* **Production 채널 (`main` 브랜치 수동 릴리즈):**
  * GitHub Actions에서 `.github/workflows/production.yml`을 수동 실행(`workflow_dispatch`)하면 `main` 검증 후 `project.json` 버전 범프, `vX.Y.Z` 태그 생성, 공식 GitHub Release(`latest`) 발행을 수행합니다.
* **AutoJs6 원버튼 업데이트 & 비상 복구:**
  * `main.js` 하단 **앱 관리 > 앱 업데이트 (GitHub Release)** 카드에서 `production` 또는 `development` 채널을 선택해 버튼 한 번으로 SHA-256 검증·백업·원자적 교체를 수행합니다. (사용자 매크로 `macros/`, 로그 `logs/`, API 키 및 모델 설정 `storages`는 보존됩니다.)
  * 업데이트 후 `main.js` 실행에 문제가 생긴 경우 프로젝트 루트의 독립 스크립트 `updater.js`를 실행해 `.update_backup` 롤백 또는 강제 재설치를 진행할 수 있습니다.

## License

MIT License — see [LICENSE](LICENSE).
