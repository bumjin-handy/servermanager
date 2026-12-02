import { formatSize } from "./fileManagerShared";
import { isTerminal, percent, type TransferItem } from "../lib/transferQueue";

interface Props {
  items: TransferItem[];
  onCancel: (id: string) => void;
  onClearFinished: () => void;
}

const STATUS_LABEL: Record<TransferItem["status"], string> = {
  queued: "대기",
  running: "전송 중",
  done: "완료",
  failed: "실패",
  cancelled: "취소됨",
};

export function TransferPanel({ items, onCancel, onClearFinished }: Props) {
  if (items.length === 0) return null;
  const hasFinished = items.some((i) => isTerminal(i.status));
  return (
    <div className="fm-transfers" aria-label="전송 목록">
      <div className="fm-transfers-head">
        <strong>전송</strong>
        <button type="button" className="btn" disabled={!hasFinished} onClick={onClearFinished}>
          완료 항목 지우기
        </button>
      </div>
      <ul className="fm-transfers-list">
        {items.map((item) => (
          <li key={item.id} className={`fm-transfer fm-transfer-${item.status}`}>
            <span className="fm-transfer-dir">{item.direction === "upload" ? "↑" : "↓"}</span>
            <span className="fm-transfer-name" title={item.name}>
              {item.name}
            </span>
            <progress max={100} value={percent(item)} />
            <span className="fm-transfer-pct">{percent(item)}%</span>
            <span className="fm-transfer-meta">
              {item.status === "running"
                ? `${formatSize(Math.round(item.speed))}/s`
                : item.status === "failed"
                  ? `${STATUS_LABEL.failed}: ${item.error ?? ""}`
                  : STATUS_LABEL[item.status]}
            </span>
            {!isTerminal(item.status) && (
              <button type="button" className="btn" onClick={() => onCancel(item.id)}>
                취소
              </button>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}
