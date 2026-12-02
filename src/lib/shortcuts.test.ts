import { describe, expect, it } from "vitest";
import { isEditableTarget, matchShortcut, shouldHandleShortcut } from "./shortcuts";

const ev = (key: string, o: Partial<Record<string, boolean | string>> = {}) => ({
  type: "keydown",
  key,
  ctrlKey: false,
  shiftKey: false,
  altKey: false,
  metaKey: false,
  ...o,
});
const ctrlShift = (key: string, o = {}) => ev(key, { ctrlKey: true, shiftKey: true, ...o });

describe("matchShortcut", () => {
  it("maps Ctrl+Shift combos regardless of letter case", () => {
    expect(matchShortcut(ctrlShift("T"))).toEqual({ type: "new-terminal" });
    expect(matchShortcut(ctrlShift("t"))).toEqual({ type: "new-terminal" });
    expect(matchShortcut(ctrlShift("W"))).toEqual({ type: "close-pane" });
    expect(matchShortcut(ctrlShift("F"))).toEqual({ type: "toggle-files" });
    expect(matchShortcut(ctrlShift("L"))).toEqual({ type: "toggle-log-viewer" });
  });
  it("maps Ctrl+1..9 to a zero-based server index", () => {
    expect(matchShortcut(ev("1", { ctrlKey: true }))).toEqual({ type: "switch-server", index: 0 });
    expect(matchShortcut(ev("9", { ctrlKey: true }))).toEqual({ type: "switch-server", index: 8 });
    expect(matchShortcut(ev("0", { ctrlKey: true }))).toBeNull();
  });
  it("maps a bare Escape to close-overlay", () => {
    expect(matchShortcut(ev("Escape"))).toEqual({ type: "close-overlay" });
    expect(matchShortcut(ev("Escape", { ctrlKey: true }))).toBeNull();
  });
  it("ignores other combos, keyup, Alt and Meta", () => {
    expect(matchShortcut(ev("t", { ctrlKey: true }))).toBeNull();
    expect(matchShortcut(ev("T", { shiftKey: true }))).toBeNull();
    expect(matchShortcut(ctrlShift("T", { altKey: true }))).toBeNull();
    expect(matchShortcut(ctrlShift("T", { metaKey: true }))).toBeNull();
    expect(matchShortcut(ctrlShift("T", { type: "keyup" }))).toBeNull();
    expect(matchShortcut(ev("1", { ctrlKey: true, shiftKey: true }))).toBeNull();
    expect(matchShortcut(ctrlShift("X"))).toBeNull();
  });
});

describe("isEditableTarget", () => {
  it("treats inputs, textareas and contentEditable as editable", () => {
    expect(isEditableTarget(document.createElement("input"))).toBe(true);
    expect(isEditableTarget(document.createElement("textarea"))).toBe(true);
    const div = document.createElement("div");
    div.contentEditable = "true";
    Object.defineProperty(div, "isContentEditable", { value: true });
    expect(isEditableTarget(div)).toBe(true);
    expect(isEditableTarget(document.createElement("button"))).toBe(false);
    expect(isEditableTarget(null)).toBe(false);
  });
  it("does not treat the xterm helper textarea as editable", () => {
    const ta = document.createElement("textarea");
    ta.className = "xterm-helper-textarea";
    expect(isEditableTarget(ta)).toBe(false);
  });
});

describe("shouldHandleShortcut", () => {
  const free = { overlayOpen: true, modalOpen: false };
  const input = (value: string) => {
    const el = document.createElement("input");
    el.value = value;
    return el;
  };

  it("blocks everything while a modal is open", () => {
    const ctx = { overlayOpen: true, modalOpen: true };
    expect(shouldHandleShortcut({ type: "new-terminal" }, document.body, ctx)).toBe(false);
    expect(shouldHandleShortcut({ type: "close-overlay" }, document.body, ctx)).toBe(false);
  });
  it("allows Ctrl+Shift combos inside inputs", () => {
    expect(shouldHandleShortcut({ type: "new-terminal" }, input("abc"), free)).toBe(true);
    expect(shouldHandleShortcut({ type: "toggle-files" }, input("abc"), free)).toBe(true);
  });
  it("blocks Ctrl+digit server switching inside inputs but not elsewhere", () => {
    const a = { type: "switch-server", index: 1 } as const;
    expect(shouldHandleShortcut(a, input(""), free)).toBe(false);
    expect(shouldHandleShortcut(a, document.body, free)).toBe(true);
  });
  it("closes the overlay on Esc only when one is open", () => {
    expect(shouldHandleShortcut({ type: "close-overlay" }, document.body, free)).toBe(true);
    expect(
      shouldHandleShortcut({ type: "close-overlay" }, document.body, { overlayOpen: false, modalOpen: false }),
    ).toBe(false);
  });
  it("closes the overlay on Esc from an empty input but not a filled one", () => {
    expect(shouldHandleShortcut({ type: "close-overlay" }, input(""), free)).toBe(true);
    expect(shouldHandleShortcut({ type: "close-overlay" }, input("검색어"), free)).toBe(false);
  });
  it("leaves Esc to the terminal", () => {
    const ta = document.createElement("textarea");
    ta.className = "xterm-helper-textarea";
    expect(shouldHandleShortcut({ type: "close-overlay" }, ta, free)).toBe(false);
  });
});
