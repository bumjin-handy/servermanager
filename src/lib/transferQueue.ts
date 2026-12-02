export type TransferStatus = "queued" | "running" | "done" | "failed" | "cancelled";
export type TransferDirection = "upload" | "download";

export interface TransferItem {
  id: string;
  name: string;
  direction: TransferDirection;
  status: TransferStatus;
  bytes: number;
  total: number;
  /** bytes/s */
  speed: number;
  lastAt: number;
  lastBytes: number;
  error?: string;
}

/** 속도를 다시 계산하기 전 최소 간격(ms). */
const MIN_SPEED_INTERVAL_MS = 250;

export function isTerminal(status: TransferStatus): boolean {
  return status === "done" || status === "failed" || status === "cancelled";
}

export function createItem(id: string, name: string, direction: TransferDirection): TransferItem {
  return { id, name, direction, status: "queued", bytes: 0, total: 0, speed: 0, lastAt: 0, lastBytes: 0 };
}

export function startItem(item: TransferItem, now: number): TransferItem {
  if (item.status !== "queued") return item;
  return { ...item, status: "running", lastAt: now, lastBytes: 0 };
}

export function updateProgress(
  item: TransferItem,
  bytes: number,
  total: number,
  now: number,
): TransferItem {
  if (item.status !== "running") return item;
  const dt = now - item.lastAt;
  if (dt < MIN_SPEED_INTERVAL_MS) return { ...item, bytes, total };
  const speed = Math.max(0, ((bytes - item.lastBytes) * 1000) / dt);
  return { ...item, bytes, total, speed, lastAt: now, lastBytes: bytes };
}

export function finishItem(item: TransferItem): TransferItem {
  if (isTerminal(item.status)) return item;
  return { ...item, status: "done", bytes: item.total || item.bytes, speed: 0 };
}

export function failItem(item: TransferItem, error: string): TransferItem {
  if (isTerminal(item.status)) return item;
  return { ...item, status: "failed", error, speed: 0 };
}

export function cancelItem(item: TransferItem): TransferItem {
  if (isTerminal(item.status)) return item;
  return { ...item, status: "cancelled", speed: 0 };
}

export function percent(item: TransferItem): number {
  if (item.status === "done") return 100;
  if (item.total <= 0) return 0;
  return Math.min(100, Math.floor((item.bytes / item.total) * 100));
}

export type ConflictPolicy = "ask" | "overwriteAll" | "skipAll";
export type ConflictAnswer = {
  action: "overwrite" | "skip" | "cancel";
  applyToAll: boolean;
};

/** 대상에 같은 이름이 있을 때 무엇을 할지. "ask" 면 사용자에게 물어야 한다. */
export function decideConflict(exists: boolean, policy: ConflictPolicy): "write" | "skip" | "ask" {
  if (!exists) return "write";
  if (policy === "overwriteAll") return "write";
  if (policy === "skipAll") return "skip";
  return "ask";
}

export function nextPolicy(policy: ConflictPolicy, answer: ConflictAnswer): ConflictPolicy {
  if (!answer.applyToAll) return policy;
  if (answer.action === "overwrite") return "overwriteAll";
  if (answer.action === "skip") return "skipAll";
  return policy;
}

export function hasName(names: readonly string[], name: string, caseInsensitive: boolean): boolean {
  if (!caseInsensitive) return names.includes(name);
  const lower = name.toLowerCase();
  return names.some((n) => n.toLowerCase() === lower);
}
