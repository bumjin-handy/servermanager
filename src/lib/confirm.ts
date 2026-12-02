export interface ConfirmOptions {
  title: string;
  message: string;
  danger?: boolean;
  confirmLabel?: string;
}

interface Pending extends ConfirmOptions {
  resolve: (ok: boolean) => void;
}

const queue: Pending[] = [];
const listeners = new Set<() => void>();

function emit() {
  listeners.forEach((l) => l());
}

export function getPendingConfirm(): ConfirmOptions | null {
  return queue[0] ?? null;
}

export function subscribeConfirm(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function confirmDialog(options: ConfirmOptions): Promise<boolean> {
  return new Promise((resolve) => {
    queue.push({ ...options, resolve });
    emit();
  });
}

export function resolveConfirm(ok: boolean) {
  const current = queue.shift();
  if (!current) return;
  current.resolve(ok);
  emit();
}

export function resetConfirm() {
  while (queue.length) queue.shift()!.resolve(false);
  emit();
}
