// @vitest-environment jsdom
// EDGEX-218 part 2e: Accept a waiting website chat from its list row. Same claim route and toasts as the thread's button,
// then that chat opens. Network faked; the fake follows the real claim route's rules.

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, cleanup, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";

const { toast } = vi.hoisted(() => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("sonner", () => ({ toast }));
vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(""),
  useRouter: () => ({ replace: vi.fn(), push: vi.fn(), refresh: vi.fn() }),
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
let convs: Row[];
let calls: { url: string; method: string }[];
let claimStatus: number;

const json = (data: unknown, status = 200) => ({
  ok: status < 400, status, json: async () => (status < 400 ? { data } : { error: { message: (data as Row).message } }),
});

beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn();
  toast.success.mockClear();
  toast.error.mockClear();
  calls = [];
  claimStatus = 200;
  const base = { provider: "chatwoot", channel_id: "ch1", status: "open", assignee_type: "unassigned", assigned_to_user_id: null, lead_id: null, unread_count: 0, last_message_preview: "Hi" };
  convs = [
    { ...base, id: "conv-1", contact_display_name: "Ram Sharma", last_message_at: "2026-11-24T10:00:00Z" },
    { ...base, id: "conv-2", contact_display_name: "Sita Gurung", last_message_at: "2026-11-24T09:00:00Z" },
  ];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: { method?: string }) => {
      const method = init?.method ?? "GET";
      calls.push({ url, method });
      if (url.includes("/handover-targets")) return json([{ user_id: "me", name: "Manish Sah" }]);
      const claim = url.match(/conversations\/([^/]+)\/claim/);
      if (claim && method === "POST") {
        if (claimStatus !== 200) return json({ message: "Bijay is already handling this chat." }, claimStatus);
        convs = convs.map((c) => (c.id === claim[1] ? { ...c, assignee_type: "human", assigned_to_user_id: "me" } : c));
        return json({ owner_id: "me" });
      }
      if (url.includes("/messages")) return json([]);
      if (url.includes("/api/v1/inbox/conversations")) return json(convs);
      return json([]);
    }),
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const show = () => render(<InboxUI tenantId="t" userId="me" userRole="staff" initialChannels={[]} initialConversations={convs} />);
const claims = () => calls.filter((c) => c.method === "POST" && c.url.includes("/claim"));

describe("Inbox: Accept from the list row", () => {
  it("calls the claim route once for that chat, says so, and opens it as yours", async () => {
    show();
    fireEvent.click(await screen.findByRole("button", { name: "Accept chat with Sita Gurung" }));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("You're handling this chat"));
    expect(claims()).toHaveLength(1);
    expect(claims()[0].url).toContain("/api/v1/inbox/conversations/conv-2/claim");
    // the chat is now open, in the reply state, and its row moved out of "Needs you"
    expect(await screen.findByPlaceholderText(/Type a message/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Accept chat with Sita Gurung" })).toBeNull();
    expect(screen.getByRole("button", { name: "Accept chat with Ram Sharma" })).toBeInTheDocument();
  });

  it("if someone was faster, shows the server's message and does not unlock the chat", async () => {
    claimStatus = 409;
    show();
    fireEvent.click(await screen.findByRole("button", { name: "Accept chat with Sita Gurung" }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("Bijay is already handling this chat."));
    expect(claims()).toHaveLength(1);
    expect(screen.queryByPlaceholderText(/Type a message/)).toBeNull();
  });
});
