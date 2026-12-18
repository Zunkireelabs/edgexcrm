// @vitest-environment jsdom

// Runs the real public/chat-widget/chat-widget.js in a simulated browser and drives it like a visitor.
// The widget keeps its screens inside a shadow root, so these tests reach in through host.shadowRoot.

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { readFileSync } from "fs";
import path from "path";

const SOURCE = readFileSync(path.join(process.cwd(), "public/chat-widget/chat-widget.js"), "utf8");

type Chat = { init: (config?: unknown) => unknown; version: string };

function load(): Chat {
  new Function(SOURCE).call(window);
  return (window as unknown as { ZunkireeChat: Chat }).ZunkireeChat;
}

const root = () => document.getElementById("zk-chat-host")!.shadowRoot!;
const q = <T extends Element>(sel: string) => root().querySelector(sel) as T | null;
const qa = (sel: string) => Array.from(root().querySelectorAll(sel));
const click = (el: Element | null) => (el as HTMLElement).click();
// The widget opens straight into the chat (EDGEX-280: no Home or Messages screen), so there is nothing to click.
const openChat = () => {};
const byText = (sel: string, text: string) => qa(sel).find((e) => e.textContent?.includes(text)) as HTMLElement | undefined;

const CONFIG = {
  brand: { name: "Admizz Education", logo: "/logo-dark.webp" },
  greeting: "Hi there, how can we help you study abroad?",
  topics: ["Study in the UK", { title: "Visa help", sub: "Documents, interview", icon: "doc", message: "I need visa help" }],
  agent: { name: "Admizz counselors", initials: "AE" },
};

function type(text: string) {
  const ta = q<HTMLTextAreaElement>("textarea")!;
  ta.value = text;
  ta.dispatchEvent(new Event("input", { bubbles: true }));
}

beforeEach(() => {
  vi.useFakeTimers();
  window.sessionStorage.clear();
  window.localStorage.clear();
  document.body.innerHTML = "";
  delete (window as unknown as { ZunkireeChat?: unknown }).ZunkireeChat;
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks(); // for example the blocked-storage test must not leak into the next ones
});

describe("loading", () => {
  it("adds one launcher and keeps the panel closed until it is clicked", () => {
    load().init(CONFIG);
    expect(document.querySelectorAll("#zk-chat-host")).toHaveLength(1);
    expect(q(".zk")!.classList.contains("open")).toBe(false);
    expect(q(".launcher")!.getAttribute("aria-expanded")).toBe("false");
    click(q(".launcher"));
    expect(q(".zk")!.classList.contains("open")).toBe(true);
    expect(q(".launcher")!.getAttribute("aria-expanded")).toBe("true");
  });

  it("does not add a second widget when init runs twice", () => {
    const chat = load();
    chat.init(CONFIG);
    chat.init(CONFIG);
    expect(document.querySelectorAll("#zk-chat-host")).toHaveLength(1);
  });

  it("keeps its styles in the shadow root, not in the page", () => {
    load().init(CONFIG);
    expect(document.head.querySelectorAll("style")).toHaveLength(0);
    expect(root().querySelector("style")).not.toBeNull();
  });
});

describe("opening screen", () => {
  it("shows the brand, greeting, hint, the topics as a list and the counselor row last", () => {
    load().init(CONFIG);
    click(q(".launcher"));
    expect(q(".hero img")!.getAttribute("src")).toBe("/logo-dark.webp");
    expect(q(".hero h2")!.textContent).toBe("Hi there, how can we help you study abroad?");
    expect(q(".hero .hsub")!.textContent).toBe("Ask us anything, or choose a topic below.");
    const rows = qa(".tl .tr");
    expect(rows.map((r) => r.querySelector("b")!.textContent)).toEqual(["Study in the UK", "Visa help", "Talk to a counselor"]);
    expect(rows[1].querySelector("small")!.textContent).toBe("Documents, interview");
    expect(rows[2].classList.contains("cta")).toBe(true);
    expect(rows[0].querySelector("svg")).not.toBeNull();
  });

  it("has no team line, booking card, Home/Messages tabs or back arrow", () => {
    load().init({ ...CONFIG, online: false, team: [{ initials: "A", color: "#000" }], link: { label: "Book", url: "/register" } });
    click(q(".launcher"));
    for (const sel of [".team", ".linkrow", ".nav", ".ask", ".iconbtn"]) expect(q(sel), sel).toBeNull();
    expect(root().textContent).not.toContain("Away");
    expect(root().textContent).not.toContain("Messages");
  });

  it("draws the same topics a second time as cards for the wide window, counselor card last", () => {
    load().init(CONFIG);
    click(q(".launcher"));
    expect(qa(".welcome .tc b").map((b) => b.textContent)).toEqual(["Study in the UK", "Visa help", "Talk to a counselor"]);
    expect(q(".welcome .tc:last-child")!.classList.contains("cta")).toBe(true);
    expect(q(".welcome h2")!.textContent).toBe("Hi there, how can we help you study abroad?");
  });

  it("shows the brand name when there is no logo", () => {
    load().init({ brand: { name: "Acme" } });
    click(q(".launcher"));
    expect(q(".hero img")).toBeNull();
    expect(q(".hero .name")!.textContent).toBe("Acme");
  });

  it("tapping a topic sends its message and the list goes away", () => {
    load().init(CONFIG);
    click(q(".launcher"));
    click(byText(".tl .tr", "Visa help") ?? null);
    expect(qa(".m.v").map((m) => m.textContent)).toEqual(["I need visa help"]);
    expect(q(".starts")).toBeNull();
    expect(q(".hero")!.classList.contains("slim")).toBe(true);
  });

  it("typing a question also starts the chat and removes the list", () => {
    load().init(CONFIG);
    click(q(".launcher"));
    expect(q(".msgs")!.classList.contains("opening")).toBe(true);
    type("What are the fees?");
    click(q(".send"));
    expect(q(".starts")).toBeNull();
    expect(q(".msgs")!.classList.contains("opening")).toBe(false);
  });

  it("the counselor row sends its message as the visitor", () => {
    load().init(CONFIG);
    click(q(".launcher"));
    click(q(".tl .tr.cta"));
    expect(qa(".m.v").map((m) => m.textContent)).toEqual(["I'd like to talk to a counselor"]);
  });

  it("a reloaded chat with messages does not show the list again", () => {
    load().init(CONFIG);
    click(q(".launcher"));
    type("remember me");
    click(q(".send"));
    document.body.innerHTML = "";
    delete (window as unknown as { ZunkireeChat?: unknown }).ZunkireeChat;
    load().init(CONFIG);
    click(q(".launcher"));
    expect(q(".starts")).toBeNull();
    expect(qa(".m.v").map((m) => m.textContent)).toEqual(["remember me"]);
  });
});

describe("conversation", () => {
  it("opens with the slim header, no welcome bubble and a disabled send button", () => {
    load().init(CONFIG);
    click(q(".launcher"));
    expect(qa(".m.a")).toHaveLength(0);
    expect(q<HTMLButtonElement>(".send")!.disabled).toBe(true);
    type("Hello");
    expect(q<HTMLButtonElement>(".send")!.disabled).toBe(false);
  });

  it("sends a message, shows typing, then the scripted reply with quick replies", () => {
    load().init(CONFIG);
    click(q(".launcher"));
    openChat();
    type("I want to study in the UK");
    click(q(".send"));

    expect(qa(".m.v").map((m) => m.textContent)).toEqual(["I want to study in the UK"]);
    vi.advanceTimersByTime(500);
    expect(q(".typing")).not.toBeNull();
    vi.advanceTimersByTime(1500);
    expect(q(".typing")).toBeNull();
    expect(qa(".m.a").pop()!.textContent).toContain("Which course");
    expect(qa(".qr button").map((b) => b.textContent)).toEqual(["September intake", "January intake", "Not sure yet"]);
  });

  it("a quick reply sends its text", () => {
    load().init(CONFIG);
    click(q(".launcher"));
    openChat();
    type("uk");
    click(q(".send"));
    vi.advanceTimersByTime(2000);
    click(byText(".qr button", "September intake") ?? null);
    expect(qa(".m.v").pop()!.textContent).toBe("September intake");
  });

  it("sends with Enter but not Shift+Enter", () => {
    load().init(CONFIG);
    click(q(".launcher"));
    openChat();
    type("first");
    q("textarea")!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", shiftKey: true, bubbles: true }));
    expect(qa(".m.v")).toHaveLength(0);
    q("textarea")!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    expect(qa(".m.v").map((m) => m.textContent)).toEqual(["first"]);
  });

  it("ignores an empty or blank message", () => {
    load().init(CONFIG);
    click(q(".launcher"));
    openChat();
    type("   ");
    q("textarea")!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    expect(qa(".m.v")).toHaveLength(0);
  });

  it("shows what a visitor types as plain text, never as HTML", () => {
    load().init(CONFIG);
    click(q(".launcher"));
    openChat();
    type('<img src=x onerror="window.__pwned=1"><b>bold</b>');
    click(q(".send"));
    const bubble = qa(".m.v").pop()!;
    expect(bubble.textContent).toBe('<img src=x onerror="window.__pwned=1"><b>bold</b>');
    expect(bubble.querySelector("img, b")).toBeNull();
    expect((window as unknown as { __pwned?: number }).__pwned).toBeUndefined();
  });
});

describe("contact details, asked in the chat one at a time", () => {
  function reachFirstQuestion() {
    load().init(CONFIG);
    click(q(".launcher"));
    openChat();
    type("uk");
    click(q(".send"));
    vi.advanceTimersByTime(2000 + 800);
  }
  const askText = () => qa(".m.a").map((m) => m.textContent);
  // One question comes after each answer, so the next one needs another message from the visitor.
  const askAnother = () => {
    type("more");
    click(q(".send"));
    vi.advanceTimersByTime(2000 + 800);
  };

  it("after the first answer, asks the name as Admizz AI with an input and a Skip link, and no form card", () => {
    reachFirstQuestion();
    expect(askText()).toContain("What's your name?");
    expect(q<HTMLInputElement>('input[aria-label="Your name"]')).not.toBeNull();
    expect(byText(".askrow button", "Skip")).not.toBeNull();
    expect(qa(".card form")).toHaveLength(0);
    expect(q('input[aria-label="Email"]')).toBeNull();
  });

  it("goes name, then email, then WhatsApp, one question after each answer", () => {
    reachFirstQuestion();
    expect(askText().filter((t) => /^What's your/.test(t ?? ""))).toEqual(["What's your name?"]);
    q<HTMLInputElement>('input[aria-label="Your name"]')!.value = "Sneha";
    click(byText(".askrow button", "Send") ?? null);
    vi.advanceTimersByTime(600);
    expect(qa(".m.v").pop()!.textContent).toBe("Sneha");
    expect(askText().filter((t) => /^What's your/.test(t ?? ""))).toEqual(["What's your name?"]); // not back to back
    askAnother();
    expect(askText().filter((t) => /^What's your/.test(t ?? ""))).toEqual(["What's your name?", "What's your email?"]);
    q<HTMLInputElement>('input[aria-label="Your email"]')!.value = "s@example.com";
    click(byText(".askrow button", "Send") ?? null);
    vi.advanceTimersByTime(600);
    askAnother();
    expect(askText().filter((t) => /^What's your/.test(t ?? ""))).toEqual(["What's your name?", "What's your email?", "What's your WhatsApp number?"]);
    expect(q('select[aria-label="Country code"]')).not.toBeNull();
  });

  it("the order and the wording come from the config; country is a plain text question", () => {
    load().init({ ...CONFIG, contact: { when: "after", order: ["name", "country", "phone"], ask: { name: "By the way, what's your name?" } } });
    click(q(".launcher"));
    type("uk");
    click(q(".send"));
    vi.advanceTimersByTime(2800);
    expect(askText()).toContain("By the way, what's your name?");
    q<HTMLInputElement>('input[aria-label="Your name"]')!.value = "Sita";
    click(byText(".askrow button", "Send") ?? null);
    vi.advanceTimersByTime(600);
    askAnother();
    expect(askText()).toContain("Which country are you interested in?");
    q<HTMLInputElement>('input[aria-label="Country"]')!.value = "UK and Australia";
    click(byText(".askrow button", "Send") ?? null);
    vi.advanceTimersByTime(600);
    askAnother();
    expect(askText()).toContain("What's your WhatsApp number?");
    expect(qa(".m.a").some((m) => m.textContent === "What's your email?")).toBe(false); // email is off
  });

  it("never asks a field that is already known", () => {
    load().init({ ...CONFIG, contact: { when: "after", order: ["name", "country"] } });
    click(q(".launcher"));
    type("uk");
    click(q(".send"));
    vi.advanceTimersByTime(2800);
    q<HTMLInputElement>('input[aria-label="Your name"]')!.value = "Sita";
    click(byText(".askrow button", "Send") ?? null);
    vi.advanceTimersByTime(600);
    askAnother();
    q<HTMLInputElement>('input[aria-label="Country"]')!.value = "UK";
    click(byText(".askrow button", "Send") ?? null);
    vi.advanceTimersByTime(600);
    askAnother();
    expect(qa(".askrow")).toHaveLength(0);
    expect(askText().filter((t) => /^(What's your|Which country)/.test(t ?? ""))).toHaveLength(2);
  });

  it("Skip saves nothing and ends the questions", () => {
    reachFirstQuestion();
    click(byText(".askrow button", "Skip") ?? null);
    vi.advanceTimersByTime(600);
    expect(qa(".askrow")).toHaveLength(0);
    expect(qa(".m.v").map((m) => m.textContent)).toEqual(["uk"]);
    askAnother();
    askAnother();
    expect(askText().filter((t) => /^What's your/.test(t ?? ""))).toHaveLength(1); // never asked again
  });

  it("a bad email is refused with a message and stays open; the name cannot be empty", () => {
    reachFirstQuestion();
    click(byText(".askrow button", "Send") ?? null);
    expect(q(".err")!.textContent).toContain("name");
    q<HTMLInputElement>('input[aria-label="Your name"]')!.value = "S";
    click(byText(".askrow button", "Send") ?? null);
    vi.advanceTimersByTime(600);
    askAnother();
    q<HTMLInputElement>('input[aria-label="Your email"]')!.value = "not-an-email";
    click(byText(".askrow button", "Send") ?? null);
    expect(q(".err")!.textContent).toContain("valid email");
    expect(q<HTMLInputElement>('input[aria-label="Your email"]')).not.toBeNull();
  });

  it("is asked once per chat: not again after a reload", () => {
    reachFirstQuestion();
    click(byText(".askrow button", "Skip") ?? null);
    vi.advanceTimersByTime(600);
    document.body.innerHTML = "";
    delete (window as unknown as { ZunkireeChat?: unknown }).ZunkireeChat;
    load().init(CONFIG);
    click(q(".launcher"));
    openChat();
    type("second");
    click(q(".send"));
    vi.advanceTimersByTime(2000 + 800);
    expect(askText().filter((t) => t === "What's your name?")).toHaveLength(1);
  });
});

describe("closing and memory", () => {
  it("closes with Escape and returns focus handling to the launcher", () => {
    load().init(CONFIG);
    click(q(".launcher"));
    q(".zk")!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(q(".zk")!.classList.contains("open")).toBe(false);
    expect(q(".launcher")!.getAttribute("aria-label")).toBe("Open chat");
  });

  it("still works when browser storage is blocked", () => {
    const original = window.sessionStorage.setItem;
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    load().init(CONFIG);
    click(q(".launcher"));
    openChat();
    type("hi");
    expect(() => click(q(".send"))).not.toThrow();
    expect(qa(".m.v")).toHaveLength(1);
    window.sessionStorage.setItem = original;
  });
});

describe("contact form before chatting (ask-before mode)", () => {
  const BEFORE = { ...CONFIG, contact: { when: "before" } };

  function fill(v: { name?: string; phone?: string; email?: string }) {
    const set = (label: string, value?: string) => {
      const input = q<HTMLInputElement>(`input[aria-label="${label}"]`);
      if (input && value !== undefined) input.value = value;
    };
    set("Your name", v.name);
    set("WhatsApp number", v.phone);
    set("Email", v.email);
  }
  const submit = () => q<HTMLFormElement>(".card form")!.dispatchEvent(new Event("submit", { cancelable: true, bubbles: true }));

  it("shows name, WhatsApp number and email as soon as 'Start a conversation' is clicked, email marked optional", () => {
    load().init(BEFORE);
    click(q(".launcher"));
    openChat();
    // The hidden spam-trap input (name="website") is not a field the visitor sees.
    expect(qa('.card input:not([name="website"]):not(.cc-other)').map((i) => i.getAttribute("aria-label"))).toEqual(["Your name", "WhatsApp number", "Email"]);
    expect(qa(".card label").map((l) => l.textContent)).toEqual(["Your name", "WhatsApp number", "Email (optional)"]);
    expect(q(".card p")!.textContent).toContain("how can we reach you");
  });

  it("puts the cursor in the first field and keeps the message box waiting", () => {
    load().init(BEFORE);
    click(q(".launcher"));
    expect(root().activeElement).toBe(q('input[aria-label="Your name"]'));
    expect(q<HTMLTextAreaElement>("textarea")!.disabled).toBe(true);
    expect(q<HTMLTextAreaElement>("textarea")!.placeholder).toBe("Share your details to start");
    expect(q<HTMLButtonElement>(".send")!.disabled).toBe(true);
  });

  it("holds a typed message too, and does not ask again for the next one", () => {
    load().init({ ...BEFORE, contact: { when: "before", name: { show: false }, email: { show: false } } });
    click(q(".launcher"));
    openChat();
    expect(qa('.card input:not([name="website"]):not(.cc-other)')).toHaveLength(1); // only the WhatsApp number is left
    fill({ phone: "9800000000" });
    submit();
    type("second question");
    click(q(".send"));
    expect(qa(".m.v").map((m) => m.textContent)).toEqual(["second question"]);
    expect(qa(".card form")).toHaveLength(0);
  });

  it("names every missing required field, in plain words", () => {
    load().init(BEFORE);
    click(q(".launcher"));
    openChat();
    submit();
    expect(q(".card .err")!.textContent).toBe("Please add your name and a valid WhatsApp number.");
    expect(q(".m.v")).toBeNull();
  });

  it("rejects an email that is not an email, and a phone that is too short", () => {
    load().init(BEFORE);
    click(q(".launcher"));
    openChat();
    fill({ name: "Sneha", phone: "123", email: "not-an-email" });
    submit();
    expect(q(".card .err")!.textContent).toBe("Please add a valid WhatsApp number and a valid email.");
  });

  it("accepts name and phone with no email (email is optional)", () => {
    load().init(BEFORE);
    click(q(".launcher"));
    openChat();
    fill({ name: "Sneha", phone: "9800000000" });
    submit();
    expect(root().textContent).toContain("Details shared");
    expect(q(".card .err")).toBeNull();
  });

  it("makes the email required when configured", () => {
    load().init({ ...CONFIG, contact: { when: "before", email: { show: true, required: true } } });
    click(q(".launcher"));
    openChat();
    expect(qa(".card label").map((l) => l.textContent)).toEqual(["Your name", "WhatsApp number", "Email"]);
    fill({ name: "Sneha", phone: "9800000000" });
    submit();
    expect(q(".card .err")!.textContent).toBe("Please add your email.");
  });

  it("needs a way to reach the visitor when both phone and email are optional", () => {
    load().init({ ...CONFIG, contact: { when: "before", phone: { show: true, required: false } } });
    click(q(".launcher"));
    openChat();
    fill({ name: "Sneha" });
    submit();
    expect(q(".card .err")!.textContent).toBe("Please add a WhatsApp number or an email so we can reach you.");
    fill({ email: "sneha@example.com" });
    submit();
    expect(root().textContent).toContain("Details shared");
  });

  it("does not ask again after a page reload in the same tab", () => {
    load().init(BEFORE);
    click(q(".launcher"));
    openChat();
    fill({ name: "Sneha", phone: "9800000000", email: "sneha@example.com" });
    submit();

    document.body.innerHTML = "";
    delete (window as unknown as { ZunkireeChat?: unknown }).ZunkireeChat;
    load().init(BEFORE);
    click(q(".launcher"));
    openChat();
    expect(qa(".card form")).toHaveLength(0);
    expect(q<HTMLTextAreaElement>("textarea")!.disabled).toBe(false);
  });

  it("in the default (ask-after) mode the first message goes straight out and the form comes later", () => {
    load().init(CONFIG);
    click(q(".launcher"));
    openChat();
    expect(qa(".card form")).toHaveLength(0);
    expect(q<HTMLTextAreaElement>("textarea")!.disabled).toBe(false);
    type("hello");
    click(q(".send"));
    expect(qa(".m.v")).toHaveLength(1);
    vi.advanceTimersByTime(2000 + 800);
    expect(qa(".card form")).toHaveLength(0); // no form card: the name is asked in the chat
    expect(qa(".m.a").map((m) => m.textContent)).toContain("What's your name?");
    expect(q('input[aria-label="Email"]')).toBeNull(); // one question at a time
  });
});

describe("hiding", () => {
  it("setHidden hides and shows the whole widget, and is safe before init", () => {
    const chat = load() as Chat & { setHidden: (hidden: boolean) => void };
    expect(() => chat.setHidden(true)).not.toThrow();
    chat.init(CONFIG);
    chat.setHidden(true);
    expect(document.getElementById("zk-chat-host")!.style.display).toBe("none");
    chat.setHidden(false);
    expect(document.getElementById("zk-chat-host")!.style.display).toBe("");
  });
});

describe("accessibility basics", () => {
  it("labels the launcher, panel, message box and the log", () => {
    load().init(CONFIG);
    click(q(".launcher"));
    openChat();
    expect(q(".launcher")!.getAttribute("aria-label")).toBe("Close chat");
    expect(q(".panel")!.getAttribute("role")).toBe("dialog");
    expect(q(".panel")!.getAttribute("aria-label")).toBe("Chat with Admizz Education");
    expect(q("textarea")!.getAttribute("aria-label")).toBe("Message");
    expect(q(".msgs")!.getAttribute("role")).toBe("log");
    expect(q("[aria-live]")).not.toBeNull();
  });
});
