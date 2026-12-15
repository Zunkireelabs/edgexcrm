// @vitest-environment jsdom
//
// EDGEX-285: education's notification cards under the bell. Fed by the bell's own poll (no second request): the first load shows the
// 3 newest unread silently; later arrivals go on top with ONE ding per poll; closed cards stay closed; an emptied stack or an opened
// panel stops old unread coming back; one website chat rings once; /inbox is quiet for chat messages. No DB, no network.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, cleanup, act, screen, fireEvent, within } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";

const h = vi.hoisted(() => ({ toast: { info: vi.fn() }, push: vi.fn(), path: "/leads" }));
vi.mock("sonner", () => ({ toast: h.toast }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: h.push, refresh: vi.fn() }), usePathname: () => h.path }));

import { NotificationsDropdown } from "./notifications-dropdown";
import { playDing } from "@/lib/ui/ding";

type N = { id: string; type: string; title: string; message: string; link: string | null; read_at: string | null; created_at: string };
const base = Date.now();
const iso = (offsetMin: number) => new Date(base + offsetMin * 60_000).toISOString();
const n = (id: string, offsetMin: number, over: Partial<N> = {}): N => ({
  id, type: "lead.assigned", title: `Title ${id}`, message: `Message ${id}`, link: `/leads/${id}`, read_at: null, created_at: iso(offsetMin), ...over,
});

let server: N[] = [];
let dings = 0;
let reads: string[] = [];
let slot: HTMLElement;
const stackProps = () => ({ slot, tenantId: "t1", userId: "u1" });

beforeEach(() => {
  vi.useFakeTimers();
  server = [];
  dings = 0;
  reads = [];
  h.path = "/leads";
  h.toast.info.mockReset();
  h.push.mockReset();
  window.localStorage.clear();
  slot = document.createElement("div");
  document.body.appendChild(slot);
  class FakeAudio {
    currentTime = 0;
    destination = {};
    constructor() { dings += 1; }
    resume() { return Promise.resolve(); }
    close() { return Promise.resolve(); }
    createOscillator() { return { type: "", frequency: { value: 0 }, connect() {}, start() {}, stop() {} }; }
    createGain() { return { gain: { setValueAtTime() {}, exponentialRampToValueAtTime() {} }, connect() {} }; }
  }
  // @ts-expect-error test double
  window.AudioContext = FakeAudio;
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: { method?: string }) => {
    if (init?.method === "POST") {
      const m = /notifications\/([^/]+)\/read/.exec(url);
      if (m) {
        reads.push(m[1]);
        server = server.map((x) => (x.id === m[1] ? { ...x, read_at: iso(0) } : x));
      }
      return { ok: true, json: async () => ({}) };
    }
    return { ok: true, json: async () => ({ data: { notifications: [...server], unread_count: server.filter((x) => !x.read_at).length } }) };
  }));
});
afterEach(() => {
  cleanup();
  slot.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const flush = () => act(async () => { await vi.advanceTimersByTimeAsync(0); });
const poll = () => act(async () => { await vi.advanceTimersByTimeAsync(15_000); });
const mount = async () => { const r = render(<NotificationsDropdown stack={stackProps()} />); await flush(); return r; };
const cards = () => within(slot).queryAllByTestId("notification-card");
const front = () => cards().find((c) => c.getAttribute("data-depth") === "0");

describe("notification cards (education)", () => {
  it("first load: the 3 newest unread, no sound", async () => {
    server = [n("a", 1), n("b", 2), n("c", 3), n("d", 4), n("old", -500, { read_at: iso(-400) })];
    await mount();
    expect(cards().map((c) => c.textContent)).toEqual([expect.stringContaining("Title d"), expect.stringContaining("Title c"), expect.stringContaining("Title b")]);
    expect(dings).toBe(0);
    await poll();
    expect(dings).toBe(0);
  });

  it("3 arriving together: one ding, newest on top, capped at 3", async () => {
    server = [n("old", -10)];
    await mount();
    server = [n("x", 1), n("y", 2), n("z", 3), n("w", 4), ...server];
    await poll();
    expect(dings).toBe(1);
    expect(cards()).toHaveLength(3);
    expect(front()).toHaveTextContent("Title w");
  });

  it("any type dings, mentions included, and a mention shows no toast", async () => {
    await mount();
    server = [n("t1", 1, { type: "task.assigned", title: "New task", link: "/tasks/1" })];
    await poll();
    expect(dings).toBe(1);
    server = [n("m1", 2, { type: "note.mention", title: "Kamana mentioned you", link: "/leads/l9" }), ...server];
    await poll();
    expect(dings).toBe(2);
    expect(front()).toHaveTextContent("Kamana mentioned you");
    expect(h.toast.info).not.toHaveBeenCalled();
  });

  it("several for the same link are one card, the newest", async () => {
    server = [n("p", 1, { link: "/leads/same", title: "First" }), n("q", 2, { link: "/leads/same", title: "Second" }), n("r", 3, { link: "/leads/other" })];
    await mount();
    expect(cards()).toHaveLength(2);
    expect(cards().map((c) => c.textContent).join()).not.toContain("First");
    server = [n("s", 4, { link: "/leads/same", title: "Third" }), ...server];
    await poll();
    expect(cards()).toHaveLength(2);
    expect(front()).toHaveTextContent("Third");
  });

  it("✕ closes that card and the next moves up; it stays unread in the bell", async () => {
    server = [n("a", 1), n("b", 2)];
    await mount();
    fireEvent.click(within(front()!).getByLabelText("Close notification"));
    expect(cards()).toHaveLength(1);
    expect(front()).toHaveTextContent("Title a");
    expect(reads).toEqual([]);
    expect(screen.getByRole("button", { name: /1 unread|2 unread/ })).toBeInTheDocument();
  });

  it("a closed card stays closed after a refresh (remount)", async () => {
    server = [n("a", 1), n("b", 2)];
    const first = await mount();
    fireEvent.click(within(front()!).getByLabelText("Close notification")); // closes b
    first.unmount();
    await mount();
    expect(cards().map((c) => c.textContent)).toEqual([expect.stringContaining("Title a")]);
  });

  it("an emptied stack does not refill from old unread after a refresh; only newer ones appear", async () => {
    server = [n("a", -3), n("b", -2)];
    const first = await mount();
    fireEvent.click(within(front()!).getByLabelText("Close notification"));
    fireEvent.click(within(front()!).getByLabelText("Close notification"));
    expect(cards()).toHaveLength(0);
    first.unmount();
    server = [n("a", -3), n("b", -2), n("older-unread", -600)];
    await vi.advanceTimersByTimeAsync(1000);
    await mount();
    expect(cards()).toHaveLength(0);
    server = [n("fresh", 5), ...server];
    await poll();
    expect(cards()).toHaveLength(1);
    expect(front()).toHaveTextContent("Title fresh");
  });

  it("clicking the card marks it read and opens its link; with no link it only marks read and has no button", async () => {
    server = [n("a", 1), n("nolink", 2, { link: null, title: "No link" })];
    await mount();
    expect(within(front()!).queryByRole("button", { name: "View lead" })).toBeNull(); // no link: no button
    await act(async () => { fireEvent.click(within(front()!).getByText("No link")); await vi.advanceTimersByTimeAsync(0); });
    expect(reads).toEqual(["nolink"]);
    expect(h.push).not.toHaveBeenCalled();
    await act(async () => { fireEvent.click(within(front()!).getByRole("button", { name: "View lead" })); await vi.advanceTimersByTimeAsync(0); });
    expect(reads).toEqual(["nolink", "a"]);
    expect(h.push).toHaveBeenCalledWith("/leads/a");
    expect(cards()).toHaveLength(0);
  });

  it("read elsewhere: the card goes at the next poll", async () => {
    server = [n("a", 1), n("b", 2)];
    await mount();
    server = server.map((x) => (x.id === "b" ? { ...x, read_at: iso(3) } : x));
    await poll();
    expect(cards()).toHaveLength(1);
    expect(front()).toHaveTextContent("Title a");
  });

  it("only the front card can be focused (the ones behind are inert)", async () => {
    server = [n("a", 1), n("b", 2), n("c", 3)];
    await mount();
    expect(cards().map((c) => c.hasAttribute("inert"))).toEqual([false, true, true]);
    expect(slot.querySelector('[role="status"]')).toHaveAttribute("aria-live", "polite");
  });

  it("panel open: no cards, a new notification still dings, and old unread do not return after it closes", async () => {
    server = [n("a", -5)];
    await mount();
    expect(cards()).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: /Notifications/ }));
    await flush();
    expect(cards()).toHaveLength(0);
    server = [n("new", 5), ...server];
    await poll();
    expect(cards()).toHaveLength(0);
    expect(dings).toBe(1);
    fireEvent.click(screen.getByLabelText("Close notifications"));
    await flush();
    expect(cards()).toHaveLength(0);
  });
});

describe("website chat: no double ringing (education)", () => {
  const chat = (id: string, conv: string, over: Partial<N> = {}) =>
    n(id, 1, { type: "inbox.message_received", title: "New message", link: `/inbox?conversation=${conv}`, ...over });

  it("the pop-up rang first: the bell's card shows but does not ring again", async () => {
    await mount();
    playDing(["conv-a"], "chat-popup");
    expect(dings).toBe(1);
    server = [chat("m1", "conv-a")];
    await poll();
    expect(dings).toBe(1);
    expect(cards()).toHaveLength(1);
  });

  it("the bell rang first: the pop-up then stays quiet", async () => {
    await mount();
    server = [chat("m2", "conv-b")];
    await poll();
    expect(dings).toBe(1);
    playDing(["conv-b"], "chat-popup");
    expect(dings).toBe(1);
  });

  it("a muted chat sound keeps the bell's chat message silent; the card still shows; other types still ring", async () => {
    window.localStorage.setItem("edgex:chat-sound-muted", "1");
    await mount();
    server = [chat("m3", "conv-c")];
    await poll();
    expect(dings).toBe(0);
    expect(cards()).toHaveLength(1);
    server = [n("t", 2, { type: "task.assigned", link: "/tasks/9" }), ...server];
    await poll();
    expect(dings).toBe(1);
  });

  it("on /inbox with the tab visible: no card and no ding for chat messages; other types are normal", async () => {
    h.path = "/inbox";
    await mount();
    server = [chat("m4", "conv-d")];
    await poll();
    expect(dings).toBe(0);
    expect(cards()).toHaveLength(0);
    server = [n("t2", 2, { type: "task.assigned", link: "/tasks/10" }), ...server];
    await poll();
    expect(dings).toBe(1);
    expect(cards()).toHaveLength(1);
  });
});

describe("other industries", () => {
  it("without the stack prop nothing is rendered in the slot and the mention toast + ding stay", async () => {
    server = [];
    render(<NotificationsDropdown />);
    await flush();
    server = [n("m", 2, { type: "note.mention", title: "Kamana mentioned you", link: "/leads/l1" })];
    await poll();
    expect(cards()).toHaveLength(0);
    expect(dings).toBe(1);
    expect(h.toast.info).toHaveBeenCalledTimes(1);
  });
});
