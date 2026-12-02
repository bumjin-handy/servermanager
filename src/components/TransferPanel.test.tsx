import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { TransferPanel } from "./TransferPanel";
import { createItem, startItem, updateProgress, finishItem, failItem } from "../lib/transferQueue";

describe("TransferPanel", () => {
  it("항목이 없으면 아무것도 그리지 않는다", () => {
    const { container } = render(<TransferPanel items={[]} onCancel={() => {}} onClearFinished={() => {}} />);
    expect(container).toBeEmptyDOMElement();
  });

  it("진행률과 속도를 보여주고 진행 중 항목만 취소할 수 있다", () => {
    const running = updateProgress(startItem(createItem("r", "run.log", "upload"), 0), 500, 1000, 1000);
    const queued = createItem("q", "wait.log", "upload");
    const done = finishItem(startItem(createItem("d", "done.log", "download"), 0));
    const onCancel = vi.fn();
    render(<TransferPanel items={[running, queued, done]} onCancel={onCancel} onClearFinished={() => {}} />);
    expect(screen.getByText("50%")).toBeInTheDocument();
    expect(screen.getByText(/500 B\/s/)).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: "취소" })).toHaveLength(2);
    fireEvent.click(screen.getAllByRole("button", { name: "취소" })[0]);
    expect(onCancel).toHaveBeenCalledWith("r");
  });

  it("실패 사유를 보여주고 완료 항목 지우기를 호출한다", () => {
    const failed = failItem(startItem(createItem("f", "bad.log", "upload"), 0), "권한 없음");
    const onClear = vi.fn();
    render(<TransferPanel items={[failed]} onCancel={() => {}} onClearFinished={onClear} />);
    expect(screen.getByText(/권한 없음/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "완료 항목 지우기" }));
    expect(onClear).toHaveBeenCalled();
  });
});
