// @vitest-environment jsdom
// EDGEX-291: what a counselor sees of the AI on a WhatsApp chat: the state, "Give back to AI", the header, the AI label.
import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import { render, screen, fireEvent, cleanup, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";

const toasts = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock("sonner", () => ({ toast: toasts }));

import { WhatsappAiStatus } from "./WhatsappAiStatus";
import { MessageThread } from "./MessageThread";
import { WhatsappAiForm } from "../settings/whatsapp-ai-form";

beforeEach(() => {
  vi.clearAllMocks();
  Element.prototype.scrollIntoView = vi.fn();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const conv = (over: Record<string, unknown> = {}) => ({ id: "c1", provider: "whatsapp", status: "open", ai_autonomy: "off", assigned_to_user_id: "me", assignee_type: "human", inbox_channels: { accept_required: true }, ...over });
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
function stub(allowed: boolean, post: () => Response = () => json({ data: {} })) {
  const f = vi.fn(async (_url: string, init?: RequestInit) => (init?.method === "POST" ? post() : json({ data: { allowed } })));
  vi.stubGlobal("fetch", f);
  return f;
}

describe("WhatsappAiStatus", () => {
  it.each([["autonomous", "AI replying"], ["off", "AI off"], ["suggest", "AI off"]])("%s reads '%s'", (value, label) => {
    stub(false);
    const { container } = render(<WhatsappAiStatus conversation={conv({ ai_autonomy: value })} onChanged={vi.fn()} />);
    expect(container.querySelector("[data-whatsapp-ai-state]")).toHaveTextContent(label);
  });
  it("no button unless the server says it is allowed", async () => {
    const f = stub(false);
    render(<WhatsappAiStatus conversation={conv()} onChanged={vi.fn()} />);
    await waitFor(() => expect(f).toHaveBeenCalled());
    expect(screen.queryByText("Give back to AI")).toBeNull();
  });
  it("asks before it does anything", async () => {
    const f = stub(true);
    render(<WhatsappAiStatus conversation={conv()} onChanged={vi.fn()} />);
    fireEvent.click(await screen.findByRole("button", { name: "Give back to AI" }));
    expect(await screen.findByText("The AI will answer this student again, and you'll stop handling the chat.")).toBeInTheDocument();
    expect(f.mock.calls.some(([, init]) => init?.method === "POST")).toBe(false);
  });
  it("confirmed: it posts and refreshes the chat", async () => {
    const f = stub(true);
    const onChanged = vi.fn();
    render(<WhatsappAiStatus conversation={conv()} onChanged={onChanged} />);
    fireEvent.click(await screen.findByRole("button", { name: "Give back to AI" }));
    fireEvent.click(await screen.findByRole("button", { name: "Give back" }));
    await waitFor(() => expect(onChanged).toHaveBeenCalled());
    expect(f).toHaveBeenCalledWith("/api/v1/inbox/conversations/c1/give-back", { method: "POST" });
  });
  it("refused: the server's reason is shown and the box stays open", async () => {
    stub(true, () => json({ error: { message: "This student typed STOP, so the AI can't answer them until they type START." } }, 409));
    render(<WhatsappAiStatus conversation={conv()} onChanged={vi.fn()} />);
    fireEvent.click(await screen.findByRole("button", { name: "Give back to AI" }));
    fireEvent.click(await screen.findByRole("button", { name: "Give back" }));
    await waitFor(() => expect(toasts.error).toHaveBeenCalledWith("This student typed STOP, so the AI can't answer them until they type START."));
    expect(screen.getByRole("button", { name: "Give back" })).toBeInTheDocument();
  });
  it("another chat is selected: the button goes until the server allows it there", async () => {
    stub(true);
    const { rerender } = render(<WhatsappAiStatus conversation={conv()} onChanged={vi.fn()} />);
    await screen.findByRole("button", { name: "Give back to AI" });
    vi.stubGlobal("fetch", vi.fn(async () => json({ data: { allowed: false } })));
    rerender(<WhatsappAiStatus conversation={conv({ id: "c2" })} onChanged={vi.fn()} />);
    expect(screen.queryByText("Give back to AI")).toBeNull();
  });
});

describe("the thread", () => {
  const show = (conversation: Record<string, unknown>, messages: Record<string, unknown>[] = []) =>
    render(<MessageThread conversation={conversation} messages={messages} loading={false} currentUserId="me" userRole="staff" onSend={vi.fn()} onApproveDraft={vi.fn()} onRetry={vi.fn()} />);
  const unowned = { assigned_to_user_id: null, assignee_type: "unassigned" };
  it("the header says AI is replying on a WhatsApp chat the AI has", () => {
    show(conv({ ...unowned, ai_autonomy: "autonomous" }));
    expect(screen.getByText("AI is replying")).toBeInTheDocument();
    expect(screen.queryByText("Waiting to accept")).toBeNull();
  });
  it("and Waiting to accept once it doesn't", () => {
    show(conv(unowned));
    expect(screen.getByText("Waiting to accept")).toBeInTheDocument();
    expect(screen.queryByText("AI is replying")).toBeNull();
  });
  it("the website chat's header is as it was", () => {
    show(conv({ ...unowned, provider: "chatwoot", ai_autonomy: "autonomous" }));
    expect(screen.getByText("Waiting to accept")).toBeInTheDocument();
  });
  it("an AI message carries the AI label", () => {
    const { container } = show(conv(), [{ id: "m1", direction: "outbound", author_type: "ai_agent", content_text: "The UK student visa fee is GBP 558.", attachments: [], status: "sent", created_at: new Date().toISOString() }]);
    expect(container.querySelector("[data-ai-label]")).toHaveTextContent("AI");
  });
});

describe("an AI answer keeps its lines", () => {
  const answer = "From Admizz's website:\nThe UK student visa fee is GBP 558.\nhttps://admizzeducation.com/answers/uk-student-visa-fee-nepal";
  const bubble = (provider: string) => {
    const { container } = render(<MessageThread conversation={conv({ provider })} messages={[{ id: "m1", direction: "outbound", author_type: "ai_agent", content_text: answer, attachments: [], status: "sent", created_at: new Date().toISOString() }]} loading={false} currentUserId="me" userRole="staff" onSend={vi.fn()} onApproveDraft={vi.fn()} onRetry={vi.fn()} />);
    return Array.from(container.querySelectorAll("div.rounded-2xl")).find((el) => el.textContent === answer)!;
  };
  it("on WhatsApp", () => expect(bubble("whatsapp")).toHaveClass("whitespace-pre-wrap"));
  it("the website chat's bubbles are as they were", () => expect(bubble("chatwoot")).not.toHaveClass("whitespace-pre-wrap"));
});

describe("an AI answer's [title](link) shows as a title link (EDGEX-298)", () => {
  const raw = "See [UK Student Visa Bank Balance from Nepal](https://admizzeducation.com/answers/uk-bank) (checked October 2026) and [bad](javascript:alert(1))";
  const show2 = (author: string) =>
    render(<MessageThread conversation={conv({ provider: "chatwoot" })} messages={[{ id: "m1", direction: "outbound", author_type: author, content_text: raw, attachments: [], status: "sent", created_at: new Date().toISOString() }]} loading={false} currentUserId="me" userRole="staff" onSend={vi.fn()} onApproveDraft={vi.fn()} onRetry={vi.fn()} />).container;
  it("an AI message links the title, opens in a new tab, and keeps the unsafe one as plain text", () => {
    const c = show2("ai_agent");
    const links = c.querySelectorAll("a[href]");
    expect(links).toHaveLength(1);
    expect(links[0]).toHaveAttribute("href", "https://admizzeducation.com/answers/uk-bank");
    expect(links[0]).toHaveAttribute("rel", "noopener noreferrer");
    expect(links[0]).toHaveTextContent("UK Student Visa Bank Balance from Nepal");
    expect(c.textContent).toContain("(checked October 2026)");
    expect(c.textContent).toContain("[bad](javascript:alert(1))");
  });
  it("a person's message is left exactly as typed", () => {
    expect(show2("user").querySelectorAll("a[href]")).toHaveLength(0);
  });
});

describe("WhatsappAiForm", () => {
  const off = { mode: "off" as const, siteId: "", siteHost: "", testNumbers: [] };
  const on = { mode: "test" as const, siteId: "admizz-test", siteHost: "admizzeducation.com", testNumbers: ["9779800000001", "919800000001"] };
  const errText = (json: unknown, fallback: string) => (json as { error?: { message?: string } } | null)?.error?.message ?? fallback;
  it("off shows no site id or numbers", () => {
    render(<WhatsappAiForm channelId="ch1" initial={off} onSaved={vi.fn()} apiErrorText={errText} />);
    expect(screen.queryByLabelText("Site ID")).toBeNull();
  });
  it("test mode shows the saved numbers one per line and sends them as typed", async () => {
    const f = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(async () => json({ data: {} }));
    vi.stubGlobal("fetch", f);
    const onSaved = vi.fn();
    render(<WhatsappAiForm channelId="ch1" initial={on} onSaved={onSaved} apiErrorText={errText} />);
    const box = screen.getByLabelText(/Test numbers/) as HTMLTextAreaElement;
    expect(box.value).toBe("+9779800000001\n+919800000001");
    fireEvent.change(box, { target: { value: "+977 98000 00001\n\n+91 98000 00001" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    expect(JSON.parse(f.mock.calls[0][1]!.body as string)).toEqual({ whatsapp_ai: { mode: "test", siteId: "admizz-test", siteHost: "admizzeducation.com", testNumbers: ["+977 98000 00001", "+91 98000 00001"] } });
  });
  it("a refused save says why and keeps what was typed", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => json({ error: { message: "Turn on 'Counselors must accept' first." } }, 422)));
    render(<WhatsappAiForm channelId="ch1" initial={on} onSaved={vi.fn()} apiErrorText={errText} />);
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(toasts.error).toHaveBeenCalledWith("Turn on 'Counselors must accept' first."));
    expect((screen.getByLabelText("Site ID") as HTMLInputElement).value).toBe("admizz-test");
  });
});
