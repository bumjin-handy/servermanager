import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useRef } from "react";
import { describe, expect, it, vi } from "vitest";
import { useModalBehavior } from "./useModalBehavior";

function Demo({ onClose, dirty = false }: { onClose: () => void; dirty?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  const { onBackdropClick } = useModalBehavior(ref, onClose, { dirty });
  return (
    <div data-testid="backdrop" onClick={onBackdropClick}>
      <div ref={ref} onClick={(e) => e.stopPropagation()}>
        <button>첫째</button>
        <input aria-label="입력" />
        <button>마지막</button>
      </div>
    </div>
  );
}

describe("useModalBehavior", () => {
  it("role=dialog 와 aria-modal 을 설정하고 첫 요소에 포커스한다", () => {
    render(<Demo onClose={() => {}} />);
    const dialog = screen.getByRole("dialog");
    expect(dialog).toHaveAttribute("aria-modal", "true");
    expect(screen.getByRole("button", { name: "첫째" })).toHaveFocus();
  });

  it("Esc 로 닫는다", async () => {
    const onClose = vi.fn();
    render(<Demo onClose={onClose} />);
    await userEvent.keyboard("{Escape}");
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("Tab 이 모달 안에서 순환한다", async () => {
    render(<Demo onClose={() => {}} />);
    const first = screen.getByRole("button", { name: "첫째" });
    const last = screen.getByRole("button", { name: "마지막" });
    await userEvent.tab({ shift: true });
    expect(last).toHaveFocus();
    await userEvent.tab();
    expect(first).toHaveFocus();
  });

  it("바깥 클릭은 dirty 가 아니면 닫고 dirty 면 닫지 않는다", async () => {
    const onClose = vi.fn();
    const { unmount } = render(<Demo onClose={onClose} />);
    await userEvent.click(screen.getByTestId("backdrop"));
    expect(onClose).toHaveBeenCalledTimes(1);
    unmount();
    const onClose2 = vi.fn();
    render(<Demo onClose={onClose2} dirty />);
    await userEvent.click(screen.getByTestId("backdrop"));
    expect(onClose2).not.toHaveBeenCalled();
  });

  it("닫힌 뒤 이전 포커스를 복원한다", () => {
    const trigger = document.createElement("button");
    document.body.appendChild(trigger);
    trigger.focus();
    const { unmount } = render(<Demo onClose={() => {}} />);
    expect(trigger).not.toHaveFocus();
    unmount();
    expect(trigger).toHaveFocus();
    trigger.remove();
  });
});
