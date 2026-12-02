import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FileTable } from "./FileTable";
import type { FileEntry } from "./fileManagerShared";

const entries: FileEntry[] = [
  { name: "logs", path: "/h/logs", isDir: true, size: 0 },
  { name: "a.txt", path: "/h/a.txt", isDir: false, size: 3 },
];

const many: FileEntry[] = [
  { name: "dir", path: "/h/dir", isDir: true, size: 0 },
  { name: "b.txt", path: "/h/b.txt", isDir: false, size: 30 },
  { name: "a.txt", path: "/h/a.txt", isDir: false, size: 10 },
  { name: "c.txt", path: "/h/c.txt", isDir: false, size: 20 },
  { name: "d.txt", path: "/h/d.txt", isDir: false, size: 5 },
];

type Props = React.ComponentProps<typeof FileTable>;

/** 선택 상태를 실제로 보관하는 래퍼. */
function Harness({ list, extra, onChange }: { list: FileEntry[]; extra: Partial<Props>; onChange: (p: string[]) => void }) {
  const [sel, setSel] = useState<string[]>([]);
  return (
    <FileTable
      entries={list}
      selectedPaths={new Set(sel)}
      onSelectionChange={(p) => {
        setSel(p);
        onChange(p);
      }}
      onOpen={vi.fn()}
      onNewFolder={vi.fn()}
      onRename={vi.fn()}
      onDelete={vi.fn()}
      {...extra}
    />
  );
}

function setup(extra: Partial<Props> = {}, list: FileEntry[] = entries) {
  const onChange = vi.fn();
  render(<Harness list={list} extra={extra} onChange={onChange} />);
  return { onChange };
}

const rowNames = () =>
  Array.from(document.querySelectorAll("tbody tr")).map((r) => r.querySelector(".col-name")!.textContent!.replace(/^\[[DF]\]/, ""));
const selectedRows = () =>
  Array.from(document.querySelectorAll("tbody tr.selected")).map((r) => r.querySelector(".col-name")!.textContent!.replace(/^\[[DF]\]/, ""));

afterEach(() => cleanup());

describe("FileTable 우클릭 메뉴", () => {
  it("항목 우클릭 시 새 폴더, 이름 변경, 삭제를 보여주고 항목을 선택한다", () => {
    const { onChange } = setup();
    fireEvent.contextMenu(screen.getByText("logs"));
    expect(onChange).toHaveBeenLastCalledWith(["/h/logs"]);
    expect(screen.getByRole("button", { name: "새 폴더" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "이름 변경" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "삭제" })).toBeTruthy();
  });

  it("이름 변경과 삭제는 우클릭한 항목으로 호출된다", () => {
    const onRename = vi.fn();
    const onDelete = vi.fn();
    setup({ onRename, onDelete });
    fireEvent.contextMenu(screen.getByText("a.txt"));
    fireEvent.click(screen.getByRole("button", { name: "이름 변경" }));
    expect(onRename).toHaveBeenCalledWith(entries[1]);
    fireEvent.contextMenu(screen.getByText("logs"));
    fireEvent.click(screen.getByRole("button", { name: "삭제" }));
    expect(onDelete).toHaveBeenCalledWith([entries[0]]);
  });

  it("텍스트 열기는 원격 파일에서만 보인다", () => {
    setup({ enableOpenMenu: true, onOpenAsText: vi.fn() });
    fireEvent.contextMenu(screen.getByText("logs"));
    expect(screen.queryByRole("button", { name: "열기 (텍스트)" })).toBeNull();
    fireEvent.contextMenu(screen.getByText("a.txt"));
    expect(screen.getByRole("button", { name: "열기 (텍스트)" })).toBeTruthy();
  });

  it("빈 영역 우클릭은 새 폴더만 보여준다", () => {
    const onNewFolder = vi.fn();
    setup({ onNewFolder });
    fireEvent.contextMenu(document.querySelector(".fm-table-wrap")!);
    expect(screen.queryByRole("button", { name: "삭제" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "새 폴더" }));
    expect(onNewFolder).toHaveBeenCalled();
  });

  it("선택된 여러 항목 중 하나를 우클릭하면 선택을 유지하고 삭제는 전체에 적용하며 이름 변경은 숨긴다", () => {
    const onDelete = vi.fn();
    setup({ onDelete }, many);
    fireEvent.click(screen.getByText("b.txt"));
    fireEvent.click(screen.getByText("c.txt"), { ctrlKey: true });
    fireEvent.contextMenu(screen.getByText("c.txt"));
    expect(selectedRows().sort()).toEqual(["b.txt", "c.txt"]);
    expect(screen.queryByRole("button", { name: "이름 변경" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "삭제" }));
    expect(onDelete).toHaveBeenCalledTimes(1);
    expect(onDelete.mock.calls[0][0].map((e: FileEntry) => e.name).sort()).toEqual(["b.txt", "c.txt"]);
  });
});

describe("FileTable 다중 선택", () => {
  it("Ctrl+클릭은 토글한다", () => {
    setup({}, many);
    fireEvent.click(screen.getByText("a.txt"));
    fireEvent.click(screen.getByText("c.txt"), { ctrlKey: true });
    expect(selectedRows().sort()).toEqual(["a.txt", "c.txt"]);
    fireEvent.click(screen.getByText("a.txt"), { ctrlKey: true });
    expect(selectedRows()).toEqual(["c.txt"]);
  });

  it("Shift+클릭은 화면에 보이는 순서대로 범위를 고른다", () => {
    setup({}, many);
    // 이름순 정렬: dir, a.txt, b.txt, c.txt, d.txt
    fireEvent.click(screen.getByText("a.txt"));
    fireEvent.click(screen.getByText("c.txt"), { shiftKey: true });
    expect(selectedRows()).toEqual(["a.txt", "b.txt", "c.txt"]);
  });

  it("Ctrl+A 는 전체를 선택한다", () => {
    setup({}, many);
    fireEvent.keyDown(document.querySelector(".fm-table-wrap")!, { key: "a", ctrlKey: true });
    expect(selectedRows()).toHaveLength(5);
  });
});

describe("FileTable 정렬", () => {
  it("기본은 이름 오름차순이고 폴더가 먼저 온다", () => {
    setup({}, many);
    expect(rowNames()).toEqual(["dir", "a.txt", "b.txt", "c.txt", "d.txt"]);
  });

  it("크기 헤더를 클릭하면 오름차순, 다시 클릭하면 내림차순이며 폴더는 항상 먼저다", () => {
    setup({}, many);
    fireEvent.click(screen.getByRole("columnheader", { name: /크기/ }));
    expect(rowNames()).toEqual(["dir", "d.txt", "a.txt", "c.txt", "b.txt"]);
    fireEvent.click(screen.getByRole("columnheader", { name: /크기/ }));
    expect(rowNames()).toEqual(["dir", "b.txt", "c.txt", "a.txt", "d.txt"]);
  });

  it("정렬 후 Shift+클릭 범위는 정렬된 순서를 따른다", () => {
    setup({}, many);
    fireEvent.click(screen.getByRole("columnheader", { name: /크기/ }));
    // dir, d(5), a(10), c(20), b(30)
    fireEvent.click(screen.getByText("d.txt"));
    fireEvent.click(screen.getByText("c.txt"), { shiftKey: true });
    expect(selectedRows()).toEqual(["d.txt", "a.txt", "c.txt"]);
  });
});
