import { useState } from "react";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it } from "vitest";
import { invokeMock, listenMock, resetTauriMocks } from "../test/setup";
import type { ChatMessage, Server } from "../types";
import { AiChatPanel } from "./AiChatPanel";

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

function Harness() {
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  return (
    <AiChatPanel server={server} messages={messages} onMessagesChange={setMessages} onClose={() => {}} />
  );
}

type Handler = (ev: { payload: unknown }) => void;
let handlers: Map<string, Handler>;
let unlistened: number;

beforeEach(() => {
  resetTauriMocks();
  // jsdom 에는 scrollIntoView 가 없다.
  Element.prototype.scrollIntoView = () => {};
  handlers = new Map();
  unlistened = 0;
  listenMock.mockImplementation(async (name: string, h: Handler) => {
    // unlisten 된 뒤에는 실제 listen 처럼 이벤트를 전달하지 않는다.
    let active = true;
    handlers.set(name, (ev) => {
      if (active) h(ev);
    });
    return () => {
      active = false;
      unlistened++;
    };
  });
});

function requestIdOfStream(): string {
  const call = invokeMock.mock.calls.find((c) => c[0] === "ai_chat_stream");
  return call![1].requestId as string;
}

describe("AiChatPanel 응답 중지", () => {
  beforeEach(() => {
    invokeMock.mockImplementation((cmd: string) => {
      // 스트림 명령은 끝나지 않는 상태로 둔다.
      if (cmd === "ai_chat_stream") return new Promise(() => {});
      if (cmd === "ai_cancel") return Promise.resolve(true);
      return Promise.resolve(undefined);
    });
  });

  async function startStreaming() {
    const user = userEvent.setup();
    render(<Harness />);
    await user.type(screen.getByPlaceholderText(/메시지 입력/), "안녕");
    await user.click(screen.getByRole("button", { name: "전송" }));
    await waitFor(() => expect(handlers.has("ai-chat-chunk")).toBe(true));
    await waitFor(() => expect(invokeMock.mock.calls.some((c) => c[0] === "ai_chat_stream")).toBe(true));
    return user;
  }

  it("응답 중에는 중지 버튼이 보이고 전송 버튼은 없다", async () => {
    await startStreaming();
    expect(screen.getByRole("button", { name: "중지" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "전송" })).not.toBeInTheDocument();
  });

  it("중지하면 ai_cancel 을 부르고 리스너를 정리하며 받은 부분 응답을 유지한다", async () => {
    const user = await startStreaming();
    const requestId = requestIdOfStream();
    act(() => {
      handlers.get("ai-chat-chunk")!({ payload: { requestId, delta: "부분 응답" } });
    });
    expect(screen.getByText("부분 응답")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "중지" }));

    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("ai_cancel", { requestId }));
    await waitFor(() => expect(screen.getByRole("button", { name: "전송" })).toBeInTheDocument());
    expect(unlistened).toBe(3);
    expect(screen.getByText("부분 응답")).toBeInTheDocument();

    // 중지 뒤에 늦게 도착한 조각은 무시한다.
    act(() => {
      handlers.get("ai-chat-chunk")!({ payload: { requestId, delta: " 늦은 조각" } });
    });
    expect(screen.queryByText(/늦은 조각/)).not.toBeInTheDocument();
  });
});

describe("AiChatPanel 로그 첨부", () => {
  it("원격 파일 끝에서부터 읽는 sftp_read_tail 을 쓰고 요청한 줄 수만 첨부한다", async () => {
    invokeMock.mockImplementation((cmd: string) => {
      if (cmd === "sftp_read_tail") {
        return Promise.resolve({
          path: "/var/log/app.log",
          content: "l1\nl2\nl3\nl4",
          size: 10_000_000,
          truncated: true,
        });
      }
      return Promise.resolve(undefined);
    });
    const user = userEvent.setup();
    render(<Harness />);
    await user.clear(screen.getByTitle("tail 줄 수"));
    await user.type(screen.getByTitle("tail 줄 수"), "2");
    await user.click(screen.getByRole("button", { name: "로그 첨부" }));

    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith("sftp_read_tail", {
        serverId: "srv-1",
        path: "/var/log/app.log",
        maxBytes: 2 * 1024 * 1024,
      }),
    );
    expect(await screen.findByText(/app\.log \(tail 2\)/)).toBeInTheDocument();
    expect(invokeMock.mock.calls.some((c) => c[0] === "sftp_read_text")).toBe(false);
  });
});
