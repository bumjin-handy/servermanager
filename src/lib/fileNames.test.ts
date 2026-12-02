import { describe, expect, it } from "vitest";
import { siblingPath, validateEntryName } from "./fileNames";

describe("validateEntryName", () => {
  it("빈 이름과 공백만 있는 이름을 거부한다", () => {
    expect(validateEntryName("", [])).toMatch(/입력/);
    expect(validateEntryName("   ", [])).toMatch(/입력/);
  });

  it("슬래시와 역슬래시가 포함된 이름을 거부한다", () => {
    expect(validateEntryName("a/b", [])).toMatch(/\/|\\/);
    expect(validateEntryName("a\\b", [])).not.toBeNull();
  });

  it(". 과 .. 을 거부한다", () => {
    expect(validateEntryName(".", [])).not.toBeNull();
    expect(validateEntryName("..", [])).not.toBeNull();
  });

  it("이미 존재하는 이름을 거부한다(원격은 대소문자 구분)", () => {
    expect(validateEntryName("logs", ["logs", "tmp"])).toMatch(/이미/);
    expect(validateEntryName("Logs", ["logs"])).toBeNull();
  });

  it("로컬 Windows 처럼 대소문자를 구분하지 않을 수 있다", () => {
    expect(validateEntryName("Logs", ["logs"], { caseInsensitive: true })).toMatch(/이미/);
  });

  it("이름 변경 시 현재 이름과 같으면 거부하고 다른 이름은 통과한다", () => {
    expect(validateEntryName("a.txt", ["a.txt", "b.txt"], { current: "a.txt" })).toMatch(/같습니다/);
    expect(validateEntryName("c.txt", ["a.txt", "b.txt"], { current: "a.txt" })).toBeNull();
  });
});

describe("siblingPath", () => {
  it("원격 경로의 마지막 이름을 바꾼다", () => {
    expect(siblingPath("/home/u/a.txt", "b.txt")).toBe("/home/u/b.txt");
    expect(siblingPath("/a.txt", "b.txt")).toBe("/b.txt");
  });

  it("Windows 경로의 구분자를 유지한다", () => {
    expect(siblingPath("C:\\Users\\u\\a.txt", "b.txt")).toBe("C:\\Users\\u\\b.txt");
  });
});
