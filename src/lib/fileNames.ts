export interface NameCheckOptions {
  /** 이름 변경일 때 대상의 현재 이름. 같은 이름이면 거부한다. */
  current?: string;
  /** 로컬 Windows 처럼 대소문자를 구분하지 않는 대상. */
  caseInsensitive?: boolean;
}

/** 새 폴더/이름 변경 입력 검증. 통과하면 null, 아니면 오류 문구. */
export function validateEntryName(
  raw: string,
  existing: readonly string[],
  opts: NameCheckOptions = {},
): string | null {
  const name = raw.trim();
  if (!name) return "이름을 입력하세요";
  if (/[\\/]/.test(name)) return "이름에 / 또는 \\ 를 쓸 수 없습니다";
  if (name === "." || name === "..") return "사용할 수 없는 이름입니다";
  if (opts.current !== undefined && name === opts.current) return "현재 이름과 같습니다";
  const fold = (s: string) => (opts.caseInsensitive ? s.toLowerCase() : s);
  const target = fold(name);
  if (existing.some((e) => fold(e) === target)) return "같은 이름이 이미 있습니다";
  return null;
}

/** path 와 같은 폴더에 있는 newName 의 경로(구분자 유지). */
export function siblingPath(path: string, newName: string): string {
  const idx = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
  return idx < 0 ? newName : `${path.slice(0, idx + 1)}${newName}`;
}
