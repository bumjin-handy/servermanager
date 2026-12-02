export const DEFAULT_FONT_SIZE = 13;
export const MIN_FONT_SIZE = 8;
export const MAX_FONT_SIZE = 32;
const FONT_KEY = "terminalFontSize";

import { matchShortcut } from "./shortcuts";

/** "app" = a global shortcut: xterm must not handle it, the event continues to the app's document listener. */
export type TerminalKeyAction = "copy" | "paste" | "zoom-in" | "zoom-out" | "app" | "pass";

interface KeyLike {
  type: string;
  key: string;
  ctrlKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
  metaKey?: boolean;
}

/** Decide whether a key press is an app shortcut or should go to xterm ("pass"). */
export function classifyTerminalKey(e: KeyLike): TerminalKeyAction {
  const shortcut = matchShortcut(e);
  // Esc stays with the terminal (vim, less, ...).
  if (shortcut && shortcut.type !== "close-overlay") return "app";
  if (e.type !== "keydown" || !e.ctrlKey || !e.shiftKey || e.altKey || e.metaKey) return "pass";
  switch (e.key) {
    case "C":
    case "c":
      return "copy";
    case "V":
    case "v":
      return "paste";
    case "+":
    case "=":
      return "zoom-in";
    case "_":
    case "-":
      return "zoom-out";
    default:
      return "pass";
  }
}

export function clampFontSize(n: number): number {
  if (!Number.isFinite(n)) return DEFAULT_FONT_SIZE;
  return Math.min(MAX_FONT_SIZE, Math.max(MIN_FONT_SIZE, Math.round(n)));
}

type StorageLike = Pick<Storage, "getItem" | "setItem">;

export function loadFontSize(storage: StorageLike = localStorage): number {
  const raw = storage.getItem(FONT_KEY);
  if (raw === null) return DEFAULT_FONT_SIZE;
  const n = Number(raw);
  return Number.isFinite(n) ? clampFontSize(n) : DEFAULT_FONT_SIZE;
}

export function saveFontSize(size: number, storage: StorageLike = localStorage) {
  storage.setItem(FONT_KEY, String(clampFontSize(size)));
}

/** Next number for a "터미널 N" title that does not collide with existing ones. */
export function nextTerminalNumber(titles: string[]): number {
  let max = 0;
  for (const t of titles) {
    const m = /^터미널 (\d+)$/.exec(t);
    if (m) max = Math.max(max, Number(m[1]));
  }
  return max + 1;
}
