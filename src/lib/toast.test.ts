import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { toast, getToasts, dismissToast, resetToasts, subscribeToasts } from "./toast";

describe("toast", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    resetToasts();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("큐에 들어온 순서대로 유지한다", () => {
    toast.info("a");
    toast.success("b");
    toast.error("c");
    expect(getToasts().map((t) => [t.kind, t.message])).toEqual([
      ["info", "a"],
      ["success", "b"],
      ["error", "c"],
    ]);
  });

  it("info/success 는 자동으로 사라지고 error 는 유지된다", () => {
    toast.info("a");
    toast.success("b");
    toast.error("c");
    vi.advanceTimersByTime(10_000);
    expect(getToasts().map((t) => t.message)).toEqual(["c"]);
  });

  it("dismissToast 로 직접 닫을 수 있고 구독자에게 알린다", () => {
    const listener = vi.fn();
    const unsubscribe = subscribeToasts(listener);
    const id = toast.error("x");
    expect(listener).toHaveBeenCalledTimes(1);
    dismissToast(id);
    expect(getToasts()).toEqual([]);
    expect(listener).toHaveBeenCalledTimes(2);
    unsubscribe();
    toast.info("y");
    expect(listener).toHaveBeenCalledTimes(2);
  });
});
