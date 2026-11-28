# autojs-macro 초기 MVP 설계서 (MVP Design Specification)

> **One-line Description:** AI-powered Android UI automation & macro agent built on AutoJs6 and Gemini API.  
> **License:** MIT  
> **Target Runtime:** Android 9+ (Android 13~16 권한 정책 대응) + [AutoJs6](https://github.com/SuperMonster003/AutoJs6) 6.x (Rhino JS Engine)

---

## 1. 프로젝트 개요 및 핵심 목표

`autojs-macro`는 별도의 네이티브 안드로이드 앱 빌드 없이, **AutoJs6 앱 하나만 설치한 상태에서 순수 JavaScript 코드로 동작하는 범용 AI 매크로 에이전트**다.

단순 좌표 반복 클릭 매크로의 한계를 넘어 다음 5가지 핵심 요구사항을 해결하는 것을 MVP 목표로 한다.

1. **자연어 기반 매크로 생성 (AI Agent Mode):** 사용자의 자연어 지시를 바탕으로 Gemini가 현재 앱 화면을 분석해 필요한 터치·입력·스크롤·계산 작업을 스스로 수행한다.
2. **화면 인식 및 동적 데이터 반영 (Screen-Aware Execution):** 접근성 UI 트리(`AccessibilityNodeInfo`)를 기본으로 읽고, 필요 시 화면 캡처(Vision)를 온디맨드로 병행해 화면 속 텍스트(잔액, 이름, 상태 등)를 매크로 로직에 즉시 반영한다.
3. **화면 딜레이 및 진입 조건 검증 (State & Readiness Verification):** 고정된 `sleep()`에 의존하지 않고, UI 트리 안정화 감지 및 목표 요소 출현 조기 종료(early-exit) 검증을 통해 다음 Task가 실행 가능한 환경인지 확인한 뒤 진행한다.
4. **내부 스크롤(Inner Scroll) 완벽 제어:** 한 화면에 다 보이지 않는 목록(`RecyclerView`, `ScrollView` 등)을 최상단부터 끝까지 스크롤하며 중복·누락 없이 데이터를 수집하고, 로컬 정산 계산이 끝난 뒤 다시 스크롤하여 각 항목에 값을 입력·검증한다.
5. **재사용 가능한 고속 매크로 저장 (Save & Fast Replay):** 한 번 성공한 작업을 파라미터화된 매크로 템플릿(JSON DSL)으로 컴파일·저장하여, 반복 사용 시 API 지연 없이 기기에서 고속 실행하고 예외 상황(팝업, UI 변경 등)에서만 AI가 개입한다.

---

## 2. 기술 스택 및 AutoJs6 런타임 제약사항

> [!IMPORTANT]
> 코드를 작성하는 개발자(또는 코딩 에이전트)는 AutoJs6의 내장 **Rhino 엔진 특성**, **엔진·스레드 생명주기**, 그리고 **Android 13~16 권한 정책**을 반드시 준수해야 한다.

### 2.1 런타임 및 언어 규칙
* **실행 엔진:** AutoJs6 내장 Mozilla Rhino JavaScript 엔진 (AutoJs6 6.x 기준)
* **문법 수준:** AutoJs6 버전 간 호환성을 위해 `main.js` 및 `src/**` 코드는 **ES5 및 기본 ES6(`let`, `const`, 화살표 함수, 템플릿 리터럴)** 수준을 유지한다.
* **금지 API (런타임 코드):** 브라우저 전용 API(`window`, `document`, `fetch`) 및 Node.js 전용 내장 모듈(`fs`, `path`, Node `http` 등)은 사용하지 않는다.
* **모듈 시스템:** CommonJS (`module.exports = ...`, `const x = require('./...')`) 방식만 사용한다.
* **엔진 및 스레드 분리 (필수):**
  * `"ui";` 선언이 있는 설정 액티비티(`main.js`)에서 플로팅 창을 직접 띄우면 설정 화면을 닫을 때 엔진이 함께 종료되므로, **설정 UI(`main.js`)와 백그라운드 플로팅 서비스(`src/ui/floating_service.js`)를 `engines.execScriptFile()`로 별도 스크립트 엔진으로 분리**한다.
  * `floating_service.js`는 중복 실행 방지(싱글톤 체크)와 `timers.keepAlive()`로 상주하며, `main.js`와는 `events.broadcast` 및 `storages`로 통신한다.
  * `"ui";` 메인 UI 스레드에서 네트워크 통신(`http.request`), 블로킹 대기(`sleep`, `waitFor`), 접근성 조작을 실행하면 ANR 또는 예외가 발생하므로, 모든 매크로 실행과 Gemini API 호출은 `threads.start(...)` 워커 스레드 내부에서 수행하고 UI 갱신만 `ui.run(...)`으로 감싼다.

### 2.2 Android 13~16 권한 및 플러그인 호환성
* **필수 권한 체크 및 유도 (`main.js`):**
  * **접근성 서비스 (Accessibility):** Android 13+ 사이드로드 APK 환경에서 시스템이 접근성을 차단할 수 있으므로 **"제한된 설정 허용"** 안내를 포함한다.
  * **다른 앱 위에 표시 (Overlay):** 플로팅 컨트롤러 및 승인 다이얼로그 표시.
  * **배터리 최적화 제외 (Doze 예외):** 백그라운드 플로팅 엔진 및 접근성 서비스 강제 종료 방지.
* **선택 권한 (온디맨드):**
  * **화면 캡처 (MediaProjection):** Android 14+에서는 세션마다 시스템 확인 팝업("단일 앱" / "전체 화면")이 표시되므로, 앱 시작 시 강제 요청하지 않고 Vision 폴백이 필요할 때 온디맨드로 요청한다. 거부 또는 실패 시 자동으로 UI 트리 전용 모드로 폴백한다.
* **OpenCV 플러그인 비의존 설계:**
  * 최신 AutoJs6에서는 OpenCV 기반 기능이 별도 플러그인으로 분리될 수 있으므로, 이미지 리사이징 및 JPEG 압축은 안드로이드 기본 `android.graphics.Bitmap.createScaledBitmap`과 `ByteArrayOutputStream`을 직접 사용해 추가 플러그인 설치 없이 동작하도록 구현한다.

### 2.3 외부 연동 및 보안 원칙
* **LLM API:** Google Gemini REST API (`v1beta/models/{model}:generateContent`)
  * 기본 탐색/판단 모델: `gemini-2.5-flash` (저지연, 멀티모달, Structured JSON 스키마 출력 지원)
  * 복잡한 워크플로우/매크로 컴파일 모델(선택): `gemini-2.5-pro`
  * **인증 헤더:** API 키는 URL 쿼리(`?key=...`)에 넣지 않고 **`x-goog-api-key` HTTP 헤더**로 전송하여 로그·스택트레이스 노출을 차단한다.
  * **지연·안정성 튜닝:** `generationConfig.thinkingConfig`(예: 탐색 스텝 `thinkingBudget` 축소 또는 `0`) 설정 지원, HTTP 타임아웃 명시(30~60초), `429`/`5xx` 지수 백오프 재시도 적용.
* **민감 정보 분리 및 보호 (Public Repo 대응):**
  * Gemini API Key, 개인 프리셋, 실행 로그, 실제 기기 UI 덤프·스크린샷은 코드나 Git 추적 파일에 절대 포함하지 않는다.
  * 모든 민감 설정은 기기 로컬 저장소 `storages.create("autojs_macro_secrets")`에만 보관한다.
  * 외부 API로 화면 데이터를 전송하기 전 계좌번호·카드번호·전화번호 등을 치환하는 **PII 마스킹 옵션**과 금융·인증서 앱 자동 차단 목록(blocklist)을 제공한다.
  * Rhino 엔진은 Java 클래스에 직접 접근 가능하므로, **외부 입력(LLM 응답, 화면 텍스트)을 `eval()` 또는 `new Function()`으로 절대 실행하지 않는다.**

### 2.4 `project.json` 매니페스트 규격
AutoJs6에서 프로젝트 폴더 단위로 로드하거나 단독 APK로 패키징할 수 있도록 루트에 `project.json`을 둔다.

* 필수 필드: `name`, `main` (`"main.js"`), `packageName`, `versionName`, `versionCode`, `launchConfig`
* `ignore` 필드: PC 테스트·문서·임시 디렉토리(`tests`, `docs`, `node_modules`, `.git`, `.worktrees`, `logs`, `dumps`, `captures`)를 명시해 기기 배포 및 APK 패키징에서 제외한다.

---

## 3. 시스템 아키텍처

핵심 순수 로직(**Core**)과 AutoJs6 기기 API(**Host Adapter**)를 분리하여, PC(Node.js) 환경에서 자동 단위 테스트가 가능하도록 구성한다.

```mermaid
flowchart TD
    User["사용자 (자연어 명령 / 저장 매크로 실행)"] --> MainUI["메인 설정 앱 UI (main.js, ui 엔진)"]
    User --> FloatSvc["플로팅 서비스 (floating_service.js, 독립 백그라운드 엔진)"]

    MainUI -- "engines.execScriptFile / events.broadcast" --> FloatSvc
    MainUI --> ConfigStore["로컬 보안 저장소 (storages API)"]
    MainUI --> MacroRepo["매크로 저장소 (JSON Files)"]

    FloatSvc --> FloatUI["플로팅 컨트롤러 & 승인 UI (floating_panel / confirm_dialog)"]
    FloatUI --> Orchestrator["실행 오케스트레이터 (Worker Thread + CancellationToken)"]

    Orchestrator --> ModeCheck{"실행 모드?"}
    ModeCheck -- "신규 명령 (Agent Mode)" --> AgentRunner["AI 탐색 러너 (Observe-Settle-Think-Act)"]
    ModeCheck -- "저장 매크로 (Replay Mode)" --> MacroPlayer["고속 매크로 플레이어"]

    MacroPlayer -- "예외 / 요소 미발견 시 (ai_heal)" --> AgentRunner
    AgentRunner <--> Gemini["Gemini API Client (x-goog-api-key, Structured JSON)"]
    AgentRunner -- "성공 경로 컴파일 (nodeIndex 제거)" --> MacroCompiler["매크로 컴파일러 (macro_compiler.js)"]
    MacroCompiler --> MacroRepo

    AgentRunner --> Primitives["범용 액션 도구함 (Primitives)"]
    MacroPlayer --> Primitives

    Primitives --> Perception["화면 인식기 (UI Tree Dumper + PII Masking + Vision)"]
    Primitives --> Waiter["상태/딜레이 검증기 (Screen Settle + Early-Exit)"]
    Primitives --> ScrollEng["내부 스크롤 엔진 (수집 & 역추적 입력 & 합계 검증)"]
    Primitives --> Compute["화이트리스트 연산 엔진 (compute_sandbox.js)"]
    Primitives --> Safety["안전장치 (CancellationToken / 민감 브레이크 / Stop-before-pay)"]
    Primitives --> Adapter["AutoJs6 Host Adapter (Mock 교체 가능)"]
    Orchestrator --> Logger["로컬 트레이스 로거 (PII 마스킹 / 용량 순환)"]
```

---

## 4. 디렉토리 구조

```text
autojs-macro/
├── project.json                    # AutoJs6 프로젝트 매니페스트 (진입점: main.js, ignore 목록 포함)
├── main.js                         # 메인 설정 UI (권한·제한된설정·배터리 안내, API 키, 매크로 목록, 서비스 시작)
├── AGENTS.md                       # AI 에이전트/개발자 Git 워크플로우 및 개발 규칙
├── LICENSE                         # MIT License
├── README.md                       # 설치 및 사용 가이드
├── .gitignore                      # 비밀정보, 빌드 산출물, 덤프/로그, 워크트리 제외 규칙
├── docs/
│   └── MVP_DESIGN.md               # 본 설계 문서
├── src/
│   ├── config/
│   │   └── settings.js             # storages 기반 API Key, 모델, thinkingConfig, 차단 앱, Stop-before-pay 설정
│   ├── adapters/
│   │   └── autojs_adapter.js       # AutoJs6 전역 API 래퍼 (접근성/제스처/HTTP/캡처/저장소 추상화)
│   ├── ui/
│   │   ├── floating_service.js     # 독립 백그라운드 엔진 진입점 (싱글톤 체크, keepAlive, broadcast 수신)
│   │   ├── floating_panel.js       # 플로팅 버튼 + 미니바(비포커스 전환) + 명령 입력창 + 긴급정지(STOP)
│   │   └── confirm_dialog.js       # 민감 액션 승인 오버레이 및 수동 최종 확인(Stop-before-pay) 안내 UI
│   ├── perception/
│   │   ├── ui_dumper.js            # 자기 패키지 제외 트리 순회, 경량 JSON 압축, 구조 해시, PII 마스킹
│   │   └── vision_capture.js       # 온디맨드 캡처, 오버레이 일시 숨김, Bitmap 기반 무-OpenCV 리사이즈, FLAG_SECURE 폴백
│   ├── primitives/
│   │   ├── waiter.js               # 상태바 제외 화면 안정화 대기, expectedSelector 조기 종료, 사전/사후 조건 검증
│   │   ├── actions.js              # 클릭(노드->부모->좌표 폴백), 다단계 입력(setText->검증->ACTION_PASTE), IME 닫기, back/swipe
│   │   ├── scroll_engine.js        # scrollToTop, 복합키 수집, 전체 스냅샷 종료 판별, overlap 스와이프, 입력 후 합계 검증
│   │   └── compute_sandbox.js      # 화이트리스트 내장 연산기 전용 (eval 금지, 정수 Water-filling 알고리즘 포함)
│   ├── safety/
│   │   └── guardrails.js           # CancellationToken, 한·영 민감 키워드(text/desc/id) 브레이크, 앱 차단 목록
│   ├── ai/
│   │   ├── gemini_client.js        # x-goog-api-key 헤더, thinkingConfig, 타임아웃/백오프 재시도, Call.cancel() 취소 연동
│   │   ├── schemas.js              # Action DSL & Macro JSON(schemaVersion) 스키마 정의 및 런타임 검증기
│   │   └── prompts.js              # 슬라이딩 윈도우 히스토리 요약, 최신 1스텝 트리 + vars 주입, 컴파일 프롬프트
│   ├── core/
│   │   ├── agent_runner.js         # AI 탐색 루프 (maxSteps, Stuck 감지기, 호출 예산 상한)
│   │   ├── macro_compiler.js       # 성공 트레이스 -> 파라미터화 매크로 변환 (휘발성 nodeIndex 제거)
│   │   └── macro_player.js         # schemaVersion 검증, 변수 바인딩, retry/ai_heal/abort 정책 실행
│   ├── store/
│   │   └── macro_repo.js           # 로컬 기기 폴더 내 매크로 템플릿(.json) CRUD 관리
│   └── utils/
│       └── logger.js               # PII/키 마스킹 및 파일 용량 순환이 적용된 로컬 실행 트레이스 로거
└── tests/                          # PC(Node.js) 단위 테스트 (project.json ignore 대상, 기기 배포 제외)
    ├── compute_sandbox.test.js     # Water-filling 및 엣지 케이스 단위 테스트
    ├── ui_dumper.test.js           # 트리 압축, 해시, PII 마스킹, 자기 패키지 제외 테스트
    ├── scroll_engine.test.js       # Mock UI 트리 기반 중복제거·동명이인·종료 판별 시뮬레이션 테스트
    ├── schemas_and_compiler.test.js # DSL 검증 및 nodeIndex 제거 컴파일 테스트
    └── macro_player.test.js        # 상태 머신, Stuck 감지, Self-Healing 폴백 테스트
```

---

## 5. 핵심 모듈 상세 설계

### 5.1 화면 인식 최적화 (`ui_dumper.js` & `vision_capture.js`)
안드로이드 원본 접근성 트리는 불필요한 중첩 레이아웃이 많아 그대로 LLM에 보내면 토큰 낭비와 속도 저하가 발생하며, 플로팅 오버레이 자체가 트리에 섞이는 문제가 생길 수 있다.

* **자기 패키지명 윈도우 제외:** `ui_dumper.js`는 AutoJs6 자기 패키지명(`context.getPackageName()`)에 속한 오버레이 윈도우를 명시적으로 제외하고, 실제 대상 앱 윈도우만 덤프한다.
* **경량 트리 압축:** `text`, `desc`(contentDescription), `id`가 존재하거나 `clickable`, `editable`, `scrollable`, `checkable` 중 하나라도 `true`인 의미 있는 노드만 추출한다.
* **임시 인덱스 및 좌표 부여:** 추출된 각 요소에 현재 스텝 전용 번호(`nodeIndex: 1, 2, ...`)와 화면 좌표(`bounds: [left, top, right, bottom]`)를 부여한다.
* **계층 관계 보존:** 리스트의 한 줄(Row) 안에 `[이름]`, `[부서/보조정보]`, `[현재 잔액]`, `[금액 입력창]`이 함께 묶여 있음을 파악할 수 있도록 부모-자식 그룹 구조는 유지한다.
* **PII 마스킹 (전송 전 보호):** 설정 활성화 시 계좌번호, 카드번호, 주민/전화번호 패턴을 `[MASKED_ACCOUNT]` 등으로 치환한 뒤 LLM에 전달한다.
* **멀티모달 온디맨드 폴백 (`vision_capture.js`):**
  * 커스텀 캔버스 뷰이거나 접근성 텍스트가 비어 있는 경우에만 화면 캡처를 사용한다.
  * 캡처 직전에는 플로팅 오버레이를 잠시 숨기고(`View.INVISIBLE`), 캡처 완료 즉시 복원하여 화면 가림을 방지한다.
  * OpenCV 플러그인 없이 `android.graphics.Bitmap.createScaledBitmap()`(가로 최대 720px)과 `ByteArrayOutputStream`(JPEG 압축)으로 경량 Base64를 생성한다.
  * `FLAG_SECURE` 화면이거나 사용자가 MediaProjection 권한을 거부한 경우 즉시 UI 트리 전용 모드로 폴백한다.

### 5.2 화면 딜레이 및 진입 조건 검증 (`waiter.js`)
네트워크 로딩이나 화면 전환 애니메이션 도중 성급하게 터치하는 문제를 막되, 시계·배너 같은 동적 UI 때문에 불필요하게 타임아웃까지 대기하지 않도록 **조기 종료(early-exit) 지원 이중 검증**을 적용한다.

1. **화면 안정화 대기 (`waitForScreenSettle`):**
   * 직전 액션 수행 후 `250ms` 간격으로 대상 앱 UI 트리의 **구조 중심 해시**(상태바/시스템 UI 제외, 노드 수 + 주요 상호작용 요소 텍스트/좌표 요약)를 비교한다.
   * 로딩 인디케이터(`ProgressBar` 등)가 없고 연속 2회 이상 동일한 상태가 유지되면 렌더링 완료로 판정한다(기본 최대 타임아웃 8초, 최소 안정화 옵션 `minSettleMs` 지원).
   * **동적 요소 조기 종료:** 화면에 초 단위 타이머·회전 배너 등이 있어 전체 해시가 계속 변하더라도, `expectedSelector`가 지정된 경우 해당 목표 요소가 출현하고 그 좌표(`bounds`)가 연속 2회 안정되면 즉시 통과한다.
2. **사전/사후 조건 검증 (`preCondition` / `postCondition`):**
   * 각 Task는 실행 전 목표 요소 존재 및 활성화 여부를 확인하고, 실행 후 기대한 변화(입력값 반영, 다음 화면 타이틀 출현 등)가 일어났는지 검증한다. 실패 시 정책에 따라 재시도하거나 AI 복구 루프를 호출한다.

### 5.3 안전한 범용 액션 및 입력 처리 (`actions.js`)
* **클릭 폴백 (`tap`):** 대상 노드가 `clickable === false`인 경우 상위 클릭 가능 부모 노드를 역탐색해 클릭하고, 이마저 실패하면 `bounds` 중심 좌표 탭으로 폴백한다.
* **다단계 텍스트 입력 (`input`):** React Native, Flutter, WebView, 커스텀 키패드 앱에서는 `node.setText()`만으로 내부 state(`onChange`/`TextWatcher`)가 갱신되지 않는 경우가 많다.
  1. 입력창 포커스(`click` / `ACTION_FOCUS`) 및 필요 시 기존 내용 삭제(`clearFirst`).
  2. 1차 시도: `node.setText(value)` 호출 후 노드 텍스트가 기대값으로 반영되었는지 검증.
  3. 2차 폴백: 반영되지 않았거나 커스텀 입력창인 경우 클립보드 붙여넣기(`ACTION_PASTE`) 또는 키 이벤트 폴백 수행(기존 클립보드 값은 가능 시 복원).
  4. **소프트 키보드(IME) 대응:** 입력 후 키보드가 하단 영역을 가려 다음 스크롤/버튼 탐색을 방해하지 않도록 `dismissKeyboard` 옵션(`back()` 또는 포커스 해제)과 동적 `bounds` 재조회를 지원한다.

### 5.4 내부 스크롤(Inner Scroll) 수집 및 입력 엔진 (`scroll_engine.js`)
참여자 목록 등이 한 화면을 넘어가는 경우 매번 AI API를 왕복 호출하면 느리고 비용이 크므로, **고수준 내장 프리미티브**로 기기에서 고속·결정적으로 처리한다.

```mermaid
sequenceDiagram
    participant Orchestrator as 오케스트레이터
    participant Scroll as scroll_engine.js
    participant UI as 대상 앱 (내부 리스트)
    participant Compute as compute_sandbox.js

    Orchestrator->>Scroll: 1. scanScrollList(컨테이너, 복합키 규칙, 목표인원)
    Scroll->>UI: 필요 시 scrollToTop()으로 최상단 정렬
    loop 가시 행 스냅샷 2회 연속 동일 또는 목표 인원 수집 완료까지
        Scroll->>UI: 컨테이너 및 가시 행 UiObject 새로 조회 (Stale 방지)
        Scroll->>UI: 행(Row)에서 {복합키(이름+보조식별자), 잔액} 파싱
        Scroll->>Scroll: Map 병합 (동명이인 충돌 방지 및 중복 제거)
        Scroll->>UI: container.scrollForward() (실패 시 영역 내 70%->30% swipe)
        Scroll->>UI: waitForScreenSettle()
    end
    Scroll-->>Orchestrator: 전체 참여자 잔액 Map 반환

    Orchestrator->>Compute: 2. water_fill_equalize 정수 정산 계산
    Compute-->>Orchestrator: 참여자별 입력할 결제 금액 Map 반환

    Orchestrator->>Scroll: 3. applyScrollInputs(컨테이너, 금액 Map, 총합 검증 셀렉터)
    loop 미입력 인원이 0명이 될 때까지
        Scroll->>UI: 현재 화면 가시 대상자 입력칸에 다단계 입력 (+ 필요 시 IME 닫기)
        Scroll->>UI: container.scrollBackward() (또는 30%->70% swipe)
        Scroll->>UI: waitForScreenSettle()
    end
    Scroll->>UI: 앱 표시 총 입력 합계 텍스트와 목표 총액 T 일치 검증
    Scroll-->>Orchestrator: 전원 입력 완료 및 검증 결과 반환
```

* **스캔 시작 위치 보정:** 리스트 중간에서 시작할 수 있으므로 기본으로 `scrollToTop`을 선행하거나(옵션화), 아래 끝 도달 후 누락 인원이 있으면 역방향 스캔을 수행한다.
* **복합 식별 키(Composite Key):** 이름 단독 키는 동명이인 덮어쓰기 위험이 있으므로 `itemRule.keyFields`(예: `["name", "dept"]` 또는 행 내 보조 텍스트 조합)를 지원하고, 동일 키 충돌 감지 시 경고/중단 처리한다.
* **정확한 스크롤 종료 판별:** 마지막 1행만 비교하는 대신 **현재 화면에 보이는 전체 행 키 목록 스냅샷이 연속 2회 완전히 동일할 때** 리스트 끝으로 판정한다(`maxScrolls = 20` 상한).
* **Overlap 확보 부분 제스처 폴백:** `scrollForward()`가 동작하지 않으면 컨테이너 `bounds` 중심 X좌표에서 높이 **70% → 30%**(40% 이동)로 드래그하여 이전 화면과 충분한 겹침(overlap)을 유지해 행 누락을 방지한다.
* **Stale Node 방지:** `RecyclerView`는 스크롤 즉시 기존 `UiObject` 참조가 무효화되므로, 매 루프마다 컨테이너와 행 노드를 새로 조회한다.
* **최종 합계 검증:** `applyScrollInputs` 완료 후 앱 화면에 총 입력 합계 표시 요소(`totalSummarySelector`)가 지정되어 있다면 실제 표시 합계와 목표 총액 $T$가 일치하는지 검증한다.

### 5.5 Action DSL 및 매크로 컴파일 규격 (`schemas.js`, `macro_compiler.js`)

AI가 즉석에서 실행하거나 로컬에 매크로로 저장할 때 사용하는 표준 액션 타입은 다음과 같다.

| Action Type | 주요 파라미터 | 설명 |
| :--- | :--- | :--- |
| `launch_app` | `appName` 또는 `packageName` | 대상 앱 실행 후 메인 화면 로드 대기 |
| `tap` | `selector` (`id`, `text`, `desc`, `nodeIndex`) | 요소 탐색 후 클릭 (부모 역탐색 및 좌표 폴백) |
| `input` | `selector`, `value`, `clearFirst`, `dismissKeyboard` | 다단계 텍스트 입력 (`{{변수명}}` 바인딩 지원) |
| `back` | `count` (기본 1) | 안드로이드 뒤로가기 (팝업/키보드/이전 화면 복귀) |
| `swipe` | `direction` 또는 `from`/`to`, `containerSelector` | 일반 화면 스크롤 및 스와이프 |
| `wait_for` | `selector`, `timeoutMs` | 특정 요소 출현 및 좌표 안정화까지 대기 |
| `assert` | `selector`, `expectedText` / `operator` | 화면 상태·합계 금액 등 조건 단언 검증 |
| `scan_scroll_list` | `containerSelector`, `itemRule`, `scrollToTop`, `saveAs` | 내부 스크롤을 끝까지 스캔해 복합키-값 Map을 `saveAs`에 저장 |
| `compute` | `expressionType`, `inputVars`, `params`, `saveAs` | **화이트리스트 내장 연산기** 실행 후 결과 저장 (**임의 JS 실행 금지**) |
| `apply_scroll_inputs` | `containerSelector`, `dataVar`, `inputRule`, `totalSummarySelector` | 스크롤을 이동하며 행별 입력 후 합계 일치 여부 검증 |
| `ask_user` | `promptMessage`, `fields` | 총액·참여자 명단 등 필수 파라미터가 부족할 때 사용자 입력 요청 |
| `confirm_user` | `summaryMessage`, `stopBeforeFinalTap` | **필수 안전장치:** 최종 결제/전송 직전 요약 표시 및 사용자 승인 대기 |
| `finish` | `resultMessage` | 매크로 정상 종료 및 결과 토스트/로그 출력 |

* **휘발성 `nodeIndex` 컴파일 금지 규칙 (`macro_compiler.js`):**
  * AI 탐색 중 선택한 `nodeIndex`는 화면 상태·스크롤·기기 해상도에 따라 매번 달라지는 임시 값이다.
  * Phase 4에서 성공 로그를 저장 매크로로 컴파일할 때는 **`nodeIndex`를 절대 저장하지 않고**, 실행 시점에 수집한 노드의 안정적 속성(`resourceId`, `text`, `desc`, `className`, 부모/형제 컨텍스트)으로 셀렉터를 정규화한다.
* **매크로 JSON 스키마 규격 (`schemaVersion: 1`):**
  * 최상위 필드: `schemaVersion`, `id`, `name`, `targetPackage`, `params` (파라미터별 `name`, `type`, `required`, `default`), `steps`.
  * 스텝별 제어 필드: `timeoutMs`, `retryPolicy` (`maxRetries`, `delayMs`), `onFailure` (`"retry"` | `"ai_heal"` | `"abort"`).

### 5.6 로컬 연산 엔진 & 식권 정산 알고리즘 (`compute_sandbox.js`)
보안상 `eval()` / `new Function()`을 사용하지 않고, 사전 등록된 **화이트리스트 연산기(`expressionType`)**만 실행한다.

MVP의 첫 번째 실전 검증 시나리오인 **"식권 결제 후 참여자 잔액 균등화 정산 (`water_fill_equalize`)"**은 부동소수점 오차를 없애기 위해 **정수 산술 기반 정렬 $O(N \log N)$ 방식**으로 구현한다.

* **입력:**
  * 참여자 $N$명의 현재 잔액 정수 배열 $B_1, B_2, \dots, B_N$
  * 총 결제 금액 정수 $T \ge 0$, 최소 금액 단위 정수 $U \ge 1$ (예: 1원, 10원, 100원)
  * 선택 제약: `unitRemainderPolicy` (`"error"` | `"fallback_unit_1"` | `"assign_last"`), `minPay` (기본 `0`), `maxPayPerUser` (기본 `null`)
* **알고리즘 단계:**
  1. **사전 검증:**
     * 각 참여자의 실제 부담 가능 상한 $C_i = \min(B_i, \text{maxPayPerUser})$를 계산하고 $\sum_{i=1}^{N} C_i < T$이면 잔액/한도 부족 에러를 반환한다.
     * $T \bmod U \ne 0$인 경우 `unitRemainderPolicy`에 따라 에러 반환(기본값) 또는 $U=1$ 자동 폴백 등을 결정적으로 처리한다.
  2. **정수 수위(Water-level) 계산 ($O(N \log N)$):**
     * 참여자를 잔액 $B_i$ 내림차순으로 정렬하고, 상위 $k$명이 자신의 잔액에서 얼마씩 차감해야 총합 $T$에 도달하는지 **정수 누적합**으로 계산한다.
     * 정확히 $T$를 채우는 구간에서 목표 공통 잔액의 정수 몫 $L_q$와 나머지 $L_r$을 구한다(실수 이진 탐색 오차 및 무한루프 원천 차단).
  3. **단위 $U$ 내림 및 안전한 자투리 배분:**
     * 각 참여자의 기본 결제액 $P_i = \lfloor \max(0, \min(C_i, B_i - L_q)) / U \rfloor \cdot U$를 계산한다.
     * 남은 차액 $R = T - \sum_{i=1}^{N} P_i$를 $U$ 단위로 분할하여 배분하되, **반드시 $P_i + U \le C_i$ (즉 잔액 및 개인 한도 초과 금지) 조건을 만족하는 참여자 중에서만** 결제 후 남는 잔액 $(B_i - P_i)$이 가장 큰 순서대로 $+U$씩 배분한다.
     * 최종 불변식 검증: 모든 $i$에 대해 $0 \le P_i \le C_i \le B_i$이고 $\sum_{i=1}^{N} P_i = T$임을 어설션으로 확인한 뒤 반환한다.

### 5.7 AI 에이전트 루프 & Gemini API 제어 (`agent_runner.js`, `gemini_client.js`)
* **루프 가드레일 (무한루프·비용 폭주 방지):**
  * `maxSteps` 상한 (기본 25스텝, 설정 가능) 및 단일 실행당 최대 API 호출 예산(`maxApiCalls`)을 강제한다.
  * **Stuck Loop 감지기:** 직전 3스텝 연속으로 `(화면 구조 해시 + 실행 액션)`이 동일하거나 화면 변화가 전혀 없으면, 모델에 "이전 시도 무효" 피드백을 주입해 전략을 바꾸도록 유도하고 2회 연속 복구 실패 시 안전하게 중단한다.
* **컨텍스트 슬라이딩 윈도우 (`prompts.js`):**
  * 과거 스텝의 전체 UI 트리를 누적하면 토큰과 응답 지연이 급격히 늘어나므로, **과거 스텝은 1~2줄 압축 요약(액션 + 결과)만 유지**한다.
  * **전체 UI 트리(및 필요 시 스크린샷)는 최신 1스텝만 첨부**하고, 현재까지 수집·계산된 세션 변수(`vars` 키 및 요약)를 명시적으로 프롬프트에 주입한다.
* **Gemini API 안정성 (`gemini_client.js`):**
  * `x-goog-api-key` 헤더 사용, `responseMimeType: "application/json"` + `responseSchema` 강제.
  * `generationConfig.thinkingConfig` 설정 가능(단순 탐색 스텝에서 응답 지연 단축).
  * 요청 타임아웃(기본 45초), `429`/`5xx`/일시적 네트워크 오류 시 지수 백오프 재시도(최대 3회), `CancellationToken`과 연동해 긴급 정지 시 진행 중인 OkHttp `Call.cancel()` 즉시 호출.

### 5.8 안전장치 (`guardrails.js`, `confirm_dialog.js`)
1. **안전한 상시 긴급 정지 (Safe Cancel):**
   * 플로팅 미니바에 빨간색 `[■ 정지]` 버튼을 항상 유지한다.
   * 정지 시 `threads.shutDownAll()`로 플로팅 서비스 전체를 죽이지 않고, 공유 **`CancellationToken.cancel()` + 진행 중 HTTP `Call.cancel()` + 대상 `workerThread.interrupt()`** 조합으로 작업 워커만 즉시 중단하여 플로팅 패널은 살아남고 상태를 즉시 표시한다.
2. **플로팅 포커스 분리:**
   * 명령 입력이 끝나고 매크로 실행이 시작되면 플로팅 패널을 **비포커스 미니바(`FLAG_NOT_FOCUSABLE`)로 축소**해 대상 앱 터치·입력 및 접근성 트리 조회를 방해하지 않도록 한다.
3. **다층 민감 액션 브레이크:**
   * 엔진 레벨에서 모든 `tap` 대상의 `text`, `desc`, `id`를 대소문자 무시로 검사한다.
   * 기본 민감 키워드(한·영): `결제`, `송금`, `이체`, `구매`, `삭제`, `승인`, `충전`, `출금`, `pay`, `send`, `transfer`, `purchase`, `delete`, `confirm`, `submit`, `approve` + 사용자 커스텀 키워드 및 차단 앱 목록(blocklist).
   * 감지 시 자동 실행을 강제 일시정지하고 승인 오버레이를 띄운다(자동 승인 타이머 금지 — 반드시 사용자의 명시적 탭 필요).
4. **수동 최종 확인 모드 (`Stop-before-pay`, 기본 활성화):**
   * `confirm_user` 또는 최종 결제 버튼 감지 시 매크로가 직접 결제 버튼을 누르지 않고 직전 화면에서 요약만 띄운 채 종료(또는 사용자의 명시적 승인 후에만 1회 실행)하는 안전 모드를 기본값으로 제공한다.

---

## 6. 테스트 및 디버깅 전략

안드로이드 실기기에서만 디버깅하면 개발 속도가 크게 떨어지므로, **PC(Node.js) 오프라인 자동 검증**과 **기기 로컬 진단 도구**를 함께 구축한다.

* **Core / Adapter 계층 분리:**
  * `compute_sandbox.js`, `ui_dumper.js`(트리 압축·해시·PII 마스킹 순수 함수), `schemas.js`, `scroll_engine.js`(수집·중복제거·종료판별·매핑 코어), `macro_compiler.js`, `macro_player.js`(상태 머신), `guardrails.js`는 `autojs_adapter` 의존성 주입 구조로 작성한다.
  * PC 환경에서 Node.js 내장 테스트 러너(`node --test`)로 정산 엣지 케이스, Mock UI 트리 기반 스크롤/동명이인/Stuck 감지/Self-Healing 시뮬레이션을 매 커밋 전 자동 실행한다.
* **로컬 실행 트레이스 로거 (`src/utils/logger.js`):**
  * 기기 내 `logs/` 경로에 스텝별 타임스탬프, 화면 해시, 실행 액션, 소요 시간, 오류 메시지를 JSONL 형태로 기록한다.
  * 기록 전 API 키 및 PII 패턴을 자동 마스킹하며, 파일 크기/개수 상한을 두어 용량 순환(rotation)을 수행한다.

---

## 7. 단계별 구현 로드맵 (Implementation Plan)

각 Phase는 [AGENTS.md](../AGENTS.md)의 `devel` 워크플로우에 따라 기능 브랜치/워크트리에서 구현·검증 후 `devel`에 병합한다.

### Phase 1: 프로젝트 뼈대, 분리된 플로팅 서비스 및 화면 진단 도구
* `project.json`, `main.js` 설정 UI 구현 (접근성 + Android 13+ 제한된 설정 안내, 오버레이, 배터리 최적화 제외 체크)
* `settings.js`, `autojs_adapter.js`, `logger.js`, `guardrails.js`(`CancellationToken`) 구축
* `floating_service.js`(독립 백그라운드 엔진, 싱글톤/broadcast) + `floating_panel.js`(비포커스 미니바 + 안전 긴급 정지) 구현
* `ui_dumper.js`(자기 패키지 제외, PII 마스킹, 구조 해시)와 `waiter.js`(조기 종료 지원) 구현 및 단위 테스트 → 임의 앱 위에서 **[현재 화면 분석 덤프 보기]** 검증

### Phase 2: 범용 액션, 내부 스크롤 및 정수 연산 엔진
* `actions.js` 구현 (클릭 폴백, 다단계 입력 `setText`→검증→`ACTION_PASTE`, IME 키보드 대응, `back`/`swipe`)
* `scroll_engine.js` 구현 (`scrollToTop`, 복합키 동명이인 방지, 전체 스냅샷 종료 판별, overlap 스와이프, Stale Node 재조회, 입력 후 총합 검증) 및 Mock 단위 테스트
* `compute_sandbox.js` 화이트리스트 연산기 및 정수 기반 Water-filling(`water_fill_equalize`) 알고리즘 구현 + 전체 엣지 케이스 단위 테스트

### Phase 3: Gemini API 연동, 안전장치 및 실시간 AI 에이전트 루프
* `gemini_client.js`(`x-goog-api-key`, `thinkingConfig`, 타임아웃/백오프 재시도, `Call.cancel()`) 및 `vision_capture.js`(온디맨드 캡처, 오버레이 숨김, Bitmap 무-OpenCV 리사이즈, `FLAG_SECURE` 폴백) 구현
* `schemas.js`, `prompts.js`(슬라이딩 윈도우), `agent_runner.js`(`maxSteps`, Stuck 감지기, 예산 상한) 구현 및 Mock 시뮬레이션 테스트
* `confirm_dialog.js` + 다층 민감 액션 브레이크 + `Stop-before-pay` 기본 모드 연동 → 식권 앱 등 실제 화면 조작 End-to-End 검증

### Phase 4: 매크로 컴파일·파라미터화 및 고속 재생(Replay)
* `macro_compiler.js` 구현 (성공 실행 트레이스 → `schemaVersion: 1` 파라미터화 매크로 JSON 변환, 휘발성 `nodeIndex` 제거 및 안정 셀렉터 정규화)
* `macro_repo.js` 및 `macro_player.js` 구현 (로컬 고속 재생, 스텝별 `retry`/`ai_heal`/`abort` 정책, 예외 시 `agent_runner` 단발 복구) + 단위 테스트 및 실기기 검증
