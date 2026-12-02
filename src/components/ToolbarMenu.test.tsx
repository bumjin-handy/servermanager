import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import { ToolbarMenu } from "./ToolbarMenu";

function Demo({ onSelect }: { onSelect?: (key: string) => void }) {
  const [open, setOpen] = useState(false);
  return (
    <ToolbarMenu
      label="도구 ▾"
      open={open}
      onOpenChange={setOpen}
      items={[
        { key: "a", label: "첫째", onSelect: () => onSelect?.("a") },
        { key: "b", label: "둘째", onSelect: () => onSelect?.("b") },
        { key: "c", label: "셋째", onSelect: () => onSelect?.("c") },
      ]}
    />
  );
}

describe("ToolbarMenu", () => {
  it("트리거를 누르면 role=menu 가 열리고 첫 항목에 포커스한다", async () => {
    const user = userEvent.setup();
    render(<Demo />);
    const trigger = screen.getByRole("button", { name: "도구 ▾" });
    expect(trigger).toHaveAttribute("aria-expanded", "false");
    await user.click(trigger);
    expect(screen.getByRole("menu")).toBeInTheDocument();
    expect(trigger).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByRole("menuitem", { name: "첫째" })).toHaveFocus();
  });

  it("roving tabindex: 포커스된 항목만 tabIndex 0", async () => {
    const user = userEvent.setup();
    render(<Demo />);
    await user.click(screen.getByRole("button", { name: "도구 ▾" }));
    const items = screen.getAllByRole("menuitem");
    expect(items.map((i) => i.getAttribute("tabindex"))).toEqual(["0", "-1", "-1"]);
    await user.keyboard("{ArrowDown}");
    expect(items.map((i) => i.getAttribute("tabindex"))).toEqual(["-1", "0", "-1"]);
  });

  it("위/아래 화살표로 이동하고 처음과 끝에서 순환한다", async () => {
    const user = userEvent.setup();
    render(<Demo />);
    await user.click(screen.getByRole("button", { name: "도구 ▾" }));
    await user.keyboard("{ArrowDown}");
    expect(screen.getByRole("menuitem", { name: "둘째" })).toHaveFocus();
    await user.keyboard("{ArrowDown}{ArrowDown}");
    expect(screen.getByRole("menuitem", { name: "첫째" })).toHaveFocus();
    await user.keyboard("{ArrowUp}");
    expect(screen.getByRole("menuitem", { name: "셋째" })).toHaveFocus();
  });

  it("Home/End 로 처음과 끝 항목으로 이동한다", async () => {
    const user = userEvent.setup();
    render(<Demo />);
    await user.click(screen.getByRole("button", { name: "도구 ▾" }));
    await user.keyboard("{End}");
    expect(screen.getByRole("menuitem", { name: "셋째" })).toHaveFocus();
    await user.keyboard("{Home}");
    expect(screen.getByRole("menuitem", { name: "첫째" })).toHaveFocus();
  });

  it("Esc 로 닫고 트리거로 포커스를 돌려준다", async () => {
    const user = userEvent.setup();
    render(<Demo />);
    const trigger = screen.getByRole("button", { name: "도구 ▾" });
    await user.click(trigger);
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
  });

  it("Enter 로 항목을 선택하면 닫고 트리거로 포커스를 돌려준다", async () => {
    const onSelect = vi.fn();
    const user = userEvent.setup();
    render(<Demo onSelect={onSelect} />);
    const trigger = screen.getByRole("button", { name: "도구 ▾" });
    await user.click(trigger);
    await user.keyboard("{ArrowDown}{Enter}");
    expect(onSelect).toHaveBeenCalledWith("b");
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
  });

  it("트리거에서 ArrowDown 으로 메뉴를 연다", async () => {
    const user = userEvent.setup();
    render(<Demo />);
    screen.getByRole("button", { name: "도구 ▾" }).focus();
    await user.keyboard("{ArrowDown}");
    expect(screen.getByRole("menu")).toBeInTheDocument();
    expect(screen.getByRole("menuitem", { name: "첫째" })).toHaveFocus();
  });

  it("Tab 은 메뉴를 닫는다", async () => {
    const user = userEvent.setup();
    render(<Demo />);
    await user.click(screen.getByRole("button", { name: "도구 ▾" }));
    await user.keyboard("{Tab}");
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
  });
});
