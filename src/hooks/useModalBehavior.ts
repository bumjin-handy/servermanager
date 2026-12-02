import { useCallback, useEffect, useRef, type RefObject } from "react";

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

export function getFocusable(root: HTMLElement): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(
    (el) => !el.hasAttribute("disabled") && el.getAttribute("aria-hidden") !== "true",
  );
}

/**
 * 모달 공통 동작: Esc 닫기, Tab 포커스 순환, 초기 포커스, 닫힌 뒤 포커스 복원, role/aria-modal.
 * dirty 이면 바깥 클릭으로 닫지 않는다(Esc 와 닫기 버튼은 그대로 동작).
 * 반환하는 onBackdropClick 을 배경 요소의 onClick 에 연결한다.
 */
export function useModalBehavior(
  ref: RefObject<HTMLElement | null>,
  onClose: () => void,
  opts: { dirty?: boolean; active?: boolean } = {},
) {
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const active = opts.active ?? true;
  const dirtyRef = useRef(!!opts.dirty);
  dirtyRef.current = !!opts.dirty;

  useEffect(() => {
    const root = ref.current;
    if (!active || !root) return;
    const previous = document.activeElement as HTMLElement | null;

    if (!root.getAttribute("role")) root.setAttribute("role", "dialog");
    root.setAttribute("aria-modal", "true");

    if (!root.contains(document.activeElement)) {
      const items = getFocusable(root);
      const preferred =
        root.querySelector<HTMLElement>("[data-autofocus]") ??
        items.find((el) => !el.classList.contains("icon-btn")) ??
        items[0];
      if (preferred) {
        preferred.focus();
      } else {
        if (!root.hasAttribute("tabindex")) root.setAttribute("tabindex", "-1");
        root.focus();
      }
    }

    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;
      const target = e.target as Node | null;
      const active = document.activeElement;
      const inside =
        (target && root.contains(target)) ||
        active === document.body ||
        active === null;
      if (!inside) return;

      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        onCloseRef.current();
        return;
      }
      if (e.key === "Tab") {
        const items = getFocusable(root);
        if (items.length === 0) {
          e.preventDefault();
          return;
        }
        const first = items[0];
        const last = items[items.length - 1];
        if (!root.contains(active) || active === root) {
          e.preventDefault();
          (e.shiftKey ? last : first).focus();
        } else if (e.shiftKey && active === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && active === last) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("keydown", onKey);
      if (previous && previous.isConnected) previous.focus();
    };
  }, [ref, active]);

  const onBackdropClick = useCallback(() => {
    if (!dirtyRef.current) onCloseRef.current();
  }, []);

  return { onBackdropClick };
}
