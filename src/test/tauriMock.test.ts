import { beforeEach, describe, expect, it } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { invokeMock, listenMock, resetTauriMocks } from "./setup";

describe("tauri 모킹 헬퍼", () => {
  beforeEach(() => resetTauriMocks());

  it("invoke 를 가로챈다", async () => {
    invokeMock.mockResolvedValueOnce("pong");
    await expect(invoke("ping", { a: 1 })).resolves.toBe("pong");
    expect(invokeMock).toHaveBeenCalledWith("ping", { a: 1 });
  });

  it("listen 은 unlisten 함수를 돌려준다", async () => {
    const un = await listen("evt", () => {});
    expect(typeof un).toBe("function");
    expect(listenMock).toHaveBeenCalledTimes(1);
  });
});
