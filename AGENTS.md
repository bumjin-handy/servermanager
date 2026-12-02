# AGENTS.md — Server Manager

## Mission

Tauri 2 + React SSH Server Manager. Credentials are held in **process memory**; optionally persisted **AES-256-GCM encrypted** (`credentials.enc`) with an OS-protected (DPAPI) key when the user checks "save to PC". No persistent secrets in `store.json`.

## Hard rules

- Do not persist decrypted passwords or private keys in `store.json` or logs. Encrypted vault file is `credentials.enc` in the app data dir; decryption key lives only in the OS (Windows DPAPI).
- SSH/SFTP only in Rust. Frontend uses xterm.js + Tauri events/commands.
- Do not commit unless the user explicitly asks.

## Product notes (keep docs in sync)

- Switching servers keeps per-server workspaces mounted; do not tear down SSH/SFTP on selection change.
- Toolbar: **Tool ▾** (로컬 탐색기, 파일 관리자, SQL Bind, 결재Tool, 결재INI설명), **Config**, **AI**, **로그 ▾** (로그수집, 로그 뷰어), **설정 ▾** (앱 설정, 연결 프로그램 관리). Menus are `ToolbarMenu` (keyboard accessible) and change state only when an item is chosen. Overlays are one `overlay` field per server workspace (`files | logViewer | config | ai | logCollect | null`, `src/lib/overlay.ts`), so they are mutually exclusive.
- Files: the file manager (`FilesPane`) stays mounted once opened (hidden with CSS); `sftpClose` only on closing the server workspace. SFTP sessions are `Arc`-shared; transfers use a frontend-made `transfer_id` with per-id cancel flags; folder transfer is recursive (`fs_plan.rs`). Multi-select/sort, mkdir/rename/delete (local and remote), transfer queue and overwrite prompt.
- UI infra: no `window.alert/confirm/prompt`; use `toast.*` and `await confirmDialog(...)`. Modals use `useModalBehavior`. Global shortcuts in `src/lib/shortcuts.ts` (Ctrl+Shift+T/W/F/L, Ctrl+1~9, Esc). Session state (`sessionRegistry`) drives status dots, reconnect and `waitForReady` (no sleeps). Secret prompts are single-flight per server (`secretPrompt.ts`). UI prefs (terminal font size) live in `localStorage`.
- Tests: `npm test` (Vitest + Testing Library, Tauri mocks in `src/test/setup.ts`) and `cargo test`; write tests first. Requires Node 22.12+, Rust 1.90+.
- Log viewer (`RemoteLogViewer`): PTY-less SSH exec stream (`ssh_exec_stream`/`ssh_exec_stop`, events `log-stream-output`/`log-stream-closed`, hook `useLogStream`) running `tail -F`; virtualized with react-window, rAF-batched, max 5000 lines; search/level filter, **로그선택** with checkboxes; copy/save/SQL Bind via right-click anywhere on a line in select mode. Save uses the dialog `save()`.
- Log viewer → SQL Bind: selected lines copied and passed as `initialLogText` to `SqlBindPanel`.
- SQL Bind is client-side only (`src/lib/sqlBinder.ts` + `SqlBindPanel`); no Rust/network. Binding result shown below integrated input; **연결 프로그램** opens temp file via registered local programs (`src/lib/linkedPrograms.ts`, `LinkedProgramModal`). On launch failure, show picker to assign executable; manage via **설정 ▾ → 연결 프로그램 관리**.
- Linked programs: presets (vscode/dbeaver/cursor/editplus) + custom entries in `store.json` `linkedPrograms`; Rust `open_local_with_program` / preset `open_local_with_editor`.
- Approval INI docs: user-selected local xlsx path in `store.json` only; do not commit the Excel/JSON (`ApprovalIniDocsPanel` + `approvalIniDocs.ts`).
- Log download / log collect "open in editor" uses `open_local_with_editor` (Cursor / VS Code / EditPlus / DBeaver).
- AI chat: OpenAI-compatible HTTP in Rust (`ai.rs`). Multiple providers registered in `store.json` (`aiProviders`, `activeAiProviderId`); the active provider's base URL/model is used. API keys are session-only per provider (not in `store.json`). Legacy single `aiBaseUrl`/`aiModel` auto-migrates to a "Default" provider on first run. Per-server overlay; attachments use SFTP read.
- Credential vault: `credential_vault.rs` encrypts server secrets to `credentials.enc` (AES-256-GCM, key via Windows DPAPI) only when the user checks "이 PC에 암호화하여 저장" in the prompt. Prompt shows only on missing secret / auth failure.
- Config panel: remote SFTP config browser/editor; `configPath` favorites; `.properties` native↔ASCII via `propertiesNativeAscii.ts`.
- Docs: keep `README.md` and `docs/SPEC.md` aligned when adding or changing user-facing features.
