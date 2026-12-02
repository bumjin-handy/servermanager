import type { SessionStatus } from "./sessionRegistry";

/** Combine the statuses of a server's sessions into one: error > connecting > ready > closed. */
export function aggregateServerStatus(
  sessionIds: string[],
  getStatus: (sessionId: string) => SessionStatus | undefined,
): SessionStatus | null {
  const found = new Set<SessionStatus>();
  for (const id of sessionIds) {
    const s = getStatus(id);
    if (s) found.add(s);
  }
  for (const s of ["error", "connecting", "ready", "closed"] as const) {
    if (found.has(s)) return s;
  }
  return null;
}

export function statusLabel(status: SessionStatus): string {
  switch (status) {
    case "connecting":
      return "연결 중";
    case "ready":
      return "연결됨";
    case "error":
      return "오류";
    case "closed":
      return "끊김";
  }
}
