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
// The widget opens straight into the chat (EDGEX-280: no Home or Messages screen), so there is nothing to click.
const openChat = () => {};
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
function reload() {
  vi.clearAllTimers();
  document.body.innerHTML = "";
  delete (window as unknown as { ZunkireeChat?: unknown }).ZunkireeChat;
  calls.length = 0;
  load().init(CONFIG);
}
const reply = (id: number, content: string | null, extra: Partial<Msg> = {}) => thread.push({ id, message_type: 1, content, ...extra });


const aiReply = (id: number, content: string, attrs: Record<string, unknown> = {}, extra: Partial<Msg> = {}) =>
  reply(id, content, { content_attributes: { zk_ai: true, ...attrs }, ...extra });
const metas = () => qa(".meta").map((m) => m.textContent ?? "");
const patches = () => calls.filter((c) => c.method === "PATCH").map((c) => c.body);
const sendBtn = (label = "Send") => Array.from(root().querySelectorAll(".askrow button")).find((b) => b.textContent === label) ?? null;
async function answer(label: string, value: string) {
  q<HTMLInputElement>(`input[aria-label="${label}"]`)!.value = value;
  click(sendBtn());
  await vi.advanceTimersByTimeAsync(600);
}

describe("the welcome and the header", () => {
  it("opens with no chat bubble: the greeting and the starters carry the first screen", async () => {
    load().init({ ...CONFIG, contact: { when: "after" } });
    click(q(".launcher"));
    openChat();
    expect(qa(".m.a")).toHaveLength(0);
    expect(text()).not.toContain("Thanks for reaching out");
    expect(text()).not.toContain("typically repl");
    expect(q(".hero h2")).not.toBeNull();
  });
});

describe("hand-off asks for the missing details, once (EDGEX-280)", () => {
  const startHandoff = async (ask: string, contact: Record<string, unknown> = {}) => {
    load().init({ ...CONFIG, contact: { when: "after", order: ["name", "country", "phone"], ...contact } });
    click(q(".launcher"));
    typeAndSend("I'd like to talk to a counselor");
    await flush();
    aiReply(101, "Sure, let me connect you.", { zk_ask: ask });
    await vi.advanceTimersByTimeAsync(6000);
  };
  const texts = () => qa(".m.a").map((m) => m.textContent);

  it("name_phone: asks for the name, then the number, with the lead-in line", async () => {
    await startHandoff("name_phone");
    expect(texts()).toContain("Before I connect you with a counselor, can you share your name and phone number, so they can reach you?");
    await answer("Your name", "Sita");
    await vi.advanceTimersByTimeAsync(600);
    expect(q('select[aria-label="Country code"]')).not.toBeNull(); // the number comes next, without another AI answer
  });

  it("asks only the field that is missing", async () => {
    await startHandoff("phone");
    expect(texts()).toContain("Before I connect you with a counselor, can you share your phone number, so they can reach you?");
    expect(q('input[aria-label="Your name"]')).toBeNull();
  });

  it("skipping ends it: the number is not asked after a skipped name, and nothing else is asked later", async () => {
    await startHandoff("name_phone");
    click(sendBtn("Skip"));
    await vi.advanceTimersByTimeAsync(1000);
    expect(q('select[aria-label="Country code"]')).toBeNull();
    expect(qa(".askrow")).toHaveLength(0);
  });

  it("asks even when the visitor skipped a question earlier (the one exception)", async () => {
    window.localStorage.setItem("zk-chat:v2:" + INBOX, JSON.stringify({ messages: [], visitor: null, askStopped: true, expiresAt: Date.now() + 1e9 }));
    await startHandoff("name");
    expect(q('input[aria-label="Your name"]')).not.toBeNull();
  });
});

describe("hand-off asks first, then connects (EDGEX-280 follow-up)", () => {
  const CLOSED = "I've passed your question to our counselors. We're closed now. A counselor will reply from 10:00 AM on Sunday (Nepal time).";
  const OPEN_HOURS = "I've passed your question to our counselors. Someone will be with you shortly.";
  const start = async (message: string, ask: string) => {
    load().init({ ...CONFIG, contact: { when: "after", order: ["name", "country", "phone"] } });
    click(q(".launcher"));
    typeAndSend("I'd like to talk to a counselor");
    await flush();
    aiReply(101, message, { zk_ask: ask });
    await vi.advanceTimersByTimeAsync(6000);
  };
  const texts = () => qa(".m.a").map((m) => m.textContent ?? "");

  for (const [label, message] of [["out of hours", CLOSED], ["in office hours", OPEN_HOURS]] as const) {
    it(`${label}: the details question shows first and the hand-off message waits`, async () => {
      await start(message, "name_phone");
      expect(texts().some((t) => t.includes("Before I connect you with a counselor"))).toBe(true);
      expect(texts()).not.toContain(message);
    });
    it(`${label}: the message appears after the visitor answers both questions`, async () => {
      await start(message, "name_phone");
      await answer("Your name", "Sita");
      await vi.advanceTimersByTimeAsync(600);
      expect(texts()).not.toContain(message); // the number is still to come
      expect(q('select[aria-label="Country code"]')).not.toBeNull();
    });
    it(`${label}: skipping shows the message right after`, async () => {
      await start(message, "name_phone");
      click(sendBtn("Skip"));
      await vi.advanceTimersByTimeAsync(1000);
      const t = texts();
      expect(t).toContain(message);
      expect(t.findIndex((x) => x.includes("Before I connect you"))).toBeLessThan(t.indexOf(message));
    });
  }

  it("nothing missing: the message shows at once, no question", async () => {
    window.localStorage.setItem("zk-chat:v2:" + INBOX, JSON.stringify({ messages: [], visitor: { name: "Sita", phone: "+9779800000000", email: "", country: "" }, expiresAt: Date.now() + 1e9 }));
    await start(CLOSED, "name");
    expect(texts()).toContain(CLOSED);
    expect(qa(".askrow")).toHaveLength(0);
  });

  it("a visitor who types instead of answering still gets the message", async () => {
    await start(CLOSED, "name");
    expect(texts()).not.toContain(CLOSED);
    typeAndSend("hello?");
    await vi.advanceTimersByTimeAsync(600);
    expect(texts()).toContain(CLOSED);
  });
});

describe("an AI answer's [title](link) is a clickable title link (EDGEX-298)", () => {
  const RAW = "Read [UK Student Visa Bank Balance from Nepal](https://admizzeducation.com/answers/uk-bank) (checked October 2026) or [x](javascript:alert(1)) or <b>bold</b>";
  it("links https titles safely and leaves everything else as plain text", async () => {
    load().init({ ...CONFIG, contact: { when: "after" } });
    click(q(".launcher"));
    typeAndSend("visa bank balance?");
    await flush();
    aiReply(101, RAW);
    await vi.advanceTimersByTimeAsync(5000);
    const links = qa(".m.a a");
    expect(links).toHaveLength(1);
    expect(links[0].getAttribute("href")).toBe("https://admizzeducation.com/answers/uk-bank");
    expect(links[0].getAttribute("target")).toBe("_blank");
    expect(links[0].getAttribute("rel")).toBe("noopener noreferrer");
    expect(links[0].textContent).toBe("UK Student Visa Bank Balance from Nepal");
    const bubble = qa(".m.a").find((b) => b.querySelector("a"))!;
    expect(bubble.textContent).toContain("(checked October 2026)");
    expect(bubble.textContent).toContain("[x](javascript:alert(1))");
    expect(bubble.textContent).toContain("<b>bold</b>");
    expect(bubble.querySelector("b")).toBeNull();
  });
});

describe("who a message is from", () => {
  const chatAfter = async () => {
    load().init({ ...CONFIG, contact: { when: "after" } });
    click(q(".launcher"));
    openChat();
    typeAndSend("Hello");
    await flush();
  };
  it("a message flagged zk_ai is Admizz AI (avatar AI)", async () => {
    await chatAfter();
    aiReply(101, "Hi from the AI");
    await vi.advanceTimersByTimeAsync(5000);
    expect(metas().some((m) => m.startsWith("Admizz AI · "))).toBe(true);
    expect(qa(".row .av").some((a) => a.textContent === "AI")).toBe(true);
  });
  it("a person's message shows the sender's first name, and the initial as the avatar", async () => {
    await chatAfter();
    reply(101, "Hello, this is Sneha", { content_attributes: { zk_sender: "Sneha Rai" } } as Partial<Msg>);
    await vi.advanceTimersByTimeAsync(5000);
    expect(metas().some((m) => m.startsWith("Sneha · "))).toBe(true);
    expect(metas().some((m) => m.includes("Rai"))).toBe(false);
    expect(qa(".row .av").some((a) => a.textContent === "S")).toBe(true);
  });
  it("Chatwoot's own sender is ignored: a shared token's name never reaches the visitor", async () => {
    await chatAfter();
    reply(101, "A person here", { sender: { name: "Sadin Shared-Token", type: "user" } } as Partial<Msg>);
    await vi.advanceTimersByTimeAsync(5000);
    expect(metas().some((m) => m.includes("Sadin"))).toBe(false);
    expect(metas().pop()!.startsWith("Admizz counselor · ")).toBe(true);
  });
  it("zk_sender is plain text, first name only, capped at 40 characters", async () => {
    await chatAfter();
    reply(101, "Hi", { content_attributes: { zk_sender: "<b>Mira</b> Thapa" } } as Partial<Msg>);
    reply(102, "Hi again", { content_attributes: { zk_sender: "A".repeat(100) } } as Partial<Msg>);
    await vi.advanceTimersByTimeAsync(5000);
    expect(qa(".meta").every((n) => n.children.length === 0)).toBe(true);
    expect(metas().some((m) => m.startsWith("A".repeat(40) + " · "))).toBe(true);
    expect(metas().some((m) => m.startsWith("A".repeat(41)))).toBe(false);
  });
  it("a person with no sender name is 'Admizz counselor'", async () => {
    await chatAfter();
    reply(101, "A person here");
    await vi.advanceTimersByTimeAsync(5000);
    expect(metas().some((m) => m.startsWith("Admizz counselor · "))).toBe(true);
  });
  it("never guesses from the words: text that sounds like the AI but has no flag is a counselor", async () => {
    await chatAfter();
    reply(101, "Hi! I'm Admizz AI. Here is your answer.");
    await vi.advanceTimersByTimeAsync(5000);
    // the widget no longer says anything itself; the unflagged reply is labeled as a counselor
    expect(metas().filter((m) => m.startsWith("Admizz AI · "))).toHaveLength(0);
    expect(metas().pop()!.startsWith("Admizz counselor · ")).toBe(true);
  });
  it("history keeps the labels: AI and counselor messages after a reload", async () => {
    await chatAfter();
    thread = [
      { id: 90, message_type: 0, content: "Hello", created_at: 1 },
      { id: 91, message_type: 1, content: "AI answer", created_at: 2, content_attributes: { zk_ai: true } },
      { id: 92, message_type: 1, content: "Counselor answer", created_at: 3, sender: { name: "Token Owner" }, content_attributes: { zk_sender: "Anish Balami" } } as Msg,
    ];
    reload();
    await vi.advanceTimersByTimeAsync(100);
    openChat();
    expect(metas().filter((m) => /^(Admizz AI|Anish) · /.test(m))).toHaveLength(2);
  });
});

describe("details, asked in the chat one at a time", () => {
  const start = async () => {
    load().init({ ...CONFIG, contact: { when: "after", defaultCountryCode: "+977" } });
    click(q(".launcher"));
    openChat();
    typeAndSend("Hello");
    await flush();
    aiReply(101, "Here is an answer");
    await vi.advanceTimersByTimeAsync(5000);
    await vi.advanceTimersByTimeAsync(1000);
  };
  const asked = () => qa(".m.a").map((m) => m.textContent).filter((t) => /^What's your/.test(t ?? ""));
  let nextId = 200;
  // One question comes after each AI answer, so the next one needs another AI answer.
  const anotherAnswer = async () => {
    aiReply(nextId++, "Another answer");
    await vi.advanceTimersByTimeAsync(7000);
  };

  it("after the first AI answer it asks the name, as Admizz AI, with Skip", async () => {
    await start();
    expect(asked()).toEqual(["What's your name?"]);
    expect(sendBtn("Skip")).not.toBeNull();
    expect(qa(".card form")).toHaveLength(0);
  });
  it("saves each answer at once: a visitor who stops after the name still counts", async () => {
    await start();
    await answer("Your name", "Sneha");
    expect(patches()).toEqual([{ identifier: "vis-1", identifier_hash: "hash-1", name: "Sneha" }]);
    expect(asked()).toEqual(["What's your name?"]); // not back to back
    await anotherAnswer();
    expect(asked()).toEqual(["What's your name?", "What's your email?"]);
  });
  it("email is validated; a wrong one stays open and sends nothing", async () => {
    await start();
    await answer("Your name", "Sneha");
    await anotherAnswer();
    q<HTMLInputElement>('input[aria-label="Your email"]')!.value = "nope";
    click(sendBtn());
    expect(q(".err")!.textContent).toContain("valid email");
    expect(patches()).toHaveLength(1);
  });
  it("skipping saves nothing and ends the questions", async () => {
    await start();
    click(sendBtn("Skip"));
    await vi.advanceTimersByTimeAsync(600);
    expect(patches()).toHaveLength(0);
    expect(sendBtn("Skip")).toBeNull();
    await anotherAnswer();
    expect(asked()).toHaveLength(1);
  });
  it("the country is sent as a custom attribute of the same contact", async () => {
    load().init({ ...CONFIG, contact: { when: "after", order: ["country"] } });
    click(q(".launcher"));
    typeAndSend("Hello");
    await flush();
    aiReply(101, "Here is an answer");
    await vi.advanceTimersByTimeAsync(6000);
    await answer("Country", "UK and Australia");
    expect(patches()).toEqual([{ identifier: "vis-1", identifier_hash: "hash-1", custom_attributes: { country: "UK and Australia" } }]);
  });
  it("fields the visitor already shared are not asked again", async () => {
    window.localStorage.setItem("zk-chat:v2:" + INBOX, JSON.stringify({ messages: [], visitor: { name: "Sneha", email: "", phone: "" }, asked: false, expiresAt: Date.now() + 1e9 }));
    await start();
    expect(asked()).toEqual(["What's your email?"]);
  });
  it("once per chat: a second answer does not start it again", async () => {
    await start();
    click(sendBtn("Skip"));
    await vi.advanceTimersByTimeAsync(600);
    aiReply(102, "More");
    await vi.advanceTimersByTimeAsync(7000);
    expect(asked().filter((t) => t === "What's your name?")).toHaveLength(1);
  });
  it("a lead_form card starts the same flow (and only once)", async () => {
    load().init({ ...CONFIG, contact: { when: "before", defaultCountryCode: "+977" } });
    // "before" mode asks up front, so use the "after" site for the card:
    document.body.innerHTML = "";
    delete (window as unknown as { ZunkireeChat?: unknown }).ZunkireeChat;
    window.localStorage.clear();
    load().init({ ...CONFIG, contact: { when: "after", defaultCountryCode: "+977" } });
    click(q(".launcher"));
    openChat();
    typeAndSend("Can someone help me?");
    await flush();
    aiReply(101, "A counselor will follow up.", { zk_blocks: [{ type: "lead_form" }] });
    await vi.advanceTimersByTimeAsync(5000);
    expect(asked()).toEqual(["What's your name?"]);
  });
});

describe("the WhatsApp question under 'we'll call you back'", () => {
  const BUSY = "All our counselors are busy right now. We'll call you back, so please keep your phone ready.";
  const setup = async () => {
    load().init({ ...CONFIG, contact: { when: "after", defaultCountryCode: "+977" } });
    click(q(".launcher"));
    openChat();
    typeAndSend("Hello");
    await flush();
  };
  it("zk_ask=whatsapp shows the phone question right under the message", async () => {
    await setup();
    aiReply(101, BUSY, { zk_ask: "whatsapp" });
    await vi.advanceTimersByTimeAsync(5000);
    const t = qa(".m.a").map((m) => m.textContent);
    expect(t.indexOf(BUSY)).toBeGreaterThan(-1);
    expect(t[t.indexOf(BUSY) + 1]).toBe("What's your WhatsApp number?");
    expect(q('select[aria-label="Country code"]')).not.toBeNull();
  });
  it("no phone question when the number is already known", async () => {
    await setup();
    await vi.advanceTimersByTimeAsync(100);
    window.localStorage.setItem("zk-chat:v2:" + INBOX, JSON.stringify({ messages: [], visitor: { name: "", email: "", phone: "+9779800000000" }, asked: true, expiresAt: Date.now() + 1e9 }));
    reload();
    await vi.advanceTimersByTimeAsync(100);
    aiReply(102, BUSY, { zk_ask: "whatsapp" });
    await vi.advanceTimersByTimeAsync(7000);
    openChat();
    expect(qa(".m.a").map((m) => m.textContent)).not.toContain("What's your WhatsApp number?");
  });
  it("the question is not asked a second time while it is open", async () => {
    await setup();
    aiReply(101, BUSY, { zk_ask: "whatsapp" });
    aiReply(102, BUSY, { zk_ask: "whatsapp" });
    await vi.advanceTimersByTimeAsync(7000);
    expect(qa(".m.a").filter((m) => m.textContent === "What's your WhatsApp number?")).toHaveLength(1);
  });
});

describe("the country-code phone field", () => {
  const setup = async (defaultCountryCode = "") => {
    load().init({ ...CONFIG, contact: { when: "after", defaultCountryCode } });
    click(q(".launcher"));
    openChat();
    typeAndSend("Hello");
    await flush();
    aiReply(101, "Answer", { zk_ask: "whatsapp" });
    await vi.advanceTimersByTimeAsync(5000);
  };
  const select = () => q<HTMLSelectElement>('select[aria-label="Country code"]')!;
  const send = async (value: string) => {
    q<HTMLInputElement>('input[aria-label="WhatsApp number"]')!.value = value;
    click(sendBtn());
    await vi.advanceTimersByTimeAsync(600);
  };

  it("lists the countries, defaults to Nepal (+977), and ends with Other", async () => {
    await setup();
    expect(Array.from(select().options).map((o) => o.textContent)).toEqual([
      "Nepal (+977)", "India (+91)", "Bangladesh (+880)", "Sri Lanka (+94)", "Pakistan (+92)", "UAE (+971)", "Qatar (+974)", "Saudi Arabia (+966)",
      "Australia (+61)", "UK (+44)", "USA (+1)", "Canada (+1)", "Other: type +code",
    ]);
    expect(select().selectedIndex).toBe(0);
  });
  it("saves the number as E.164 with the chosen code, dropping a leading zero", async () => {
    await setup();
    select().value = "1"; // India
    await send("098765 43210");
    expect(patches().pop()).toMatchObject({ custom_attributes: { contact_phone: "+919876543210" } });
  });
  it("Other: the visitor types the code", async () => {
    await setup();
    select().value = "other";
    select().dispatchEvent(new Event("change"));
    q<HTMLInputElement>('input[aria-label^="Country code, for example"]')!.value = "+49";
    await send("1512345678");
    expect(patches().pop()).toMatchObject({ custom_attributes: { contact_phone: "+491512345678" } });
  });
  it("a number typed with its own + is kept", async () => {
    await setup();
    await send("+44 7700 900123");
    expect(patches().pop()).toMatchObject({ custom_attributes: { contact_phone: "+447700900123" } });
  });
  it.each(["12345", "1234567890123", "abc", ""])("refuses a bad length or junk: %j (nothing saved, question stays open)", async (typed) => {
    await setup();
    await send(typed);
    expect(patches()).toHaveLength(0);
    expect(q(".err")!.textContent).toContain("valid number");
    expect(q('input[aria-label="WhatsApp number"]')).not.toBeNull();
  });
  it("the whole number may not pass 15 digits", async () => {
    await setup();
    select().value = "other";
    select().dispatchEvent(new Event("change"));
    q<HTMLInputElement>('input[aria-label^="Country code, for example"]')!.value = "+1234";
    await send("123456789012");
    expect(patches()).toHaveLength(0);
  });
  it("a site default code that is in the list is preselected", async () => {
    await setup("+91");
    expect(select().selectedIndex).toBe(1);
  });
});

describe("American English", () => {
  const SOURCE_TEXT = readFileSync(path.join(process.cwd(), "public/chat-widget/chat-widget.js"), "utf8");
  it.each(["counsellor", "colour", "enrol", "programme", "organise", "centre", "favourite", "behaviour"])("the widget never says %s", (word) => {
    expect(SOURCE_TEXT.toLowerCase()).not.toMatch(new RegExp("\\b" + word + "(?![a-z])", "i"));
  });
});
