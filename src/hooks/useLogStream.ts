import { useCallback, useEffect, useRef, useState } from "react";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { v4 as uuid } from "uuid";
import { api, runWithSessionSecret } from "../api";
import { parseLogChunk, tailCommand, type ParsedLogLine } from "../lib/logParse";
import type { LogStreamClosedEvent, LogStreamOutputEvent, Server } from "../types";

/**
 * Streams `tail -F <path>` over a PTY-less SSH exec channel.
 *
 * Listeners are released on every exit path: stop, restart, remote close,
 * start failure and unmount. The output listener does not capture any UI
 * state (search etc.), so it never works with stale values.
 */
export function useLogStream(server: Server, onLines: (lines: ParsedLogLine[]) => void) {
  const [streaming, setStreaming] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const [statusErr, setStatusErr] = useState(false);

  const onLinesRef = useRef(onLines);
  onLinesRef.current = onLines;
  const serverRef = useRef(server);
  serverRef.current = server;

  const streamIdRef = useRef<string | null>(null);
  const listenersRef = useRef<UnlistenFn[]>([]);
  const bufRef = useRef("");
  const seqRef = useRef(0);

  const detach = useCallback(() => {
    const list = listenersRef.current;
    listenersRef.current = [];
    for (const un of list) void un();
  }, []);

  const stop = useCallback(async () => {
    const sid = streamIdRef.current;
    streamIdRef.current = null;
    detach();
    bufRef.current = "";
    setStreaming(false);
    if (sid) await api.sshExecStop(sid).catch(() => undefined);
  }, [detach]);

  const start = useCallback(
    async (path: string) => {
      const target = path.trim();
      if (!target) {
        setStatus("로그 경로를 입력하세요");
        setStatusErr(true);
        return;
      }
      await stop();
      const sid = uuid();
      streamIdRef.current = sid;
      bufRef.current = "";
      seqRef.current = 0;
      setStreaming(true);
      setStatus("연결 중…");
      setStatusErr(false);

      const isCurrent = () => streamIdRef.current === sid;
      /** Keep the listener only if this stream is still the active one. */
      const keep = (un: UnlistenFn) => {
        if (isCurrent()) listenersRef.current.push(un);
        else void un();
      };

      try {
        keep(
          await listen<LogStreamOutputEvent>("log-stream-output", (ev) => {
            if (ev.payload.streamId !== sid || !isCurrent()) return;
            const r = parseLogChunk(bufRef.current, ev.payload.data, seqRef.current);
            bufRef.current = r.rest;
            seqRef.current = r.nextSeq;
            if (r.lines.length > 0) onLinesRef.current(r.lines);
          }),
        );
        keep(
          await listen<LogStreamClosedEvent>("log-stream-closed", (ev) => {
            if (ev.payload.streamId !== sid || !isCurrent()) return;
            // Flush a final line that had no trailing newline.
            const tail = parseLogChunk(bufRef.current, "\n", seqRef.current);
            bufRef.current = "";
            seqRef.current = tail.nextSeq;
            if (tail.lines.length > 0) onLinesRef.current(tail.lines);
            streamIdRef.current = null;
            detach();
            setStreaming(false);
            const reason = ev.payload.reason;
            setStatus(reason === "closed" ? "스트림 종료" : `스트림 종료: ${reason}`);
            setStatusErr(reason !== "closed" && reason !== "stopped");
          }),
        );
        if (!isCurrent()) return;
        const srv = serverRef.current;
        await runWithSessionSecret(srv, () =>
          api.sshExecStream(srv.id, sid, tailCommand(target)),
        );
        if (isCurrent()) {
          setStatus(`스트리밍: ${target}`);
          setStatusErr(false);
        }
      } catch (e) {
        if (!isCurrent()) return;
        streamIdRef.current = null;
        detach();
        setStreaming(false);
        setStatus(String(e));
        setStatusErr(true);
      }
    },
    [stop, detach],
  );

  useEffect(() => {
    return () => {
      void stop();
    };
  }, [stop]);

  return { streaming, status, statusErr, setStatus, setStatusErr, start, stop };
}
