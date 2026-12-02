import { useRef, useState } from "react";
import { useModalBehavior } from "../hooks/useModalBehavior";
import type { ConflictAnswer } from "../lib/transferQueue";

interface Props {
  name: string;
  destination: string;
  onAnswer: (answer: ConflictAnswer) => void;
}

export function OverwriteModal({ name, destination, onAnswer }: Props) {
  const [applyToAll, setApplyToAll] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  // Esc 는 전송 전체 취소로 처리한다. 바깥 클릭으로는 닫지 않는다.
  useModalBehavior(ref, () => onAnswer({ action: "cancel", applyToAll: false }), { dirty: true });
  return (
    <div className="modal-backdrop">
      <div ref={ref} className="modal" aria-label="덮어쓰기 확인" style={{ width: "420px" }}>
        <h3>같은 이름의 파일이 있습니다</h3>
        <p>
          <strong>{name}</strong> 이(가) <code>{destination}</code> 에 이미 있습니다.
        </p>
        <label className="form-check">
          <input
            type="checkbox"
            checked={applyToAll}
            onChange={(e) => setApplyToAll(e.target.checked)}
          />{" "}
          남은 파일에 모두 적용
        </label>
        <div className="form-actions">
          <button
            type="button"
            className="btn"
            onClick={() => onAnswer({ action: "cancel", applyToAll: false })}
          >
            전송 취소
          </button>
          <button type="button" className="btn" onClick={() => onAnswer({ action: "skip", applyToAll })}>
            건너뛰기
          </button>
          <button
            type="button"
            className="btn primary"
            data-autofocus
            onClick={() => onAnswer({ action: "overwrite", applyToAll })}
          >
            덮어쓰기
          </button>
        </div>
      </div>
    </div>
  );
}
