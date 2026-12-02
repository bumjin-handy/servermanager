import { describe, expect, it } from "vitest";
import {
  bindSql,
  buildBoundParams,
  formatDateParameter,
  parseLogText,
  parseParameterString,
  parseTypesString,
  splitLogStatements,
  EXAMPLE_LOG,
} from "./sqlBinder";

describe("sqlBinder 바인딩", () => {
  it("예제 로그에서 SQL, 파라미터, 타입을 추출한다", () => {
    const parsed = parseLogText(EXAMPLE_LOG);
    expect(parsed.sql).toContain("SELECT FLDRID FROM");
    expect(parseParameterString(parsed.parameters)).toEqual(["3", "000000601", "1010"]);
    expect(parseTypesString(parsed.types)).toEqual([
      "java.lang.String",
      "java.lang.String",
      "java.lang.Integer",
    ]);
  });

  it("타입에 따라 문자열은 따옴표, 숫자는 그대로 바인딩한다", () => {
    const parsed = parseLogText(EXAMPLE_LOG);
    const params = buildBoundParams(
      parseParameterString(parsed.parameters),
      parseTypesString(parsed.types),
    );
    const bound = bindSql(parsed.sql, params, "oracle");
    expect(bound).toContain("F.OWNERTYPE = '3'");
    expect(bound).toContain("F.OWNERID = '000000601'");
    expect(bound).toContain("F.APPLID = 1010");
    expect(bound).not.toContain("?");
  });

  it("문자열 안의 작은따옴표를 이스케이프한다", () => {
    expect(bindSql("SELECT ?", [{ value: "it's", type: "text" }], "mysql")).toBe(
      "SELECT 'it''s'",
    );
  });

  it("파라미터가 부족하면 오류를 던진다", () => {
    expect(() => bindSql("SELECT ?, ?", [{ value: "1", type: "number" }], "oracle")).toThrow();
  });

  it("숫자가 아닌 값은 number 타입에서 오류를 던진다", () => {
    expect(() => bindSql("SELECT ?", [{ value: "abc", type: "number" }], "oracle")).toThrow();
  });

  it("Executing Statement 단위로 분리한다", () => {
    expect(splitLogStatements(`${EXAMPLE_LOG}\n${EXAMPLE_LOG}`)).toHaveLength(2);
  });
});

describe("DB별 날짜 처리", () => {
  const dt = "2026-04-16 18:17:26.769";
  it("Oracle 은 TO_DATE", () => {
    expect(formatDateParameter(dt, "oracle")).toBe(
      "TO_DATE('2026-04-16 18:17:26', 'YYYY-MM-DD HH24:MI:SS')",
    );
    expect(formatDateParameter("2026-04-16", "oracle")).toBe(
      "TO_DATE('2026-04-16', 'YYYY-MM-DD')",
    );
  });
  it("MySQL 은 STR_TO_DATE", () => {
    expect(formatDateParameter(dt, "mysql")).toBe(
      "STR_TO_DATE('2026-04-16 18:17:26', '%Y-%m-%d %H:%i:%s')",
    );
    expect(formatDateParameter("2026-04-16", "mysql")).toBe(
      "STR_TO_DATE('2026-04-16', '%Y-%m-%d')",
    );
  });
  it("PostgreSQL 은 TIMESTAMP / DATE 리터럴", () => {
    expect(formatDateParameter(dt, "postgresql")).toBe("TIMESTAMP '2026-04-16 18:17:26'");
    expect(formatDateParameter("2026-04-16", "postgresql")).toBe("DATE '2026-04-16'");
  });
  it("잘못된 형식은 오류", () => {
    expect(() => formatDateParameter("16/04/2026", "oracle")).toThrow();
  });
});
