import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createSessionRegistry } from "./sessionRegistry";

describe("sessionRegistry", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("resolves when the session becomes ready", async () => {
    const reg = createSessionRegistry();
    reg.report("s1", "connecting");
    const p = reg.waitForReady("s1");
    reg.report("s1", "ready");
    await expect(p).resolves.toBeUndefined();
  });

  it("resolves immediately when already ready", async () => {
    const reg = createSessionRegistry();
    reg.report("s1", "ready");
    await expect(reg.waitForReady("s1")).resolves.toBeUndefined();
  });

  it("rejects with the detail on error", async () => {
    const reg = createSessionRegistry();
    const p = reg.waitForReady("s1");
    const assertion = expect(p).rejects.toThrow("auth failed");
    reg.report("s1", "error", "auth failed");
    await assertion;
  });

  it("rejects when the session closes before ready", async () => {
    const reg = createSessionRegistry();
    reg.report("s1", "connecting");
    const p = reg.waitForReady("s1");
    const assertion = expect(p).rejects.toThrow("closed");
    reg.report("s1", "closed", "closed");
    await assertion;
  });

  it("rejects on timeout", async () => {
    const reg = createSessionRegistry();
    reg.report("s1", "connecting");
    const p = reg.waitForReady("s1", 1000);
    const assertion = expect(p).rejects.toThrow(/시간/);
    await vi.advanceTimersByTimeAsync(1000);
    await assertion;
  });

  it("does not time out after becoming ready", async () => {
    const reg = createSessionRegistry();
    const p = reg.waitForReady("s1", 1000);
    reg.report("s1", "ready");
    await vi.advanceTimersByTimeAsync(2000);
    await expect(p).resolves.toBeUndefined();
  });

  it("notifies subscribers and supports unsubscribe", () => {
    const reg = createSessionRegistry();
    const fn = vi.fn();
    const off = reg.subscribe(fn);
    reg.report("s1", "connecting");
    expect(fn).toHaveBeenCalledWith("s1", "connecting", undefined);
    off();
    reg.report("s1", "ready");
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it("forget rejects pending waiters and clears status", async () => {
    const reg = createSessionRegistry();
    const p = reg.waitForReady("s1");
    const assertion = expect(p).rejects.toThrow();
    reg.forget("s1");
    await assertion;
    expect(reg.getStatus("s1")).toBeUndefined();
  });
});
