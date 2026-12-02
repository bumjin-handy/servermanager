export type ShortcutAction =
  | { type: "new-terminal" }
  | { type: "close-pane" }
  | { type: "toggle-files" }
  | { type: "toggle-log-viewer" }
  | { type: "close-overlay" }
  | { type: "switch-server"; index: number };

interface KeyLike {
  type: string;
  key: string;
  ctrlKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
  metaKey?: boolean;
}

/** Tooltip text for toolbar buttons. */
export const SHORTCUT_LABEL = {
  newTerminal: "Ctrl+Shift+T",
  closePane: "Ctrl+Shift+W",
  files: "Ctrl+Shift+F",
  logViewer: "Ctrl+Shift+L",
} as const;

export function withShortcut(title: string, shortcut: string): string {
  return `${title} (${shortcut})`;
}

/** Pure key matching; whether the action may run in the current focus is decided by shouldHandleShortcut. */
export function matchShortcut(e: KeyLike): ShortcutAction | null {
  if (e.type !== "keydown" || e.altKey || e.metaKey) return null;
  if (!e.ctrlKey) {
    return e.key === "Escape" && !e.shiftKey ? { type: "close-overlay" } : null;
  }
  if (e.shiftKey) {
    switch (e.key.toLowerCase()) {
      case "t":
        return { type: "new-terminal" };
      case "w":
        return { type: "close-pane" };
      case "f":
        return { type: "toggle-files" };
      case "l":
        return { type: "toggle-log-viewer" };
      default:
        return null;
    }
  }
  if (/^[1-9]$/.test(e.key)) return { type: "switch-server", index: Number(e.key) - 1 };
  return null;
}

export function isTerminalTarget(target: EventTarget | null): boolean {
  return target instanceof HTMLElement && target.classList.contains("xterm-helper-textarea");
}

/** Text inputs and contentEditable. The xterm helper textarea is not counted as editable. */
export function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement) || isTerminalTarget(target)) return false;
  return (
    target instanceof HTMLInputElement ||
    target instanceof HTMLTextAreaElement ||
    target instanceof HTMLSelectElement ||
    target.isContentEditable === true
  );
}

function editableValue(target: EventTarget | null): string {
  if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) return target.value;
  if (target instanceof HTMLElement && target.isContentEditable === true) return target.textContent ?? "";
  return "";
}

export function shouldHandleShortcut(
  action: ShortcutAction,
  target: EventTarget | null,
  ctx: { overlayOpen: boolean; modalOpen: boolean },
): boolean {
  if (ctx.modalOpen) return false;
  switch (action.type) {
    case "close-overlay":
      if (!ctx.overlayOpen || isTerminalTarget(target)) return false;
      return !isEditableTarget(target) || editableValue(target) === "";
    case "switch-server":
      return !isEditableTarget(target);
    default:
      return true;
  }
}
