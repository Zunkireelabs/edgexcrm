// @vitest-environment jsdom
//
// EDGEX-264: a reply that wasn't sent always says why (toast with the server's plain words); a 502 also refreshes
// the thread so the failed bubble shows; Retry posts retry_message_id.

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, cleanup, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";

const h = vi.hoisted(() => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("sonner", () => ({ toast: h.toast }));
vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams("conversation=conv-1"),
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

let postResponse: { status: number; body: unknown };
let posts: Row[];
let messageGets: number;
let messages: Row[];

const conv: Row = {
  id: "conv-1", provider: "whatsapp", channel_id: "ch1", external_contact_id: "977", contact_display_name: "Ram Sharma",
  last_message_preview: "Hi", last_message_at: new Date().toISOString(), unread_count: 0, status: "open",
  assignee_type: "unassigned", assigned_to_user_id: null, lead_id: null,
};

beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn();
  h.toast.error.mockClear();
  posts = [];
  messageGets = 0;
  messages = [
    { id: "in1", direction: "inbound", author_type: "customer", content_text: "Hi there", attachments: [], status: "received", created_at: new Date(Date.now() - 3600_000).toISOString() },
  ];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      const json = (status: number, body: unknown) => ({ ok: status < 300, status, json: async () => body });
      if (url.includes("/messages") && init?.method === "POST") {
        posts.push(typeof init.body === "string" ? JSON.parse(init.body) : { form: true });
        return json(postResponse.status, postResponse.body);
      }
      if (url.includes("/messages")) {
        messageGets += 1;
        return json(200, { data: messages });
      }
      if (url.includes("/api/v1/inbox/conversations")) return json(200, { data: [conv] });
      return json(200, { data: [] });
    }),
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const show = () => render(<InboxUI tenantId="t" userId="me" userRole="staff" initialChannels={[]} initialConversations={[conv]} />);
const composer = () => screen.getByPlaceholderText(/Type a message/) as HTMLTextAreaElement;
async function send(text: string) {
  await screen.findByText("Hi there");
  fireEvent.change(composer(), { target: { value: text } });
  fireEvent.keyDown(composer(), { key: "Enter" });
}

describe("Inbox send errors", () => {
  it("422 (window closed) → a toast with the server's words, and the typed text comes back", async () => {
    postResponse = { status: 422, body: { error: { code: "OUTSIDE_SESSION_WINDOW", message: "The 24-hour reply window closed on Dec 12, 2:45 PM. WhatsApp only allows an approved template now." } } };
    show();
    await send("late reply");
    await waitFor(() => expect(h.toast.error).toHaveBeenCalledWith("The 24-hour reply window closed on Dec 12, 2:45 PM. WhatsApp only allows an approved template now."));
    await waitFor(() => expect(composer().value).toBe("late reply"));
  });

  it("502 (send failed) → a toast with the reason, and the thread refreshes to show the failed bubble", async () => {
    postResponse = { status: 502, body: { error: { code: "SEND_FAILED", message: "Sending too fast. Wait a moment and retry.", details: { messageId: "m9", retryable: true } } } };
    show();
    await screen.findByText("Hi there");
    const before = messageGets;
    await send("hello");
    await waitFor(() => expect(h.toast.error).toHaveBeenCalledWith("Sending too fast. Wait a moment and retry."));
    await waitFor(() => expect(messageGets).toBeGreaterThan(before));
  });

  it("an error with no message → 'Message not sent'", async () => {
    postResponse = { status: 500, body: null };
    show();
    await send("hello");
    await waitFor(() => expect(h.toast.error).toHaveBeenCalledWith("Message not sent"));
  });

  it("Retry posts retry_message_id; a refused retry (409) says why", async () => {
    messages = [
      ...messages,
      { id: "f1", direction: "outbound", author_type: "human_agent", content_text: "Our reply", attachments: [], status: "failed", error: "[131000] WhatsApp had a temporary problem. Retry in a moment.", created_at: new Date().toISOString() },
    ];
    postResponse = { status: 409, body: { error: { code: "RETRY_NOT_ALLOWED", message: "This message can't be retried." } } };
    show();
    fireEvent.click(await screen.findByRole("button", { name: "Retry" }));
    await waitFor(() => expect(posts).toContainEqual({ retry_message_id: "f1" }));
    await waitFor(() => expect(h.toast.error).toHaveBeenCalledWith("This message can't be retried."));
  });

  it("a successful send never toasts an error", async () => {
    postResponse = { status: 200, body: { data: { messageId: "m1", status: "sent" } } };
    show();
    await send("hello");
    await waitFor(() => expect(posts).toHaveLength(1));
    expect(h.toast.error).not.toHaveBeenCalled();
  });
});
