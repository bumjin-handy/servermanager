/**
 * SnippetMenu — 커맨드 즐겨찾기 빠른 실행 드롭다운
 *
 * 터미널 pane 헤더에 ⚡ 버튼으로 붙는다.
 * 클릭: 명령 주입 + Enter (실행)
 * Shift+클릭: Enter 없이 주입 (편집 후 직접 실행)
 */
import { useEffect, useRef, useState } from "react";
import { api } from "../api";
import type { Favorite } from "../types";
import type { FavoriteRunTarget } from "./FavoritesPanel";

interface Props {
  serverId: string;
  onRun: (value: string, run: boolean, target: FavoriteRunTarget) => void;
}

export function SnippetMenu({ serverId, onRun }: Props) {
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<Favorite[]>([]);
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    void api
      .listFavorites(serverId)
      .then((favs) => setItems(favs.filter((f) => f.type === "command")))
      .catch(() => {/* 조용히 무시 */});
  }, [serverId]);

  useEffect(() => {
    if (!open) return;
    const close = () => setOpen(false);
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") close(); };
    window.addEventListener("mousedown", close);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", close);
      window.removeEventListener("keydown", onKey);
    };
  }, [open]);

  if (items.length === 0) return null;

  return (
    <div className="snippet-menu-wrap" ref={menuRef}>
      <button
        type="button"
        className={`icon-btn snippet-menu-btn${open ? " is-active" : ""}`}
        title="커맨드 스니펫 (Shift+클릭: Enter 없이 삽입)"
        onClick={(e) => {
          e.stopPropagation();
          setOpen((v) => !v);
        }}
        aria-haspopup="true"
        aria-expanded={open}
      >
        ⚡
      </button>

      {open && (
        <div
          className="snippet-menu-dropdown context-menu"
          role="menu"
          onMouseDown={(e) => e.stopPropagation()}
        >
          {items.map((item) => (
            <button
              key={item.id}
              type="button"
              className="context-menu-item snippet-menu-item"
              role="menuitem"
              title={`${item.value}\nShift+클릭: Enter 없이 삽입`}
              onClick={(e) => {
                setOpen(false);
                onRun(item.value, !e.shiftKey, "current");
              }}
            >
              <span className="snippet-label">{item.label}</span>
              <span className="snippet-value">{item.value}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
