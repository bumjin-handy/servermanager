import { useCallback, useEffect, useRef, useState } from "react";

/** 로그 뷰어가 메모리에 유지하는 최대 줄 수. */
export const MAX_LOG_LINES = 5000;

/**
 * 들어오는 항목을 requestAnimationFrame 단위로 모아 한 번에 상태에 반영한다.
 * 항목 수가 max 를 넘으면 오래된 것부터 버린다.
 */
export function useBatchedLines<T>(max: number = MAX_LOG_LINES) {
  const [items, setItems] = useState<T[]>([]);
  const pendingRef = useRef<T[]>([]);
  const rafRef = useRef<number | null>(null);

  const flush = useCallback(() => {
    rafRef.current = null;
    const batch = pendingRef.current;
    if (batch.length === 0) return;
    pendingRef.current = [];
    setItems((prev) => {
      const next = prev.concat(batch);
      return next.length > max ? next.slice(next.length - max) : next;
    });
  }, [max]);

  const push = useCallback(
    (incoming: T[]) => {
      if (incoming.length === 0) return;
      pendingRef.current.push(...incoming);
      if (rafRef.current === null) rafRef.current = requestAnimationFrame(flush);
    },
    [flush],
  );

  const cancelPending = useCallback(() => {
    pendingRef.current = [];
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
  }, []);

  const clear = useCallback(() => {
    cancelPending();
    setItems([]);
  }, [cancelPending]);

  useEffect(() => cancelPending, [cancelPending]);

  return { items, push, clear };
}
