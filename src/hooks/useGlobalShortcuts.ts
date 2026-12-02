import { useEffect, useRef } from "react";
import { matchShortcut, shouldHandleShortcut } from "../lib/shortcuts";

export interface ShortcutHandlers {
  onNewTerminal: () => void;
  onClosePane: () => void;
  onSwitchServer: (index: number) => void;
  onToggleFiles: () => void;
  onToggleLogViewer: () => void;
  onCloseOverlay: () => void;
}

const OPEN_MODAL = '[aria-modal="true"]:not([hidden])';

/** App-wide keyboard shortcuts. Modals take priority; a modal being open disables them all. */
export function useGlobalShortcuts(handlers: ShortcutHandlers, ctx: { overlayOpen: boolean }) {
  const handlersRef = useRef(handlers);
  handlersRef.current = handlers;
  const overlayOpenRef = useRef(ctx.overlayOpen);
  overlayOpenRef.current = ctx.overlayOpen;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing) return;
      const action = matchShortcut(e);
      if (!action) return;
      const modalOpen = document.querySelector(OPEN_MODAL) !== null;
      if (!shouldHandleShortcut(action, e.target, { overlayOpen: overlayOpenRef.current, modalOpen })) return;
      e.preventDefault();
      const h = handlersRef.current;
      switch (action.type) {
        case "new-terminal":
          return h.onNewTerminal();
        case "close-pane":
          return h.onClosePane();
        case "toggle-files":
          return h.onToggleFiles();
        case "toggle-log-viewer":
          return h.onToggleLogViewer();
        case "close-overlay":
          return h.onCloseOverlay();
        case "switch-server":
          return h.onSwitchServer(action.index);
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);
}
