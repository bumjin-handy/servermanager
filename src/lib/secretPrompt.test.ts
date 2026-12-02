import { describe, expect, it, vi } from "vitest";
import { createSecretPrompter, secretLabel, type SecretTarget } from "./secretPrompt";

const prod: SecretTarget = { id: "a", name: "ProdApi", authType: "password" };
const dev: SecretTarget = { id: "b", name: "DevKey", authType: "privateKey" };

function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe("secretLabel", () => {
  it("서버 이름과 인증 방식으로 라벨을 만든다", () => {
    expect(secretLabel(prod)).toBe("ProdApi 비밀번호");
    expect(secretLabel(dev)).toBe("DevKey 개인키");
    expect(secretLabel(prod, "SFTP")).toBe("ProdApi 비밀번호 (SFTP)");
  });
});

describe("createSecretPrompter", () => {
  it("같은 서버에 동시에 3번 요청해도 입력창은 1번만 뜬다", async () => {
    const d = deferred<{ value: string; remember: boolean }>();
    const show = vi.fn(() => d.promise);
    const save = vi.fn(async () => undefined);
    const prompter = createSecretPrompter({ show, save });
    const p = [prompter.prompt(prod), prompter.prompt(prod), prompter.prompt(prod, "SFTP")];
    d.resolve({ value: "pw", remember: true });
    await Promise.all(p);
    expect(show).toHaveBeenCalledTimes(1);
    expect(save).toHaveBeenCalledTimes(1);
    expect(save).toHaveBeenCalledWith("a", "pw", true);
  });

  it("다른 서버 요청은 차례로 표시한다", async () => {
    const d1 = deferred<{ value: string; remember: boolean }>();
    const d2 = deferred<{ value: string; remember: boolean }>();
    const show = vi.fn().mockReturnValueOnce(d1.promise).mockReturnValueOnce(d2.promise);
    const prompter = createSecretPrompter({ show, save: async () => undefined });
    const p1 = prompter.prompt(prod);
    const p2 = prompter.prompt(dev);
    await Promise.resolve();
    expect(show).toHaveBeenCalledTimes(1);
    d1.resolve({ value: "x", remember: false });
    await p1;
    await vi.waitFor(() => expect(show).toHaveBeenCalledTimes(2));
    expect(show.mock.calls[1][0].target.id).toBe("b");
    d2.resolve({ value: "y", remember: false });
    await p2;
  });

  it("취소하면 대기 중인 모든 호출자가 같은 오류를 받는다", async () => {
    const show = vi.fn((): Promise<{ value: string; remember: boolean }> => Promise.reject(new Error("cancel")));
    const prompter = createSecretPrompter({ show, save: async () => undefined });
    const results = await Promise.allSettled([prompter.prompt(prod), prompter.prompt(prod)]);
    expect(results.map((r) => r.status)).toEqual(["rejected", "rejected"]);
    const [a, b] = results as PromiseRejectedResult[];
    expect(a.reason).toBe(b.reason);
    expect(String(a.reason.message)).toContain("취소");
    // 취소 후에는 다시 요청할 수 있다.
    show.mockImplementationOnce(() => Promise.resolve({ value: "z", remember: false }));
    await expect(prompter.prompt(prod)).resolves.toBeUndefined();
  });

  it("재시도 라벨에 undefined 가 들어가지 않는다", async () => {
    const show = vi.fn(async () => ({ value: "v", remember: false }));
    const prompter = createSecretPrompter({ show, save: async () => undefined });
    await prompter.prompt(prod, undefined, { attempt: 1, max: 3 });
    const label = (show.mock.calls[0] as unknown as [{ label: string }])[0].label;
    expect(label).not.toContain("undefined");
    expect(label).toBe("ProdApi 비밀번호 (인증 실패, 1/3회 재시도 중)");
  });
});
