import type { ComponentProps } from "react";
import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { invokeMock, listenMock, resetTauriMocks } from "../test/setup";
import type { Server } from "../types";

const saveMock = vi.fn();
vi.mock("@tauri-apps/plugin-dialog", () => ({
  save: (...args: unknown[]) => saveMock(...args),
  open: vi.fn(),
}));

// List 의 scrollToRow 호출을 기록하기 위해 listRef 를 가로챈다. 실제 동작은 그대로 위임한다.
const scrollToRowSpy = vi.fn();
vi.mock("react-window", async (importOriginal) => {
  const mod = await importOriginal<typeof import("react-window")>();
  const List = ((props: Record<string, unknown>) => {
    const outer = props.listRef as { current: unknown } | undefined;
    const wrapped = {
      ...props,
      listRef: (api: import("react-window").ListImperativeAPI | null) => {
        if (!outer) return;
        outer.current = api
          ? {
              get element() {
                return api.element;
              },
              scrollToRow: (cfg: { index: number }) => {
                scrollToRowSpy(cfg);
                api.scrollToRow(cfg as never);
              },
            }
          : null;
      },
    };
    return <mod.List {...(wrapped as unknown as ComponentProps<typeof mod.List>)} />;
  }) as unknown as typeof mod.List;
  return { ...mod, List };
});

import { RemoteLogViewer } from "./RemoteLogViewer";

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

type Handler = (ev: { payload: unknown }) => void;
let handlers: Map<string, Handler>;

beforeEach(() => {
  resetTauriMocks();
  saveMock.mockReset();
  handlers = new Map();
  listenMock.mockImplementation(async (name: string, h: Handler) => {
    handlers.set(name, h);
    return () => {};
  });
  invokeMock.mockResolvedValue(undefined);
  scrollToRowSpy.mockReset();
});

/** 대기 중인 requestAnimationFrame 배치가 상태에 반영될 때까지 기다린다. */
async function flushFrame() {
  await act(async () => {
    await new Promise<void>((r) => requestAnimationFrame(() => r()));
  });
}

function lastScrollIndex(): number {
  const calls = scrollToRowSpy.mock.calls;
  return calls[calls.length - 1][0].index;
}

async function startWithLines(text: string) {
  const user = userEvent.setup();
  render(<RemoteLogViewer server={server} onClose={() => {}} />);
  await user.click(screen.getByRole("button", { name: "▶ 스트림" }));
  const call = invokeMock.mock.calls.find((c) => c[0] === "ssh_exec_stream");
  const sid = (call![1] as { streamId: string }).streamId;
  act(() => handlers.get("log-stream-output")!({ payload: { streamId: sid, data: text } }));
  await flushFrame();
  return { user, sid };
}

describe("RemoteLogViewer", () => {
  it("검색 다음/이전 이동이 해당 행으로 스크롤하고 순환한다", async () => {
    const { user } = await startWithLines("err one\nok\nerr two\nERR three\n");
    await user.type(screen.getByPlaceholderText("로그 검색…"), "err");
    scrollToRowSpy.mockClear();

    // 검색 중에는 일치하는 줄만 보이므로 행 인덱스는 0, 1, 2 (줄 번호 1, 3, 4).
    await user.keyboard("{Enter}");
    expect(lastScrollIndex()).toBe(0);
    await user.keyboard("{Enter}");
    expect(lastScrollIndex()).toBe(1);
    await user.keyboard("{Enter}");
    expect(lastScrollIndex()).toBe(2);
    await user.keyboard("{Enter}");
    expect(lastScrollIndex()).toBe(0);
    await user.keyboard("{Shift>}{Enter}{/Shift}");
    expect(lastScrollIndex()).toBe(2);
    expect(screen.getByText("3/3")).toBeInTheDocument();
  });

  it("5000줄을 넣어도 렌더링되는 DOM 행 수는 일부뿐이다", async () => {
    const text = Array.from({ length: 5000 }, (_, i) => `line ${i}`).join("\n") + "\n";
    await startWithLines(text);
    const rows = document.querySelectorAll("[data-line-id]");
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.length).toBeLessThan(100);
    expect(screen.getByText("5000")).toBeInTheDocument();
  });

  it("같은 프레임에 온 여러 청크는 프레임이 지나야 한꺼번에 반영된다", async () => {
    const { sid } = await startWithLines("a\n");
    act(() => {
      handlers.get("log-stream-output")!({ payload: { streamId: sid, data: "b\n" } });
      handlers.get("log-stream-output")!({ payload: { streamId: sid, data: "c\n" } });
    });
    expect(document.querySelectorAll("[data-line-id]")).toHaveLength(1);
    await flushFrame();
    expect(document.querySelectorAll("[data-line-id]")).toHaveLength(3);
  });

  it("자동 스크롤이 켜져 있으면 새 줄이 오면 마지막 행으로 스크롤한다", async () => {
    await startWithLines("a\nb\nc\n");
    expect(lastScrollIndex()).toBe(2);
  });

  it("필터를 바꿔도 줄 번호는 수신 순서 그대로이고 한 줄의 모든 매치를 강조한다", async () => {
    const { user } = await startWithLines("INFO a\nERROR x and x\n");
    await user.type(screen.getByPlaceholderText("로그 검색…"), "x");
    const line = document.querySelector('[data-line-id="2"]')!;
    expect(line.querySelector(".rlv-line-num")).toHaveTextContent("2");
    expect(line.querySelectorAll("mark")).toHaveLength(2);
  });

  it("저장은 save 대화상자에 서버이름_날짜.log 를 기본 이름으로 준다", async () => {
    saveMock.mockResolvedValue("C:\\tmp\\out.log");
    const { user } = await startWithLines("hello\n");
    await user.click(screen.getByTitle("로그 다운로드"));
    expect(saveMock).toHaveBeenCalledTimes(1);
    expect(saveMock.mock.calls[0][0].defaultPath).toMatch(/^ProdApi_\d{8}-\d{6}\.log$/);
    expect(invokeMock).toHaveBeenCalledWith(
      "local_write_text",
      expect.objectContaining({ content: "hello" }),
    );
  });

  it("선택 모드에서는 줄 아무 곳이나 우클릭해도 메뉴가 뜬다", async () => {
    const { user } = await startWithLines("one\ntwo\n");
    await user.click(screen.getByRole("button", { name: "로그선택" }));
    const text = document.querySelector('[data-line-id="2"] .rlv-line-text')!;
    await user.pointer({ keys: "[MouseRight]", target: text });
    expect(document.querySelector(".rlv-ctx-menu")).not.toBeNull();
    const checked = document.querySelectorAll<HTMLInputElement>(".rlv-line-check:checked");
    expect(checked).toHaveLength(1);
    expect(checked[0].closest("[data-line-id]")).toHaveAttribute("data-line-id", "2");
  });
});
