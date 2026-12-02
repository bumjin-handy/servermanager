import { sessionRegistry } from "../lib/sessionRegistry";
import { statusLabel } from "../lib/sessionStatus";
import type { SessionStatus } from "../lib/sessionRegistry";
import { useSessionStatusVersion } from "../hooks/useSessionStatusVersion";

export function StatusDot({ status }: { status: SessionStatus | null | undefined }) {
  if (!status) return null;
  return (
    <span
      className={`status-dot ${status}`}
      title={statusLabel(status)}
      role="img"
      aria-label={statusLabel(status)}
    />
  );
}

export function SessionStatusDot({ sessionId }: { sessionId: string }) {
  useSessionStatusVersion();
  return <StatusDot status={sessionRegistry.getStatus(sessionId)} />;
}
