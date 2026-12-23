import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";

export interface ToolbarMenuItem {
  key: string;
  label: ReactNode;
  title?: string;
  danger?: boolean;
  onSelect: () => void;
}

interface ToolbarMenuProps {
  label: ReactNode;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  items: ToolbarMenuItem[];
  buttonClassName?: string;
  wrapperClassName?: string;
}

/** 툴바 드롭다운 메뉴. 화살표/Home/End/Esc 키보드 탐색, 포커스 복원, roving tabindex. */
export function ToolbarMenu({
  label,
  open,
  onOpenChange,
  items,
  buttonClassName = "btn",
  wrapperClassName = "toolbar-menu",
}: ToolbarMenuProps) {
  const triggerRef = useRef<HTMLButtonElement>(null);
  const itemRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const [active, setActive] = useState(0);

  useEffect(() => {
    if (!open) return;
    setActive(0);
    itemRefs.current[0]?.focus();
  }, [open]);

  const focusItem = (index: number) => {
    const n = items.length;
    if (n === 0) return;
    const next = ((index % n) + n) % n;
    setActive(next);
    itemRefs.current[next]?.focus();
  };

  const closeAndRestore = () => {
    onOpenChange(false);
    triggerRef.current?.focus();
  };

  const onMenuKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    switch (e.key) {
      case "ArrowDown":
        e.preventDefault();
        focusItem(active + 1);
        break;
      case "ArrowUp":
        e.preventDefault();
        focusItem(active - 1);
        break;
      case "Home":
        e.preventDefault();
        focusItem(0);
        break;
      case "End":
        e.preventDefault();
        focusItem(items.length - 1);
        break;
      case "Escape":
        e.preventDefault();
        e.stopPropagation();
        closeAndRestore();
        break;
      case "Tab":
        onOpenChange(false);
        break;
    }
  };

  return (
    <div className={wrapperClassName}>
      <button
        ref={triggerRef}
        className={buttonClassName}
        type="button"
        aria-expanded={open}
        aria-haspopup="menu"
        onClick={() => onOpenChange(!open)}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown" && !open) {
            e.preventDefault();
            onOpenChange(true);
          }
        }}
      >
        {label}
      </button>
      {open && (
        <>
          <button
            type="button"
            className="toolbar-menu-backdrop"
            aria-label="메뉴 닫기"
            tabIndex={-1}
            onClick={() => onOpenChange(false)}
          />
          <div className="toolbar-menu-dropdown" role="menu" onKeyDown={onMenuKeyDown}>
            {items.map((item, i) => (
              <button
                key={item.key}
                ref={(el) => {
                  itemRefs.current[i] = el;
                }}
                type="button"
                className={`toolbar-menu-item${item.danger ? " danger" : ""}`}
                role="menuitem"
                tabIndex={i === active ? 0 : -1}
                title={item.title}
                onClick={() => {
                  closeAndRestore();
                  item.onSelect();
                }}
              >
                {item.label}
              </button>
            ))}
          </div>
        </>
      )}
    </div>
  );
}
