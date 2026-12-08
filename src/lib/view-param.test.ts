import { describe, it, expect } from "vitest";
import { parseViewParam, readView, writeView } from "./view-param";

describe("?view= helper", () => {
  it("board / list, and kanban is an alias of board; anything else is null", () => {
    expect(parseViewParam("board")).toBe("board");
    expect(parseViewParam("kanban")).toBe("board");
    expect(parseViewParam("list")).toBe("list");
    for (const v of ["", "grid", "BOARD", null, undefined]) expect(parseViewParam(v)).toBeNull();
  });
  it("readView falls back when missing or unknown, and reads the legacy alias", () => {
    expect(readView(new URLSearchParams("view=kanban"), "list")).toBe("board");
    expect(readView(new URLSearchParams("view=board"), "list")).toBe("board");
    expect(readView(new URLSearchParams(""), "list")).toBe("list");
    expect(readView(new URLSearchParams("view=nope"), "board")).toBe("board");
  });
  it("writeView sets view, keeps every other param, and replaces the legacy kanban value", () => {
    const next = writeView("q=sita&f=abc&sort=name&order=asc&list=applications&view=kanban", "list");
    expect(next.get("view")).toBe("list");
    expect(Object.fromEntries(next)).toEqual({ q: "sita", f: "abc", sort: "name", order: "asc", list: "applications", view: "list" });
  });
  it("writeView with omitWhen drops the param for the default view, and does not mutate its input", () => {
    const src = new URLSearchParams("view=board&q=x");
    expect(writeView(src, "list", "list").toString()).toBe("q=x");
    expect(writeView(src, "board", "list").get("view")).toBe("board");
    expect(src.toString()).toBe("view=board&q=x");
  });
});
