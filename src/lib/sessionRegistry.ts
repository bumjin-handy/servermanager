export type SessionStatus = "connecting" | "ready" | "error" | "closed";

type Listener = (sessionId: string, status: SessionStatus, detail?: string) => void;

interface Waiter {
  resolve: () => void;
  reject: (e: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

export function createSessionRegistry() {
  const statuses = new Map<string, { status: SessionStatus; detail?: string }>();
  const waiters = new Map<string, Set<Waiter>>();
  const listeners = new Set<Listener>();

  const settle = (sessionId: string, error?: Error) => {
    const set = waiters.get(sessionId);
    if (!set) return;
    waiters.delete(sessionId);
    for (const w of set) {
      clearTimeout(w.timer);
      if (error) w.reject(error);
      else w.resolve();
    }
  };

  return {
    report(sessionId: string, status: SessionStatus, detail?: string) {
      statuses.set(sessionId, { status, detail });
      for (const l of listeners) l(sessionId, status, detail);
      if (status === "ready") settle(sessionId);
      else if (status === "error" || status === "closed") {
        settle(sessionId, new Error(detail || (status === "closed" ? "세션이 닫혔습니다" : "연결 실패")));
      }
    },
    getStatus(sessionId: string) {
      return statuses.get(sessionId)?.status;
    },
    /** Resolves when the session is ready; rejects on error, close, or timeout. */
    waitForReady(sessionId: string, timeoutMs = 30000): Promise<void> {
      const cur = statuses.get(sessionId);
      if (cur?.status === "ready") return Promise.resolve();
      if (cur?.status === "error" || cur?.status === "closed") {
        return Promise.reject(new Error(cur.detail || "연결 실패"));
      }
      return new Promise<void>((resolve, reject) => {
        const waiter: Waiter = {
          resolve,
          reject,
          timer: setTimeout(() => {
            waiters.get(sessionId)?.delete(waiter);
            reject(new Error("세션 연결 시간이 초과되었습니다"));
          }, timeoutMs),
        };
        let set = waiters.get(sessionId);
        if (!set) {
          set = new Set();
          waiters.set(sessionId, set);
        }
        set.add(waiter);
      });
    },
    subscribe(listener: Listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    /** Drop a session (pane unmounted). Pending waiters are rejected. */
    forget(sessionId: string) {
      settle(sessionId, new Error("세션이 닫혔습니다"));
      statuses.delete(sessionId);
      for (const l of listeners) l(sessionId, "closed", undefined);
    },
  };
}

export const sessionRegistry = createSessionRegistry();
