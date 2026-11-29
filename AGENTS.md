# AGENTS.md

이 문서는 `autojs-macro` 저장소에서 작업하는 AI 에이전트와 개발자가 따라야 할 기본 작업 규칙과 완료 기준을 정의합니다.

---

## 1. 기본 Git 작업 워크플로우 (작업 완료 기준)

별도의 지시가 없는 한 **모든 작업은 아래 절차를 기본으로 따릅니다.**
**최신 `devel` 브랜치에서 작업 브랜치 또는 워크트리를 분기해 작업한 뒤, 최종 변경 사항을 `devel`에 병합하고 작업 브랜치와 워크트리를 정리한 상태가 '작업 완료' 기준**입니다.

### 1.1 작업 시작 전: 최신 `devel` 동기화
1. 원격 저장소에서 `devel` 브랜치를 최신 상태로 가져옵니다. (단일 브랜치 클론 환경일 수 있으므로 `devel`을 명시적으로 fetch합니다.)
   ```bash
   git fetch origin devel
   ```
   필요 시 전체 브랜치 refspec을 설정할 수 있습니다.
   ```bash
   git config remote.origin.fetch '+refs/heads/*:refs/remotes/origin/*'
   git fetch origin
   ```
2. `devel` 브랜치로 이동하여 최신 상태로 반영합니다.
   ```bash
   git checkout devel
   git pull --ff-only origin devel
   ```
   > 원격에 `devel` 브랜치가 아직 존재하지 않는 최초 초기화 단계라면 `main` 브랜치에서 `devel`을 생성합니다.

### 1.2 작업 공간 분기: 브랜치 또는 워크트리 생성
* `devel` 및 `main` 브랜치에서 직접 작업하거나 직접 커밋하지 않습니다.
* 반드시 최신 `devel`을 기준으로 작업용 브랜치 또는 별도 Git 워크트리(worktree)를 생성합니다.
* 브랜치 네이밍 규칙:
  * `feat/<short-name>`: 신규 기능 구현
  * `fix/<short-name>`: 버그 수정
  * `refactor/<short-name>`: 리팩토링
  * `docs/<short-name>`: 문서 작성 및 수정
  * `test/<short-name>`: 테스트 추가 및 보강
  * `chore/<short-name>`: 설정, 빌드, 잡무
* 워크트리 생성 예시 (저장소 외부 형제 디렉토리 또는 `.worktrees/` 하위 권장):
  ```bash
  git worktree add -b feat/<short-name> ../autojs-macro-wt-<short-name> devel
  ```
* 일반 브랜치 생성 예시:
  ```bash
  git checkout -b feat/<short-name> devel
  ```

### 1.3 구현, 검증 및 커밋
* 작업 브랜치/워크트리에서 코드를 작성하고 가능한 검증(문법 체크, 단위 테스트, 정적 분석 등)을 수행합니다.
* 커밋 전 `git status`와 `git diff`로 민감 정보(API 키, 개인 데이터, 기기 덤프, 임시 파일)가 포함되지 않았는지 반드시 확인합니다.
* 커밋 메시지는 Conventional Commits 형식(`feat:`, `fix:`, `docs:`, `refactor:`, `test:`, `chore:`)을 권장합니다.

### 1.4 `devel` 병합 및 동기화
1. 병합 직전 `devel`에 신규 커밋이 추가되었는지 확인하고, 충돌이 있으면 작업 브랜치에서 먼저 해결합니다.
2. `devel` 브랜치로 전환하여 **fast-forward 병합을 우선**합니다. 불필요하게 `--no-ff` 머지 커밋을 만들지 않으며, fast-forward가 불가능한 경우에만 일반 병합(`git merge <work-branch>`)을 사용합니다.
   ```bash
   git checkout devel
   git merge --ff-only <work-branch>
   ```
3. 원격 저장소 푸시가 가능하고 별도 보류 지시가 없다면 `devel`을 원격에 반영합니다.
   ```bash
   git push origin devel
   ```
4. **푸시 권한·인증·네트워크 문제 등으로 `git push`가 실패하거나 응답 없이 멈추면 억지로 재시도하거나 우회하지 말고 즉시 중단한 뒤**, 로컬 `devel` 병합 완료 상태로 두고 사용자에게 원인과 푸시 필요 사항을 보고합니다.

### 1.5 브랜치 및 워크트리 정리 (필수 완료 조건)
병합이 완료되면 작업에 사용한 임시 워크트리와 브랜치를 반드시 정리합니다.

1. 워크트리를 사용한 경우 제거 및 정리:
   ```bash
   git worktree remove <worktree-path>
   git worktree prune
   ```
2. 병합 완료된 로컬 작업 브랜치 삭제:
   ```bash
   git branch -d <work-branch>
   ```
   (작업 브랜치를 원격에도 임시 푸시했다면 `git push origin --delete <work-branch>`로 함께 정리합니다.)
3. 최종 상태 확인:
   ```bash
   git status
   git branch -a
   git worktree list
   ```
   * 현재 체크아웃된 브랜치가 `devel`이고 작업 트리가 깨끗하며(`nothing to commit, working tree clean`),
   * 병합이 끝난 작업 브랜치와 워크트리가 모두 정리된 상태여야 작업을 완료로 간주합니다.

### 1.6 Git 보호 규칙
* 별도의 명시적 지시 없이 `main` 브랜치에 직접 커밋·병합·푸시하지 않습니다.
* `--force` 푸시나 공유 브랜치 히스토리를 파괴하는 작업(`reset --hard`, `rebase` 후 강제 푸시 등)은 금지합니다.

---

## 2. AutoJs6 / Rhino 개발 규칙

이 프로젝트의 실행 대상은 **Android + AutoJs6 (Mozilla Rhino JS 엔진)**입니다.

* **JS 문법 호환성:** AutoJs6 버전 간 호환성을 위해 `src/` 및 진입 스크립트(`main.js` 등)는 **ES5 및 기본 ES6(`let`, `const`, 화살표 함수, 템플릿 리터럴)** 수준으로 작성합니다.
* **모듈 시스템:** CommonJS (`module.exports`, `require('./...')`)만 사용합니다.
* **런타임 금지 API:** AutoJs6 실행 코드(`main.js`, `src/**`)에서는 브라우저 전용 API(`window`, `document`, `fetch`) 및 Node.js 전용 내장 모듈(`fs`, `path`, Node `http` 등)을 사용하지 않습니다.
* **스레드 분리 준수:** `"ui";` 선언이 있는 메인 UI 스레드에서 네트워크 통신, 블로킹 대기(`sleep`, `waitFor`), 접근성 조작을 실행하지 않습니다. 모든 매크로/API 호출은 워커 스레드(`threads.start`)에서 수행하고 UI 갱신만 `ui.run`으로 감쌉니다.
* **테스트 가능한 구조:** 정산 연산, UI 트리 압축/해시, DSL 검증, 상태 머신 등 핵심 순수 로직은 AutoJs6 전역 API와 분리(어댑터/의존성 주입)하여 PC(Node.js) 환경에서 단위 테스트가 가능하도록 작성합니다.

---

## 3. 보안 및 안전장치 원칙

* **민감 정보 커밋 금지:** Gemini API Key, 개인 프리셋, 실제 기기 화면 덤프/스크린샷, 실행 로그, 로컬 환경 설정은 절대 Git에 커밋하지 않습니다.
* **런타임 비밀 보관:** API 키 및 개인 설정은 기기 로컬 `storages`에만 보관합니다.
* **임의 코드 실행 금지:** Rhino 엔진은 Java/Android 클래스에 직접 접근 가능하므로, LLM 응답이나 화면 텍스트 등 외부 입력을 `eval()` 또는 `new Function()`으로 실행하지 않습니다.
* **민감 액션 보호:** 결제·송금·이체·구매·삭제·승인 등 되돌릴 수 없는 동작 전에는 반드시 사용자 승인 절차를 유지합니다.

---

## 4. 작업 완료 보고 기준

작업 완료 시 사용자에게 아래 항목을 간결하게 보고합니다.
1. 변경된 파일 및 핵심 내용 요약
2. 수행한 검증/테스트 결과
3. `devel` 병합 결과(커밋 해시 및 원격 동기화 여부)와 작업 브랜치·워크트리 정리 완료 확인
