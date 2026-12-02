import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SecretPromptModal } from "./SecretPromptModal";

describe("SecretPromptModal", () => {
  afterEach(() => cleanup());

  it("개인키 서버에서는 textarea 와 키 파일 선택 버튼을 보여준다", () => {
    render(
      <SecretPromptModal label="DevKey 개인키" authType="privateKey" onSubmit={vi.fn()} onCancel={vi.fn()} />,
    );
    expect(screen.getByRole("textbox").tagName).toBe("TEXTAREA");
    expect(screen.getByRole("button", { name: /키 파일 선택/ })).toBeTruthy();
  });

  it("비밀번호 서버에서는 한 줄 입력을 쓴다", () => {
    const { container } = render(
      <SecretPromptModal label="ProdApi 비밀번호" authType="password" onSubmit={vi.fn()} onCancel={vi.fn()} />,
    );
    expect(container.querySelector("textarea")).toBeNull();
    expect(container.querySelector('input[type="password"]')).not.toBeNull();
  });
});
