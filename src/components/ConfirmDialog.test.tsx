import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ConfirmDialog } from "./ConfirmDialog";
import { confirmDialog, resetConfirm } from "../lib/confirm";

describe("ConfirmDialog", () => {
  beforeEach(() => resetConfirm());
  afterEach(() => cleanup());

  it("확인 버튼은 true 로 resolve 한다", async () => {
    render(<ConfirmDialog />);
    const p = confirmDialog({ title: "삭제", message: "지울까요?" });
    await userEvent.click(await screen.findByRole("button", { name: "확인" }));
    await expect(p).resolves.toBe(true);
  });

  it("Esc 는 false 로 resolve 한다", async () => {
    render(<ConfirmDialog />);
    const p = confirmDialog({ title: "삭제", message: "지울까요?" });
    await screen.findByText("지울까요?");
    await userEvent.keyboard("{Escape}");
    await expect(p).resolves.toBe(false);
  });
});
