import { describe, it, expect } from "vitest";
import { MAX_BLOCKS, safeHttpsUrl, shrinkBlocks } from "./blocks";

const course = (n: number) => ({ course_id: `c${n}`, name: `MSc ${n}`, level_label: "Master's", university_id: "u1", university: "Uni One", city: "Leeds", duration: "1 year", fee: "£14,000 / year", intakes: "Sep", ielts: "6.5" });
const results = {
  block_id: "b1", type: "course_results", title: "Courses", subtitle: "3 courses at 1 university", fallback_text: "3 matching courses: MSc 1; MSc 2",
  sources: ["secret-source"], answered: { x: 1 }, changed_because: "profile",
  data: { total: 3, universities: 1, filters: ["UK"], items: [course(1), course(2), course(3)] },
  actions: [{ id: "a1", label: "Compare" }],
};
const card = { block_id: "b2", type: "university_card", title: "Uni One", fallback_text: "Uni One, Leeds: IELTS 6.5", data: { university_id: "u1", name: "Uni One", city: "Leeds", rows: [{ label: "IELTS", value: "6.5" }] }, actions: [] };
const chips = { block_id: "b3", type: "quick_chips", fallback_text: "Next: Talk to a counselor", data: { chips: [{ id: "c1", label: "Talk to a counselor" }] } };

describe("shrinkBlocks", () => {
  it("keeps only what the widget draws and drops ids, sources and profile data", () => {
    const { blocks } = shrinkBlocks("Here you go", [results]);
    expect(blocks).toEqual([{
      type: "course_results", title: "Courses", subtitle: "3 courses at 1 university",
      items: [1, 2, 3].map((n) => ({ name: `MSc ${n}`, university: "Uni One", city: "Leeds", duration: "1 year", fee: "£14,000 / year", intakes: "Sep", ielts: "6.5" })),
      actions: [{ label: "Compare" }],
    }]);
    const json = JSON.stringify(blocks);
    for (const leak of ["block_id", "course_id", "university_id", "secret-source", "profile", "level_label"]) expect(json).not.toContain(leak);
  });

  it("keeps the three types and drops every other type, and junk", () => {
    const { blocks } = shrinkBlocks("x", [{ type: "cost_table", data: {}, fallback_text: "t" }, results, null, "str", 5, [], card, chips, { type: "course_results" }]);
    expect(blocks.map((b) => b.type)).toEqual(["course_results", "university_card", "quick_chips"]);
  });

  it("drops a block that has nothing to draw", () => {
    expect(shrinkBlocks("x", [{ type: "course_results", data: { items: [] } }, { type: "quick_chips", data: { chips: [{ label: " " }] } }, { type: "university_card", data: { name: "U", rows: [] } }]).blocks).toEqual([]);
  });

  it("caps blocks, items, rows, chips and string lengths", () => {
    const many = Array.from({ length: 9 }, () => chips);
    expect(shrinkBlocks("x", many).blocks).toHaveLength(MAX_BLOCKS);
    const big = { ...results, data: { items: Array.from({ length: 9 }, (_, i) => ({ ...course(i), name: "N".repeat(500) })) } };
    const b = shrinkBlocks("x", [big]).blocks[0];
    expect(b.type === "course_results" && b.items).toHaveLength(5);
    expect(b.type === "course_results" && b.items[0].name.length).toBe(120);
    const manyRows = { ...card, data: { name: "U", rows: Array.from({ length: 20 }, (_, i) => ({ label: `L${i}`, value: "v".repeat(900) })) } };
    const c = shrinkBlocks("x", [manyRows]).blocks[0];
    expect(c.type === "university_card" && c.rows).toHaveLength(8);
    expect(c.type === "university_card" && c.rows[0].value.length).toBe(300);
    const manyChips = { type: "quick_chips", data: { chips: Array.from({ length: 12 }, (_, i) => ({ label: `c${i}` })) }, fallback_text: "" };
    const q = shrinkBlocks("x", [manyChips]).blocks[0];
    expect(q.type === "quick_chips" && q.chips).toHaveLength(6);
  });

  it("builds the Inbox text from the answer plus each kept block's fallback text, and nothing from dropped blocks or chips", () => {
    const out = shrinkBlocks("  Here you go  ", [results, { type: "cost_table", fallback_text: "DROPPED", data: {} }, chips]);
    expect(out.text).toBe("Here you go\n\n3 matching courses: MSc 1; MSc 2");
    expect(out.blocks.map((b) => b.type)).toEqual(["course_results", "quick_chips"]); // the chips still go to the widget
  });

  it("leaves a chips-only block's words out of the stored text but still sends the chips", () => {
    const out = shrinkBlocks("Anything else?", [chips]);
    expect(out.text).toBe("Anything else?");
    expect(out.blocks).toEqual([{ type: "quick_chips", chips: [{ label: "Talk to a counselor" }] }]);
  });

  it("is just the answer when there are no cards, and tolerates a non-array", () => {
    expect(shrinkBlocks("Hello", []).text).toBe("Hello");
    expect(shrinkBlocks("Hello", undefined)).toEqual({ blocks: [], text: "Hello" });
    expect(shrinkBlocks("", [card]).text).toBe("Uni One, Leeds: IELTS 6.5");
  });

  it("strips control characters", () => {
    const b = shrinkBlocks("x", [{ type: "quick_chips", data: { chips: [{ label: "Hi\u0000\u0007 there" }] }, fallback_text: "" }]).blocks[0];
    expect(b.type === "quick_chips" && b.chips[0].label).toBe("Hi there");
  });

  it("keeps https links only", () => {
    const withUrls = { ...results, data: { items: [{ ...course(1), url: "https://admizz.example/uk" }, { ...course(2), url: "javascript:alert(1)" }, { ...course(3), url: "http://insecure.test" }] } };
    const b = shrinkBlocks("x", [withUrls]).blocks[0];
    expect(b.type === "course_results" && b.items.map((i) => i.url)).toEqual(["https://admizz.example/uk", undefined, undefined]);
  });
});

describe("safeHttpsUrl", () => {
  it("accepts https and rejects everything else", () => {
    expect(safeHttpsUrl("https://a.example/x?y=1")).toBe("https://a.example/x?y=1");
    for (const bad of ["http://a.example", "javascript:alert(1)", "data:text/html,x", "//a.example", "/relative", "", "  ", 5, null, "https://"]) expect(safeHttpsUrl(bad)).toBeUndefined();
  });
});
