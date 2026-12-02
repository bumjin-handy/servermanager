import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { SettingsModal } from "./SettingsModal";
import { invokeMock, resetTauriMocks } from "../test/setup";

describe("SettingsModal", () => {
  beforeEach(() => {
    resetTauriMocks();
    invokeMock.mockImplementation(async (cmd: string) => {
      if (cmd === "get_app_settings") return { defaultEnvDir: "" };
      if (cmd === "list_ai_providers") return [];
      if (cmd === "get_active_ai_provider_id") return "";
      return undefined;
    });
  });

  it("프로바이더 입력칸에서 Enter 는 프로바이더 저장을 실행하고 디렉터리 저장은 실행하지 않는다", async () => {
    render(<SettingsModal onClose={() => {}} onSaved={() => {}} />);
    await userEvent.click(await screen.findByRole("button", { name: "+ 프로바이더 추가" }));
    await userEvent.type(screen.getByLabelText("프로바이더 이름"), "Local");
    await userEvent.type(screen.getByLabelText("Base URL"), "http://localhost:1234/v1");
    await userEvent.type(screen.getByLabelText("Model"), "m1{Enter}");

    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith("upsert_ai_provider", expect.anything()),
    );
    expect(invokeMock).not.toHaveBeenCalledWith("save_app_settings", expect.anything());
  });

  it("디렉터리 입력칸에서 Enter 는 디렉터리 저장을 실행한다", async () => {
    render(<SettingsModal onClose={() => {}} onSaved={() => {}} />);
    await userEvent.type(await screen.findByLabelText(".env 기본 디렉토리"), "C:/env{Enter}");
    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith("save_app_settings", expect.anything()),
    );
    expect(invokeMock).not.toHaveBeenCalledWith("upsert_ai_provider", expect.anything());
  });

  it("Esc 로 닫힌다", async () => {
    const onClose = vi.fn();
    render(<SettingsModal onClose={onClose} onSaved={() => {}} />);
    await screen.findByRole("dialog");
    await userEvent.keyboard("{Escape}");
    expect(onClose).toHaveBeenCalled();
  });
});
