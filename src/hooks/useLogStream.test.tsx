import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { invokeMock, listenMock, resetTauriMocks } from "../test/setup";
import type { Server } from "../types";
import { useLogStream } from "./useLogStream";

const server: Server = {
  id: "srv-1",
  name: "ProdApi",
  host: "h",
  port: 22,
  username: "u",
  authType: "password",
  envFilePath: "",
  envKey: "",
  logCollectPaths: [],
};

type Handler = (ev: { payload: unknown }) => void;

let handlers: Map<string, Handler>;
let unlistens: Array<ReturnType<typeof vi.fn>>;

beforeEach(() => {
  resetTauriMocks();
  handlers = new Map();
  unlistens = [];
  listenMock.mockImplementation(async (name: string, handler: Handler) => {
    handlers.set(name, handler);
    const un = vi.fn();
    unlistens.push(un);
    return un;
  });
  invokeMock.mockResolvedValue(undefined);
});

function streamIdOf(callIndex = 0): string {
  const calls = invokeMock.mock.calls.filter((c) => c[0] === "ssh_exec_stream");
  return (calls[callIndex][1] as { streamId: string }).streamId;
}

describe("useLogStream", () => {
  it("시작하면 exec 스트림을 이스케이프된 tail 명령으로 연다", async () => {
    const { result } = renderHook(() => useLogStream(server, () => {}));
    await act(() => result.current.start("/var/log/it's.log"));
    const call = invokeMock.mock.calls.find((c) => c[0] === "ssh_exec_stream");
    expect(call?.[1]).toMatchObject({
      serverId: "srv-1",
      command: "tail -F '/var/log/it'\\''s.log'",
    });
    expect(result.current.streaming).toBe(true);
    expect(listenMock).toHaveBeenCalledTimes(2);
  });

  it("중지하면 리스너를 모두 해제하고 ssh_exec_stop 을 호출한다", async () => {
    const { result } = renderHook(() => useLogStream(server, () => {}));
    await act(() => result.current.start("/a.log"));
    const sid = streamIdOf();
    await act(() => result.current.stop());
    expect(unlistens).toHaveLength(2);
    unlistens.forEach((u) => expect(u).toHaveBeenCalledTimes(1));
    expect(invokeMock).toHaveBeenCalledWith("ssh_exec_stop", { streamId: sid });
    expect(result.current.streaming).toBe(false);
  });

  it("재시작하면 이전 리스너를 해제하고 새로 등록한다", async () => {
    const { result } = renderHook(() => useLogStream(server, () => {}));
    await act(() => result.current.start("/a.log"));
    await act(() => result.current.start("/b.log"));
    expect(unlistens).toHaveLength(4);
    expect(unlistens[0]).toHaveBeenCalledTimes(1);
    expect(unlistens[1]).toHaveBeenCalledTimes(1);
    expect(unlistens[2]).not.toHaveBeenCalled();
    expect(unlistens[3]).not.toHaveBeenCalled();
    expect(streamIdOf(0)).not.toBe(streamIdOf(1));
  });

  it("언마운트하면 리스너를 해제한다", async () => {
    const { result, unmount } = renderHook(() => useLogStream(server, () => {}));
    await act(() => result.current.start("/a.log"));
    unmount();
    unlistens.forEach((u) => expect(u).toHaveBeenCalledTimes(1));
  });

  it("자기 streamId 의 출력만 줄 단위로 넘긴다", async () => {
    const onLines = vi.fn();
    const { result } = renderHook(() => useLogStream(server, onLines));
    await act(() => result.current.start("/a.log"));
    const sid = streamIdOf();
    const out = handlers.get("log-stream-output")!;
    act(() => {
      out({ payload: { streamId: "other", data: "x\n" } });
      out({ payload: { streamId: sid, data: "ERROR one\npart" } });
      out({ payload: { streamId: sid, data: "ial\n" } });
    });
    expect(onLines).toHaveBeenCalledTimes(2);
    expect(onLines.mock.calls[0][0].map((l: { text: string }) => l.text)).toEqual(["ERROR one"]);
    expect(onLines.mock.calls[1][0].map((l: { seq: number; text: string }) => [l.seq, l.text])).toEqual([
      [2, "partial"],
    ]);
  });

  it("원격에서 스트림이 끝나면 리스너를 해제하고 상태를 바꾼다", async () => {
    const { result } = renderHook(() => useLogStream(server, () => {}));
    await act(() => result.current.start("/a.log"));
    const sid = streamIdOf();
    act(() => {
      handlers.get("log-stream-closed")!({ payload: { streamId: sid, reason: "exit 1" } });
    });
    expect(result.current.streaming).toBe(false);
    expect(result.current.statusErr).toBe(true);
    unlistens.forEach((u) => expect(u).toHaveBeenCalledTimes(1));
  });

  it("시작이 실패하면 리스너를 해제하고 오류를 표시한다", async () => {
    invokeMock.mockImplementation(async (cmd: string) => {
      if (cmd === "ssh_exec_stream") throw "SSH 연결 실패";
    });
    const { result } = renderHook(() => useLogStream(server, () => {}));
    await act(() => result.current.start("/a.log"));
    expect(result.current.streaming).toBe(false);
    expect(result.current.status).toContain("SSH 연결 실패");
    unlistens.forEach((u) => expect(u).toHaveBeenCalledTimes(1));
  });
});
