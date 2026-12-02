import "@testing-library/jest-dom/vitest";
import { cleanup } from "@testing-library/react";
import { afterEach, vi } from "vitest";

afterEach(() => {
  cleanup();
});
// jsdom 에는 ResizeObserver 가 없다. react-window 가 쓰므로 아무 일도 하지 않는 대체 구현을 둔다.
if (typeof globalThis.ResizeObserver === "undefined") {
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
}

export const invokeMock = vi.fn();
export const listenMock = vi.fn();
export const emitMock = vi.fn();

vi.mock("@tauri-apps/api/core", () => ({
  invoke: (...args: unknown[]) => invokeMock(...args),
}));

vi.mock("@tauri-apps/api/event", () => ({
  listen: (...args: unknown[]) => listenMock(...args),
  emit: (...args: unknown[]) => emitMock(...args),
}));

/** 각 테스트 전에 호출해 모킹 상태를 초기화한다. listen 은 unlisten 함수를 돌려준다. */
export function resetTauriMocks() {
  invokeMock.mockReset();
  emitMock.mockReset();
  listenMock.mockReset();
  listenMock.mockImplementation(async () => () => {});
}
