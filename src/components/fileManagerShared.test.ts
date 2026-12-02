import { describe, expect, it } from "vitest";
import {
  encodeMultiDrag,
  formatModified,
  joinRemote,
  parseMultiDrag,
} from "./fileManagerShared";

describe("multi drag payload", () => {
  it("round-trips and rejects malformed data", () => {
    const p = { source: "remote" as const, items: [{ path: "/a", name: "a" }] };
    expect(parseMultiDrag(encodeMultiDrag(p))).toEqual(p);
    expect(parseMultiDrag("not json")).toBeNull();
    expect(parseMultiDrag(JSON.stringify({ source: "x", items: [] }))).toBeNull();
    expect(parseMultiDrag(JSON.stringify({ source: "local", items: [] }))).toBeNull();
  });
});

describe("formatModified", () => {
  it("formats epoch seconds as local YYYY-MM-DD HH:mm", () => {
    const sec = new Date(2024, 0, 5, 9, 7).getTime() / 1000;
    expect(formatModified(sec)).toBe("2024-01-05 09:07");
  });
  it("returns empty string when missing", () => {
    expect(formatModified(undefined)).toBe("");
    expect(formatModified(null)).toBe("");
  });
});

describe("joinRemote", () => {
  it("joins under root and normal dirs", () => {
    expect(joinRemote("/", "a")).toBe("/a");
    expect(joinRemote("/home/u/", "a")).toBe("/home/u/a");
    expect(joinRemote("/home/u", "a")).toBe("/home/u/a");
  });
});
