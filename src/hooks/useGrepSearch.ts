import { useCallback, useEffect, useRef, useState } from "react";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { v4 as uuid } from "uuid";
import { api, runWithSessionSecret } from "../api";
import { grepCommand, parseGrepChunk, type GrepResultLine } from "../lib/logParse";
import type { LogStreamClosedEvent, LogStreamOutputEvent, Server } from "../types";

/**
 * One-shot `grep -n -E` over a PTY-less SSH exec channel.
 *
 * grep exits naturally after scanning, so the stream closes on its own.
 * Exit-code semantics: 0 = matches found, 1 = no matches, ≥2 = error.
 * The hook maps these to `status` messages the UI can show.
 */
export function useGrepSearch(server: Server, onLines: (lines: GrepResultLine[]) => void) {
  const [running, setRunning] = useState(false);
  const [done, setDone] = useState(false);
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
    setRunning(false);
    if (sid) await api.sshExecStop(sid).catch(() => undefined);
  }, [detach]);

  const search = useCallback(
    async (path: string, pattern: string, contextLines: number) => {
      const target = path.trim();
      const pat = pattern.trim();
      if (!target) {
        setStatus("로그 경로를 입력하세요");
        setStatusErr(true);
        return;
      }
      if (!pat) {
        setStatus("검색 패턴을 입력하세요");
        setStatusErr(true);
        return;
      }
      await stop();
      const sid = uuid();
      streamIdRef.current = sid;
      bufRef.current = "";
      seqRef.current = 0;
      setRunning(true);
      setDone(false);
      setStatus("검색 중…");
      setStatusErr(false);

      const isCurrent = () => streamIdRef.current === sid;
      const keep = (un: UnlistenFn) => {
        if (isCurrent()) listenersRef.current.push(un);
        else void un();
      };

      try {
        keep(
          await listen<LogStreamOutputEvent>("log-stream-output", (ev) => {
            if (ev.payload.streamId !== sid || !isCurrent()) return;
            const r = parseGrepChunk(bufRef.current, ev.payload.data, seqRef.current);
            bufRef.current = r.rest;
            seqRef.current = r.nextSeq;
            if (r.lines.length > 0) onLinesRef.current(r.lines);
          }),
        );
        keep(
          await listen<LogStreamClosedEvent>("log-stream-closed", (ev) => {
            if (ev.payload.streamId !== sid || !isCurrent()) return;
            const tail = parseGrepChunk(bufRef.current, "\n", seqRef.current);
            bufRef.current = "";
            seqRef.current = tail.nextSeq;
            if (tail.lines.length > 0) onLinesRef.current(tail.lines);
            streamIdRef.current = null;
            detach();
            setRunning(false);
            setDone(true);
            const reason = ev.payload.reason;
            if (reason === "closed") {
              // grep exit 0: matches were found; count shown by component
              setStatus(null);
              setStatusErr(false);
            } else if (reason === "exit 1") {
              // grep exit 1: no matches (not an error)
              setStatus("일치하는 줄이 없습니다");
              setStatusErr(false);
            } else if (reason === "stopped") {
              setStatus("검색 중단됨");
              setStatusErr(false);
            } else {
              setStatus(`오류: ${reason}`);
              setStatusErr(true);
            }
          }),
        );
        if (!isCurrent()) return;
        const srv = serverRef.current;
        await runWithSessionSecret(srv, () =>
          api.sshExecStream(srv.id, sid, grepCommand(target, pat, contextLines)),
        );
      } catch (e) {
        if (!isCurrent()) return;
        streamIdRef.current = null;
        detach();
        setRunning(false);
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

  return { running, done, status, statusErr, setStatus, setStatusErr, search, stop };
}
