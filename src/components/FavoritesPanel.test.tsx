import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FavoritesPanel } from "./FavoritesPanel";
import { api } from "../api";
import { getToasts, resetToasts } from "../lib/toast";
import type { Favorite } from "../types";

const fav: Favorite = {
  id: "f1",
  serverId: "s1",
  type: "command",
  label: "top",
  value: "htop",
  sortOrder: 3,
};

describe("FavoritesPanel 편집", () => {
  beforeEach(() => {
    resetToasts();
    vi.spyOn(api, "listFavorites").mockResolvedValue([fav]);
    vi.spyOn(api, "upsertFavorite").mockImplementation(async (i) => ({ ...fav, ...i, id: i.id! }));
  });
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  const open = async () => {
    render(<FavoritesPanel serverId="s1" onRunCommand={vi.fn()} onGoPath={vi.fn()} />);
    await userEvent.click(await screen.findByRole("button", { name: "편집" }));
    return screen.getByRole("dialog");
  };

  it("편집을 누르면 현재 값이 채워진다", async () => {
    const dlg = await open();
    expect(within(dlg).getByLabelText("라벨")).toHaveValue("top");
    expect(within(dlg).getByLabelText("값")).toHaveValue("htop");
  });

  it("저장하면 같은 id·serverId·sortOrder 로 새 값을 upsert 한다", async () => {
    const dlg = await open();
    const label = within(dlg).getByLabelText("라벨");
    const value = within(dlg).getByLabelText("값");
    await userEvent.clear(label);
    await userEvent.type(label, "새 이름");
    await userEvent.clear(value);
    await userEvent.type(value, "top -c");
    await userEvent.click(within(dlg).getByRole("button", { name: "저장" }));
    await waitFor(() =>
      expect(api.upsertFavorite).toHaveBeenCalledWith({
        id: "f1",
        serverId: "s1",
        type: "command",
        label: "새 이름",
        value: "top -c",
        sortOrder: 3,
      }),
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("취소하면 저장하지 않고 닫는다", async () => {
    const dlg = await open();
    await userEvent.type(within(dlg).getByLabelText("값"), "xx");
    await userEvent.click(within(dlg).getByRole("button", { name: "취소" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(api.upsertFavorite).not.toHaveBeenCalled();
    expect(screen.getByText("htop")).toBeInTheDocument();
  });

  it("값이 비면 토스트 오류를 보이고 저장하지 않는다", async () => {
    const dlg = await open();
    await userEvent.clear(within(dlg).getByLabelText("값"));
    await userEvent.click(within(dlg).getByRole("button", { name: "저장" }));
    expect(api.upsertFavorite).not.toHaveBeenCalled();
    expect(getToasts().some((t) => t.kind === "error")).toBe(true);
    expect(screen.getByRole("dialog")).toBeInTheDocument();
  });
});
