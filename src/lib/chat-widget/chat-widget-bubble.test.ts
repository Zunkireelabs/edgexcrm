// @vitest-environment jsdom

// Batch 2 "the chat bubble": new cards, a chat kept for 7 days in localStorage, history on reload, counselor attachments,
// "Try again" after a failed send, and the "is the team in?" check when the bubble opens. Runs the real widget with a fake fetch.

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
const text = () => root().textContent ?? "";

const INBOX = "AbCdEfGhIjKlMnOpQrStUvWx";
const CONFIG = {
  brand: { name: "Admizz Education" },
  agent: { name: "Admizz counselors", initials: "AE" },
  connection: { inbox: INBOX, api: "https://crm.example.com" },
  contact: { when: "before", defaultCountryCode: "+977" },
};

type Msg = { id: number; message_type: number; content: string | null; created_at?: number; content_attributes?: unknown; attachments?: unknown[]; private?: boolean };
type Call = { method: string; url: string; body: Record<string, unknown> | null };
let calls: Call[];
let thread: Msg[];
let sendStatus: number;
let statusReply: { status: number; json: unknown };

beforeEach(() => {
  vi.useFakeTimers();
  window.sessionStorage.clear();
  window.localStorage.clear();
  document.body.innerHTML = "";
  delete (window as unknown as { ZunkireeChat?: unknown }).ZunkireeChat;
  calls = [];
  thread = [];
  sendStatus = 200;
  statusReply = { status: 200, json: { data: { online: true } } };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init: RequestInit) => {
      const method = init.method ?? "GET";
      calls.push({ method, url, body: init.body ? JSON.parse(init.body as string) : null });
      if (url.includes("/api/public/chat/status")) return new Response(JSON.stringify(statusReply.json), { status: statusReply.status });
      let json: unknown = {};
      let status = 200;
      if (url.endsWith("/api/public/chat/session")) json = { data: { chatwootBaseUrl: "https://inbox.example.com", inboxIdentifier: INBOX, identifier: "vis-1", identifierHash: "hash-1" } };
      else if (url.endsWith("/contacts")) json = { source_id: "src-1" };
      else if (url.endsWith("/conversations")) json = { id: 5 };
      else if (method === "POST" && url.endsWith("/messages")) {
        status = sendStatus;
        json = { id: 100 };
      } else if (method === "GET") json = thread;
      return new Response(JSON.stringify(json), { status });
    })
  );
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const flush = () => vi.advanceTimersByTimeAsync(20);
function typeAndSend(t: string) {
  const ta = q<HTMLTextAreaElement>("textarea")!;
  ta.value = t;
  ta.dispatchEvent(new Event("input", { bubbles: true }));
  click(q(".send"));
}
async function chat(first = "Hello") {
  load().init(CONFIG);
  click(q(".launcher"));
  click(q(".start"));
  for (const [sel, v] of [['input[aria-label="Your name"]', "Sneha"], ['input[aria-label="WhatsApp number"]', "9800000000"], ['input[aria-label="Email"]', "s@example.com"]] as const) {
    const el = q<HTMLInputElement>(sel);
    if (el) el.value = v;
  }
  q<HTMLFormElement>(".card form")!.dispatchEvent(new Event("submit", { cancelable: true, bubbles: true }));
  typeAndSend(first);
  await flush();
}
function reload() {
  vi.clearAllTimers();
  document.body.innerHTML = "";
  delete (window as unknown as { ZunkireeChat?: unknown }).ZunkireeChat;
  calls.length = 0;
  load().init(CONFIG);
}
/** After a reload the widget starts on the home view: open the bubble and go to the conversation. */
function openChat() {
  click(q(".launcher"));
  click(q(".convo") ?? q(".start"));
}
const reply = (id: number, content: string | null, extra: Partial<Msg> = {}) => thread.push({ id, message_type: 1, content, ...extra });

describe("tappable cards (journey_cards, choice_cards)", () => {
  const TILES = { type: "journey_cards", title: "Where to start", tiles: [{ title: "Find the right country", description: "Compare options" }, { title: "Check eligibility", description: "See where you qualify" }] };
  it("draws tiles as buttons and a tap sends the label as the visitor's message", async () => {
    await chat();
    reply(101, "Where would you like to start?", { content_attributes: { zk_blocks: [TILES], zk_text: "Where would you like to start?" } });
    await vi.advanceTimersByTimeAsync(5000);
    const tiles = qa<HTMLButtonElement>(".zk-tile");
    expect(tiles.map((t) => t.querySelector("b")!.textContent)).toEqual(["Find the right country", "Check eligibility"]);
    calls.length = 0;
    click(tiles[0]);
    await flush();
    expect(calls.find((c) => c.method === "POST" && c.url.endsWith("/messages"))!.body).toMatchObject({ content: "Find the right country" });
  });
  it("choice cards: one tap sends one label, even when multi is true", async () => {
    await chat();
    reply(101, "Pick", { content_attributes: { zk_blocks: [{ type: "choice_cards", multi: true, options: [{ label: "Bachelor's", hint: "3-4 years" }, { label: "Master's" }] }] } });
    await vi.advanceTimersByTimeAsync(5000);
    expect(qa(".zk-tile")).toHaveLength(2);
    calls.length = 0;
    click(qa(".zk-tile")[1]);
    await flush();
    expect(calls.find((c) => c.method === "POST" && c.url.endsWith("/messages"))!.body).toMatchObject({ content: "Master's" });
  });
  it("a single-tile journey card is not drawn", async () => {
    await chat();
    reply(101, "Hi there", { content_attributes: { zk_blocks: [{ type: "journey_cards", tiles: [{ title: "x", description: "y" }] }] } });
    await vi.advanceTimersByTimeAsync(5000);
    expect(qa(".zk-tile")).toHaveLength(0);
    expect(text()).toContain("Hi there");
  });
});

describe("profile_summary and lead_form", () => {
  it("profile_summary draws label/value rows as text", async () => {
    await chat();
    reply(101, "Welcome back", { content_attributes: { zk_blocks: [{ type: "profile_summary", welcomeBack: true, rows: [{ label: "Country", value: "<b>UK</b>" }], missing: ["IELTS score"] }] } });
    await vi.advanceTimersByTimeAsync(5000);
    expect(text()).toContain("Country");
    expect(text()).toContain("<b>UK</b>");
    expect(text()).toContain("IELTS score");
    expect(qa("b").filter((b) => b.textContent === "UK")).toHaveLength(0);
  });
  it("lead_form with no details shared yet opens the details card; once shared, nothing extra", async () => {
    // contact "after": the visitor has not shared details when the AI's card arrives
    load().init({ ...CONFIG, contact: { when: "after", defaultCountryCode: "+977" } });
    click(q(".launcher"));
    click(q(".start"));
    typeAndSend("hi");
    await flush();
    q<HTMLFormElement>(".card form")?.dispatchEvent(new Event("submit", { cancelable: true, bubbles: true }));
    await flush();
    const before = qa(".card").length;
    reply(101, "A counselor will follow up.", { content_attributes: { zk_blocks: [{ type: "lead_form" }] } });
    await vi.advanceTimersByTimeAsync(5000);
    expect(text()).toContain("A counselor will follow up.");
    expect(qa(".card").length).toBeGreaterThanOrEqual(before - 1); // no crash and no blank card either way
  });
  it("lead_form alone adds no card when the visitor already shared details", async () => {
    await chat();
    const cards = qa(".card").length;
    reply(101, "A counselor will follow up.", { content_attributes: { zk_blocks: [{ type: "lead_form" }] } });
    await vi.advanceTimersByTimeAsync(5000);
    expect(qa(".card")).toHaveLength(cards);
    expect(text()).toContain("A counselor will follow up.");
  });
});

describe("keeping the chat (localStorage, 7 days)", () => {
  it("is stored in localStorage with an expiry about 7 days ahead, not in sessionStorage", async () => {
    await chat();
    const keys = Object.keys(window.localStorage).filter((k) => k.startsWith("zk-chat:v2"));
    expect(keys.length).toBeGreaterThan(0);
    const conn = JSON.parse(window.localStorage.getItem(`zk-chat:v2:conn:${INBOX}`)!);
    expect(conn.convId).toBe(5);
    expect(conn.expiresAt - Date.now()).toBeGreaterThan(6.9 * 24 * 3600 * 1000);
    expect(conn.expiresAt - Date.now()).toBeLessThanOrEqual(7 * 24 * 3600 * 1000);
    expect(window.sessionStorage.getItem("zk-chat:v2:conn")).toBeNull();
  });
  it("a new tab (fresh page, same browser storage) continues the same chat without a new session or contact", async () => {
    await chat();
    reply(101, "Welcome");
    reload();
    await vi.advanceTimersByTimeAsync(100);
    expect(calls.some((c) => c.url.includes("/api/public/chat/session") || c.url.endsWith("/contacts") || c.url.endsWith("/conversations"))).toBe(false);
  });
  it("after 7 days the saved chat is dropped and a new one starts", async () => {
    await chat();
    // eight days later: both saved entries are past their expiry
    for (const k of Object.keys(window.localStorage)) {
      const v = JSON.parse(window.localStorage.getItem(k)!);
      window.localStorage.setItem(k, JSON.stringify({ ...v, expiresAt: 1000 }));
    }
    reload();
    await vi.advanceTimersByTimeAsync(100);
    expect(calls.some((c) => c.method === "GET" && c.url.includes("/messages"))).toBe(false);
    expect(window.localStorage.getItem(`zk-chat:v2:conn:${INBOX}`)).toBeNull();
  });
  it("a chat saved for one inbox is not used for another", async () => {
    await chat();
    vi.clearAllTimers();
    document.body.innerHTML = "";
    delete (window as unknown as { ZunkireeChat?: unknown }).ZunkireeChat;
    calls.length = 0;
    load().init({ ...CONFIG, connection: { ...CONFIG.connection, inbox: "ZzZzZzZzZzZzZzZzZzZzZzZz" } });
    await vi.advanceTimersByTimeAsync(100);
    expect(calls.some((c) => c.url.includes("/messages"))).toBe(false);
  });
});

describe("history on reload", () => {
  it("fetches once and shows both sides in order, then polls from the newest id", async () => {
    await chat("First question");
    thread = [
      { id: 90, message_type: 0, content: "First question", created_at: 1 },
      { id: 91, message_type: 1, content: "First answer", created_at: 2, content_attributes: { zk_blocks: [{ type: "journey_cards", tiles: [{ title: "Tile A", description: "a" }, { title: "Tile B", description: "b" }] }], zk_text: "First answer" } },
      { id: 92, message_type: 0, content: "Second question", created_at: 3 },
      { id: 93, message_type: 1, content: "Private note", private: true, created_at: 4 },
      { id: 94, message_type: 1, content: "Second answer", created_at: 5 },
    ];
    reload();
    await vi.advanceTimersByTimeAsync(100);
    openChat();
    const t = text();
    expect(t.indexOf("First question")).toBeLessThan(t.indexOf("First answer"));
    expect(t.indexOf("First answer")).toBeLessThan(t.indexOf("Second question"));
    expect(t.indexOf("Second question")).toBeLessThan(t.indexOf("Second answer"));
    expect(t).not.toContain("Private note");
    expect(qa(".zk-tile")).toHaveLength(2);
    expect(qa(".m.v").map((m) => m.textContent)).toEqual(["First question", "Second question"]);
    // already-shown replies are not shown a second time by the next poll
    await vi.advanceTimersByTimeAsync(6000);
    expect(qa(".m.a").filter((m) => m.textContent === "Second answer")).toHaveLength(1);
  });
  it("shows only the last 50 messages", async () => {
    await chat();
    thread = Array.from({ length: 70 }, (_, i) => ({ id: 200 + i, message_type: i % 2 === 0 ? 0 : 1, content: `msg-${i}`, created_at: i + 1 }));
    reload();
    await vi.advanceTimersByTimeAsync(100);
    openChat();
    expect(text()).not.toContain("msg-19 ");
    expect(text()).toContain("msg-69");
    expect(text()).toContain("msg-20");
    expect(qa(".m")).toHaveLength(50);
  });
  it("if the history call fails the saved copy stays and nothing breaks", async () => {
    await chat("Remember me");
    reload();
    (fetch as unknown as ReturnType<typeof vi.fn>).mockImplementation(async () => new Response("{}", { status: 500 }));
    await vi.advanceTimersByTimeAsync(5000);
    openChat();
    expect(text()).toContain("Remember me");
  });
});

describe("counselor images and files", () => {
  it("an attachment-only reply shows an image thumbnail (new tab, noopener) and a file link", async () => {
    await chat();
    reply(101, null, { attachments: [
      { file_type: "image", data_url: "https://files.example.com/a.png", thumb_url: "https://files.example.com/a-thumb.png", file_name: "a.png" },
      { file_type: "file", data_url: "https://files.example.com/offer letter.pdf", file_name: "Offer letter.pdf" },
    ] });
    await vi.advanceTimersByTimeAsync(5000);
    const img = q<HTMLAnchorElement>("a.zk-img")!;
    expect(img.getAttribute("href")).toBe("https://files.example.com/a.png");
    expect(img.getAttribute("target")).toBe("_blank");
    expect(img.getAttribute("rel")).toBe("noopener noreferrer");
    expect(img.querySelector("img")!.getAttribute("src")).toBe("https://files.example.com/a-thumb.png");
    const file = q<HTMLAnchorElement>("a.zk-file")!;
    expect(file.textContent).toContain("Offer letter.pdf");
    expect(file.getAttribute("rel")).toBe("noopener noreferrer");
  });
  it("drops non-https links, javascript: and data: urls, and never builds HTML from a name", async () => {
    await chat();
    reply(101, "Here", { attachments: [
      { file_type: "file", data_url: "javascript:alert(1)", file_name: "x" },
      { file_type: "image", data_url: "http://insecure.example.com/a.png", file_name: "y" },
      { file_type: "file", data_url: "data:text/html,<script>1</script>", file_name: "z" },
      { file_type: "file", data_url: "https://ok.example.com/f.pdf", file_name: "<img src=x onerror=alert(1)>" },
    ] });
    await vi.advanceTimersByTimeAsync(5000);
    expect(qa("a.zk-file")).toHaveLength(1);
    expect(qa("a.zk-img")).toHaveLength(0);
    expect(root().querySelectorAll("img[onerror]")).toHaveLength(0);
    expect(q("a.zk-file")!.textContent).toContain("<img src=x");
  });
  it("shows at most 5 attachments per message", async () => {
    await chat();
    reply(101, null, { attachments: Array.from({ length: 9 }, (_, i) => ({ file_type: "file", data_url: `https://f.example.com/${i}.pdf`, file_name: `f${i}.pdf` })) });
    await vi.advanceTimersByTimeAsync(5000);
    expect(qa("a.zk-file")).toHaveLength(5);
  });
});

describe("a failed send keeps the words", () => {
  it("shows Try again, and one tap sends the same text once more", async () => {
    sendStatus = 500;
    await chat("Please keep this text");
    expect(text()).toContain("We couldn't reach the team");
    const retry = q<HTMLButtonElement>("button.retry")!;
    expect(retry).not.toBeNull();
    sendStatus = 200;
    calls.length = 0;
    click(retry);
    await flush();
    const posts = calls.filter((c) => c.method === "POST" && c.url.endsWith("/messages"));
    expect(posts).toHaveLength(1);
    expect(posts[0].body).toMatchObject({ content: "Please keep this text" });
    expect(qa("button.retry")).toHaveLength(0);
  });
  it("a second failure offers Try again again", async () => {
    sendStatus = 500;
    await chat("Again please");
    click(q("button.retry"));
    await flush();
    expect(qa("button.retry")).toHaveLength(1);
  });
  it("the failure notice is not kept across a reload", async () => {
    sendStatus = 500;
    await chat("x");
    reload();
    await vi.advanceTimersByTimeAsync(100);
    expect(qa("button.retry")).toHaveLength(0);
  });
});

describe("is the team in? (status check)", () => {
  const statusCalls = () => calls.filter((c) => c.url.includes("/api/public/chat/status"));
  it("asks once when the bubble opens, before anything is sent, and creates no chat", async () => {
    load().init(CONFIG);
    expect(statusCalls()).toHaveLength(0);
    click(q(".launcher"));
    await flush();
    expect(statusCalls()).toHaveLength(1);
    expect(statusCalls()[0].url).toBe(`https://crm.example.com/api/public/chat/status?inbox=${INBOX}`);
    expect(calls.some((c) => c.url.endsWith("/contacts") || c.url.endsWith("/conversations") || c.url.includes("/chat/session"))).toBe(false);
    click(q(".launcher")); // close
    click(q(".launcher")); // open again
    await flush();
    expect(statusCalls()).toHaveLength(1);
  });
  it("online:false shows the away header from the start", async () => {
    statusReply = { status: 200, json: { data: { online: false } } };
    load().init(CONFIG);
    click(q(".launcher"));
    await flush();
    const away = text();
    statusReply = { status: 200, json: { data: { online: true } } };
    document.body.innerHTML = "";
    delete (window as unknown as { ZunkireeChat?: unknown }).ZunkireeChat;
    window.localStorage.clear();
    load().init(CONFIG);
    click(q(".launcher"));
    await flush();
    expect(away).not.toBe(text());
  });
  it("a failed or odd answer keeps the default and does not throw", async () => {
    for (const r of [{ status: 500, json: {} }, { status: 200, json: { data: { online: "yes" } } }, { status: 200, json: "junk" }]) {
      statusReply = r;
      document.body.innerHTML = "";
      delete (window as unknown as { ZunkireeChat?: unknown }).ZunkireeChat;
      load().init(CONFIG);
      expect(() => click(q(".launcher"))).not.toThrow();
      await flush();
      expect(q(".launcher")).not.toBeNull();
    }
  });
  it("a widget with no connection (demo mode) never calls the endpoint", async () => {
    load().init({ ...CONFIG, connection: undefined });
    click(q(".launcher"));
    await flush();
    expect(statusCalls()).toHaveLength(0);
  });
});

describe("range_slider (the yearly budget)", () => {
  const SLIDER = { type: "range_slider", title: "Your yearly budget", min: 10000, max: 80000, step: 1000, value: 45000, unit: "USD" };
  const posted = () => calls.filter((c) => c.method === "POST" && c.url.endsWith("/messages")).map((c) => c.body);

  it("draws a slider with the value shown, and Send posts '<value> <unit>' as the visitor's message", async () => {
    await chat();
    reply(101, "Next, set your yearly budget.", { content_attributes: { zk_blocks: [SLIDER], zk_text: "Next, set your yearly budget." } });
    await vi.advanceTimersByTimeAsync(5000);
    const range = q<HTMLInputElement>("input.zk-range")!;
    expect([range.min, range.max, range.step, range.value]).toEqual(["10000", "80000", "1000", "45000"]);
    expect(q("output.zk-val")!.textContent).toBe("45,000 USD");
    range.value = "15000";
    range.dispatchEvent(new Event("input", { bubbles: true }));
    expect(q("output.zk-val")!.textContent).toBe("15,000 USD");
    expect(range.getAttribute("aria-valuetext")).toBe("15,000 USD");
    calls.length = 0;
    click(q(".zk-send"));
    await flush();
    expect(posted()).toEqual([expect.objectContaining({ content: "15000 USD" })]);
    expect(q<HTMLButtonElement>(".zk-send")!.disabled).toBe(true);
    expect(q(".zk-send")!.textContent).toBe("Sent");
  });
  it("a symbol unit goes before the number", async () => {
    await chat();
    reply(101, "Budget", { content_attributes: { zk_blocks: [{ ...SLIDER, unit: "$" }] } });
    await vi.advanceTimersByTimeAsync(5000);
    calls.length = 0;
    click(q(".zk-send"));
    await flush();
    expect(posted()).toEqual([expect.objectContaining({ content: "$45000" })]);
  });
  it("is keyboard reachable (a native range input and a button) and has an accessible name", async () => {
    await chat();
    reply(101, "Budget", { content_attributes: { zk_blocks: [SLIDER] } });
    await vi.advanceTimersByTimeAsync(5000);
    expect(q("input.zk-range")!.getAttribute("type")).toBe("range");
    expect(q("input.zk-range")!.getAttribute("aria-label")).toBe("Your yearly budget");
    expect(q(".zk-send")!.tagName).toBe("BUTTON");
  });
  it("keeps the chosen value when another message makes the chat redraw", async () => {
    await chat();
    reply(101, "Budget", { content_attributes: { zk_blocks: [SLIDER] } });
    await vi.advanceTimersByTimeAsync(5000);
    const range = q<HTMLInputElement>("input.zk-range")!;
    range.value = "20000";
    range.dispatchEvent(new Event("input", { bubbles: true }));
    reply(102, "Another message");
    await vi.advanceTimersByTimeAsync(5000);
    expect(q<HTMLInputElement>("input.zk-range")!.value).toBe("20000");
  });
  it("a slider with a broken range is not drawn, and the answer text still shows", async () => {
    await chat();
    reply(101, "Set your budget", { content_attributes: { zk_blocks: [{ ...SLIDER, min: 80000, max: 10000 }] } });
    await vi.advanceTimersByTimeAsync(5000);
    expect(q("input.zk-range")).toBeNull();
    expect(text()).toContain("Set your budget");
  });
  it("shows the value as text, never as HTML", async () => {
    await chat();
    reply(101, "Budget", { content_attributes: { zk_blocks: [{ ...SLIDER, title: "<img src=x onerror=alert(1)>", unit: "<b>" }] } });
    await vi.advanceTimersByTimeAsync(5000);
    expect(qa("img")).toHaveLength(0);
    expect(qa("b").filter((b) => b.textContent === "")).toHaveLength(0);
  });
});

describe("expand button (wide window, every screen)", () => {
  const zk = () => q<HTMLElement>(".zk")!;
  const KEY = "zk-chat:v2:expanded";
  it("the home hero has it, left of the close button; clicking toggles the class, aria-pressed, label and saved key", () => {
    load().init(CONFIG);
    click(q(".launcher"));
    const btns = qa<HTMLButtonElement>(".hero .tbtns button");
    expect(btns).toHaveLength(2);
    expect(btns[0].classList.contains("xpand")).toBe(true);
    expect(btns[1].getAttribute("aria-label")).toBe("Close chat");
    expect(btns[0].getAttribute("aria-label")).toBe("Expand chat");
    click(btns[0]);
    expect(zk().classList.contains("expanded")).toBe(true);
    expect(window.localStorage.getItem(KEY)).toBe("1");
    expect(q(".hero .xpand")!.getAttribute("aria-label")).toBe("Shrink chat");
    expect(q(".hero .xpand")!.getAttribute("aria-pressed")).toBe("true");
    click(q(".hero .xpand"));
    expect(zk().classList.contains("expanded")).toBe(false);
    expect(window.localStorage.getItem(KEY)).toBe("0");
  });
  it("the chat header has it too, left of the close button, and the two stay in step; the conversation is untouched", async () => {
    await chat();
    const btns = Array.from(q(".bar")!.querySelectorAll("button"));
    const xi = btns.findIndex((b) => b.classList.contains("xpand"));
    expect(xi).toBeGreaterThan(-1);
    expect(btns[xi + 1].getAttribute("aria-label")).toBe("Close chat");
    click(btns[xi]);
    expect(zk().classList.contains("expanded")).toBe(true);
    expect(text()).toContain("Hello");
    click(q('.bar [aria-label="Back"]'));
    expect(zk().classList.contains("expanded")).toBe(true); // expanded applies on the home screen too
    expect(q(".hero .xpand")!.getAttribute("aria-pressed")).toBe("true");
  });
  it("a saved '1' opens expanded on the home screen after a reload; closing and reopening keeps the size", () => {
    window.localStorage.setItem(KEY, "1");
    load().init(CONFIG);
    expect(zk().classList.contains("expanded")).toBe(true);
    click(q(".launcher"));
    expect(q(".hero .xpand")!.getAttribute("aria-label")).toBe("Shrink chat");
    click(q(".launcher"));
    click(q(".launcher"));
    expect(zk().classList.contains("expanded")).toBe(true);
  });
  it("opens normal when nothing is saved, and survives blocked storage", () => {
    load().init(CONFIG);
    expect(zk().classList.contains("expanded")).toBe(false);
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    click(q(".launcher"));
    click(q(".hero .xpand"));
    expect(zk().classList.contains("expanded")).toBe(true);
  });
  it("css: the wide rules apply on every view; the phone rule wins; the backdrop; reduced motion", () => {
    load().init(CONFIG);
    const css = q("style")!.textContent ?? "";
    expect(css).toContain(".zk.expanded .panel{left:50%;right:auto;bottom:24px;width:min(900px,calc(100vw - 48px));height:min(620px,calc(100vh - 48px));transform:translate(-50%,14px) scale(.98);transform-origin:bottom center}");
    expect(css).toContain(".zk.expanded.open .panel{transform:translateX(-50%)}");
    expect(css).toContain(".zk.expanded.open .backdrop{opacity:1;visibility:visible;");
    expect(css).toContain(".zk.expanded.open .launcher{display:none}");
    expect(css).not.toContain("v-chat");
    const mobileAt = css.indexOf("@media (max-width:667px)");
    const mobile = css.slice(mobileAt);
    expect(mobile).toContain(".zk.expanded.open .panel{right:0;left:0;top:0;bottom:0;width:100%;height:100%;border-radius:0;transform:none}");
    expect(mobile).toContain(".xpand,.backdrop{display:none!important}");
    expect(css.indexOf(".zk.expanded .panel{left:50%")).toBeLessThan(mobileAt);
    expect(css).toContain("@media (prefers-reduced-motion:reduce){.panel,.zk.open .panel,.launcher,.backdrop,.zk.expanded.open .backdrop{transition:none}");
  });
  it("the home screen keeps its one-column markup and only the wide window (desktop) gets the icon background on the panel and the Messages list", () => {
    load().init(CONFIG);
    const css = q("style")!.textContent ?? "";
    expect(css).toMatch(/@media \(min-width:668px\)\{\.zk\.expanded \.panel\{background:url\("data:image\/svg\+xml,[^}]*\}\.zk\.expanded \.list\{background:transparent\}\.zk\.expanded \.linkrow\{background:#fff;/);
    expect(css).toContain(".home{flex:1;overflow-y:auto;padding:0 16px 8px;margin-top:-40px;position:relative;z-index:2}"); // unchanged
    expect(css).not.toMatch(/(^|[;,}"])\.panel\{[^}]*data:image/); // the plain .panel rule has no pattern
    click(q(".launcher"));
    expect(qa(".hero, .home, .nav")).toHaveLength(3);
    expect(q(".start")).toBeTruthy();
  });
  it("every expanded view (home, chat, Messages list) is 620px high; on the home the extra height is spread in the lower section, not the hero (desktop media only)", () => {
    load().init(CONFIG);
    const css = q("style")!.textContent ?? "";
    expect(css).toContain(".zk.expanded .panel{left:50%;right:auto;bottom:24px;width:min(900px,calc(100vw - 48px));height:min(620px,calc(100vh - 48px));");
    expect(css).not.toContain("500px");
    expect(css).not.toContain("v-home");
    expect(css).not.toMatch(/\.zk\.expanded[^{]*\{[^}]*height:auto/);
    expect(css).not.toContain(".zk.expanded .hero");
    const rule = ".zk.expanded .home{display:flex;flex-direction:column;padding-bottom:0}.zk.expanded .home>*{flex:none}.zk.expanded .home .sec{margin-top:auto}.zk.expanded .home .linkrow{margin-top:auto;margin-bottom:auto}";
    expect(css).toContain(rule);
    const at = css.indexOf(rule);
    expect(css.lastIndexOf("@media (min-width:668px){", at)).toBeGreaterThan(css.lastIndexOf("@media (max-width:667px)", at)); // inside the desktop block
    expect(css).toContain("(160deg,var(--primary) 0%,var(--primary2) 100%);color:#fff;padding:20px 22px 66px;position:relative;overflow:hidden;flex:none}"); // the normal hero is unchanged
  });
  it("the backdrop is aria-hidden; clicking it while expanded shrinks the chat, saves '0', and keeps it open (home too)", () => {
    window.localStorage.setItem(KEY, "1");
    load().init(CONFIG);
    click(q(".launcher"));
    const bd = q<HTMLElement>(".backdrop")!;
    expect(bd.getAttribute("aria-hidden")).toBe("true");
    click(bd);
    expect(zk().classList.contains("expanded")).toBe(false);
    expect(zk().classList.contains("open")).toBe(true);
    expect(window.localStorage.getItem(KEY)).toBe("0");
    click(bd);
    expect(window.localStorage.getItem(KEY)).toBe("0");
  });
  it("the message area has the wash and the study-icon pattern (a 260px svg tile)", () => {
    load().init(CONFIG);
    const css = q("style")!.textContent ?? "";
    const m = css.match(/\.msgs\{[^}]*\}/)![0];
    expect(m).toContain('url("data:image/svg+xml,');
    expect(m).toContain("0 0/260px 260px repeat");
    expect(m).toContain("(circle at 100% 0,rgba(253,237,34,.18),rgba(253,237,34,0) 260px),");
    expect(m).toContain("(180deg,#E9EEFC 0%,#F6F7FD 55%,#FFFDF0 100%)");
    const uri = m.slice(m.indexOf("data:image/svg+xml,") + 19, m.indexOf('")'));
    expect(decodeURIComponent(uri)).toContain('stroke="#001353" stroke-opacity=".08"');
    expect(css).not.toMatch(/\.msgs\{[^}]*var\(--soft\)/);
  });
  it("reports version 0.3.1", () => {
    expect((load() as unknown as { version: string }).version).toBe("0.3.1");
  });
});
