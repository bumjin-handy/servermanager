import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { invokeMock, resetTauriMocks } from "../test/setup";
import type { Server } from "../types";

vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn(), save: vi.fn() }));

import { LogCollectPanel, type LogCollectOutput } from "./LogCollectPanel";

const server: Server = {
  id: "srv-1",
  name: "ProdApi",
  host: "h",
  port: 22,
  username: "u",
  authType: "password",
  envFilePath: "",
  envKey: "",
  logCollectPaths: ["/var/log/app.log"],
};

const outputs: LogCollectOutput[] = [
  {
    source: "/var/log/app.log",
    outputFile: "$HOME/logs/20260101000000/app20260101000000.log",
    fileName: "app20260101000000.log",
    stamp: "20260101000000",
  },
];

function renderPanel(props: Partial<React.ComponentProps<typeof LogCollectPanel>> = {}) {
  return render(
    <LogCollectPanel
      server={server}
      collecting={false}
      outputs={outputs}
      workingDirHint={null}
      status={null}
      onClose={() => {}}
      onSavePaths={async () => {}}
      onStart={async () => {}}
      onStop={async () => []}
      onDownload={async () => {}}
      {...props}
    />,
  );
}

beforeEach(() => {
  resetTauriMocks();
  invokeMock.mockImplementation(async (cmd: string) => {
    if (cmd === "local_home") return "C:/Users/me";
    if (cmd === "list_linked_programs") {
      return [
        {
          id: "mine",
          name: "MyEditor",
          executablePath: "C:/tools/my.exe",
          preset: "",
          argTemplate: "--open {path}",
        },
      ];
    }
    return undefined;
  });
});

describe("LogCollectPanel 상태 표시", () => {
  it("수집 중이면 수집 끝 버튼과 수집 중 표시를 보인다", () => {
    renderPanel({ collecting: true });
    expect(screen.getByText("● 수집 중")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "수집 끝" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "수집 시작" })).not.toBeInTheDocument();
  });

  it("대기 중이면 수집 시작 버튼을 보인다", () => {
    renderPanel({ collecting: false });
    expect(screen.getByText("○ 대기")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "수집 시작" })).toBeInTheDocument();
  });
});

describe("LogCollectPanel 다시 다운로드", () => {
  it("대기 중이고 생성 파일이 있으면 다시 다운로드로 확인창을 다시 연다", async () => {
    const user = userEvent.setup();
    renderPanel();
    expect(screen.queryByText(/로컬로 다운로드할까요/)).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "다시 다운로드" }));
    expect(screen.getByText(/로컬로 다운로드할까요/)).toBeInTheDocument();
    // 닫은 뒤에도 다시 받을 수 있다.
    await user.click(screen.getByRole("button", { name: "닫기" }));
    expect(screen.getByRole("button", { name: "다시 다운로드" })).toBeInTheDocument();
  });

  it("수집 중이거나 생성 파일이 없으면 다시 다운로드 버튼이 없다", () => {
    const { unmount } = renderPanel({ collecting: true });
    expect(screen.queryByRole("button", { name: "다시 다운로드" })).not.toBeInTheDocument();
    unmount();
    renderPanel({ outputs: [] });
    expect(screen.queryByRole("button", { name: "다시 다운로드" })).not.toBeInTheDocument();
  });
});

describe("LogCollectPanel 에디터로 열기", () => {
  it("등록된 연결 프로그램 목록으로 메뉴를 만든다", async () => {
    const user = userEvent.setup();
    renderPanel({ status: "다운로드 완료 → C:/Users/me/logs/app.log" });
    await user.click(screen.getByRole("button", { name: "에디터로 열기" }));
    expect(await screen.findByRole("menuitem", { name: "MyEditor로 열기" })).toBeInTheDocument();
    expect(screen.getByRole("menuitem", { name: "VS Code로 열기" })).toBeInTheDocument();
    expect(screen.getByRole("menuitem", { name: "Cursor로 열기" })).toBeInTheDocument();
  });

  it("항목을 누르면 해당 프로그램의 실행 파일과 인자로 연다", async () => {
    const user = userEvent.setup();
    renderPanel({ status: "다운로드 완료 → C:/Users/me/logs/app.log" });
    await user.click(screen.getByRole("button", { name: "에디터로 열기" }));
    await user.click(await screen.findByRole("menuitem", { name: "MyEditor로 열기" }));
    await waitFor(() => {
      const call = invokeMock.mock.calls.find((c) => c[0] === "open_local_with_program");
      expect(call).toBeTruthy();
      expect(call![1].executable).toContain("my.exe");
      expect(call![1].args[0]).toBe("--open");
      expect(call![1].args[1]).toContain("app.log");
    });
  });
});
