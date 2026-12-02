import { beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "../api";
import { resetConfirm, getPendingConfirm, resolveConfirm } from "./confirm";
import { createFolder, deleteEntries, deleteEntry, renameEntry } from "./fileOps";

vi.mock("../api", () => ({
  api: {
    localMkdir: vi.fn(async () => undefined),
    localRename: vi.fn(async () => undefined),
    localRemove: vi.fn(async () => undefined),
    localCount: vi.fn(async () => 0),
    sftpMkdir: vi.fn(async () => undefined),
    sftpRename: vi.fn(async () => undefined),
    sftpRemove: vi.fn(async () => undefined),
    sftpCount: vi.fn(async () => 0),
  },
}));

const remote = { kind: "remote", serverId: "s1" } as const;
const local = { kind: "local" } as const;
const dir = (path: string) => ({ name: path.split("/").pop()!, path, isDir: true, size: 0 });
const file = (path: string) => ({ name: path.split("/").pop()!, path, isDir: false, size: 1 });

/** confirmDialog 가 대기 중일 때까지 기다린 뒤 응답한다. */
async function answer(ok: boolean) {
  await vi.waitFor(() => expect(getPendingConfirm()).not.toBeNull());
  const message = getPendingConfirm()!.message;
  resolveConfirm(ok);
  return message;
}

beforeEach(() => {
  vi.clearAllMocks();
  resetConfirm();
});

describe("createFolder / renameEntry", () => {
  it("원격은 sftpMkdir, 로컬은 localMkdir 를 호출한다", async () => {
    await createFolder(remote, "/home/u", "logs");
    expect(api.sftpMkdir).toHaveBeenCalledWith("s1", "/home/u/logs");
    await createFolder(local, "D:\\work", "x");
    expect(api.localMkdir).toHaveBeenCalledTimes(1);
  });

  it("이름 변경은 같은 폴더의 새 경로로 호출한다", async () => {
    await renameEntry(remote, file("/home/u/a.txt"), "b.txt");
    expect(api.sftpRename).toHaveBeenCalledWith("s1", "/home/u/a.txt", "/home/u/b.txt");
    await renameEntry(local, file("C:\\w\\a.txt"), "b.txt");
    expect(api.localRename).toHaveBeenCalledWith("C:\\w\\a.txt", "C:\\w\\b.txt");
  });
});

describe("deleteEntries (다중 선택)", () => {
  it("항목이 하나면 deleteEntry 와 같게 동작한다", async () => {
    const p = deleteEntries(remote, [file("/a/f.txt")]);
    await answer(true);
    await expect(p).resolves.toEqual({ status: "deleted", deleted: 1, failed: [] });
    expect(api.sftpRemove).toHaveBeenCalledWith("s1", "/a/f.txt", false);
  });

  it("여러 항목은 확인창 하나에 전체 개수를 보여주고 모두 삭제한다", async () => {
    vi.mocked(api.sftpCount).mockResolvedValueOnce(4);
    const p = deleteEntries(remote, [file("/a/1"), file("/a/2"), dir("/a/d")]);
    const message = await answer(true);
    expect(message).toContain("3개");
    expect(message).toContain("4");
    await expect(p).resolves.toEqual({ status: "deleted", deleted: 3, failed: [] });
    expect(api.sftpRemove).toHaveBeenCalledWith("s1", "/a/1", false);
    expect(api.sftpRemove).toHaveBeenCalledWith("s1", "/a/2", false);
    expect(api.sftpRemove).toHaveBeenCalledWith("s1", "/a/d", true);
  });

  it("취소하면 아무것도 삭제하지 않는다", async () => {
    const p = deleteEntries(local, [file("C:/w/1"), file("C:/w/2")]);
    await answer(false);
    await expect(p).resolves.toEqual({ status: "cancelled", deleted: 0, failed: [] });
    expect(api.localRemove).not.toHaveBeenCalled();
  });

  it("일부 실패해도 나머지를 계속 지우고 실패 목록을 돌려준다", async () => {
    vi.mocked(api.sftpRemove).mockRejectedValueOnce(new Error("권한 없음"));
    const p = deleteEntries(remote, [file("/a/1"), file("/a/2")]);
    await answer(true);
    const r = await p;
    expect(r.deleted).toBe(1);
    expect(r.failed).toEqual([{ name: "1", error: "Error: 권한 없음" }]);
    expect(api.sftpRemove).toHaveBeenCalledTimes(2);
  });
});

describe("deleteEntry", () => {
  it("파일은 개수 조회 없이 확인 후 recursive=false 로 삭제한다", async () => {
    const p = deleteEntry(remote, file("/a/f.txt"));
    await answer(true);
    await expect(p).resolves.toBe("deleted");
    expect(api.sftpCount).not.toHaveBeenCalled();
    expect(api.sftpRemove).toHaveBeenCalledWith("s1", "/a/f.txt", false);
  });

  it("폴더는 포함 항목 개수를 확인창에 보여주고 recursive=true 로 삭제한다", async () => {
    vi.mocked(api.sftpCount).mockResolvedValueOnce(12);
    const p = deleteEntry(remote, dir("/a/d"));
    const message = await answer(true);
    expect(message).toContain("12");
    await expect(p).resolves.toBe("deleted");
    expect(api.sftpRemove).toHaveBeenCalledWith("s1", "/a/d", true);
  });

  it("취소하면 삭제하지 않는다", async () => {
    vi.mocked(api.localCount).mockResolvedValueOnce(3);
    const p = deleteEntry(local, dir("C:/w/d"));
    await answer(false);
    await expect(p).resolves.toBe("cancelled");
    expect(api.localRemove).not.toHaveBeenCalled();
  });

  it("삭제 실패는 호출자에게 전달된다", async () => {
    vi.mocked(api.sftpRemove).mockRejectedValueOnce(new Error("권한 없음"));
    const p = deleteEntry(remote, file("/a/f.txt"));
    const caught = p.catch((e: Error) => e.message);
    await answer(true);
    await expect(caught).resolves.toBe("권한 없음");
  });
});
