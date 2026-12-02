import { describe, expect, it } from "vitest";
import { aggregateServerStatus, statusLabel } from "./sessionStatus";

describe("aggregateServerStatus", () => {
  const map = (m: Record<string, "connecting" | "ready" | "error" | "closed">) => (id: string) => m[id];

  it("returns null when there are no sessions", () => {
    expect(aggregateServerStatus([], map({}))).toBeNull();
    expect(aggregateServerStatus(["a"], map({}))).toBeNull();
  });
  it("prefers error, then connecting, then ready, then closed", () => {
    expect(aggregateServerStatus(["a", "b"], map({ a: "ready", b: "error" }))).toBe("error");
    expect(aggregateServerStatus(["a", "b"], map({ a: "ready", b: "connecting" }))).toBe("connecting");
    expect(aggregateServerStatus(["a", "b"], map({ a: "ready", b: "closed" }))).toBe("ready");
    expect(aggregateServerStatus(["a", "b"], map({ a: "closed", b: "closed" }))).toBe("closed");
  });
  it("has a Korean label per status", () => {
    expect(statusLabel("connecting")).toBe("연결 중");
    expect(statusLabel("ready")).toBe("연결됨");
    expect(statusLabel("error")).toBe("오류");
    expect(statusLabel("closed")).toBe("끊김");
  });
});
