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
// The Home screen has no "Start a conversation" card any more: open the chat from the Messages tab (its button, or the existing conversation).
const openChat = () => {
  click(root().querySelectorAll(".nav button")[1] ?? null);
  click(q(".convo") ?? q(".btn"));
};
const byText = (sel: string, text: string) => qa(sel).find((e) => e.textContent?.includes(text)) as HTMLElement | undefined;

const CONFIG = {
  brand: { name: "Admizz Education", logo: "/logo-dark.webp" },
  greeting: "Hi there, how can we help you study abroad?",
  topics: ["Study in the UK", "Visa help"],
  link: { label: "Book a free consultation", sub: "Pick a time", url: "/register" },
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

describe("home screen", () => {
  it("shows the brand, greeting, team status, topics and the highlighted link", () => {
    load().init(CONFIG);
    click(q(".launcher"));
    expect(q(".hero img")!.getAttribute("src")).toBe("/logo-dark.webp");
    expect(q(".hero h2")!.textContent).toBe("Hi there, how can we help you study abroad?");
    expect(qa(".chip").map((c) => c.textContent)).toEqual(["Study in the UK", "Visa help"]);
    expect(q<HTMLAnchorElement>(".linkrow")!.getAttribute("href")).toBe("/register");
    expect(q(".linkrow")!.getAttribute("rel")).toBe("noopener");
  });

  it("says the team is away when it is not online", () => {
    load().init({ ...CONFIG, online: false });
    click(q(".launcher"));
    expect(q(".team small")!.textContent).toContain("Away");
    expect(q(".dot")!.classList.contains("off")).toBe(true);
  });

  it("shows the brand name when there is no logo", () => {
    load().init({ brand: { name: "Acme" } });
    click(q(".launcher"));
    expect(q(".hero img")).toBeNull();
    expect(q(".hero .name")!.textContent).toBe("Acme");
  });
});

describe("conversation", () => {
  it("opens from 'Start a conversation' with a welcome message and a disabled send button", () => {
    load().init(CONFIG);
    click(q(".launcher"));
    openChat();
    expect(q(".bar b")!.textContent).toBe("Admizz AI");
    expect(q(".bar small")!.textContent).toBe("Online");
    // ONE welcome line, no "thanks for reaching out" and no second line
    expect(qa(".m.a")).toHaveLength(1);
    expect(q(".m.a")!.textContent).toBe("Hi! I'm Admizz AI. Ask me anything about studying abroad.");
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

  it("a topic chip opens the chat and sends that topic", () => {
    load().init(CONFIG);
    click(q(".launcher"));
    click(byText(".chip", "Visa help") ?? null);
    expect(q(".bar")).not.toBeNull();
    expect(qa(".m.v").map((m) => m.textContent)).toEqual(["Visa help"]);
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

  it("after the first answer, asks the name as Admizz AI with an input and a Skip link, and no form card", () => {
    reachFirstQuestion();
    expect(askText()).toContain("What's your name?");
    expect(q<HTMLInputElement>('input[aria-label="Your name"]')).not.toBeNull();
    expect(byText(".askrow button", "Skip")).not.toBeNull();
    expect(qa(".card form")).toHaveLength(0);
    expect(q('input[aria-label="Email"]')).toBeNull();
  });

  it("goes name, then email, then WhatsApp, one at a time", () => {
    reachFirstQuestion();
    expect(askText().filter((t) => /^What's your/.test(t ?? ""))).toEqual(["What's your name?"]);
    q<HTMLInputElement>('input[aria-label="Your name"]')!.value = "Sneha";
    click(byText(".askrow button", "Send") ?? null);
    vi.advanceTimersByTime(600);
    expect(qa(".m.v").pop()!.textContent).toBe("Sneha");
    expect(askText().filter((t) => /^What's your/.test(t ?? ""))).toEqual(["What's your name?", "What's your email?"]);
    q<HTMLInputElement>('input[aria-label="Your email"]')!.value = "s@example.com";
    click(byText(".askrow button", "Send") ?? null);
    vi.advanceTimersByTime(600);
    expect(askText().filter((t) => /^What's your/.test(t ?? ""))).toEqual(["What's your name?", "What's your email?", "What's your WhatsApp number?"]);
    expect(q('select[aria-label="Country code"]')).not.toBeNull();
  });

  it("Skip moves on without saving, and skipping all three ends the questions", () => {
    reachFirstQuestion();
    for (let i = 0; i < 3; i++) {
      click(byText(".askrow button", "Skip") ?? null);
      vi.advanceTimersByTime(600);
    }
    expect(qa(".askrow")).toHaveLength(0);
    expect(qa(".m.v").map((m) => m.textContent)).toEqual(["uk"]);
    vi.advanceTimersByTime(2000);
    type("another question");
    click(q(".send"));
    vi.advanceTimersByTime(2000 + 800);
    expect(askText().filter((t) => /^What's your/.test(t ?? ""))).toHaveLength(3); // never asked again
  });

  it("a bad email is refused with a message and stays open; the name cannot be empty", () => {
    reachFirstQuestion();
    click(byText(".askrow button", "Send") ?? null);
    expect(q(".err")!.textContent).toContain("name");
    q<HTMLInputElement>('input[aria-label="Your name"]')!.value = "S";
    click(byText(".askrow button", "Send") ?? null);
    vi.advanceTimersByTime(600);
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

describe("messages tab, closing and memory", () => {
  it("shows an empty state, then the latest message once there is a conversation", () => {
    load().init(CONFIG);
    click(q(".launcher"));
    click(byText(".nav button", "Messages") ?? null);
    expect(q(".empty b")!.textContent).toBe("No messages yet");

    click(q(".empty .btn"));
    type("hello there");
    click(q(".send"));
    click(q(".iconbtn")); // back
    click(byText(".nav button", "Messages") ?? null);
    expect(q(".convo small")!.textContent).toBe("You: hello there");
  });

  it("closes with Escape and returns focus handling to the launcher", () => {
    load().init(CONFIG);
    click(q(".launcher"));
    q(".zk")!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(q(".zk")!.classList.contains("open")).toBe(false);
    expect(q(".launcher")!.getAttribute("aria-label")).toBe("Open chat");
  });

  it("remembers the conversation after a page reload (same tab)", () => {
    load().init(CONFIG);
    click(q(".launcher"));
    openChat();
    type("remember me");
    click(q(".send"));

    document.body.innerHTML = "";
    delete (window as unknown as { ZunkireeChat?: unknown }).ZunkireeChat;
    load().init(CONFIG);
    click(q(".launcher"));
    click(byText(".nav button", "Messages") ?? null);
    expect(q(".convo small")!.textContent).toContain("remember me");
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
    const a = q<HTMLInputElement>(".ask input")!;
    a.value = "Hi";
    a.dispatchEvent(new Event("input", { bubbles: true }));
    click(q(".ask .arrow"));
    expect(root().activeElement).toBe(q('input[aria-label="Your name"]'));
    expect(q<HTMLTextAreaElement>("textarea")!.disabled).toBe(true);
    expect(q<HTMLTextAreaElement>("textarea")!.placeholder).toBe("Share your details to start");
    expect(q<HTMLButtonElement>(".send")!.disabled).toBe(true);
  });

  it("holds a topic message until the details are shared, then sends it once", () => {
    load().init(BEFORE);
    click(q(".launcher"));
    click(byText(".chip", "Visa help") ?? null);

    expect(qa(".m.v")).toHaveLength(0); // nothing sent yet
    expect(q(".card .hold")!.textContent).toContain("send your message");

    fill({ name: "Sneha", phone: "+977 9800000000" });
    submit();

    expect(qa(".m.v").map((m) => m.textContent)).toEqual(["Visa help"]);
    vi.advanceTimersByTime(2000);
    expect(qa(".m.a").pop()!.textContent).toContain("Which country");
    expect(root().textContent).toContain("Details shared");
    expect(q<HTMLTextAreaElement>("textarea")!.disabled).toBe(false);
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

describe("Home: booking card + Ask us anything box", () => {
  const ask = () => q<HTMLInputElement>(".ask input")!;
  const typeAsk = (v: string) => {
    ask().value = v;
    ask().dispatchEvent(new Event("input", { bubbles: true }));
  };
  const enter = () => ask().dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
  const open = (cfg: object = CONFIG) => {
    load().init(cfg);
    click(q(".launcher"));
  };
  it("draws hero, booking card (with chevron), ask box (title, sub, chips, input) and nav, in that order", () => {
    open();
    const order = qa(".hero, .home > .linkrow, .home > .ask, .nav");
    expect(order.map((e) => e.className.split(" ")[0])).toEqual(["hero", "linkrow", "ask", "nav"]);
    expect(q(".linkrow .chev")!.getAttribute("aria-hidden")).toBe("true");
    expect(q(".linkrow .chev svg")).not.toBeNull();
    expect(q(".ask b")!.textContent).toBe("Ask us anything");
    expect(q(".ask .sub")!.textContent).toBe("Pick a popular topic or type your own question");
    expect(qa(".ask .chip").map((c) => c.textContent)).toEqual(["Study in the UK", "Visa help"]);
    expect(ask().placeholder).toBe("Type your question…");
    expect(ask().getAttribute("aria-label")).toBeTruthy();
    expect(ask().maxLength).toBe(2000);
    expect(q(".ask .arrow")!.getAttribute("aria-label")).toBe("Send message");
    expect(q(".start")).toBeNull();
    expect(byText(".sec", "Popular topics")).toBeUndefined();
  });
  it("no booking link: no card, the ask box is still there", () => {
    open({ ...CONFIG, link: null });
    expect(q(".linkrow")).toBeNull();
    expect(q(".ask input")).not.toBeNull();
  });
  it("no topics: the ask box has no chips", () => {
    open({ ...CONFIG, topics: [] });
    expect(q(".ask .chips")).toBeNull();
    expect(q(".ask input")).not.toBeNull();
  });
  it("typing + Enter opens the chat and sends it through the normal send", () => {
    open();
    typeAsk("What are the fees?");
    enter();
    expect(q(".msgs")).not.toBeNull();
    expect(qa(".m.v").map((m) => m.textContent)).toEqual(["What are the fees?"]);
  });
  it("typing + the send button does the same", () => {
    open();
    typeAsk("Hello there");
    expect(q<HTMLButtonElement>(".ask .arrow")!.disabled).toBe(false);
    click(q(".ask .arrow"));
    expect(qa(".m.v").map((m) => m.textContent)).toEqual(["Hello there"]);
  });
  it("empty or spaces-only does nothing and the button looks disabled", () => {
    open();
    expect(q<HTMLButtonElement>(".ask .arrow")!.disabled).toBe(true);
    enter();
    typeAsk("   ");
    expect(q<HTMLButtonElement>(".ask .arrow")!.disabled).toBe(true);
    enter();
    click(q(".ask .arrow"));
    expect(q(".msgs")).toBeNull();
  });
  it("a chip tap still sends its label", () => {
    open();
    click(qa(".ask .chip")[0]);
    expect(qa(".m.v").map((m) => m.textContent)).toEqual(["Study in the UK"]);
  });
  it("the away state shows in the new layout", () => {
    open({ ...CONFIG, online: false });
    expect(q(".team .dot.off")).not.toBeNull();
    expect(q(".team")!.textContent).toContain("Away");
    expect(q(".ask")).not.toBeNull();
  });
  it("an old config that still sets startCard / topicsTitle renders without errors", () => {
    expect(() => open({ ...CONFIG, startCard: { title: "Old", sub: "Old sub" }, topicsTitle: "Old topics" })).not.toThrow();
    expect(q(".ask b")!.textContent).toBe("Ask us anything");
    expect(root().textContent).not.toContain("Old topics");
  });
  it("the details gate still applies: with details required first, the text is held and the form appears", () => {
    open({ ...CONFIG, contact: { when: "before", defaultCountryCode: "+977" } });
    typeAsk("Question first");
    enter();
    expect(q(".card form")).not.toBeNull();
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
