import type { AuthType, Server } from "../types";

/** 이름, 호스트, 사용자명에서 대소문자 무시 부분 일치. 빈 검색어는 전체. */
export function filterServers(servers: readonly Server[], query: string): Server[] {
  const q = query.trim().toLowerCase();
  if (!q) return [...servers];
  return servers.filter((s) =>
    [s.name, s.host, s.username].some((v) => v.toLowerCase().includes(q)),
  );
}

export interface CloneInput {
  id?: undefined;
  name: string;
  host: string;
  port: number;
  username: string;
  authType: AuthType;
  envFilePath: string;
  envKey: string;
}

/** 서버 복제 입력. id 는 없고(새 id 를 받음) 비밀은 복사하지 않는다. */
export function cloneServerInput(server: Server, existingNames: readonly string[]): CloneInput {
  const taken = new Set(existingNames);
  let name = `${server.name} (복사)`;
  for (let n = 2; taken.has(name); n += 1) name = `${server.name} (복사 ${n})`;
  return {
    name,
    host: server.host,
    port: server.port,
    username: server.username,
    authType: server.authType,
    envFilePath: server.envFilePath,
    envKey: server.envKey,
  };
}

export interface ServerFormErrors {
  name?: string;
  host?: string;
  port?: string;
  username?: string;
}

export function validateServerForm(f: {
  name: string;
  host: string;
  port: string;
  username: string;
}): ServerFormErrors {
  const errors: ServerFormErrors = {};
  if (!f.name.trim()) errors.name = "이름을 입력하세요";
  if (!f.host.trim()) errors.host = "호스트를 입력하세요";
  if (!f.username.trim()) errors.username = "사용자명을 입력하세요";
  const p = f.port.trim();
  if (!/^\d+$/.test(p) || Number(p) < 1 || Number(p) > 65535) {
    errors.port = "포트는 1~65535 사이의 정수여야 합니다";
  }
  return errors;
}

export function deleteServerMessage(
  name: string,
  activity: { terminals: number; collecting: boolean },
): string {
  let msg = `"${name}" 서버를 삭제할까요?`;
  const warnings: string[] = [];
  if (activity.terminals > 0) warnings.push(`열린 터미널 ${activity.terminals}개가 닫힙니다.`);
  if (activity.collecting) warnings.push("진행 중인 로그 수집이 중단됩니다.");
  if (warnings.length > 0) msg += `\n\n${warnings.join("\n")}`;
  return msg;
}

/** 선택 클릭으로 막 만든 워크스페이스인지(더블클릭의 첫 클릭 직후). */
export function isFreshWorkspace(
  createdAt: number | undefined,
  now: number,
  windowMs = 600,
): boolean {
  return createdAt !== undefined && now - createdAt < windowMs;
}
