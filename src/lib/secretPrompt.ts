export type SecretAuthType = "password" | "privateKey";

export interface SecretTarget {
  id: string;
  name: string;
  authType: SecretAuthType;
}

export interface SecretPromptRequest {
  target: SecretTarget;
  label: string;
}

export interface SecretPromptResult {
  value: string;
  remember: boolean;
}

export function secretLabel(target: SecretTarget, purpose?: string, retry?: { attempt: number; max: number }) {
  const kind = target.authType === "privateKey" ? "개인키" : "비밀번호";
  let label = `${target.name} ${kind}`;
  if (retry) label += ` (인증 실패, ${retry.attempt}/${retry.max}회 재시도 중)`;
  else if (purpose) label += ` (${purpose})`;
  return label;
}

interface Deps {
  show: (req: SecretPromptRequest) => Promise<SecretPromptResult>;
  save: (serverId: string, value: string, remember: boolean) => Promise<void>;
}

/**
 * 같은 서버의 동시 요청은 진행 중인 Promise 하나를 공유하고,
 * 서로 다른 서버의 요청은 큐로 차례로 입력창에 표시한다.
 */
export function createSecretPrompter({ show, save }: Deps) {
  const inflight = new Map<string, Promise<void>>();
  let tail: Promise<unknown> = Promise.resolve();

  function prompt(
    target: SecretTarget,
    purpose?: string,
    retry?: { attempt: number; max: number },
  ): Promise<void> {
    const existing = inflight.get(target.id);
    if (existing) return existing;
    const label = secretLabel(target, purpose, retry);
    const run = async () => {
      try {
        const { value, remember } = await show({ target, label });
        await save(target.id, value, remember);
      } catch {
        throw new Error("자격 증명 입력이 취소되었습니다.");
      }
    };
    const p = tail.then(run, run).finally(() => {
      inflight.delete(target.id);
    });
    // 큐 체인은 실패해도 끊기지 않게 한다.
    tail = p.catch(() => undefined);
    inflight.set(target.id, p);
    return p;
  }

  return { prompt };
}
