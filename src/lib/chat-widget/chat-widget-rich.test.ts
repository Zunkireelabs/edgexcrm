// @vitest-environment jsdom

// Rich answers in the real transport: the AI's cards and buttons arrive in content_attributes.zk_blocks and are drawn with
// text nodes only. Runs the real public/chat-widget/chat-widget.js with a fake fetch and fake timers.

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { readFileSync } from "fs";
import path from "path";

const SOURCE = readFileSync(path.join(process.cwd(), "public/chat-widget/chat-widget.js"), "utf8");
type Chat = { init: (config?: unknown) => unknown };
const load = (): Chat => {
  new Function(SOURCE).call(window);
  return (window as unknown as { ZunkireeChat: Chat }).ZunkireeChat;
};
const root = () => document.getElementById("zk-chat-host")!.shadowRoot!;
const q = <T extends Element>(sel: string) => root().querySelector(sel) as T | null;
const qa = <T extends Element>(sel: string) => Array.from(root().querySelectorAll(sel)) as T[];
const click = (el: Element | null) => (el as HTMLElement).click();
// The Home screen has no "Start a conversation" card any more: open the chat from the Messages tab (its button, or the existing conversation).
const openChat = () => {
  click(root().querySelectorAll(".nav button")[1] ?? null);
  click(q(".convo") ?? q(".btn"));
};

const INBOX = "AbCdEfGhIjKlMnOpQrStUvWx";
const CONFIG = {
  brand: { name: "Admizz Education" },
  agent: { name: "Admizz counselors", initials: "AE" },
  connection: { inbox: INBOX, api: "https://crm.example.com" },
  contact: { when: "before", defaultCountryCode: "+977" },
};

type Reply = { id: number; message_type: number; content: string; content_attributes?: unknown };
type Call = { method: string; url: string; body: Record<string, unknown> | null };
let calls: Call[];
let outgoing: Reply[];

beforeEach(() => {
  vi.useFakeTimers();
  window.sessionStorage.clear();
  window.localStorage.clear();
  document.body.innerHTML = "";
  delete (window as unknown as { ZunkireeChat?: unknown }).ZunkireeChat;
  calls = [];
  outgoing = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init: RequestInit) => {
      const method = init.method ?? "GET";
      calls.push({ method, url, body: init.body ? JSON.parse(init.body as string) : null });
      let json: unknown = {};
      if (url.endsWith("/api/public/chat/session")) json = { data: { chatwootBaseUrl: "https://inbox.example.com", inboxIdentifier: INBOX, identifier: "vis-1", identifierHash: "hash-1" } };
      else if (url.endsWith("/contacts")) json = { source_id: "src-1" };
      else if (url.endsWith("/conversations")) json = { id: 5 };
      else if (method === "POST" && url.endsWith("/messages")) json = { id: 100 };
      else if (method === "GET") json = outgoing;
      return new Response(JSON.stringify(json), { status: 200 });
    })
  );
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const flush = () => vi.advanceTimersByTimeAsync(20);
function typeAndSend(text: string) {
  const ta = q<HTMLTextAreaElement>("textarea")!;
  ta.value = text;
  ta.dispatchEvent(new Event("input", { bubbles: true }));
  click(q(".send"));
}
async function chat(text = "Which UK universities offer MBA?") {
  load().init(CONFIG);
  click(q(".launcher"));
  openChat();
  for (const [sel, v] of [['input[aria-label="Your name"]', "Sneha"], ['input[aria-label="WhatsApp number"]', "9800000000"], ['input[aria-label="Email"]', "s@example.com"]] as const) {
    const el = q<HTMLInputElement>(sel);
    if (el) el.value = v;
  }
  q<HTMLFormElement>(".card form")!.dispatchEvent(new Event("submit", { cancelable: true, bubbles: true }));
  typeAndSend(text);
  await flush();
}

const COURSES = { type: "course_results", title: "MBA courses", subtitle: "2 courses at 2 universities", items: [
  { name: "MBA", university: "Uni One", city: "Leeds", duration: "1 year", fee: "£14,000 / year", ielts: "6.5", url: "https://admizz.example/mba" },
  { name: "Global MBA", university: "Uni Two" },
], actions: [{ label: "Compare these" }] };
const UNI = { type: "university_card", name: "Uni One", city: "Leeds", rows: [{ label: "IELTS", value: "6.5" }], url: "javascript:alert(1)", actions: [] };
const CHIPS = { type: "quick_chips", chips: [{ label: "Talk to a counselor" }] };

describe("rich answers in the widget", () => {
  it("draws the cards under the answer's own words, not the stored text that repeats them", async () => {
    await chat();
    outgoing = [{ id: 101, message_type: 1, content: "Here you go.\n\n2 matching MBA courses", content_attributes: { zk_blocks: [COURSES, UNI, CHIPS], zk_text: "Here you go." } }];
    await vi.advanceTimersByTimeAsync(5000);
    const text = root().textContent ?? "";
    expect(text).toContain("Here you go.");
    expect(text).not.toContain("2 matching MBA courses");
    expect(qa(".zkc")).toHaveLength(2);
    expect(text).toContain("Global MBA");
    expect(text).toContain("£14,000 / year");
    expect(text).toContain("IELTS");
    expect(qa(".qr button").map((b) => b.textContent)).toContain("Talk to a counselor");
  });

  it("shows the plain text exactly as before when there are no cards", async () => {
    await chat();
    outgoing = [{ id: 101, message_type: 1, content: "Plain answer" }];
    await vi.advanceTimersByTimeAsync(5000);
    expect(root().textContent).toContain("Plain answer");
    expect(qa(".zkc")).toHaveLength(0);
  });

  it("a card that cannot be drawn is skipped and the text still shows; unknown types and junk are dropped", async () => {
    await chat();
    outgoing = [{ id: 101, message_type: 1, content: "Full text", content_attributes: { zk_blocks: [{ type: "cost_table", data: {} }, { type: "course_results", items: [] }, null, "x", 7, { type: "university_card", name: "NoRows", rows: [] }], zk_text: "Lead-in" } }];
    await vi.advanceTimersByTimeAsync(5000);
    expect(qa(".zkc")).toHaveLength(0);
    expect(root().textContent).toContain("Full text"); // nothing valid to draw: the full text is shown
    expect(root().textContent).not.toContain("Lead-in");
  });

  it("ignores content_attributes that are not an object or have zk_blocks that are not a list", async () => {
    await chat();
    outgoing = [
      { id: 101, message_type: 1, content: "A", content_attributes: "nope" },
      { id: 102, message_type: 1, content: "B", content_attributes: { zk_blocks: "nope" } },
      { id: 103, message_type: 1, content: "C", content_attributes: { zk_blocks: { type: "quick_chips" } } },
    ];
    await vi.advanceTimersByTimeAsync(5000);
    const text = root().textContent ?? "";
    for (const t of ["A", "B", "C"]) expect(text).toContain(t);
    expect(qa(".zkc, .qr")).toHaveLength(0);
  });

  it("never turns text into HTML", async () => {
    await chat();
    const evil = '<img src=x onerror="window.__pwned=1"><script>window.__pwned=1</script>';
    outgoing = [{ id: 101, message_type: 1, content: "x", content_attributes: { zk_blocks: [{ type: "university_card", name: evil, rows: [{ label: evil, value: evil }], actions: [{ label: evil }] }, { type: "quick_chips", chips: [{ label: evil }] }], zk_text: evil } }];
    await vi.advanceTimersByTimeAsync(5000);
    expect(root().querySelectorAll("img, script")).toHaveLength(0);
    expect((window as unknown as { __pwned?: number }).__pwned).toBeUndefined();
    expect(root().textContent).toContain("<img");
  });

  it("links are https only and open in a new tab without a referrer", async () => {
    await chat();
    outgoing = [{ id: 101, message_type: 1, content: "x", content_attributes: { zk_blocks: [COURSES, UNI] } }];
    await vi.advanceTimersByTimeAsync(5000);
    const links = qa<HTMLAnchorElement>("a.zk-link");
    expect(links.map((a) => a.href)).toEqual(["https://admizz.example/mba"]); // the javascript: link on the university card is dropped
    expect(links[0].target).toBe("_blank");
    expect(links[0].rel).toBe("noopener noreferrer");
  });

  it("a tap on a chip or a card button sends its label as the visitor's next message", async () => {
    await chat();
    outgoing = [{ id: 101, message_type: 1, content: "x", content_attributes: { zk_blocks: [COURSES, CHIPS] } }];
    await vi.advanceTimersByTimeAsync(5000);
    calls.length = 0;
    click(qa(".qr button")[0]);
    await flush();
    expect(calls.find((c) => c.method === "POST" && c.url.endsWith("/messages"))?.body).toMatchObject({ content: "Talk to a counselor" });
    calls.length = 0;
    click(qa(".zk-acts button")[0]);
    await flush();
    expect(calls.find((c) => c.method === "POST" && c.url.endsWith("/messages"))?.body).toMatchObject({ content: "Compare these" });
  });

  it("caps the cards at five per message", async () => {
    await chat();
    outgoing = [{ id: 101, message_type: 1, content: "x", content_attributes: { zk_blocks: Array.from({ length: 9 }, () => UNI) } }];
    await vi.advanceTimersByTimeAsync(5000);
    expect(qa(".zkc")).toHaveLength(5);
  });
});

describe("typing dots in the real chat", () => {
  it("show from the visitor's send until the next team message", async () => {
    await chat();
    expect(q(".typing")).not.toBeNull();
    outgoing = [{ id: 101, message_type: 1, content: "Answer" }];
    await vi.advanceTimersByTimeAsync(5000);
    expect(q(".typing")).toBeNull();
    expect(root().textContent).toContain("Answer");
  });

  it("go away after 45 seconds even if no answer ever comes", async () => {
    await chat();
    await vi.advanceTimersByTimeAsync(44_000);
    expect(q(".typing")).not.toBeNull();
    await vi.advanceTimersByTimeAsync(2_000);
    expect(q(".typing")).toBeNull();
  });

  it("go away when sending fails and the unavailable notice shows", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 500 })));
    load().init(CONFIG);
    click(q(".launcher"));
    openChat();
    const n = q<HTMLInputElement>('input[aria-label="Your name"]');
    if (n) n.value = "S";
    const p = q<HTMLInputElement>('input[aria-label="WhatsApp number"]');
    if (p) p.value = "9800000000";
    q<HTMLFormElement>(".card form")!.dispatchEvent(new Event("submit", { cancelable: true, bubbles: true }));
    typeAndSend("Hi");
    await flush();
    expect(q(".typing")).toBeNull();
  });
});

describe("more card types (display only)", () => {
  const MORE = [
    { type: "info_card", title: "Australia", heading: "Quick facts", rows: [{ label: "IELTS", value: "6.5 overall" }], actions: [] },
    { type: "comparison_table", columns: ["UK", "Canada"], rows: [{ label: "Fee", values: ["£14k", ""] }], actions: [] },
    { type: "checklist", items: [{ label: "Passport", note: "valid 6 months" }, { label: "Transcripts" }], actions: [] },
    { type: "timeline", events: [{ when: "Jan", title: "Apply", detail: "online" }, { when: "Mar", title: "Offer" }], actions: [] },
    { type: "stepper", steps: [{ title: "Choose a course", detail: "with us" }, { title: "Apply" }], actions: [] },
    { type: "accordion", items: [{ title: "Visa help", summary: "short", detail: "Long visa detail" }], actions: [] },
    { type: "match_cards", items: [{ label: "Canada", tier: "strong", tierLabel: "Strong fit", reasons: [{ text: "IELTS ok", status: "pass" }] }], actions: [{ label: "Explore Canada" }] },
    { type: "eligibility_meter", verdict: "You meet 1 of 2", checks: [{ label: "IELTS", ok: true, detail: "6.5 needed" }, { label: "GPA", ok: false, detail: "" }], actions: [] },
    { type: "cost_calculator", currency: "AUD", parts: [{ label: "Tuition", value: 25000 }, { label: "Living", value: 21000.5 }], note: "per year", actions: [] },
  ];
  const show = async (blocks: unknown[]) => {
    await chat();
    outgoing = [{ id: 101, message_type: 1, content: "Full text", content_attributes: { zk_blocks: blocks, zk_text: "Lead-in" } }];
    await vi.advanceTimersByTimeAsync(5000);
  };

  it("draws every type", async () => {
    await show(MORE.slice(0, 5));
    expect(qa(".zkc")).toHaveLength(5);
    const t = root().textContent ?? "";
    for (const w of ["Quick facts", "6.5 overall", "Canada", "£14k", "\u2014", "Passport", "valid 6 months", "Apply", "Choose a course"]) expect(t).toContain(w);
    expect(q("table.zkc-tb thead th[scope=col]")).not.toBeNull();
    expect(q(".zkc-sc")?.getAttribute("role")).toBe("region");
    expect(q("ol.zkc-ol")).not.toBeNull();
  });

  it("draws the rest, accordion collapsed by default, tap on a fit-card action sends its label", async () => {
    await show(MORE.slice(5));
    const d = q<HTMLDetailsElement>("details.zkc-ac")!;
    expect(d.open).toBe(false);
    expect(d.querySelector("summary")?.textContent).toBe("Visa help");
    const t = root().textContent ?? "";
    for (const w of ["Strong fit", "IELTS ok", "You meet 1 of 2", "\u2713 IELTS", "\u2717 GPA", "AUD 46,000.5", "Tuition", "Estimates only. A counselor can confirm."]) expect(t).toContain(w);
    calls.length = 0;
    click(qa(".zk-acts button")[0]);
    await flush();
    expect(calls.find((c) => c.method === "POST" && c.url.endsWith("/messages"))?.body).toMatchObject({ content: "Explore Canada" });
  });

  it("the cost estimate has no slider or editable control", async () => {
    await show([MORE[8]]);
    expect(qa(".zkc input, .zkc select, .zkc textarea, .zkc [contenteditable]")).toHaveLength(0);
  });

  it("skips bad data and unknown types, the text still shows", async () => {
    await show([
      { type: "comparison_table", columns: ["A", "B"], rows: [{ label: "r", values: ["only one"] }] },
      { type: "comparison_table", columns: ["A", "B", "C", "D"], rows: [{ label: "r", values: ["1", "2", "3", "4"] }] },
      { type: "cost_calculator", currency: "AUD", parts: [{ label: "a", value: "5" }] },
      { type: "match_cards", items: [{ label: "A", tier: "certain", tierLabel: "x" }] },
      { type: "journey_cards", tiles: [{ title: "x" }] },
      { type: "stepper", steps: [] },
    ]);
    expect(qa(".zkc")).toHaveLength(0);
    expect(root().textContent).toContain("Full text");
  });

  it("a hostile payload draws nothing dangerous", async () => {
    const evil = '<img src=x onerror="window.__pwned=1"><script>window.__pwned=1</script>';
    const huge = "Z".repeat(10_000);
    await show([
      { type: "info_card", heading: evil, rows: [{ label: evil, value: huge }] },
      { type: "accordion", items: [{ title: evil, detail: huge }] },
      { type: "timeline", events: [{ when: evil, title: evil, detail: "javascript:alert(1)" }] },
      { type: "checklist", items: [{ label: evil, note: { toString: 1 } }, 7, null] },
      { type: "cost_calculator", currency: evil, parts: [{ label: evil, value: 1 }] },
    ]);
    expect(root().querySelectorAll("img, script, iframe, a[href^=javascript]")).toHaveLength(0);
    expect((window as unknown as { __pwned?: number }).__pwned).toBeUndefined();
    expect(root().textContent).toContain("<img");
    const longest = Math.max(...qa(".zkc *").filter((e) => e.children.length === 0).map((e) => (e.textContent ?? "").length));
    expect(longest).toBeLessThanOrEqual(1_000); // the 10k-char strings were cut (accordion detail 1000, others 300 or less)
  });

  it("shows IELTS once on a course row", async () => {
    await chat();
    outgoing = [{ id: 101, message_type: 1, content: "x", content_attributes: { zk_blocks: [
      { type: "course_results", items: [{ name: "A", ielts: "IELTS 6" }, { name: "B", ielts: "6.5" }, { name: "C", ielts: "ielts: 7" }] },
    ] } }];
    await vi.advanceTimersByTimeAsync(5000);
    const t = root().textContent ?? "";
    expect(t).not.toMatch(/IELTS\s+IELTS/i);
    expect(t).toContain("IELTS 6");
    expect(t).toContain("IELTS 6.5");
  });
});
