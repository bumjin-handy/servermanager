import type { FileEntry } from "../components/fileManagerShared";

export type SortKey = "name" | "size" | "type" | "modified";
export type SortDir = "asc" | "desc";

export interface SelectionState {
  /** 화면에 보이는 순서의 경로 목록 */
  order: readonly string[];
  selected: ReadonlySet<string>;
  anchor: string | null;
}

export interface ClickModifiers {
  ctrl?: boolean;
  shift?: boolean;
}

/** 클릭 한 번의 결과 선택과 기준점을 계산한다. */
export function applyClick(
  state: SelectionState,
  clicked: string,
  mods: ClickModifiers,
): { selected: Set<string>; anchor: string | null } {
  const { order, selected, anchor } = state;
  const anchorIdx = anchor == null ? -1 : order.indexOf(anchor);

  if (mods.shift && anchorIdx >= 0) {
    const to = order.indexOf(clicked);
    if (to >= 0) {
      const [lo, hi] = anchorIdx <= to ? [anchorIdx, to] : [to, anchorIdx];
      const range = order.slice(lo, hi + 1);
      const next = mods.ctrl ? new Set(selected) : new Set<string>();
      for (const p of range) next.add(p);
      return { selected: next, anchor };
    }
  }
  if (mods.ctrl) {
    const next = new Set(selected);
    if (next.has(clicked)) next.delete(clicked);
    else next.add(clicked);
    return { selected: next, anchor: clicked };
  }
  return { selected: new Set([clicked]), anchor: clicked };
}

export function selectAll(order: readonly string[]): Set<string> {
  return new Set(order);
}

function extension(name: string): string {
  const i = name.lastIndexOf(".");
  return i > 0 ? name.slice(i + 1).toLowerCase() : "";
}

function byName(a: FileEntry, b: FileEntry): number {
  const la = a.name.toLowerCase();
  const lb = b.name.toLowerCase();
  if (la < lb) return -1;
  if (la > lb) return 1;
  return a.name < b.name ? -1 : a.name > b.name ? 1 : 0;
}

/** 폴더를 항상 먼저 두고 키에 따라 정렬한다. 수정일이 없는 항목은 방향과 무관하게 뒤로 간다. */
export function sortEntries(entries: readonly FileEntry[], key: SortKey, dir: SortDir): FileEntry[] {
  const sign = dir === "asc" ? 1 : -1;
  return [...entries].sort((a, b) => {
    if (a.isDir !== b.isDir) return a.isDir ? -1 : 1;
    let c = 0;
    switch (key) {
      case "name":
        return sign * byName(a, b);
      case "size":
        c = a.size - b.size;
        break;
      case "type":
        c = extension(a.name).localeCompare(extension(b.name));
        break;
      case "modified": {
        const ma = a.modified;
        const mb = b.modified;
        if (ma == null && mb == null) return byName(a, b);
        if (ma == null) return 1;
        if (mb == null) return -1;
        c = ma - mb;
        break;
      }
    }
    return c !== 0 ? sign * c : byName(a, b);
  });
}
