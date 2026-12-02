# Server Manager — 기능·스펙

Windows 우선 **Tauri 2 + React + TypeScript** 데스크톱 앱. SSH 서버를 등록·접속하고, 터미널·파일·로그·Config·AI·SQL Bind를 한 워크스페이스에서 다룹니다.

앱 ID: `com.servermanager.desktop`

관련 문서: [README.md](../README.md)

---

## 1. 기술 스택

| 구분 | 기술 |
|------|------|
| 데스크톱 | Tauri 2 |
| UI | React 19, Vite 8, TypeScript 6, xterm.js, react-resizable-panels, react-window 2 |
| 백엔드 | Rust — russh 0.65, russh-sftp 4, reqwest 0.13, aes-gcm 0.11 |
| 테스트 | Vitest 5 + Testing Library (프론트), `cargo test` (Rust) |
| 데이터 | `%APPDATA%\com.servermanager.desktop\store.json` |

실행 환경: Node 22.12 이상, Rust 1.90 이상 (Windows 우선).

---

## 2. 레이아웃·셸

- **좌측**: 서버 목록 (추가 / 복제 / 검색 / 선택 / 더블클릭 새 터미널 / 우클릭 편집 / 삭제). 각 서버에 연결 상태 점 표시. 서버 미선택 시 하단 **설정 ▾**
  - 복제: 이름 `원래 이름 (복사 n)`, 새 id, 비밀(암호/개인키)은 복사하지 않아 접속 시 새로 입력
  - 선택 직후(600ms) 더블클릭은 터미널을 추가로 만들지 않음. 삭제 확인에는 열린 터미널 수와 로그 수집 중 경고 포함
- **우측**: 선택한 서버의 워크스페이스 (툴바 + 패널). 서버를 바꿔도 다른 서버 워크스페이스는 **언마운트하지 않음** (숨김만)
- **설정 ▾**: **앱 설정** (`.env` 기본 디렉터리, OpenAI 호환 API 프로바이더 관리) / **연결 프로그램 관리** (VS Code·DBeaver 등 실행 파일 경로)
- 다크 테마 셸 (터미널 중심)

### 툴바 (서버 선택 시)

- **새 터미널**
- **Tool ▾**: 로컬 탐색기 / 파일 관리자 / SQL Bind / 결재Tool / 결재INI설명
- **Config** — 원격 설정 파일 패널 (토글)
- **AI** — 서버별 AI 채팅 패널 (토글)
- **로그 ▾**: 로그수집 (수집 중 ●) / 로그 뷰어
- **설정 ▾**: 앱 설정 / 연결 프로그램 관리
- **즐겨찾기**
- **서버 삭제**

오버레이(Config·AI·로그 뷰어·로그수집·파일 관리자)는 서로 배타적으로 열리며, 터미널 SSH 세션은 유지됩니다. 워크스페이스는 `overlay`(`files | logViewer | config | ai | logCollect | null`) 하나로 상태를 관리하고(`src/lib/overlay.ts`), 메뉴는 펼칠 때가 아니라 **항목을 골랐을 때만** 오버레이를 바꿉니다.

메뉴(Tool ▾ / 로그 ▾ / 설정 ▾)는 키보드로 조작합니다: ↓ 로 열기, ↑↓/Home/End 이동, Esc 닫기(버튼으로 포커스 복귀), `role=menu`.

### 전역 단축키

| 키 | 동작 |
|----|------|
| Ctrl+Shift+T | 새 터미널 |
| Ctrl+Shift+W | 현재 패널 닫기 |
| Ctrl+1 ~ 9 | n번째 서버로 전환 (검색 필터가 적용된 목록 순서) |
| Ctrl+Shift+F | 파일 관리자 토글 |
| Ctrl+Shift+L | 로그 뷰어 토글 |
| Esc | 오버레이 닫기 (입력칸이 비어 있을 때. 터미널 포커스에서는 터미널이 받음) |

모달이 열려 있으면 모든 단축키가 비활성입니다. Ctrl+숫자는 입력칸에서 무시됩니다. 소스: `src/lib/shortcuts.ts`, `src/hooks/useGlobalShortcuts.ts`.

### 알림·대화상자·모달

- `window.alert/confirm/prompt` 를 쓰지 않습니다. 알림은 **토스트**(`src/lib/toast.ts`, 오류는 닫을 때까지 유지), 확인은 `await confirmDialog({title, message, danger})`(`src/lib/confirm.ts`)
- 모든 모달은 `useModalBehavior`(`src/hooks/useModalBehavior.ts`) 적용: Esc 닫기, Tab 포커스 순환, 닫은 뒤 이전 포커스 복원, `role=dialog`/`aria-modal`. 편집 중(dirty)에는 바깥 클릭으로 닫히지 않음
- UI 설정(터미널 글꼴 크기 등)은 `localStorage`에 저장 (비밀 아님)

---

## 3. 서버·자격 증명

### 서버 CRUD

- 필드: 이름, host, port, username
- 인증: password / private key
- 자격 증명: **접속 시 입력** — 프롬프트에서 "이 PC에 암호화하여 저장" 체크 시 `credentials.enc`에 AES-256-GCM 암호화 저장(복호화 키는 Windows DPAPI 보호), 재시작 후 자동 접속. 미체크 시 프로세스 메모리에만 보관
- 프롬프트 표시: 저장된 자격 증명이 없거나(SECRET_REQUIRED) **인증 실패**(AUTH_FAILED) 재시도 시에만. 네트워크/연결 오류는 프롬프트 없이 배너 표시
- 입력창 라벨은 `서버명 비밀번호`처럼 서버 이름과 인증 방식을 포함. 개인키 서버는 여러 줄 입력과 **키 파일 선택**을 제공
- 같은 서버에 대한 동시 요청은 입력창 하나를 공유(single-flight), 다른 서버 요청은 차례로 표시, 취소하면 대기 중인 모든 호출자에 같은 오류 전달 (`src/lib/secretPrompt.ts`)

### 서버별 `.env` 지원(추천/검증용)

- 서버마다 전용 `.env` 경로 + 키 이름 (`SSH_PASSWORD` / `SSH_PRIVATE_KEY`)을 추천 가능
- **평문 비밀번호/개인키를 `store.json`에 영속화하지 않음**
- 경로 추천: `{defaultEnvDir}/{englishSlug}.env` (이름에 ASCII 없으면 호스트 기반)

---

## 4. SSH 터미널·워크스페이스

- 서버당 **멀티 터미널** (독립 세션)
- xterm.js + FitAddon, 리사이즈 시 PTY resize
- 패널 닫기 시 해당 SSH 세션 종료
- 터미널 제목 번호는 기존 최대 번호+1 로 중복되지 않음
- **연결 상태**: 서버 목록과 터미널 헤더에 상태 점(연결 중 / 연결됨 / 오류 / 끊김). 서버 상태는 오류 > 연결 중 > 연결됨 > 끊김 순으로 집계 (`src/lib/sessionRegistry.ts`, `sessionStatus.ts`)
- **재연결**: 연결이 끊기거나 오류가 나면 배너에 재연결 버튼 (xterm 유지, SSH만 다시 연결). 끊긴 상태에서 입력하면 배너로 안내
- 새 터미널/로그수집은 고정 sleep 대신 세션 준비 신호(`waitForReady`, 기본 30초)를 기다리며, 실패하면 오류 토스트를 표시하고 수집을 시작하지 않음
- 터미널 키: Ctrl+Shift+C 복사, Ctrl+Shift+V 붙여넣기, Ctrl+Shift+= / Ctrl+Shift+- 글꼴 크기(8~32, 기본 13, `localStorage` 저장). 앱 단축키는 xterm 에 전달하지 않음
- **서버 전환**: 서버별 워크스페이스 상태를 유지하고, 비활성 워크스페이스는 DOM에 마운트된 채 숨김 → 터미널·SFTP **재접속 없이** 복귀

---

## 5. 즐겨찾기

| 유형 | 동작 |
|------|------|
| 명령 (`command`) | 터미널에 삽입 / 실행 |
| 경로 (`path`) | 터미널에 `cd` 실행 |
| `localPath` / `remotePath` | 파일 관리자 경로 즐겨찾기 |
| `configPath` | Config 패널 설정 파일 즐겨찾기 |

- 명령·경로: 실행 대상 **현재 터미널** 또는 **새 터미널**
- 목록의 **편집** 버튼은 모달에서 라벨·값을 수정한다(유형은 변경 불가). `id`·`serverId`·`sortOrder` 유지, 값이 비면 토스트 오류. 파일 관리자 경로 즐겨찾기(`localPath`/`remotePath`)도 칩의 **✎**(즐겨찾기 편집) 버튼으로 같은 편집 모달(`EditFavoriteModal`)을 연다.
- 서버별 저장 (`store.json` favorites); 로컬 경로는 `serverId = "__local__"`

---

## 6. 파일 관리자

### UI

- Tool ▾ **파일 관리자** → 우측 영역 **전체 오버레이** (숨김/펼침)
- 열어도 터미널 **언마운트·접속 유지** (가리기만 함)

### 구성 (FileZilla / WinSCP 스타일)

| 영역 | 내용 |
|------|------|
| 로컬 | 전체 드라이브(내 PC) + 디렉터리 트리 + 파일 테이블 |
| 중앙 | 업로드 / 다운로드 버튼 |
| 원격 | SFTP 홈 기준 트리 + 파일 테이블 |

### 로컬

- 드라이브 루트 탐색, 경로 직접 입력, 홈 / 상위 / 새로고침
- Windows에서는 **OS 네이티브 경로** 표기 (`C:\...`)
- **경로 즐겨찾기** (`localPath`, PC 전역, `serverId = "__local__"`)
- Tool ▾ **로컬 탐색기**로 홈 폴더를 OS 탐색기에서 열기 (`plugin-opener`)

### 원격

- SFTP 목록·업로드·다운로드
- 상위 이동은 홈에서 멈추지 않고 `/` 까지 올라감 (트리 루트는 홈)
- 파일 관리자를 숨겼다 다시 열어도 같은 폴더 유지. SFTP 연결은 서버 워크스페이스를 닫을 때만 종료
- 전송 중에도 같은 서버의 목록 조회가 막히지 않음 (SFTP 세션을 `Arc` 로 공유, 맵 잠금은 세션을 꺼낼 때만)
- **경로 즐겨찾기** (`remotePath`, 서버별)
- 파일 **우클릭 → 열기(텍스트)** / 더블클릭 → 텍스트 뷰어
  - 최대 약 2MB, 초과 시 앞부분만 표시 (lossy UTF-8)

### 선택·정렬

- 클릭 단일 선택, Ctrl+클릭 토글, Shift+클릭 범위, Ctrl+Shift+클릭 범위 추가, Ctrl+A 전체 선택
- 헤더 클릭으로 이름/크기/종류/수정일 정렬(▲▼). 폴더는 항상 위, 수정일 없는 항목은 방향과 무관하게 뒤
- 파일 테이블에 **수정일** 열 (로컬·원격 모두)

### 새 폴더·이름 변경·삭제 (로컬·원격)

- 우클릭 메뉴와 사이트 툴바에서 새 폴더 / 이름 변경 / 삭제
- 이름 검증: 빈 이름, `/` `\`, `.` `..`, 중복, 현재 이름과 동일한 이름 거부. 이름 변경은 1개 선택일 때만, 대상이 이미 있으면 거부
- 삭제는 선택 전체를 확인창 1회로 처리하고, 폴더는 포함 파일 개수를 보여줌. 일부 실패해도 계속하고 실패 목록을 요약. 재귀 삭제는 자식 먼저, 심볼릭 링크는 따라가지 않음

### 전송

- 드래그앤드롭 (로컬 ↔ 원격), 다중 선택 드래그와 여러 파일/폴더 드롭 지원
- 선택 후 중앙 버튼으로 업/다운로드 (파일·폴더 모두)
- 로컬이 「내 PC」(드라이브 목록)일 때는 다운로드 대상으로 사용 불가
- **폴더 재귀 전송**: 하위 폴더·빈 폴더 구조 유지, 심볼릭 링크는 건너뜀(깊이 64 제한). 폴더 하나가 취소 플래그 하나를 공유하고 진행률은 폴더 전체 바이트 기준
- **전송 큐**: 항목별 진행률·속도·실패 사유 표시, 항목별 **취소**(쓰던 부분 파일 삭제), 완료 항목 지우기. 일부 실패해도 나머지를 계속 전송하고 요약 토스트
- **덮어쓰기 확인**: 같은 이름이 있으면 덮어쓰기 / 건너뛰기 / 전송 취소, "모두 적용" 지원. 폴더 안쪽 개별 파일은 묻지 않고 병합 덮어쓰기(최상위 이름 충돌만 확인)

---

## 7. 로그 수집

### 진입

- 툴바 **로그 ▾ → 로그수집**

### 설정

- 로그 경로를 한 줄에 하나씩 입력·서버별 저장 (`Server.logCollectPaths`)
- 예: `tomcat/logs/bms.log`, `jhoms/logs/jhoms.log`

### 수집 시작

- 로그마다 **전용 터미널** (`로그:{이름}`)에서 **병렬** `tail -F` (+ `tee`로 화면·파일 동시)
- **필터(선택)**: `grep -E` 패턴. 있으면 매칭 줄만 터미널·저장 파일에 남김
- **색 강조(선택, 필터 있을 때 기본 on)**: 터미널에만 ANSI 색 (`grep --color=always`). 저장 파일은 무색
- **수집 메모(선택)**: 수집 목적 간단 기록. 로컬 다운로드 시 같은 폴더에 `memo.txt`로 저장
- 원격 저장 규칙:
  - 디렉터리: `$HOME/logs/{년월일시분초}/`
  - 파일: `{원본명}{년월일시분초}.log`
  - 예: `$HOME/logs/20260717145322/bms20260717145322.log`

### 수집 끝

- 수집 중 로그 터미널 탭을 닫으려 하면 확인창 표시 (취소하면 수집 계속)

1. 각 수집 세션에 Ctrl+C
2. 로그수집용 터미널 창 **자동 닫기**
3. **다운로드 확인 UI**
   - ☐ 로컬로 다운로드 체크
   - **저장 폴더** + **찾아보기…** (탐색기 폴더 선택)
   - **확인** 시(체크된 경우만) SFTP로 로컬 저장
   - 메모가 있으면 동일 폴더에 `memo.txt` 추가
   - 미체크 또는 **닫기** → 다운로드하지 않음

### 다운로드 완료 후

- 상태줄에 로컬 경로 표시 + **경로 복사**
- 확인창을 닫은 뒤에도 생성된 파일이 남아 있으면 **다시 다운로드** 버튼
- 옆 아이콘 메뉴로 해당 폴더를 외부 에디터에서 열기: **설정 ▾ → 연결 프로그램 관리**에 등록된 프로그램 목록(Cursor / VS Code / EditPlus / DBeaver 및 커스텀)을 사용하고, 실행 실패 시 연결 프로그램 선택 모달 (Rust `open_local_with_program` / `open_local_with_editor`)

### 원격 생성 파일

- 목록에서 우클릭/더블클릭 → 원격 로그 **텍스트 보기** (SFTP 읽기)

---

## 8. 로그 뷰어

원격 로그를 **PTY 없는 SSH exec 채널**로 `tail -F` 스트리밍해 plain text 줄로 표시합니다 (xterm 아님). 셸 프롬프트·배너·입력 에코가 섞이지 않습니다.

- Rust `ssh_exec_stream(serverId, streamId, command)` / `ssh_exec_stop(streamId)`, 이벤트 `log-stream-output` / `log-stream-closed`. 명령 문자열(경로는 작은따옴표 이스케이프)은 프론트가 만듭니다
- 프론트 `src/hooks/useLogStream.ts`: 정지·재시작·원격 종료·언마운트 모든 경로에서 리스너 해제
- 줄 파싱(미완성 줄 버퍼, ANSI 제거, 레벨 판별, 타임스탬프 추출)은 `src/lib/logParse.ts` 의 `parseLogChunk`

### 진입

- 툴바 **로그 ▾ → 로그 뷰어**

### 경로

- 서버별 `logCollectPaths` 드롭다운 + 직접 입력
- 경로는 로그수집과 동일 필드(`Server.logCollectPaths`) 공유

### 보기

- 검색(한 줄의 모든 매치 하이라이트, Enter/Shift+Enter/↑↓ 로 이동), 로그 레벨 필터, 타임스탬프 표시/숨김
- 줄 번호는 수신 순서로 고정되어 필터를 바꿔도 같은 줄의 번호가 변하지 않음
- 자동 스크롤(위로 스크롤하면 일시중지, 맨 아래로 내려가면 재개), Word wrap, 전체 화면, 지우기
- **가상화**(react-window 2): 화면에 보이는 줄만 렌더링. 줄바꿈을 켜면 동적 행 높이. SSH 청크는 `requestAnimationFrame` 단위로 모아 반영(`src/hooks/useBatchedLines.ts`), 최대 5000줄(`MAX_LOG_LINES`)
- 필터된 줄 또는 전체 줄 **다운로드**: 저장 대화상자(`save()`)에서 새 파일 이름 지정, 기본 이름 `서버이름_yyyyMMdd-HHmmss.log`

### 로그선택

- **로그선택** 토글 → 각 줄 앞 체크박스, 옆에 `선택: N` 표시, **전체선택** 버튼
- 줄 클릭 또는 체크박스로 멀티 선택
- 선택 모드에서는 **줄 어디서나** 우클릭하면 컨텍스트 메뉴 (선택이 없으면 그 줄을 선택). 메뉴는 화면 밖으로 나가지 않게 위치 보정. 툴바에도 복사/저장 버튼:
  - **복사** — 선택 줄 클립보드
  - **저장** — 선택 줄 로컬 파일
  - **SQL Bind** — 복사 후 SQL Bind 모달 열기·자동 파싱 (클립보드에 복사됐다는 토스트 안내)

### 소스

- UI: `src/components/RemoteLogViewer.tsx`

---

## 9. SQL Bind

클라이언트 전용 MyBatis/JDBC 디버그 유틸. 서버·네트워크 호출 없음.

### 진입

- **Tool ▾ → SQL Bind**
- 로그 뷰어 **로그선택** 컨텍스트 메뉴 **SQL Bind** (선택 로그 자동 전달)

### 기능

- 통합 로그 붙여넣기 → `Executing Statement` / `Parameters` / `Types` 추출 (붙여넣기·**적용** 시 자동 파싱·바인딩)
- 로그 파일 **불러오기** → `Executing Statement` 단위 분리·라디오 선택
- 수동 SQL + 파라미터 + (선택) Java 타입
- `?` 개수·파라미터 개수 검증 후 바인딩
- **바인딩 결과**는 통합 입력란 바로 아래 표시
- DB별 날짜 리터럴: Oracle `TO_DATE`, MySQL `STR_TO_DATE`, PostgreSQL `TIMESTAMP`/`DATE`
- 파라미터 표에서 값·타입 수정 후 재바인딩, 결과 클립보드 복사
- **연결 프로그램** (↗): 바인딩 결과(또는 통합 입력)를 `~/sqlbind/` 임시 파일로 저장 후 등록된 로컬 프로그램으로 열기 (기본: VS Code, DBeaver, Cursor, EditPlus). 실행 실패 시 **연결 프로그램 선택** 모달 — **설정 ▾ → 연결 프로그램 관리**에서 경로 등록·커스텀 추가 (`store.json` `linkedPrograms`, Rust `open_local_with_program` / `open_local_with_editor`)

### 소스

- 로직: `src/lib/sqlBinder.ts`
- UI: `src/components/SqlBindPanel.tsx`

---

## 10. Config

원격 설정 파일 탐색·편집 (SFTP).

### 진입

- 툴바 **Config**

### 기능

- 최근/즐겨찾기(`configPath`) 설정 경로 칩 + **수정** 메뉴
- 하단 원격 파일 탐색기 (접기 가능)
- 텍스트 편집 모달; `.properties`는 native↔ASCII 변환 지원
- 탐색기·칩 **우클릭** 컨텍스트 메뉴

### 소스

- `src/components/ConfigPanel.tsx`, `src/lib/propertiesNativeAscii.ts`

---

## 11. AI 채팅

서버별 OpenAI 호환 채팅 (Rust `ai.rs` 스트리밍).

### 진입

- 툴바 **AI**

### 설정·자격

- **OpenAI 호환 프로바이더 관리**: 설정 모달에서 여러 엔드포인트를 등록(이름/Base URL/Model)하고 활성 프로바이더를 선택. `store.json` (`aiProviders`, `activeAiProviderId`)에 저장 (비밀 아님)
- 활성 프로바이더의 Base URL·모델을 AI 채팅이 사용
- API 키: **프로바이더별 세션 메모리만** (최초 사용 시 프롬프트, `store.json`에 저장 안 함)
- 하위호환: 기존 `aiBaseUrl`/`aiModel` 단일 설정은 최초 실행 시 "Default" 프로바이더로 자동 마이그레이션

### 기능

- 서버별 대화 기록 (워크스페이스 메모리, 서버 전환 시 유지)
- SFTP로 원격 파일 첨부: 큰 파일은 파일 끝 2MiB 만 읽고(`sftp_read_tail`, 중간에서 시작하면 잘린 첫 줄 버림) 요청한 줄 수만 tail
- 응답 중 **중지** 버튼 (`ai_cancel`): 받은 부분 응답은 유지, 이후 다시 질문 가능
- 시스템 프롬프트에 서버 이름·호스트·env 경로 포함 (비밀 요청 없음)

### 소스

- `src/components/AiChatPanel.tsx`, `src-tauri/src/ai.rs`

---

## 12. 결재Tool

Tool ▾ → **결재Tool**. 결재함 objectId로 원격 sancbox 경로를 찾아 파일·디렉터리 탐색·로컬 다운로드.

- 경로 파싱: `src/lib/sancboxPath.ts`
- UI: `src/components/ApprovalToolPanel.tsx`

---

## 13. 결재 INI 설명

Tool ▾ → **결재INI설명**. 전자결재 INI/설정 옵션 레퍼런스 뷰어 (클라이언트 전용).

- **불러오기**로 로컬 Excel(`.xlsx`) 선택 → 경로만 `store.json` (`approvalIniDocsPath`)에 저장, 다음 실행 시 재로드
- Excel 파일·변환 JSON은 **git에 포함하지 않음** (`reference/**/*.xlsx` gitignore)
- 파싱: `src/lib/approvalIniDocs.ts` (SheetJS)
- 검색: 현재 시트 기본, ☐ 전체 시트 토글 시 전 시트 검색·행 클릭으로 이동
- 시트 예: globals.properties, jhomscfg.xml, handydef.ini, 기타설정및가이드, 권한별역할, 서식Guide, 결재알림, ErrorCode설명

---

## 14. 데이터 모델 요약

| 항목 | 설명 |
|------|------|
| `Server` | 접속 정보, `envFilePath`, `envKey`, `logCollectPaths` |
| `Favorite` | `command` / `path` / `localPath` / `remotePath` / `configPath` |
| `AppData` | servers, favorites, `defaultEnvDir`, `approvalIniDocsPath`, `aiBaseUrl`, `aiModel` |
| `CredentialVault`(디스크) | `credentials.enc` — 서버 ID → AES-256-GCM 암호화된 자격 증명. 키는 `vault.key`에 DPAPI 보호 저장 |
| 워크스페이스(프론트) | panes, 파일관리자, Config, AI, 로그수집·뷰어 상태, AI 메시지 (앱 메모리, 서버 전환 시 유지) |

영속화: `store.json`(비밀 아님) + `credentials.enc`(AES-256-GCM, DPAPI 키 보호). SSH 비밀·AI API 키는 **기본 세션 메모리만**; 저장 체크 시에만 암호화 영속화.

---

## 15. 주요 UX 규칙

- 파일 관리자 ↔ 터미널: SSH 세션 **유지**
- 서버 목록 전환: 다른 서버의 터미널·SFTP **유지**
- Config·AI·로그 뷰어·로그수집·파일 관리자 오버레이: **하나만** 전면 표시 (토글 시 나머지 닫힘)
- 로그수집 터미널: 수집 종료 후 **자동 닫힘**
- 로그 수집 로컬 저장: **사용자 확인 + 폴더 선택** 후에만 SFTP 다운로드
- 로그 뷰어 선택 저장: 파일 저장 대화상자에서 즉시 로컬 쓰기
- 자격 증명: **기본 세션 메모리**, "이 PC에 암호화하여 저장" 체크 시 `credentials.enc`에 AES-256-GCM 암호화 저장(`store.json`에 평문 저장 안 함). AI API 키: **세션 메모리에만 보관**
- 프롬프트 표시 기준: 자격 증명 없음 / 인증 실패 시에만 (연결 오류는 배너)

---

## 16. 알려진 제한·개선 여지

- 한글 서버명 → `.env` 파일명 슬러그가 약할 수 있음 (예: `server.env`)
- 일부 서버는 password 외 **keyboard-interactive** 인증이 필요할 수 있음
- 텍스트 뷰어는 원격 파일 기준, 대용량은 2MB 앞부분만 표시
- 로그 뷰어는 메모리에 최대 5000줄 유지
- SSH 호스트 키를 검증하지 않음 (`ssh.rs` 의 `check_server_key` 가 항상 허용). 중간자 공격에 취약하므로 known_hosts 방식의 지문 저장·확인이 필요 (이번 범위 밖)
- Tauri 2 에서 OS 탐색기 파일 드롭의 `file.path` 가 제공되지 않으면 OS 드롭 업로드가 동작하지 않을 수 있음 (앱 내 드래그는 무관)
- 로그 수집·뷰어는 원격 셸의 `$HOME`·현재 권한에 의존 (`tail -F`, `grep`, `tee` 등)
- SQL Bind의 `?` 치환은 문자열/주석을 구분하지 않음 (디버그 로그용)
- Cursor / VS Code / EditPlus / DBeaver 미설치·경로 미등록 시 **연결 프로그램 선택** 모달 표시

---

## 17. 주요 소스 경로

| 영역 | 경로 |
|------|------|
| UI 셸 | `src/App.tsx`, `src/App.css` |
| 터미널 | `src/components/TerminalPane.tsx` |
| 파일 관리자 | `src/components/FilesPane.tsx`, `SiteExplorer.tsx`, `DirTree.tsx`, `FileTable.tsx` |
| 로그 수집 | `src/components/LogCollectPanel.tsx` |
| 로그 뷰어 | `src/components/RemoteLogViewer.tsx` |
| SQL Bind | `src/components/SqlBindPanel.tsx`, `src/lib/sqlBinder.ts` |
| Config | `src/components/ConfigPanel.tsx`, `src/lib/propertiesNativeAscii.ts` |
| AI 채팅 | `src/components/AiChatPanel.tsx`, `src-tauri/src/ai.rs` |
| 결재Tool | `src/components/ApprovalToolPanel.tsx`, `src/lib/sancboxPath.ts` |
| 결재 INI 설명 | `src/components/ApprovalIniDocsPanel.tsx`, `src/lib/approvalIniDocs.ts` |
| 텍스트 뷰어 | `src/components/TextViewerModal.tsx` |
| API 바인딩 | `src/api.ts`, `src/types.ts` |
| 오버레이·단축키·알림 | `src/lib/overlay.ts`, `shortcuts.ts`, `toast.ts`, `confirm.ts`, `src/hooks/useGlobalShortcuts.ts`, `useModalBehavior.ts` |
| 세션 상태 | `src/lib/sessionRegistry.ts`, `sessionStatus.ts`, `terminalKeys.ts` |
| 파일 작업·전송 | `src/lib/fileOps.ts`, `fileSelection.ts`, `fileNames.ts`, `transferQueue.ts`, `src/components/TransferPanel.tsx` |
| 로그 뷰어 보조 | `src/lib/logParse.ts`, `src/hooks/useLogStream.ts`, `useBatchedLines.ts` |
| 테스트 | `src/**/*.test.ts(x)` (`npm test`), `src/test/setup.ts` (Tauri invoke/listen 모킹) |
| Rust | `src-tauri/src/lib.rs`, `ssh.rs`, `sftp.rs`, `local_fs.rs`, `fs_plan.rs`, `store.rs`, `models.rs`, `ai.rs`, `credential_vault.rs` |
