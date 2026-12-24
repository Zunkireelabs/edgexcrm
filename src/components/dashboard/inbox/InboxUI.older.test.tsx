// @vitest-environment jsdom
//
// EDGEX-266: a chat opens on its newest 50 messages; "Load older messages" pages back with before=<oldest created_at>,
// never duplicates a row, stops when a page brings nothing new, and drops a page that lands after a chat switch.

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, cleanup, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";

const h = vi.hoisted(() => ({
  toast: { success: vi.fn(), error: vi.fn() },
  router: { replace: () => {}, push: () => {}, refresh: () => {} }, // stable, like Next's, so the deep-link effect runs once
  params: new URLSearchParams("conversation=conv-1"),
}));
vi.mock("sonner", () => ({ toast: h.toast }));
vi.mock("next/navigation", () => ({
  useSearchParams: () => h.params,
  useRouter: () => h.router,
  usePathname: () => "/inbox",
}));
vi.mock("@/lib/supabase/client", () => ({
  createClient: () => {
    const ch = { on: () => ch, subscribe: () => ch };
    return { realtime: { setAuth: async () => {} }, channel: () => ch, removeChannel: () => {} };
  },
}));

import { InboxUI } from "./InboxUI";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Row = Record<string, any>;
const ok = (data: unknown) => ({ ok: true, status: 200, json: async () => ({ data }) });

const convRow = (id: string, name: string): Row => ({
  id, provider: "chatwoot", channel_id: "ch1", external_contact_id: id, contact_display_name: name, last_message_preview: "",
  last_message_at: "2026-12-01T00:00:00Z", unread_count: 0, status: "open", assignee_type: "human", assigned_to_user_id: "me", lead_id: null,
});
const CONVS = [convRow("conv-1", "Ram Sharma"), convRow("conv-2", "Sita Rai")];
const msg = (conv: string, n: number): Row => ({
  id: `${conv}-m${n}`, conversation_id: conv, direction: "inbound", author_type: "customer", content_text: `${conv} message ${n}`,
  attachments: [], status: "received", created_at: new Date(Date.UTC(2026, 11, 1) + n * 60_000).toISOString(),
});
const range = (conv: string, from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => msg(conv, from + i));

let olderPage: () => Promise<unknown>;
let msgUrls: string[];

beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn();
  h.toast.error.mockClear();
  msgUrls = [];
  olderPage = async () => ok(range("conv-1", 1, 50));
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      if (url.includes("/handover-targets")) return ok([]);
      const m = url.match(/conversations\/(conv-\d)\/messages(\?.*)?$/);
      if (m) {
        msgUrls.push(url);
        if (m[2]?.includes("before=")) return olderPage();
        return ok(range(m[1], 51, 100)); // newest 50
      }
      if (url.includes("/api/v1/inbox/conversations")) return ok(CONVS);
      return ok([]);
    }),
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const show = () => render(<InboxUI tenantId="t" userId="me" userRole="admin" initialChannels={[]} initialConversations={CONVS} />);
const loadOlderBtn = () => screen.findByRole("button", { name: "Load older messages" });
const count = (re: RegExp) => screen.queryAllByText(re).length;

describe("InboxUI — Load older messages", () => {
  it("a first load of 50 offers older messages; clicking sends before=<oldest created_at> and adds them on top", async () => {
    show();
    fireEvent.click(await loadOlderBtn());
    await screen.findByText("conv-1 message 1");
    expect(msgUrls.at(-1)).toContain(`before=${encodeURIComponent(msg("conv-1", 51).created_at)}`);
    expect(msgUrls.at(-1)).toContain("limit=50");
    expect(count(/^conv-1 message \d+$/)).toBe(100);
  });

  it("rows the page repeats (inclusive cursor) are not duplicated", async () => {
    olderPage = async () => ok(range("conv-1", 2, 51)); // m51 is already on screen
    show();
    fireEvent.click(await loadOlderBtn());
    await screen.findByText("conv-1 message 2");
    expect(count(/^conv-1 message 51$/)).toBe(1);
    expect(count(/^conv-1 message \d+$/)).toBe(99);
  });

  it("a full page with nothing new hides the button (no loop on a tie)", async () => {
    olderPage = async () => ok(range("conv-1", 51, 100));
    show();
    fireEvent.click(await loadOlderBtn());
    await waitFor(() => expect(screen.queryByRole("button", { name: /Load older messages|Loading…/ })).toBeNull());
  });

  it("a short page (fewer than 50) means the start of the chat: the button goes", async () => {
    olderPage = async () => ok(range("conv-1", 31, 50));
    show();
    fireEvent.click(await loadOlderBtn());
    await screen.findByText("conv-1 message 31");
    expect(screen.queryByRole("button", { name: "Load older messages" })).toBeNull();
  });

  it("a failed load says so and keeps the button", async () => {
    olderPage = async () => ({ ok: false, status: 500, json: async () => ({}) });
    show();
    fireEvent.click(await loadOlderBtn());
    await waitFor(() => expect(h.toast.error).toHaveBeenCalledWith("Couldn't load older messages"));
    expect(await loadOlderBtn()).not.toBeDisabled();
  });

  it("switching chats while older messages load drops that page", async () => {
    let release: (v: unknown) => void = () => {};
    olderPage = () => new Promise((r) => (release = r));
    show();
    fireEvent.click(await loadOlderBtn());
    fireEvent.click(screen.getByText("Sita Rai"));
    await screen.findByText("conv-2 message 100");
    release(ok(range("conv-1", 1, 50)));
    await new Promise((r) => setTimeout(r, 20));
    expect(count(/^conv-1 message/)).toBe(0);
    expect(count(/^conv-2 message \d+$/)).toBe(50);
  });
});
