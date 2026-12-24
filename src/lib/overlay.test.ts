import { describe, expect, it } from "vitest";
import { openOverlay, toggleOverlay, type OverlayKind } from "./overlay";

const base = { overlay: null as OverlayKind | null, logCollecting: true, pendingDownload: "x" };

describe("openOverlay", () => {
  it("opens from null", () => {
    expect(openOverlay(base, "files").overlay).toBe("files");
  });
  it("is idempotent for the same kind", () => {
    const ws = { ...base, overlay: "config" as const };
    expect(openOverlay(ws, "config")).toEqual(ws);
  });
  it("replaces a different overlay", () => {
    expect(openOverlay({ ...base, overlay: "files" }, "logCollect").overlay).toBe("logCollect");
  });
  it("keeps non-overlay state", () => {
    const next = openOverlay(base, "config");
    expect(next.logCollecting).toBe(true);
    expect(next.pendingDownload).toBe("x");
  });
});

describe("toggleOverlay", () => {
  it("opens from null", () => {
    expect(toggleOverlay(base, "logViewer").overlay).toBe("logViewer");
  });
  it("closes when the same kind is open", () => {
    expect(toggleOverlay({ ...base, overlay: "logViewer" }, "logViewer").overlay).toBeNull();
  });
  it("replaces a different overlay", () => {
    expect(toggleOverlay({ ...base, overlay: "files" }, "config").overlay).toBe("config");
  });
  it("keeps non-overlay state", () => {
    expect(toggleOverlay({ ...base, overlay: "logViewer" }, "logViewer").logCollecting).toBe(true);
  });
});
