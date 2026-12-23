import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from "react";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { api, runWithSessionSecret } from "../api";
import { sessionRegistry } from "../lib/sessionRegistry";
import {
  classifyTerminalKey,
  clampFontSize,
  loadFontSize,
  saveFontSize,
} from "../lib/terminalKeys";
import { toast } from "../lib/toast";
import type { Server, SshClosedEvent, SshOutputEvent } from "../types";

export interface TerminalHandle {
  /** 현재 xterm.js 버퍼의 스크롤백 포함 텍스트를 반환한다. */
  captureScreen: () => string;
}

interface Props {
  server: Server;
  sessionId: string;
  active: boolean;
  onStatus?: (status: "connecting" | "ready" | "closed" | "error", detail?: string) => void;
}

export const TerminalPane = forwardRef<TerminalHandle, Props>(function TerminalPane(
  { server, sessionId, active, onStatus },
  ref,
) {
  const serverId = server.id;
  const serverRef = useRef(server);
  serverRef.current = server;
  const hostRef = useRef<HTMLDivElement>(null);
  const termRef = useRef<Terminal | null>(null);
  const fitRef = useRef<FitAddon | null>(null);
  const [banner, setBanner] = useState<string | null>("연결 중…");
  const [error, setError] = useState(false);
  const [disconnected, setDisconnected] = useState(false);
  const [inputBlocked, setInputBlocked] = useState(false);
  const disconnectedRef = useRef(false);
  const startRef = useRef<(() => Promise<void>) | null>(null);

  useImperativeHandle(ref, () => ({
    captureScreen: () => {
      const term = termRef.current;
      if (!term) return "";
      const lines: string[] = [];
      const buf = term.buffer.active;
      for (let i = 0; i < buf.length; i++) {
        lines.push(buf.getLine(i)?.translateToString(true) ?? "");
      }
      // 맨 앞/뒤 빈 줄 제거
      return lines.join("\n").replace(/^\n+|\n+$/g, "");
    },
  }));

  useEffect(() => {
    if (!hostRef.current) return;

    const term = new Terminal({
      cursorBlink: true,
      fontSize: loadFontSize(),
      fontFamily: 'ui-monospace, "Cascadia Mono", Consolas, monospace',
      theme: {
        background: "#0d1117",
        foreground: "#e6edf3",
        cursor: "#3db9e8",
        selectionBackground: "rgba(61,185,232,0.35)",
      },
      allowProposedApi: true,
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(hostRef.current);
    fit.fit();
    termRef.current = term;
    fitRef.current = fit;

    const setDown = (down: boolean) => {
      disconnectedRef.current = down;
      setDisconnected(down);
      if (!down) setInputBlocked(false);
    };

    const applyFontSize = (size: number) => {
      const next = clampFontSize(size);
      if (next === term.options.fontSize) return;
      term.options.fontSize = next;
      saveFontSize(next);
      fit.fit();
      void api.sshResize(sessionId, term.cols, term.rows).catch(() => undefined);
    };

    term.attachCustomKeyEventHandler((e) => {
      const action = classifyTerminalKey(e);
      if (action === "pass") return true;
      if (action === "app") return false;
      e.preventDefault();
      if (action === "copy") {
        const sel = term.getSelection();
        if (sel) void navigator.clipboard.writeText(sel).catch(() => undefined);
      } else if (action === "paste") {
        void navigator.clipboard
          .readText()
          .then((text) => {
            if (text) term.paste(text);
          })
          .catch(() => toast.error("클립보드를 읽을 수 없습니다"));
      } else if (action === "zoom-in") {
        applyFontSize((term.options.fontSize ?? 13) + 1);
      } else {
        applyFontSize((term.options.fontSize ?? 13) - 1);
      }
      return false;
    });

    let unlistenOutput: UnlistenFn | undefined;
    let unlistenClosed: UnlistenFn | undefined;
    let disposed = false;

    const start = async () => {
      sessionRegistry.report(sessionId, "connecting");
      onStatus?.("connecting");
      setBanner("연결 중…");
      setError(false);
      setDown(false);
      try {
        const cols = term.cols;
        const rows = term.rows;
        await runWithSessionSecret(serverRef.current, () => api.sshOpen(serverId, sessionId, cols, rows));
        if (disposed) return;
        setBanner(null);
        sessionRegistry.report(sessionId, "ready");
        onStatus?.("ready");
        term.focus();
      } catch (e) {
        if (disposed) return;
        const msg = String(e);
        sessionRegistry.report(sessionId, "error", msg);
        setBanner(msg);
        setError(true);
        setDown(true);
        onStatus?.("error", msg);
      }
    };

    startRef.current = start;

    const onData = term.onData((data) => {
      if (disconnectedRef.current) {
        setInputBlocked(true);
        return;
      }
      void api.sshWrite(sessionId, data).catch(() => undefined);
    });

    void (async () => {
      unlistenOutput = await listen<SshOutputEvent>("ssh-output", (event) => {
        if (event.payload.sessionId !== sessionId) return;
        term.write(event.payload.data);
      });
      unlistenClosed = await listen<SshClosedEvent>("ssh-closed", (event) => {
        if (event.payload.sessionId !== sessionId) return;
        setBanner(`연결 종료: ${event.payload.reason}`);
        setError(event.payload.reason !== "closed");
        setDown(true);
        sessionRegistry.report(sessionId, "closed", event.payload.reason);
        onStatus?.("closed", event.payload.reason);
      });
      await start();
    })();

    const ro = new ResizeObserver(() => {
      fit.fit();
      void api.sshResize(sessionId, term.cols, term.rows).catch(() => undefined);
    });
    ro.observe(hostRef.current);

    return () => {
      disposed = true;
      sessionRegistry.forget(sessionId);
      onData.dispose();
      ro.disconnect();
      void unlistenOutput?.();
      void unlistenClosed?.();
      void api.sshClose(sessionId).catch(() => undefined);
      term.dispose();
      termRef.current = null;
      fitRef.current = null;
      startRef.current = null;
    };
  }, [serverId, sessionId, onStatus]);

  useEffect(() => {
    if (active) {
      fitRef.current?.fit();
      termRef.current?.focus();
    }
  }, [active]);

  return (
    <div className="pane-body">
      <div className="terminal-host" ref={hostRef} />
      {banner && (
        <div className={`status-banner${error ? " error" : ""}${disconnected ? " interactive" : ""}`}>
          <div className="status-banner-content">
            <span>{banner}</span>
            {disconnected && inputBlocked && (
              <span className="muted">연결이 끊어져 입력할 수 없습니다. 재연결하세요.</span>
            )}
            {disconnected && (
              <button
                className="btn primary"
                type="button"
                onClick={() => {
                  void startRef.current?.();
                }}
              >
                재연결
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
});

export function writeToSession(sessionId: string, text: string, sendEnter = false) {
  const payload = sendEnter ? `${text}\n` : text;
  return api.sshWrite(sessionId, payload);
}

/** Send Ctrl+C (SIGINT) to the remote PTY. */
export function sendCtrlC(sessionId: string) {
  return api.sshWrite(sessionId, "\x03");
}
