import { describe, expect, it } from "vitest";
import type { FileEntry } from "../components/fileManagerShared";
import { applyClick, selectAll, sortEntries } from "./fileSelection";

const order = ["a", "b", "c", "d", "e"];
const set = (...p: string[]) => new Set(p);

describe("applyClick", () => {
  it("일반 클릭은 단일 선택이고 기준점을 옮긴다", () => {
    const r = applyClick({ order, selected: set("a", "b"), anchor: "a" }, "c", {});
    expect([...r.selected]).toEqual(["c"]);
    expect(r.anchor).toBe("c");
  });

  it("Ctrl+클릭은 토글한다", () => {
    const add = applyClick({ order, selected: set("a"), anchor: "a" }, "c", { ctrl: true });
    expect([...add.selected].sort()).toEqual(["a", "c"]);
    expect(add.anchor).toBe("c");
    const remove = applyClick({ order, selected: set("a", "c"), anchor: "c" }, "a", { ctrl: true });
    expect([...remove.selected]).toEqual(["c"]);
  });

  it("Shift+클릭은 기준점부터 클릭한 항목까지 범위를 고르고 기준점은 유지한다", () => {
    const r = applyClick({ order, selected: set("b"), anchor: "b" }, "d", { shift: true });
    expect([...r.selected]).toEqual(["b", "c", "d"]);
    expect(r.anchor).toBe("b");
  });

  it("Shift+클릭은 역방향 범위도 처리한다", () => {
    const r = applyClick({ order, selected: set("d"), anchor: "d" }, "b", { shift: true });
    expect([...r.selected].sort()).toEqual(["b", "c", "d"]);
  });

  it("Shift+클릭 범위는 이전 범위를 대체한다", () => {
    const first = applyClick({ order, selected: set("b"), anchor: "b" }, "e", { shift: true });
    const second = applyClick({ order, selected: first.selected, anchor: first.anchor }, "c", {
      shift: true,
    });
    expect([...second.selected]).toEqual(["b", "c"]);
  });

  it("기준점이 없거나 사라졌으면 Shift+클릭은 단일 선택이 된다", () => {
    const r = applyClick({ order, selected: set(), anchor: null }, "c", { shift: true });
    expect([...r.selected]).toEqual(["c"]);
    expect(r.anchor).toBe("c");
    const gone = applyClick({ order, selected: set(), anchor: "zzz" }, "c", { shift: true });
    expect([...gone.selected]).toEqual(["c"]);
  });

  it("Ctrl+Shift+클릭은 기존 선택에 범위를 더한다", () => {
    const r = applyClick({ order, selected: set("a", "d"), anchor: "d" }, "e", {
      shift: true,
      ctrl: true,
    });
    expect([...r.selected].sort()).toEqual(["a", "d", "e"]);
  });
});

describe("selectAll", () => {
  it("모든 항목을 고른다", () => {
    expect([...selectAll(order)]).toEqual(order);
  });
});

function e(name: string, over: Partial<FileEntry> = {}): FileEntry {
  return { name, path: `/h/${name}`, isDir: false, size: 0, ...over };
}

const names = (list: FileEntry[]) => list.map((x) => x.name);

describe("sortEntries", () => {
  const list = [
    e("b.txt", { size: 30, modified: 200 }),
    e("Zdir", { isDir: true, modified: 100 }),
    e("A.log", { size: 10, modified: 300 }),
    e("adir", { isDir: true, modified: 400 }),
    e("c.md", { size: 20 }),
  ];

  it("이름은 대소문자를 무시하고 폴더가 먼저 온다", () => {
    expect(names(sortEntries(list, "name", "asc"))).toEqual([
      "adir",
      "Zdir",
      "A.log",
      "b.txt",
      "c.md",
    ]);
  });

  it("내림차순에서도 폴더가 먼저 온다", () => {
    expect(names(sortEntries(list, "name", "desc"))).toEqual([
      "Zdir",
      "adir",
      "c.md",
      "b.txt",
      "A.log",
    ]);
  });

  it("크기순", () => {
    expect(names(sortEntries(list, "size", "asc")).slice(2)).toEqual(["A.log", "c.md", "b.txt"]);
    expect(names(sortEntries(list, "size", "desc")).slice(2)).toEqual(["b.txt", "c.md", "A.log"]);
  });

  it("수정일이 없는 항목은 방향과 무관하게 뒤로 보낸다", () => {
    expect(names(sortEntries(list, "modified", "asc"))).toEqual([
      "Zdir",
      "adir",
      "b.txt",
      "A.log",
      "c.md",
    ]);
    expect(names(sortEntries(list, "modified", "desc"))).toEqual([
      "adir",
      "Zdir",
      "A.log",
      "b.txt",
      "c.md",
    ]);
  });

  it("종류순은 폴더 다음 확장자 순이고 같으면 이름순", () => {
    const l = [e("b.txt"), e("a.txt"), e("x.log"), e("noext")];
    expect(names(sortEntries(l, "type", "asc"))).toEqual(["noext", "x.log", "a.txt", "b.txt"]);
  });

  it("원본 배열을 바꾸지 않는다", () => {
    const copy = [...list];
    sortEntries(list, "size", "desc");
    expect(list).toEqual(copy);
  });
});
