import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PathFavoritesBar } from "./PathFavoritesBar";
import { api } from "../api";
import { getToasts, resetToasts } from "../lib/toast";
import type { Favorite } from "../types";

const local: Favorite = {
  id: "l1",
  serverId: "__local__",
  type: "localPath",
  label: "다운로드",
  value: "C:\\Users\\me\\Downloads",
  sortOrder: 2,
};
const remote: Favorite = {
  id: "r1",
  serverId: "s1",
  type: "remotePath",
  label: "로그",
  value: "/var/log",
  sortOrder: 5,
};

describe("PathFavoritesBar 편집", () => {
  beforeEach(() => {
    resetToasts();
    vi.spyOn(api, "listFavorites").mockImplementation(async (sid) =>
      sid === "__local__" ? [local] : [remote],
    );
    vi.spyOn(api, "upsertFavorite").mockImplementation(async (i) => ({
      ...remote,
      ...i,
      id: i.id!,
    }));
  });
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  const open = async (kind: "local" | "remote") => {
    render(
      <PathFavoritesBar
        kind={kind}
        serverId="s1"
        currentPath="/tmp"
        onNavigate={vi.fn()}
        onStatus={vi.fn()}
      />,
    );
    await userEvent.click(await screen.findByRole("button", { name: "즐겨찾기 편집" }));
    return screen.getByRole("dialog");
  };

  it("로컬 즐겨찾기 편집 모달에 현재 값이 채워진다", async () => {
    const dlg = await open("local");
    expect(within(dlg).getByLabelText("라벨")).toHaveValue("다운로드");
    expect(within(dlg).getByLabelText("값")).toHaveValue("C:\\Users\\me\\Downloads");
  });

  it("원격 즐겨찾기 편집 모달에 현재 값이 채워진다", async () => {
    const dlg = await open("remote");
    expect(within(dlg).getByLabelText("라벨")).toHaveValue("로그");
    expect(within(dlg).getByLabelText("값")).toHaveValue("/var/log");
  });

  it("원격: 저장하면 같은 id·serverId·type·sortOrder 로 upsert 한다", async () => {
    const dlg = await open("remote");
    const label = within(dlg).getByLabelText("라벨");
    const value = within(dlg).getByLabelText("값");
    await userEvent.clear(label);
    await userEvent.type(label, "앱 로그");
    await userEvent.clear(value);
    await userEvent.type(value, "/opt/app/logs");
    await userEvent.click(within(dlg).getByRole("button", { name: "저장" }));
    await waitFor(() =>
      expect(api.upsertFavorite).toHaveBeenCalledWith({
        id: "r1",
        serverId: "s1",
        type: "remotePath",
        label: "앱 로그",
        value: "/opt/app/logs",
        sortOrder: 5,
      }),
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("로컬: 저장하면 __local__ / localPath 를 유지한다", async () => {
    const dlg = await open("local");
    const value = within(dlg).getByLabelText("값");
    await userEvent.clear(value);
    await userEvent.type(value, "D:\\data");
    await userEvent.click(within(dlg).getByRole("button", { name: "저장" }));
    await waitFor(() =>
      expect(api.upsertFavorite).toHaveBeenCalledWith({
        id: "l1",
        serverId: "__local__",
        type: "localPath",
        label: "다운로드",
        value: "D:\\data",
        sortOrder: 2,
      }),
    );
  });

  it("취소하면 저장하지 않는다", async () => {
    const dlg = await open("remote");
    await userEvent.type(within(dlg).getByLabelText("값"), "xx");
    await userEvent.click(within(dlg).getByRole("button", { name: "취소" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(api.upsertFavorite).not.toHaveBeenCalled();
  });

  it("경로가 비면 토스트 오류를 보이고 저장하지 않는다", async () => {
    const dlg = await open("remote");
    await userEvent.clear(within(dlg).getByLabelText("값"));
    await userEvent.click(within(dlg).getByRole("button", { name: "저장" }));
    expect(api.upsertFavorite).not.toHaveBeenCalled();
    expect(getToasts().some((t) => t.kind === "error")).toBe(true);
    expect(screen.getByRole("dialog")).toBeInTheDocument();
  });
});
