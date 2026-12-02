import { useEffect, useMemo, useRef, useState, type DragEvent, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent } from "react";
import type { FileEntry } from "./fileManagerShared";
import { formatModified, formatSize } from "./fileManagerShared";
import { applyClick, selectAll, sortEntries, type SortDir, type SortKey } from "../lib/fileSelection";

interface Props {
  entries: FileEntry[];
  selectedPaths: ReadonlySet<string>;
  busy?: boolean;
  dragOver?: boolean;
  dropHint?: string;
  emptyHint?: string;
  /** Show context menu "열기" for files (remote text view). */
  enableOpenMenu?: boolean;
  /** 화면 순서의 선택 경로 목록으로 선택을 바꾼다. */
  onSelectionChange: (paths: string[]) => void;
  onOpen: (entry: FileEntry) => void;
  /** Context-menu open as text (files only). */
  onOpenAsText?: (entry: FileEntry) => void;
  onNewFolder?: () => void;
  onRename?: (entry: FileEntry) => void;
  onDelete?: (entries: FileEntry[]) => void;
  onDragStart?: (e: DragEvent, entry: FileEntry) => void;
  onDragOver?: (e: DragEvent) => void;
  onDragLeave?: () => void;
  onDrop?: (e: DragEvent) => void;
}

export function FileTable({
  entries,
  selectedPaths,
  busy,
  dragOver,
  dropHint,
  emptyHint,
  enableOpenMenu,
  onSelectionChange,
  onOpen,
  onOpenAsText,
  onNewFolder,
  onRename,
  onDelete,
  onDragStart,
  onDragOver,
  onDragLeave,
  onDrop,
}: Props) {
  const [menu, setMenu] = useState<{
    x: number;
    y: number;
    entry: FileEntry | null;
  } | null>(null);
  const [sort, setSort] = useState<{ key: SortKey; dir: SortDir }>({ key: "name", dir: "asc" });
  const anchorRef = useRef<string | null>(null);

  const sorted = useMemo(() => sortEntries(entries, sort.key, sort.dir), [entries, sort]);
  const order = useMemo(() => sorted.map((e) => e.path), [sorted]);

  const toggleSort = (key: SortKey) =>
    setSort((s) => (s.key === key ? { key, dir: s.dir === "asc" ? "desc" : "asc" } : { key, dir: "asc" }));
  const sortMark = (key: SortKey) => (sort.key === key ? (sort.dir === "asc" ? " ▲" : " ▼") : "");
  const ariaSort = (key: SortKey) =>
    sort.key === key ? (sort.dir === "asc" ? "ascending" : "descending") : "none";

  const select = (entry: FileEntry, mods: { ctrl?: boolean; shift?: boolean }) => {
    const r = applyClick({ order, selected: selectedPaths, anchor: anchorRef.current }, entry.path, mods);
    anchorRef.current = r.anchor;
    // 화면 순서로 넘겨 호출자가 순서를 신뢰할 수 있게 한다.
    onSelectionChange(order.filter((p) => r.selected.has(p)));
  };

  const onKeyDown = (e: ReactKeyboardEvent) => {
    if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === "a") {
      e.preventDefault();
      onSelectionChange(Array.from(selectAll(order)));
    }
  };

  useEffect(() => {
    if (!menu) return;
    const close = () => setMenu(null);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") close();
    };
    window.addEventListener("click", close);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("click", close);
      window.removeEventListener("keydown", onKey);
    };
  }, [menu]);

  const hasTextMenu = (entry: FileEntry) => !!enableOpenMenu && !entry.isDir && !!onOpenAsText;
  const hasEntryMenu = !!(onRename || onDelete);

  const onContextMenu = (e: MouseEvent, entry: FileEntry) => {
    if (!hasTextMenu(entry) && !hasEntryMenu && !onNewFolder) return;
    e.preventDefault();
    e.stopPropagation();
    if (!selectedPaths.has(entry.path)) select(entry, {});
    setMenu({ x: e.clientX, y: e.clientY, entry });
  };

  const onBlankContextMenu = (e: MouseEvent) => {
    if (!onNewFolder) return;
    e.preventDefault();
    setMenu({ x: e.clientX, y: e.clientY, entry: null });
  };

  const selectedEntries = sorted.filter((e) => selectedPaths.has(e.path));

  const runMenu = (action: (() => void) | undefined) => {
    setMenu(null);
    action?.();
  };

  return (
    <div
      className={`fm-table-wrap${dragOver ? " drag-over" : ""}`}
      tabIndex={0}
      onKeyDown={onKeyDown}
      onContextMenu={onBlankContextMenu}
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
    >
      {dragOver && dropHint && <div className="drop-overlay">{dropHint}</div>}
      <table className="fm-table">
        <thead>
          <tr>
            <th className="col-name sortable" aria-sort={ariaSort("name")} onClick={() => toggleSort("name")}>
              이름{sortMark("name")}
            </th>
            <th className="col-size sortable" aria-sort={ariaSort("size")} onClick={() => toggleSort("size")}>
              크기{sortMark("size")}
            </th>
            <th
              className="col-modified sortable"
              aria-sort={ariaSort("modified")}
              onClick={() => toggleSort("modified")}
            >
              수정일{sortMark("modified")}
            </th>
            <th className="col-type sortable" aria-sort={ariaSort("type")} onClick={() => toggleSort("type")}>
              종류{sortMark("type")}
            </th>
          </tr>
        </thead>
        <tbody>
          {entries.length === 0 && !busy && (
            <tr>
              <td colSpan={4} className="fm-empty">
                {emptyHint || "항목이 없습니다"}
              </td>
            </tr>
          )}
          {sorted.map((entry) => (
            <tr
              key={entry.path}
              className={selectedPaths.has(entry.path) ? "selected" : ""}
              draggable={!!onDragStart}
              onDragStart={(e) => onDragStart?.(e, entry)}
              onClick={(e) => select(entry, { ctrl: e.ctrlKey || e.metaKey, shift: e.shiftKey })}
              onDoubleClick={() => onOpen(entry)}
              onContextMenu={(e) => onContextMenu(e, entry)}
            >
              <td className="col-name">
                <span className={`fm-file-icon${entry.isDir ? " dir" : ""}`}>
                  {entry.isDir ? "[D]" : "[F]"}
                </span>
                {entry.name}
              </td>
              <td className="col-size">{entry.isDir ? "" : formatSize(entry.size)}</td>
              <td className="col-modified">{formatModified(entry.modified)}</td>
              <td className="col-type">{entry.isDir ? "폴더" : "파일"}</td>
            </tr>
          ))}
        </tbody>
      </table>

      {menu && (
        <div
          className="context-menu"
          style={{ left: menu.x, top: menu.y }}
          onClick={(e) => e.stopPropagation()}
        >
          {menu.entry && hasTextMenu(menu.entry) && (
            <button
              type="button"
              className="context-menu-item"
              onClick={() => runMenu(() => onOpenAsText?.(menu.entry!))}
            >
              열기 (텍스트)
            </button>
          )}
          {onNewFolder && (
            <button
              type="button"
              className="context-menu-item"
              onClick={() => runMenu(onNewFolder)}
            >
              새 폴더
            </button>
          )}
          {menu.entry && onRename && selectedEntries.length <= 1 && (
            <button
              type="button"
              className="context-menu-item"
              onClick={() => runMenu(() => onRename(menu.entry!))}
            >
              이름 변경
            </button>
          )}
          {menu.entry && onDelete && (
            <button
              type="button"
              className="context-menu-item"
              onClick={() =>
                runMenu(() => {
                  const target = selectedEntries.some((e) => e.path === menu.entry!.path)
                    ? selectedEntries
                    : [menu.entry!];
                  onDelete(target);
                })
              }
            >
              삭제
            </button>
          )}
        </div>
      )}
    </div>
  );
}
