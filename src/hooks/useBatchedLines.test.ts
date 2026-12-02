import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useBatchedLines } from "./useBatchedLines";

let queue: Map<number, FrameRequestCallback>;
let nextId: number;

beforeEach(() => {
  queue = new Map();
  nextId = 1;
  vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
    const id = nextId++;
    queue.set(id, cb);
    return id;
  });
  vi.spyOn(window, "cancelAnimationFrame").mockImplementation((id) => {
    queue.delete(id);
  });
});

afterEach(() => {
  vi.restoreAllMocks();
});

function runFrame() {
  const cbs = [...queue.values()];
  queue.clear();
  act(() => cbs.forEach((cb) => cb(0)));
}

describe("useBatchedLines", () => {
  it("한 프레임 안의 여러 push 를 한 번의 상태 갱신으로 모은다", () => {
    let renders = 0;
    const { result } = renderHook(() => {
      renders++;
      return useBatchedLines<number>(100);
    });
    const before = renders;
    act(() => {
      result.current.push([1, 2]);
      result.current.push([3]);
      result.current.push([4, 5]);
    });
    expect(window.requestAnimationFrame).toHaveBeenCalledTimes(1);
    expect(result.current.items).toEqual([]);
    runFrame();
    expect(result.current.items).toEqual([1, 2, 3, 4, 5]);
    expect(renders - before).toBe(1);
  });

  it("최대 개수를 넘으면 오래된 항목부터 버린다", () => {
    const { result } = renderHook(() => useBatchedLines<number>(3));
    act(() => result.current.push([1, 2, 3, 4, 5]));
    runFrame();
    expect(result.current.items).toEqual([3, 4, 5]);
    act(() => result.current.push([6]));
    runFrame();
    expect(result.current.items).toEqual([4, 5, 6]);
  });

  it("clear 는 대기 중인 항목과 프레임 요청을 취소한다", () => {
    const { result } = renderHook(() => useBatchedLines<number>(10));
    act(() => result.current.push([1]));
    runFrame();
    act(() => result.current.push([2]));
    act(() => result.current.clear());
    runFrame();
    expect(result.current.items).toEqual([]);
  });

  it("언마운트하면 대기 중인 프레임 요청을 취소한다", () => {
    const { result, unmount } = renderHook(() => useBatchedLines<number>(10));
    act(() => result.current.push([1]));
    expect(queue.size).toBe(1);
    unmount();
    expect(queue.size).toBe(0);
  });
});
