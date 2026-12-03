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

describe("shrinkBlocks: the display-only types", () => {
  const one = (type: string, data: unknown, extra: Record<string, unknown> = {}) => shrinkBlocks("x", [{ type, block_id: "b", sources: ["s"], fallback_text: `${type} text`, data, ...extra }]);
  const manyOf = (n: number, f: (i: number) => unknown) => Array.from({ length: n }, (_, i) => f(i));
  const long = "L".repeat(900);

  const VALID: Record<string, unknown> = {
    info_card: { icon: "globe", heading: "Australia", rows: [{ label: "IELTS", value: "6.5" }] },
    comparison_table: { columns: [{ id: "uk", label: "UK" }, { id: "ca", label: "Canada" }], rows: [{ label: "Fee", values: ["£14k", "C$20k"] }] },
    checklist: { items: [{ label: "Passport", note: "valid 6 months" }, { label: "Transcripts" }] },
    timeline: { events: [{ when: "Jan", title: "Apply", detail: "online" }, { when: "Mar", title: "Offer" }] },
    stepper: { steps: [{ title: "Choose", detail: "a course" }, { title: "Apply" }] },
    accordion: { items: [{ title: "Visa", summary: "short", detail: "long detail" }] },
    match_cards: { items: [{ id: "i", label: "Canada", icon: "x", tier: "strong", tier_label: "Strong fit", reasons: [{ text: "IELTS ok", status: "pass" }] }] },
    eligibility_meter: { verdict: "You meet 1 of 2", checks: [{ label: "IELTS", ok: true, detail: "6.5 needed" }, { label: "GPA", ok: false, detail: "" }] },
    cost_calculator: { currency: "AUD", country_id: "au", parts: [{ id: "t", label: "Tuition", min: 0, max: 99, step: 1, value: 25000 }], note: "yearly" },
  };

  it("keeps each type with only the fields the widget draws", () => {
    const kept = (t: string) => one(t, VALID[t], { title: "T", actions: [{ id: "a", label: "Go" }] }).blocks[0];
    expect(kept("info_card")).toEqual({ type: "info_card", title: "T", actions: [{ label: "Go" }], heading: "Australia", rows: [{ label: "IELTS", value: "6.5" }] });
    expect(kept("comparison_table")).toMatchObject({ columns: ["UK", "Canada"], rows: [{ label: "Fee", values: ["£14k", "C$20k"] }] });
    expect(kept("checklist")).toMatchObject({ items: [{ label: "Passport", note: "valid 6 months" }, { label: "Transcripts" }] });
    expect(kept("timeline")).toMatchObject({ events: [{ when: "Jan", title: "Apply", detail: "online" }, { when: "Mar", title: "Offer" }] });
    expect(kept("stepper")).toMatchObject({ steps: [{ title: "Choose", detail: "a course" }, { title: "Apply" }] });
    expect(kept("accordion")).toMatchObject({ items: [{ title: "Visa", summary: "short", detail: "long detail" }] });
    expect(kept("match_cards")).toMatchObject({ items: [{ label: "Canada", tier: "strong", tierLabel: "Strong fit", reasons: [{ text: "IELTS ok", status: "pass" }] }] });
    expect(kept("eligibility_meter")).toMatchObject({ verdict: "You meet 1 of 2", checks: [{ label: "IELTS", ok: true, detail: "6.5 needed" }, { label: "GPA", ok: false, detail: "" }] });
    expect(kept("cost_calculator")).toMatchObject({ currency: "AUD", parts: [{ label: "Tuition", value: 25000 }], note: "yearly" });
    const json = JSON.stringify(Object.keys(VALID).map(kept));
    for (const leak of ["icon", "country_id", "block_id", "sources", "\"min\"", "\"max\"", "\"step\"", "\"id\""]) expect(json).not.toContain(leak);
  });

  it("drops a block with nothing to draw or the wrong shape", () => {
    for (const t of Object.keys(VALID)) {
      expect(one(t, {}).blocks).toEqual([]);
      expect(one(t, null).blocks).toEqual([]);
      expect(one(t, "str").blocks).toEqual([]);
    }
    expect(one("checklist", { items: [{ label: " " }, 5, null] }).blocks).toEqual([]);
    expect(one("timeline", { events: [{ when: "Jan" }] }).blocks).toEqual([]);
    expect(one("accordion", { items: [{ title: "No detail" }] }).blocks).toEqual([]);
    expect(one("eligibility_meter", { verdict: "", checks: [{ label: "a", ok: true }] }).blocks).toEqual([]);
    expect(one("eligibility_meter", { verdict: "v", checks: [{ label: "a", ok: "yes" }] }).blocks).toEqual([]);
    expect(one("cost_calculator", { currency: "AUD", parts: [{ label: "a", value: "5" }, { label: "b", value: Infinity }] }).blocks).toEqual([]);
    expect(one("cost_calculator", { currency: "", parts: [{ label: "a", value: 5 }] }).blocks).toEqual([]);
    expect(one("match_cards", { items: [{ label: "A", tier: "certain", tier_label: "x" }] }).blocks).toEqual([]);
  });

  it("drops a comparison whose rows do not match its columns, or with the wrong number of columns", () => {
    const cols = (n: number) => manyOf(n, (i) => ({ label: `C${i}` }));
    expect(one("comparison_table", { columns: cols(2), rows: [{ label: "r", values: ["only one"] }] }).blocks).toEqual([]);
    expect(one("comparison_table", { columns: cols(1), rows: [{ label: "r", values: ["a"] }] }).blocks).toEqual([]);
    expect(one("comparison_table", { columns: cols(4), rows: [{ label: "r", values: ["a", "b", "c", "d"] }] }).blocks).toEqual([]);
    expect(one("comparison_table", { columns: [{ label: "A" }, { label: " " }], rows: [{ label: "r", values: ["a", "b"] }] }).blocks).toEqual([]);
    expect(one("comparison_table", { columns: cols(2), rows: [{ label: "r", values: ["a", 5] }] }).blocks).toEqual([]);
    // one bad row does not spoil the good ones
    const ok = one("comparison_table", { columns: cols(2), rows: [{ label: "bad", values: ["a"] }, { label: "good", values: ["a", ""] }] }).blocks[0];
    expect(ok.type === "comparison_table" && ok.rows).toEqual([{ label: "good", values: ["a", ""] }]);
  });

  it("caps entries at 8, columns at 3 and strings at 120 / 300", () => {
    const rows = manyOf(20, (i) => ({ label: `L${i}`, value: long }));
    const info = one("info_card", { heading: long, rows }).blocks[0];
    expect(info.type === "info_card" && [info.heading.length, info.rows.length, info.rows[0].value.length]).toEqual([120, 8, 300]);
    const steps = one("stepper", { steps: manyOf(20, (i) => ({ title: long + i, detail: long })) }).blocks[0];
    expect(steps.type === "stepper" && [steps.steps.length, steps.steps[0].title.length, steps.steps[0].detail?.length]).toEqual([8, 120, 300]);
    const events = one("timeline", { events: manyOf(20, () => ({ when: long, title: "t" })) }).blocks[0];
    expect(events.type === "timeline" && [events.events.length, events.events[0].when.length]).toEqual([8, 60]);
    const items = one("checklist", { items: manyOf(20, () => ({ label: "a" })) }).blocks[0];
    expect(items.type === "checklist" && items.items).toHaveLength(8);
    const acc = one("accordion", { items: manyOf(20, () => ({ title: "t", detail: long })) }).blocks[0];
    expect(acc.type === "accordion" && [acc.items.length, acc.items[0].detail.length]).toEqual([8, 900]);
    const parts = one("cost_calculator", { currency: "AUD", parts: manyOf(20, (i) => ({ label: `p${i}`, value: i })) }).blocks[0];
    expect(parts.type === "cost_calculator" && parts.parts).toHaveLength(8);
    const acts = one("info_card", VALID.info_card, { actions: manyOf(9, (i) => ({ label: `a${i}` })) }).blocks[0];
    expect(acts.type === "info_card" && acts.actions).toHaveLength(4);
  });

  it("strips control characters and keeps html as plain text", () => {
    const b = one("checklist", { items: [{ label: "A\u0000\u0007B <b>x</b>" }] }).blocks[0];
    expect(b.type === "checklist" && b.items[0].label).toBe("AB <b>x</b>");
  });

  it("puts a kept block's fallback text in the stored text, chips still excluded, MAX_BLOCKS still 5", () => {
    const out = shrinkBlocks("Hi", [{ type: "info_card", data: VALID.info_card, fallback_text: "Australia: IELTS 6.5" }, chips, { type: "stepper", data: { steps: [] }, fallback_text: "DROPPED" }]);
    expect(out.text).toBe("Hi\n\nAustralia: IELTS 6.5");
    expect(out.blocks.map((b) => b.type)).toEqual(["info_card", "quick_chips"]);
    const six = shrinkBlocks("x", manyOf(9, () => ({ type: "checklist", data: VALID.checklist, fallback_text: "f" })));
    expect(six.blocks).toHaveLength(MAX_BLOCKS);
  });
});

describe("shrinkBlocks: journey_cards, choice_cards, profile_summary, lead_form", () => {
  const journey = { block_id: "j1", type: "journey_cards", title: "Where to start", fallback_text: "Options: Find the right country; Check eligibility", data: { tiles: [
    { id: "t1", icon: "globe", title: "Find the right country", description: "Compare UK, USA and more" },
    { id: "t2", icon: "check", title: "Check eligibility", description: "See where you qualify" },
  ] } };
  const choice = { block_id: "c1", type: "choice_cards", fallback_text: "Pick a level: Bachelor's, Master's", data: { field: "level", multi: true, options: [
    { id: "bachelor", label: "Bachelor's", icon: "cap", hint: "3-4 years" }, { id: "master", label: "Master's" },
  ], selected: ["master"] } };
  const profile = { block_id: "p1", type: "profile_summary", fallback_text: "Welcome back: UK, Master's", data: { welcome_back: true, rows: [{ label: "Country", value: "UK" }, { label: "Level", value: "Master's" }], missing: ["IELTS score"] } };
  const form = { block_id: "f1", type: "lead_form", fallback_text: "Share your details and a counselor will follow up.", data: { fields: [{ id: "name", label: "Name", type: "text", required: true, value: "secret-prefill" }] } };

  it("keeps each type, shrunk, with its fallback_text in the stored text (chips excluded)", () => {
    const out = shrinkBlocks("Where would you like to start?", [journey, choice, profile, form]);
    expect(out.blocks).toEqual([
      { type: "journey_cards", title: "Where to start", tiles: [{ title: "Find the right country", description: "Compare UK, USA and more" }, { title: "Check eligibility", description: "See where you qualify" }], actions: [] },
      { type: "choice_cards", multi: true, options: [{ label: "Bachelor's", hint: "3-4 years" }, { label: "Master's" }], actions: [] },
      { type: "profile_summary", welcomeBack: true, rows: [{ label: "Country", value: "UK" }, { label: "Level", value: "Master's" }], missing: ["IELTS score"], actions: [] },
      { type: "lead_form" },
    ]);
    expect(out.text).toBe(["Where would you like to start?", journey.fallback_text, choice.fallback_text, profile.fallback_text, form.fallback_text].join("\n\n"));
  });
  it("drops ids, icons, selected values and form prefills", () => {
    const json = JSON.stringify(shrinkBlocks("x", [journey, choice, profile, form]).blocks);
    for (const leak of ["block_id", "globe", "cap", "selected", "secret-prefill", "\"id\"", "field"]) expect(json).not.toContain(leak);
  });
  it("journey_cards needs two valid tiles; a tile without a title or description is dropped", () => {
    expect(shrinkBlocks("x", [{ type: "journey_cards", data: { tiles: [{ title: "Only", description: "one" }] } }]).blocks).toEqual([]);
    expect(shrinkBlocks("x", [{ type: "journey_cards", data: { tiles: [{ title: "A", description: "a" }, { title: "", description: "b" }, { title: "C" }] } }]).blocks).toEqual([]);
    expect(shrinkBlocks("x", [{ type: "journey_cards", data: { tiles: [{ title: "A", description: "a" }, { title: "B", description: "b" }, { title: "C" }] } }]).blocks).toHaveLength(1);
  });
  it("caps tiles at 6, options at 8, rows at 8, missing at 6, and cuts long text", () => {
    const tiles = Array.from({ length: 10 }, (_, i) => ({ title: "T".repeat(200) + i, description: "D".repeat(500) }));
    const j = shrinkBlocks("x", [{ type: "journey_cards", data: { tiles } }]).blocks[0];
    expect(j.type === "journey_cards" && j.tiles).toHaveLength(6);
    expect(j.type === "journey_cards" && j.tiles[0].title.length).toBe(60);
    expect(j.type === "journey_cards" && j.tiles[0].description.length).toBe(160);
    const c = shrinkBlocks("x", [{ type: "choice_cards", data: { multi: false, options: Array.from({ length: 12 }, (_, i) => ({ label: `L${i}`, hint: "h".repeat(400) })) } }]).blocks[0];
    expect(c.type === "choice_cards" && c.options).toHaveLength(8);
    expect(c.type === "choice_cards" && c.options[0].hint!.length).toBe(120);
    const p = shrinkBlocks("x", [{ type: "profile_summary", data: { rows: Array.from({ length: 12 }, (_, i) => ({ label: `L${i}`, value: "v" })), missing: Array.from({ length: 10 }, (_, i) => `m${i}`) } }]).blocks[0];
    expect(p.type === "profile_summary" && p.rows).toHaveLength(8);
    expect(p.type === "profile_summary" && p.missing).toHaveLength(6);
  });
  it("choice_cards and profile_summary with nothing valid are dropped; multi is only true when it is exactly true", () => {
    expect(shrinkBlocks("x", [{ type: "choice_cards", data: { options: [{ label: " " }, { id: "x" }, 5] } }, { type: "profile_summary", data: { rows: [{ label: "a" }, { value: "b" }] } }]).blocks).toEqual([]);
    const c = shrinkBlocks("x", [{ type: "choice_cards", data: { multi: "yes", options: [{ label: "A" }] } }]).blocks[0];
    expect(c.type === "choice_cards" && c.multi).toBe(false);
  });
  it("unknown fields and non-object data are ignored, never passed through", () => {
    const out = shrinkBlocks("x", [{ type: "journey_cards", html: "<b>x</b>", onclick: "evil()", data: { tiles: [{ title: "A", description: "a", url: "javascript:alert(1)", html: "<i>" }, { title: "B", description: "b" }] } }, { type: "lead_form", data: "oops" }]);
    const json = JSON.stringify(out.blocks);
    expect(json).not.toMatch(/evil|javascript|<b>|<i>|html|url/);
    expect(out.blocks.map((b) => b.type)).toEqual(["journey_cards", "lead_form"]);
  });
  it("these four are no longer silently dropped (the original 'hello' problem)", () => {
    expect(shrinkBlocks("Where would you like to start?", [journey]).blocks).toHaveLength(1);
  });
});

describe("shrinkBlocks: range_slider", () => {
  const slider = { block_id: "s1", type: "range_slider", title: "Your yearly budget (tuition + living)", fallback_text: "What is your budget per year (tuition + living)?", data: { field: "budget", min: 10000, max: 80000, step: 1000, value: 45000, unit: "USD" } };

  it("keeps min, max, step, value and unit, and puts the fallback text in the stored text", () => {
    const out = shrinkBlocks("Next, set your yearly budget.", [slider]);
    expect(out.blocks).toEqual([{ type: "range_slider", title: "Your yearly budget (tuition + living)", min: 10000, max: 80000, step: 1000, value: 45000, unit: "USD", actions: [] }]);
    expect(out.text).toBe("Next, set your yearly budget.\n\nWhat is your budget per year (tuition + living)?");
    expect(JSON.stringify(out.blocks)).not.toMatch(/block_id|field/);
  });
  it("keeps the starting value inside the range, and starts in the middle when it is missing", () => {
    const at = (value: unknown) => shrinkBlocks("x", [{ type: "range_slider", data: { ...slider.data, value } }]).blocks[0];
    expect(at(999999)).toMatchObject({ value: 80000 });
    expect(at(-5)).toMatchObject({ value: 10000 });
    expect(at(undefined)).toMatchObject({ value: 45000 });
    expect(at("45000")).toMatchObject({ value: 45000 });
  });
  it.each([
    ["min not below max", { min: 5, max: 5 }],
    ["max below min", { min: 10, max: 1 }],
    ["step zero", { step: 0 }],
    ["step negative", { step: -1 }],
    ["no unit", { unit: "  " }],
    ["unit not text", { unit: 5 }],
    ["min as text", { min: "10000" }],
    ["not finite", { max: Infinity }],
    ["too many steps", { min: 0, max: 1e9, step: 1 }],
  ])("is dropped when %s", (_label, change) => {
    expect(shrinkBlocks("x", [{ type: "range_slider", data: { ...slider.data, ...change } }]).blocks).toEqual([]);
  });
  it("cuts a long unit and ignores unknown fields", () => {
    const out = shrinkBlocks("x", [{ type: "range_slider", html: "<b>x</b>", data: { ...slider.data, unit: "U".repeat(30), onclick: "evil()" } }]).blocks[0];
    expect(out).toMatchObject({ unit: "U".repeat(8) });
    expect(JSON.stringify(out)).not.toMatch(/evil|<b>|html/);
  });
});
