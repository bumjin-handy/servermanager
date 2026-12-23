/**
 * useServerHealthCheck
 *
 * 등록된 서버들의 TCP 연결 가능 여부를 주기적으로 확인한다.
 * SSH 세션이 없는 서버에 대한 사이드바 상태 도트에 사용된다.
 *
 * Returns Map<serverId, "up" | "down"> — 한 번도 체크 안 된 서버는 포함 안 됨.
 */
import { useEffect, useRef, useState } from "react";
import { api } from "../api";
import type { Server } from "../types";

export type TcpHealth = "up" | "down";

const INTERVAL_MS = 30_000;
const INITIAL_DELAY_MS = 2_000;

export function useServerHealthCheck(servers: Server[]): Map<string, TcpHealth> {
  const [healthMap, setHealthMap] = useState<Map<string, TcpHealth>>(new Map());
  const serversRef = useRef(servers);
  serversRef.current = servers;

  useEffect(() => {
    let alive = true;

    const checkAll = async () => {
      const current = serversRef.current;
      const results = await Promise.allSettled(
        current.map(async (s) => {
          const ok = await api.tcpCheck(s.host, s.port);
          return { id: s.id, ok };
        }),
      );
      if (!alive) return;
      setHealthMap((prev) => {
        const next = new Map(prev);
        for (const r of results) {
          if (r.status === "fulfilled") {
            next.set(r.value.id, r.value.ok ? "up" : "down");
          }
        }
        return next;
      });
    };

    const initialTimer = setTimeout(() => {
      void checkAll();
    }, INITIAL_DELAY_MS);

    const intervalTimer = setInterval(() => {
      void checkAll();
    }, INTERVAL_MS);

    return () => {
      alive = false;
      clearTimeout(initialTimer);
      clearInterval(intervalTimer);
    };
  }, []);

  return healthMap;
}
