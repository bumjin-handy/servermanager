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
      return undefined;
    });
  });

  it("디렉터리 입력칸에서 Enter 는 디렉터리 저장을 실행한다", async () => {
    render(<SettingsModal onClose={() => {}} onSaved={() => {}} />);
    await userEvent.type(await screen.findByLabelText(".env 기본 디렉토리"), "C:/env{Enter}");
    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith("save_app_settings", expect.anything()),
    );
  });

  it("Esc 로 닫힌다", async () => {
    const onClose = vi.fn();
    render(<SettingsModal onClose={onClose} onSaved={() => {}} />);
    await screen.findByRole("dialog");
    await userEvent.keyboard("{Escape}");
    expect(onClose).toHaveBeenCalled();
  });
});
