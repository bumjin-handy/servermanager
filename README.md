# Server Manager

Windows 우선 **Tauri 2 + React + TypeScript** 데스크톱 앱입니다. SSH 서버를 등록하고, 좌측 서버 목록 / 우측 멀티 터미널·즐겨찾기·SFTP 파일 관리자·로그 수집·로그 뷰어·Config·AI 채팅으로 관리합니다. 서버 전환 시에도 SSH/SFTP 세션은 유지됩니다.

자격 증명은 **서버별 접속 시 암호/개인키를 입력**합니다. 입력창에서 "이 PC에 암호화하여 저장"을 체크하면 **AES-256-GCM 암호화**(복호화 키는 Windows DPAPI 보호)로 `credentials.enc`에 보관되어 다음 실행부터 자동 접속됩니다. `store.json`에 평문 비밀번호/개인키를 저장하지 않습니다.

상세 기능·스펙 → [docs/SPEC.md](docs/SPEC.md)

## 요구사항·테스트·단축키
- Node 22.12 이상, Rust 1.90 이상
- 테스트: `npm test`(Vitest), `cd src-tauri && cargo test`; 빌드 확인: `npm run build`, `cargo build`
- 단축키: Ctrl+Shift+T 새 터미널, Ctrl+Shift+W 패널 닫기, Ctrl+1~9 서버 전환, Ctrl+Shift+F 파일 관리자, Ctrl+Shift+L 로그 뷰어, Esc 오버레이 닫기, 터미널에서 Ctrl+Shift+C/V 복사·붙여넣기, Ctrl+Shift+=/- 글꼴 크기
## 실행

```bash
npm install
npm run tauri dev
```

## 자격 증명

| 소스 | 동작 |
|------|------|
| 접속 시 입력(메모리) — 기본 | 접속 시 입력, 프로세스 메모리에만 보관. `store.json`에 평문 비밀 없음 |
| 이 PC에 암호화하여 저장 | 체크 시 `credentials.enc`에 AES-256-GCM 암호화 저장 (키는 Windows DPAPI 보호). 재시작 후 자동 접속, 인증 실패 시에만 재입력 |

데이터 저장 위치: `%APPDATA%\com.servermanager.desktop\` (`store.json`, `credentials.enc`, `vault.key`).

## 기능 요약

| 기능 | 설명 |
|------|------|
| 서버 CRUD | 추가·복제·편집(우클릭)·삭제·검색, 더블클릭 시 새 터미널 |
| 연결 상태 | 서버 목록·터미널 헤더 상태 점, 끊기면 재연결 버튼 |
| 자격 증명 | 접속 시 입력(메모리) 또는 "이 PC에 암호화하여 저장" 시 `credentials.enc`에 AES-256-GCM 보관(재시작 후 자동 접속) |
| 세션 유지 | 서버 전환 시 워크스페이스·터미널·SFTP 유지 |
| 멀티 터미널 | 동일 서버 독립 SSH 세션 (xterm.js) |
| 즐겨찾기 | 명령 삽입·실행·편집(라벨/값), 경로 `cd`, Config/파일관리자 경로 — 현재/새 터미널 대상 선택 |
| **Tool ▾** | 로컬 탐색기, 파일 관리자, SQL Bind, 결재Tool, 결재INI설명 |
| **로그 ▾** | 로그수집, 로그 뷰어 |
| Config | 원격 설정 파일 탐색·편집(SFTP), `.properties` ASCII 변환, 경로 즐겨찾기 |
| AI | OpenAI 호환 채팅. 설정에서 여러 API 프로바이더(Base URL/모델) 등록·활성 선택, API 키는 프로바이더별 세션 메모리, SFTP 첨부 |
| 파일 관리자 | 우측 전체 오버레이, 로컬(전체 드라이브) ↔ 원격(SFTP), DnD·경로 즐겨찾기(추가·편집·삭제), 원격 텍스트 보기. 다중 선택·정렬, 새 폴더/이름 변경/삭제, 폴더 재귀 전송, 전송 큐(진행률·취소)·덮어쓰기 확인, 수정일 열 |
| 로그 수집 | 다중 `tail -F` 병렬(+`tee`), `grep -E` 필터·색 강조·메모(`memo.txt`), `$HOME/logs/{stamp}/`, 종료 후 SFTP 다운로드, 에디터로 열기 |
| 로그 뷰어 | PTY 없는 exec 채널 `tail -F` 스트리밍(프롬프트 미포함)·가상화·검색·레벨 필터·저장 대화상자 다운로드; **로그선택** 모드에서 줄 선택 후 체크박스~줄번호 사이 우클릭 → 복사/저장/SQL Bind |
| SQL Bind | MyBatis 로그/`?` 파라미터를 DB별 리터럴 SQL로 바인딩 (클라이언트 전용); 로그 뷰어 연동, 연결 프로그램으로 열기 (설정에서 경로 관리) |
| 결재Tool | 결재함 objectId로 원격 sancbox 경로 탐색·다운로드 |
| 결재INI설명 | 로컬 Approval INI Excel 불러오기(경로만 기억)·시트 열람·검색 |

자세한 동작·경로 규칙·제한 사항은 [docs/SPEC.md](docs/SPEC.md)를 참고하세요.
