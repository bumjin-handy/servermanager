import { describe, expect, it } from "vitest";
import {
  DEFAULT_FONT_SIZE,
  MAX_FONT_SIZE,
  MIN_FONT_SIZE,
  clampFontSize,
  classifyTerminalKey,
  loadFontSize,
  nextTerminalNumber,
  saveFontSize,
} from "./terminalKeys";

const key = (key: string, o: Partial<KeyboardEvent> = {}) => ({
  type: "keydown",
  key,
  ctrlKey: true,
  shiftKey: true,
  altKey: false,
  metaKey: false,
  ...o,
});

describe("classifyTerminalKey", () => {
  it("maps app combos", () => {
    expect(classifyTerminalKey(key("C"))).toBe("copy");
    expect(classifyTerminalKey(key("V"))).toBe("paste");
    expect(classifyTerminalKey(key("+"))).toBe("zoom-in");
    expect(classifyTerminalKey(key("="))).toBe("zoom-in");
    expect(classifyTerminalKey(key("_"))).toBe("zoom-out");
    expect(classifyTerminalKey(key("-"))).toBe("zoom-out");
  });
  it("hands global shortcuts to the app instead of xterm", () => {
    expect(classifyTerminalKey(key("T"))).toBe("app");
    expect(classifyTerminalKey(key("W"))).toBe("app");
    expect(classifyTerminalKey(key("F"))).toBe("app");
    expect(classifyTerminalKey(key("L"))).toBe("app");
    expect(classifyTerminalKey(key("3", { shiftKey: false }))).toBe("app");
    expect(classifyTerminalKey(key("Escape", { ctrlKey: false, shiftKey: false }))).toBe("pass");
  });
  it("passes other keys to xterm", () => {
    expect(classifyTerminalKey(key("c", { shiftKey: false }))).toBe("pass");
    expect(classifyTerminalKey(key("a"))).toBe("pass");
    expect(classifyTerminalKey(key("C", { altKey: true }))).toBe("pass");
    expect(classifyTerminalKey(key("C", { type: "keyup" }))).toBe("pass");
  });
});

describe("font size", () => {
  it("clamps to limits", () => {
    expect(clampFontSize(2)).toBe(MIN_FONT_SIZE);
    expect(clampFontSize(99)).toBe(MAX_FONT_SIZE);
    expect(clampFontSize(15.4)).toBe(15);
    expect(clampFontSize(NaN)).toBe(DEFAULT_FONT_SIZE);
  });
  it("persists and loads", () => {
    const store = new Map<string, string>();
    const storage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) };
    expect(loadFontSize(storage)).toBe(DEFAULT_FONT_SIZE);
    saveFontSize(17, storage);
    expect(loadFontSize(storage)).toBe(17);
    store.set("terminalFontSize", "abc");
    expect(loadFontSize(storage)).toBe(DEFAULT_FONT_SIZE);
  });
});

describe("nextTerminalNumber", () => {
  it("avoids duplicate titles", () => {
    expect(nextTerminalNumber([])).toBe(1);
    expect(nextTerminalNumber(["터미널 1", "터미널 3"])).toBe(4);
    expect(nextTerminalNumber(["로그수집", "터미널 2"])).toBe(3);
  });
});
