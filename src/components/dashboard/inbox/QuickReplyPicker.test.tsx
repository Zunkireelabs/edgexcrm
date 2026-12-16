// @vitest-environment jsdom
// EDGEX-287: the quick-reply button in the message box. Inserts at the cursor, never sends.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, cleanup, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { MessageThread } from "./MessageThread";

beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn();
  globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const LIST = [
  { id: "q1", title: "Office address", body: "We are at Putalisadak." },
  { id: "q2", title: "Fees", body: "See the fee sheet." },
];
const stubFetch = (list: unknown[] | "fail") =>
  vi.stubGlobal("fetch", vi.fn(async () => (list === "fail" ? { ok: false, status: 500, json: async () => ({}) } : { ok: true, json: async () => ({ data: list }) })));

const conv = (over: Record<string, unknown> = {}) => ({ id: "c1", provider: "messenger", external_contact_id: "x", contact_display_name: "Ram", ...over });
function show(over: { conversation?: Record<string, unknown>; role?: string; messages?: Record<string, unknown>[]; onSend?: () => Promise<boolean | void> } = {}) {
  const onSend = over.onSend ?? vi.fn(async () => true);
  const props = (c: Record<string, unknown>) => ({
    conversation: c, messages: over.messages ?? [], loading: false, hasOlder: false, currentUserId: "me", userRole: over.role ?? "staff",
    onSend, onApproveDraft: vi.fn(), onRetry: vi.fn(),
  });
  const r = render(<MessageThread {...props(over.conversation ?? conv())} />);
  return { onSend, rerenderWith: (c: Record<string, unknown>) => r.rerender(<MessageThread {...props(c)} />) };
}
const box = () => screen.getByPlaceholderText(/Type a message/) as HTMLTextAreaElement;
const openPicker = () => fireEvent.click(screen.getByRole("button", { name: "Quick replies" }));

describe("quick reply picker", () => {
  it("inserts at the cursor, keeps the typed text, and never sends", async () => {
    stubFetch(LIST);
    const { onSend } = show();
    fireEvent.change(box(), { target: { value: "Hello  bye" } });
    box().setSelectionRange(6, 6);
    openPicker();
    fireEvent.click(await screen.findByText("Office address"));
    await waitFor(() => expect(box().value).toBe("Hello We are at Putalisadak. bye"));
    expect(onSend).not.toHaveBeenCalled();
    expect(screen.queryByText("Fees")).toBeNull(); // popover closed
  });
  it("is disabled when the WhatsApp reply window is closed", () => {
    stubFetch(LIST);
    show({ conversation: conv({ provider: "whatsapp" }), messages: [{ id: "m", direction: "inbound", content_text: "hi", created_at: new Date(Date.now() - 30 * 3600_000).toISOString() }] });
    expect(screen.getByRole("button", { name: "Quick replies" })).toBeDisabled();
  });
  it("switching chats closes it and puts nothing in the other chat", async () => {
    stubFetch(LIST);
    const { rerenderWith } = show();
    openPicker();
    await screen.findByText("Fees");
    rerenderWith(conv({ id: "c2" }));
    await waitFor(() => expect(screen.queryByText("Fees")).toBeNull());
    expect(box().value).toBe("");
  });
  it("staff with none: asked to get an admin; no Manage link", async () => {
    stubFetch([]);
    show({ role: "staff" });
    openPicker();
    expect(await screen.findByText(/Ask an admin to add them/)).toBeInTheDocument();
    expect(screen.queryByText("Manage quick replies")).toBeNull();
  });
  it("admin with none: 'Add one' and the Manage link", async () => {
    stubFetch([]);
    show({ role: "admin" });
    openPicker();
    expect(await screen.findByText("Add one")).toBeInTheDocument();
    expect(screen.getByText("Manage quick replies")).toBeInTheDocument();
  });
  it("a failed load says so and offers Try again", async () => {
    stubFetch("fail");
    show();
    openPicker();
    expect(await screen.findByText("Try again")).toBeInTheDocument();
  });
  describe("search", () => {
    const SEARCH = [
      { id: "s1", title: "Office address", body: "We are at Putalisadak, near the main road, open from morning." },
      { id: "s2", title: "Fees", body: "See the fee sheet." },
      { id: "s3", title: "Documents", body: "Fill the form and send the file every evening." }, // f..e..e scattered, no "fee"
    ];
    const search = (q: string) => fireEvent.change(screen.getByPlaceholderText("Search quick replies…"), { target: { value: q } });
    it("shows only replies that really contain the word", async () => {
      stubFetch(SEARCH);
      show();
      openPicker();
      await screen.findByText("Documents");
      search("fee");
      await waitFor(() => expect(screen.queryByText("Documents")).toBeNull());
      expect(screen.getByText("Fees")).toBeInTheDocument();
      expect(screen.queryByText("Office address")).toBeNull();
    });
    it("matches several words in any order and case, and partial words", async () => {
      stubFetch(SEARCH);
      show();
      openPicker();
      await screen.findByText("Documents");
      search("ADDR office");
      await waitFor(() => expect(screen.queryByText("Fees")).toBeNull());
      expect(screen.getByText("Office address")).toBeInTheDocument();
    });
    it("says No match.", async () => {
      stubFetch(SEARCH);
      show();
      openPicker();
      await screen.findByText("Documents");
      search("zzz");
      expect(await screen.findByText("No match.")).toBeInTheDocument();
    });
  });
});
