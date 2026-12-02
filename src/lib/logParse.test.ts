import { describe, expect, it } from "vitest";
import {
  clampMenuPosition,
  defaultLogFileName,
  detectLevel,
  extractTs,
  nextMatchIndex,
  parseLogChunk,
  splitByMatches,
  stripAnsi,
  tailCommand,
} from "./logParse";

describe("parseLogChunk", () => {
  it("미완성 줄은 버퍼에 남기고 다음 청크와 합친다", () => {
    const a = parseLogChunk("", "first line\nsecond pa", 0);
    expect(a.lines.map((l) => l.text)).toEqual(["first line"]);
    expect(a.rest).toBe("second pa");
    expect(a.nextSeq).toBe(1);

    const b = parseLogChunk(a.rest, "rt\r\nthird\n", a.nextSeq);
    expect(b.lines.map((l) => l.text)).toEqual(["second part", "third"]);
    expect(b.lines.map((l) => l.seq)).toEqual([2, 3]);
    expect(b.rest).toBe("");
    expect(b.nextSeq).toBe(3);
  });

  it("빈 줄은 건너뛰고 번호를 쓰지 않는다", () => {
    const r = parseLogChunk("", "a\n\n\nb\n", 10);
    expect(r.lines.map((l) => [l.seq, l.text])).toEqual([
      [11, "a"],
      [12, "b"],
    ]);
  });

  it("ANSI 를 제거하고 원문은 raw 에 보존한다", () => {
    const r = parseLogChunk("", "\x1b[31mERROR\x1b[0m boom\n", 0);
    expect(r.lines[0].text).toBe("ERROR boom");
    expect(r.lines[0].raw).toBe("\x1b[31mERROR\x1b[0m boom");
    expect(r.lines[0].level).toBe("ERROR");
  });

  it("레벨과 타임스탬프를 판별한다", () => {
    const r = parseLogChunk(
      "",
      "2024-05-01 10:20:30,123 WARN low disk\n2024-05-01T10:20:31Z INFO ok\nplain text\n",
      0,
    );
    expect(r.lines.map((l) => l.level)).toEqual(["WARN", "INFO", "ALL"]);
    expect(r.lines.map((l) => l.ts)).toEqual([
      "2024-05-01 10:20:30,123",
      "2024-05-01T10:20:31Z",
      null,
    ]);
  });
});

describe("기본 판별 함수", () => {
  it("stripAnsi 는 색상과 커서 제어를 지운다", () => {
    expect(stripAnsi("\x1b[1;32mok\x1b[K\x1b[?25h")).toBe("ok");
  });

  it("detectLevel 은 FATAL/SEVERE 를 ERROR, TRACE 를 DEBUG 로 본다", () => {
    expect(detectLevel("FATAL x")).toBe("ERROR");
    expect(detectLevel("severe x")).toBe("ERROR");
    expect(detectLevel("[TRACE] x")).toBe("DEBUG");
    expect(detectLevel("WARNING x")).toBe("WARN");
  });

  it("extractTs 는 나머지 본문을 돌려준다", () => {
    expect(extractTs("2024.05.01 10:20:30 hello")).toEqual({
      ts: "2024.05.01 10:20:30",
      rest: "hello",
    });
  });
});

describe("splitByMatches", () => {
  it("대소문자 무시로 한 줄의 모든 매치를 나눈다", () => {
    expect(splitByMatches("Error a error b ERROR", "error")).toEqual([
      { text: "Error", match: true },
      { text: " a ", match: false },
      { text: "error", match: true },
      { text: " b ", match: false },
      { text: "ERROR", match: true },
    ]);
  });

  it("검색어가 없거나 매치가 없으면 원문 하나", () => {
    expect(splitByMatches("abc", "")).toEqual([{ text: "abc", match: false }]);
    expect(splitByMatches("abc", "z")).toEqual([{ text: "abc", match: false }]);
  });

  it("겹치는 매치는 왼쪽부터 겹치지 않게 센다", () => {
    expect(splitByMatches("aaaa", "aa").filter((s) => s.match)).toHaveLength(2);
  });
});

describe("nextMatchIndex", () => {
  it("앞뒤로 순환한다", () => {
    expect(nextMatchIndex(-1, 1, 3)).toBe(0);
    expect(nextMatchIndex(0, 1, 3)).toBe(1);
    expect(nextMatchIndex(2, 1, 3)).toBe(0);
    expect(nextMatchIndex(0, -1, 3)).toBe(2);
    expect(nextMatchIndex(-1, -1, 3)).toBe(2);
  });

  it("매치가 없으면 -1, 범위를 벗어난 현재값은 보정한다", () => {
    expect(nextMatchIndex(0, 1, 0)).toBe(-1);
    expect(nextMatchIndex(7, 1, 3)).toBe(0);
  });
});

describe("tailCommand", () => {
  it("경로를 작은따옴표로 감싸고 내부 따옴표를 이스케이프한다", () => {
    expect(tailCommand("/var/log/app.log")).toBe("tail -F '/var/log/app.log'");
    expect(tailCommand("/tmp/it's here.log")).toBe("tail -F '/tmp/it'\\''s here.log'");
    expect(tailCommand("  /a/$(rm -rf).log ")).toBe("tail -F '/a/$(rm -rf).log'");
  });
});

describe("clampMenuPosition", () => {
  it("화면 밖으로 나가면 안쪽으로 당긴다", () => {
    expect(clampMenuPosition(990, 790, 120, 100, 1000, 800)).toEqual({ x: 876, y: 696 });
    expect(clampMenuPosition(10, 20, 120, 100, 1000, 800)).toEqual({ x: 10, y: 20 });
    expect(clampMenuPosition(-5, -5, 120, 100, 1000, 800)).toEqual({ x: 4, y: 4 });
  });
});

describe("defaultLogFileName", () => {
  it("서버이름_날짜.log 형식이고 파일명에 못 쓰는 문자는 바꾼다", () => {
    const d = new Date(2024, 4, 1, 9, 5, 7);
    expect(defaultLogFileName("ProdApi", d)).toBe("ProdApi_20240501-090507.log");
    expect(defaultLogFileName("a/b:c*?", d)).toBe("a_b_c___20240501-090507.log");
  });
});
