import { describe, expect, it } from "vitest";
import type { Server } from "../types";
import {
  cloneServerInput,
  deleteServerMessage,
  filterServers,
  isFreshWorkspace,
  validateServerForm,
} from "./serverList";

const mk = (over: Partial<Server>): Server => ({
  id: "1",
  name: "ProdApi",
  host: "10.0.0.1",
  port: 22,
  username: "root",
  authType: "password",
  envFilePath: "",
  envKey: "SSH_PASSWORD",
  logCollectPaths: ["/var/log/a.log"],
  ...over,
});

describe("filterServers", () => {
  const list = [mk({ id: "1" }), mk({ id: "2", name: "DevDb", host: "dev.local", username: "ubuntu" })];
  it("returns all for blank query", () => {
    expect(filterServers(list, "  ")).toHaveLength(2);
  });
  it("matches name, host and username case-insensitively", () => {
    expect(filterServers(list, "prod").map((s) => s.id)).toEqual(["1"]);
    expect(filterServers(list, "DEV.LOCAL").map((s) => s.id)).toEqual(["2"]);
    expect(filterServers(list, "ubun").map((s) => s.id)).toEqual(["2"]);
  });
  it("returns empty when nothing matches", () => {
    expect(filterServers(list, "zzz")).toEqual([]);
  });
});

describe("cloneServerInput", () => {
  it("drops id, appends copy marker, keeps connection fields", () => {
    const input = cloneServerInput(mk({}), ["ProdApi"]);
    expect(input.id).toBeUndefined();
    expect(input.name).toBe("ProdApi (복사)");
    expect(input.host).toBe("10.0.0.1");
    expect(input.authType).toBe("password");
  });
  it("numbers the copy when the name is taken", () => {
    const input = cloneServerInput(mk({}), ["ProdApi", "ProdApi (복사)", "ProdApi (복사 2)"]);
    expect(input.name).toBe("ProdApi (복사 3)");
  });
});

describe("validateServerForm", () => {
  const ok = { name: "a", host: "h", port: "22", username: "u" };
  it("accepts valid input", () => {
    expect(validateServerForm(ok)).toEqual({});
  });
  it("rejects empty and out-of-range ports", () => {
    expect(validateServerForm({ ...ok, port: "" }).port).toBeTruthy();
    expect(validateServerForm({ ...ok, port: "0" }).port).toBeTruthy();
    expect(validateServerForm({ ...ok, port: "65536" }).port).toBeTruthy();
    expect(validateServerForm({ ...ok, port: "22.5" }).port).toBeTruthy();
    expect(validateServerForm({ ...ok, port: "abc" }).port).toBeTruthy();
    expect(validateServerForm({ ...ok, port: "65535" }).port).toBeUndefined();
    expect(validateServerForm({ ...ok, port: "1" }).port).toBeUndefined();
  });
  it("rejects whitespace-only fields", () => {
    const e = validateServerForm({ name: " ", host: "  ", port: "22", username: "\t" });
    expect(e.name).toBeTruthy();
    expect(e.host).toBeTruthy();
    expect(e.username).toBeTruthy();
  });
});

describe("deleteServerMessage", () => {
  it("is plain without activity", () => {
    expect(deleteServerMessage("A", { terminals: 0, collecting: false })).toBe('"A" 서버를 삭제할까요?');
  });
  it("warns about terminals and log collection", () => {
    const m = deleteServerMessage("A", { terminals: 2, collecting: true });
    expect(m).toContain("2개");
    expect(m).toContain("로그 수집");
  });
});

describe("isFreshWorkspace", () => {
  it("treats a workspace created within the window as fresh", () => {
    expect(isFreshWorkspace(1000, 1300)).toBe(true);
    expect(isFreshWorkspace(1000, 5000)).toBe(false);
    expect(isFreshWorkspace(undefined, 5000)).toBe(false);
  });
});
