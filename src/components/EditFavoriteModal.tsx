import { FormEvent, useRef, useState } from "react";
import { api } from "../api";
import { useModalBehavior } from "../hooks/useModalBehavior";
import { toast } from "../lib/toast";
import type { Favorite } from "../types";

export function EditFavoriteModal({
  item,
  onClose,
  onSaved,
}: {
  item: Favorite;
  onClose: () => void;
  onSaved: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [label, setLabel] = useState(item.label);
  const [value, setValue] = useState(item.value);
  const [busy, setBusy] = useState(false);
  const dirty = label !== item.label || value !== item.value;
  const { onBackdropClick } = useModalBehavior(ref, onClose, { dirty });

  const save = async (e: FormEvent) => {
    e.preventDefault();
    const v = value.trim();
    if (!v) {
      toast.error("값을 입력하세요");
      return;
    }
    setBusy(true);
    try {
      await api.upsertFavorite({
        id: item.id,
        serverId: item.serverId,
        type: item.type,
        label: label.trim() || v,
        value: v,
        sortOrder: item.sortOrder,
      });
      onSaved();
    } catch (err) {
      toast.error(String(err));
      setBusy(false);
    }
  };

  return (
    <div className="modal-backdrop" onClick={onBackdropClick}>
      <div
        className="modal"
        ref={ref}
        aria-label="즐겨찾기 편집"
        style={{ width: "420px" }}
        onClick={(e) => e.stopPropagation()}
      >
        <h3>즐겨찾기 편집</h3>
        <form onSubmit={save} noValidate>
          <div className="form-grid">
            <div className="form-field">
              <label htmlFor="fav-edit-label">라벨</label>
              <input
                id="fav-edit-label"
                value={label}
                onChange={(e) => setLabel(e.target.value)}
              />
            </div>
            <div className="form-field">
              <label htmlFor="fav-edit-value">값</label>
              <input
                id="fav-edit-value"
                data-autofocus
                value={value}
                placeholder={item.type === "command" ? "예: htop" : "예: /var/log"}
                onChange={(e) => setValue(e.target.value)}
              />
            </div>
          </div>
          <div className="form-actions">
            <button type="button" className="btn" onClick={onClose}>
              취소
            </button>
            <button type="submit" className="btn primary" disabled={busy}>
              저장
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
