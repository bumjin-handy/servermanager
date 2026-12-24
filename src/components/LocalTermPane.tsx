/**
 * LocalTermPane — 로컬 쉘 PTY 터미널 (PowerShell / cmd.exe)
 *
 * SSH TerminalPane과 동일한 xterm.js 구조이나, 로컬 프로세스 이벤트를 사용한다.
 *   local-term-output  { termId, data }  → xterm write
 *   local-term-closed  { termId, reason } → 종료 메시지
 *   api.localTermWrite / Resize / Close → Rust 커맨드
 */
import { useEffect, useRef } from "react";
import { listen } from "@tauri-apps/api/event";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { api } from "../api";
import type { LocalTermOutputEvent, LocalTermClosedEvent } from "../types";

interface Props {
  termId: string;
  shell: string;
  active: boolean;
}

const FONT_SIZE_KEY = "terminal-font-size";

export function LocalTermPane({ termId, shell, active }: Props) {
  const containerRef = useRef<HTMLDivElement>(null);
  const termRef = useRef<Terminal | null>(null);
  const fitRef = useRef<FitAddon | null>(null);
  const openedRef = useRef(false);

  // xterm 초기화 + 로컬 쉘 열기
  useEffect(() => {
    const el = containerRef.current;
    if (!el || openedRef.current) return;
    openedRef.current = true;

    const fontSize = Number(localStorage.getItem(FONT_SIZE_KEY)) || 13;
    const term = new Terminal({
      theme: { background: "#0d1117", foreground: "#e6edf3", cursor: "#e6edf3" },
      fontFamily: "Consolas, 'Cascadia Code', 'Noto Sans Mono', monospace",
      fontSize,
      cursorBlink: true,
      allowProposedApi: true,
      scrollback: 5000,
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(el);
    termRef.current = term;
    fitRef.current = fit;

    // 브라우저 레이아웃 완료 후 fit → PTY 열기 (너비가 올바르게 계산됨)
    requestAnimationFrame(() => {
      if (!fitRef.current || !termRef.current) return;
      try { fitRef.current.fit(); } catch {}
      const { cols, rows } = termRef.current;
      void api.localTermOpen(termId, shell, cols, rows).catch((e) => {
        termRef.current?.write(`\r\n\x1b[31m로컬 터미널 열기 실패: ${e}\x1b[0m\r\n`);
      });
    });

    // 사용자 입력 → Rust
    const disposeInput = term.onData((data) => {
      const bytes = Array.from(new TextEncoder().encode(data));
      void api.localTermWrite(termId, bytes);
    });

    // 클립보드 이미지 붙여넣기: 이미지를 임시 파일로 저장 후 경로를 터미널에 입력.
    // 텍스트 붙여넣기는 xterm.js 기본 처리(onData)에 위임.
    const onPaste = async (e: ClipboardEvent) => {
      const items = e.clipboardData?.items;
      if (!items) return;
      for (const item of Array.from(items)) {
        if (!item.type.startsWith("image/")) continue;
        e.preventDefault();
        e.stopPropagation();
        const blob = item.getAsFile();
        if (!blob) continue;
        const buf = await blob.arrayBuffer();
        const bytes = Array.from(new Uint8Array(buf));
        try {
          const path = await api.saveClipboardImage(bytes, item.type);
          // Windows 경로 역슬래시 → 슬래시 (필요시 그대로 써도 되나, 클로드 CLI는 보통 슬래시 선호)
          const bytes2 = Array.from(new TextEncoder().encode(path));
          void api.localTermWrite(termId, bytes2);
          term.write(`\x1b[32m[이미지 → ${path}]\x1b[0m`);
        } catch (err) {
          term.write(`\r\n\x1b[31m이미지 저장 실패: ${err}\x1b[0m\r\n`);
        }
        return;
      }
    };

    // capture:true로 xterm 내부 핸들러보다 먼저 실행
    el.addEventListener("paste", onPaste as unknown as EventListener, { capture: true });

    // 출력 스트림 리스너
    const unlistenOut = listen<LocalTermOutputEvent>("local-term-output", (ev) => {
      if (ev.payload.termId !== termId) return;
      term.write(ev.payload.data);
    });

    // 종료 리스너
    const unlistenClosed = listen<LocalTermClosedEvent>("local-term-closed", (ev) => {
      if (ev.payload.termId !== termId) return;
      term.write(`\r\n\x1b[33m[세션 종료: ${ev.payload.reason}]\x1b[0m\r\n`);
    });

    // 리사이즈 옵저버
    const ro = new ResizeObserver(() => {
      if (!fitRef.current || !termRef.current) return;
      try {
        fitRef.current.fit();
        const { cols, rows } = termRef.current;
        void api.localTermResize(termId, cols, rows);
      } catch {}
    });
    ro.observe(el);

    return () => {
      disposeInput.dispose();
      el.removeEventListener("paste", onPaste as unknown as EventListener, { capture: true });
      void unlistenOut.then((u) => u());
      void unlistenClosed.then((u) => u());
      ro.disconnect();
      term.dispose();
      void api.localTermClose(termId);
    };
  // termId/shell 는 마운트 시 고정
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // active 변경 시 fit + focus
  useEffect(() => {
    if (!active || !fitRef.current || !termRef.current) return;
    try {
      fitRef.current.fit();
      const { cols, rows } = termRef.current;
      void api.localTermResize(termId, cols, rows);
    } catch {}
    termRef.current.focus();
  }, [active, termId]);

  return (
    <div
      ref={containerRef}
      className="terminal-pane-xterm"
      style={{ width: "100%", height: "100%", overflow: "hidden" }}
    />
  );
}
