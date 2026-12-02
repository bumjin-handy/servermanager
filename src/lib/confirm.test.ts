import { beforeEach, describe, expect, it } from "vitest";
import { confirmDialog, getPendingConfirm, resolveConfirm, resetConfirm } from "./confirm";

describe("confirmDialog", () => {
  beforeEach(() => resetConfirm());

  it("확인이면 true", async () => {
    const p = confirmDialog({ title: "삭제", message: "지울까요?", danger: true });
    expect(getPendingConfirm()?.title).toBe("삭제");
    resolveConfirm(true);
    await expect(p).resolves.toBe(true);
    expect(getPendingConfirm()).toBeNull();
  });

  it("취소/Esc 면 false", async () => {
    const p = confirmDialog({ title: "t", message: "m" });
    resolveConfirm(false);
    await expect(p).resolves.toBe(false);
  });

  it("여러 요청은 차례로 처리한다", async () => {
    const p1 = confirmDialog({ title: "1", message: "m" });
    const p2 = confirmDialog({ title: "2", message: "m" });
    expect(getPendingConfirm()?.title).toBe("1");
    resolveConfirm(true);
    await p1;
    expect(getPendingConfirm()?.title).toBe("2");
    resolveConfirm(false);
    await expect(p2).resolves.toBe(false);
  });
});
