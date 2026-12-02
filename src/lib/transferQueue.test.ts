import { describe, expect, it } from "vitest";
import {
  cancelItem,
  createItem,
  decideConflict,
  failItem,
  finishItem,
  hasName,
  isTerminal,
  nextPolicy,
  percent,
  startItem,
  updateProgress,
} from "./transferQueue";

const base = () => createItem("t1", "a.log", "upload");

describe("전송 상태 전이", () => {
  it("대기 → 진행 → 완료", () => {
    let it1 = base();
    expect(it1.status).toBe("queued");
    it1 = startItem(it1, 1000);
    expect(it1.status).toBe("running");
    it1 = updateProgress(it1, 50, 100, 2000);
    expect(percent(it1)).toBe(50);
    it1 = finishItem(it1);
    expect(it1.status).toBe("done");
    expect(percent(it1)).toBe(100);
  });

  it("진행 중 실패는 오류를 남긴다", () => {
    const it1 = failItem(startItem(base(), 0), "권한 없음");
    expect(it1.status).toBe("failed");
    expect(it1.error).toBe("권한 없음");
  });

  it("대기 중과 진행 중 모두 취소할 수 있다", () => {
    expect(cancelItem(base()).status).toBe("cancelled");
    expect(cancelItem(startItem(base(), 0)).status).toBe("cancelled");
  });

  it("끝난 항목은 더 바뀌지 않는다", () => {
    const cancelled = cancelItem(startItem(base(), 0));
    expect(finishItem(cancelled).status).toBe("cancelled");
    expect(failItem(cancelled, "x").status).toBe("cancelled");
    expect(updateProgress(cancelled, 10, 10, 5000)).toEqual(cancelled);
    const done = finishItem(startItem(base(), 0));
    expect(cancelItem(done).status).toBe("done");
    expect(isTerminal("done")).toBe(true);
    expect(isTerminal("running")).toBe(false);
  });

  it("진행 중이 아니면 진행률 이벤트를 무시한다", () => {
    const queued = base();
    expect(updateProgress(queued, 10, 100, 1000)).toEqual(queued);
  });

  it("전체 크기를 모르면 퍼센트는 0", () => {
    expect(percent(updateProgress(startItem(base(), 0), 10, 0, 1000))).toBe(0);
  });
});

describe("전송 속도", () => {
  it("바이트 증가량을 경과 시간으로 나눈다", () => {
    let it1 = startItem(base(), 0);
    it1 = updateProgress(it1, 1000, 10000, 1000);
    expect(it1.speed).toBe(1000);
    it1 = updateProgress(it1, 4000, 10000, 2000);
    expect(it1.speed).toBe(3000);
  });

  it("너무 짧은 간격이면 속도를 갱신하지 않는다", () => {
    let it1 = startItem(base(), 0);
    it1 = updateProgress(it1, 1000, 10000, 1000);
    const next = updateProgress(it1, 1500, 10000, 1050);
    expect(next.speed).toBe(1000);
    expect(next.bytes).toBe(1500);
  });
});

describe("덮어쓰기 결정", () => {
  it("대상이 없으면 바로 쓴다", () => {
    expect(decideConflict(false, "ask")).toBe("write");
    expect(decideConflict(false, "skipAll")).toBe("write");
  });

  it("대상이 있으면 정책에 따른다", () => {
    expect(decideConflict(true, "ask")).toBe("ask");
    expect(decideConflict(true, "overwriteAll")).toBe("write");
    expect(decideConflict(true, "skipAll")).toBe("skip");
  });

  it("모두 적용을 고르면 정책이 고정된다", () => {
    expect(nextPolicy("ask", { action: "overwrite", applyToAll: true })).toBe("overwriteAll");
    expect(nextPolicy("ask", { action: "skip", applyToAll: true })).toBe("skipAll");
    expect(nextPolicy("ask", { action: "overwrite", applyToAll: false })).toBe("ask");
    expect(nextPolicy("ask", { action: "cancel", applyToAll: true })).toBe("ask");
  });

  it("이름 존재 검사는 필요하면 대소문자를 무시한다", () => {
    expect(hasName(["A.txt"], "a.txt", false)).toBe(false);
    expect(hasName(["A.txt"], "a.txt", true)).toBe(true);
  });
});
