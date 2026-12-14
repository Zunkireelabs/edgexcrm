// @vitest-environment jsdom
//
// EDGEX-247: a new @mention dings and pops a toast with "View note". Pins: nothing on first load (old
// mentions stay quiet), ding + toast for a mention that arrives later, once per id, never for other types;
// the bell checks every 15s and when the window gets focus.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, cleanup, act } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";

const h = vi.hoisted(() => ({ toast: { info: vi.fn() }, push: vi.fn() }));
vi.mock("sonner", () => ({ toast: h.toast }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: h.push, refresh: vi.fn() }) }));

import { NotificationsDropdown } from "./notifications-dropdown";

type N = { id: string; type: string; title: string; message: string; link: string | null; read_at: string | null; created_at: string };
const mention = (id: string, at: string, over: Partial<N> = {}): N => ({
  id, type: "note.mention", title: "Kamana mentioned you", message: 'on Aaditi Yadav: "call her"', link: "/leads/l1", read_at: null, created_at: at, ...over,
});

let server: N[] = [];
let dings = 0;
let fetches = 0;

beforeEach(() => {
  vi.useFakeTimers();
  server = [];
  dings = 0;
  fetches = 0;
  h.toast.info.mockReset();
  h.push.mockReset();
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
  vi.stubGlobal("fetch", vi.fn(async () => {
    fetches += 1;
    return { ok: true, json: async () => ({ data: { notifications: [...server], unread_count: server.filter((n) => !n.read_at).length } }) };
  }));
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const flush = () => act(async () => { await vi.advanceTimersByTimeAsync(0); });
const tick = () => act(async () => { await vi.advanceTimersByTimeAsync(15_000); });

describe("NotificationsDropdown — new mention alert", () => {
  it("no ding or toast on first load, even with unread mentions already there", async () => {
    server = [mention("old", "2026-12-11T08:00:00Z")];
    render(<NotificationsDropdown />);
    await flush();
    await tick();
    expect(dings).toBe(0);
    expect(h.toast.info).not.toHaveBeenCalled();
  });

  it("a mention that arrives later → ding + toast with 'View note' that opens its link — once per id", async () => {
    server = [mention("old", "2026-12-11T08:00:00Z")];
    render(<NotificationsDropdown />);
    await flush();
    server = [mention("new", "2026-12-11T08:05:00Z"), ...server];
    await tick();
    expect(dings).toBe(1);
    expect(h.toast.info).toHaveBeenCalledTimes(1);
    const [title, opts] = h.toast.info.mock.calls[0] as [string, { description: string; action: { label: string; onClick: () => void } }];
    expect(title).toBe("Kamana mentioned you");
    expect(opts.description).toBe('on Aaditi Yadav: "call her"');
    expect(opts.action.label).toBe("View note");
    opts.action.onClick();
    expect(h.push).toHaveBeenCalledWith("/leads/l1");

    await tick(); // same mention still unread on the next poll
    expect(dings).toBe(1);
    expect(h.toast.info).toHaveBeenCalledTimes(1);
  });

  it("never dings for other notification types, or for a new mention that is already read", async () => {
    render(<NotificationsDropdown />);
    await flush();
    server = [
      mention("lead", "2026-12-11T08:05:00Z", { type: "lead.assigned", title: "New lead assigned" }),
      mention("read", "2026-12-11T08:06:00Z", { read_at: "2026-12-11T08:06:30Z" }),
    ];
    await tick();
    expect(dings).toBe(0);
    expect(h.toast.info).not.toHaveBeenCalled();
  });

  it("checks every 15s and again when the window gets focus", async () => {
    render(<NotificationsDropdown />);
    await flush();
    const afterLoad = fetches;
    await tick();
    expect(fetches).toBe(afterLoad + 1);
    server = [mention("focus", "2026-12-11T08:07:00Z")];
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(fetches).toBe(afterLoad + 2);
    expect(dings).toBe(1);
  });
});
