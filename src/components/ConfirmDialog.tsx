import { useEffect, useRef, useSyncExternalStore } from "react";
import { getPendingConfirm, resolveConfirm, subscribeConfirm } from "../lib/confirm";

export function ConfirmDialog() {
  const pending = useSyncExternalStore(subscribeConfirm, getPendingConfirm, getPendingConfirm);
  const okRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!pending) return;
    okRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        resolveConfirm(false);
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [pending]);

  if (!pending) return null;
  return (
    <div className="modal-backdrop" style={{ zIndex: 2000 }} onClick={() => resolveConfirm(false)}>
      <div
        className="modal"
        role="alertdialog"
        aria-modal="true"
        aria-label={pending.title}
        style={{ width: "380px" }}
        onClick={(e) => e.stopPropagation()}
      >
        <h3>{pending.title}</h3>
        <p style={{ whiteSpace: "pre-wrap", margin: "8px 0 16px" }}>{pending.message}</p>
        <div className="form-actions">
          <button type="button" className="btn" onClick={() => resolveConfirm(false)}>
            취소
          </button>
          <button
            ref={okRef}
            type="button"
            className={`btn ${pending.danger ? "danger" : "primary"}`}
            onClick={() => resolveConfirm(true)}
          >
            {pending.confirmLabel ?? "확인"}
          </button>
        </div>
      </div>
    </div>
  );
}
