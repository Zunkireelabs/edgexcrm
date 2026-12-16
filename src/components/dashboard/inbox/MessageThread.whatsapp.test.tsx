// @vitest-environment jsdom
//
// EDGEX-264: a failed WhatsApp message says why (and offers Retry only when it can work), and past the 24-hour
// reply window the composer explains why it's closed. The website chat (chatwoot) never shows either.

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, cleanup, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { MessageThread } from "./MessageThread";

beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn();
});
afterEach(cleanup);

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Row = Record<string, any>;
const HOUR = 3600 * 1000;
const ago = (ms: number) => new Date(Date.now() - ms).toISOString();

const conv = (over: Row = {}): Row => ({ id: "conv-1", provider: "whatsapp", external_contact_id: "977", contact_display_name: "Ram", ...over });
const inbound = (msAgo: number, over: Row = {}): Row => ({
  id: `in-${msAgo}`, direction: "inbound", author_type: "customer", content_text: "Hello", attachments: [], status: "received", created_at: ago(msAgo), ...over,
});
const failed = (over: Row = {}): Row => ({
  id: "f1", direction: "outbound", author_type: "human_agent", content_text: "Our reply", attachments: [], status: "failed",
  error: "[131000] WhatsApp had a temporary problem. Retry in a moment.", created_at: ago(HOUR / 2), ...over,
});

function show(messages: Row[], conversation: Row = conv(), onRetry = vi.fn(async () => {}), onSend = vi.fn(async () => true as boolean | void), hasOlder = false) {
  render(
    <MessageThread conversation={conversation} messages={messages} loading={false} hasOlder={hasOlder} currentUserId="me" userRole="staff" onSend={onSend} onApproveDraft={vi.fn()} onRetry={onRetry} />,
  );
  return { onRetry, onSend };
}
const composer = () => screen.getByPlaceholderText(/Type a message/) as HTMLTextAreaElement;

describe("failed outbound bubble", () => {
  it("shows the reason without the [code] prefix, and Retry for a retryable WhatsApp text message", async () => {
    const { onRetry } = show([inbound(HOUR), failed()]);
    expect(screen.getByText("WhatsApp had a temporary problem. Retry in a moment.")).toBeInTheDocument();
    expect(screen.queryByText(/\[131000\]/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(onRetry).toHaveBeenCalledWith("f1"));
  });

  it("Retry is disabled while its request runs (no double send)", async () => {
    let release: () => void = () => {};
    const onRetry = vi.fn(() => new Promise<void>((r) => (release = r)));
    show([inbound(HOUR), failed()], conv(), onRetry);
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    const busy = screen.getByRole("button", { name: "Retrying…" });
    expect(busy).toBeDisabled();
    fireEvent.click(busy);
    expect(onRetry).toHaveBeenCalledTimes(1);
    release();
    await waitFor(() => expect(screen.getByRole("button", { name: "Retry" })).not.toBeDisabled());
  });

  it("no Retry for a non-retryable code, for a message with a file, or on another channel", () => {
    show([inbound(HOUR), failed({ error: "[131026] WhatsApp couldn't deliver to this number (not on WhatsApp, or can't receive messages)." })]);
    expect(screen.getByText(/couldn't deliver to this number/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
    cleanup();

    show([inbound(HOUR), failed({ attachments: [{ type: "document", filename: "a.pdf", mime_type: "application/pdf", error: "not sent" }] })]);
    expect(screen.getByText("File not sent: a.pdf")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
    cleanup();

    show([inbound(HOUR), failed()], conv({ provider: "chatwoot", assignee_type: "human", assigned_to_user_id: "me" }));
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
  });
});

describe("24-hour reply window banner", () => {
  it("WhatsApp, last student message over 24 h ago: banner with the close time, composer disabled", () => {
    show([inbound(30 * HOUR)]);
    expect(screen.getByText(/The 24-hour reply window closed on .+\. WhatsApp only allows approved templates now\. Send an approved template to restart the chat\./)).toBeInTheDocument();
    expect(composer()).toBeDisabled();
  });

  it("WhatsApp, the student never messaged: the start-a-chat banner", () => {
    show([]);
    expect(screen.getByText("The student hasn't messaged yet. WhatsApp only allows approved templates to start a chat.")).toBeInTheDocument();
    expect(composer()).toBeDisabled();
  });

  it("WhatsApp inside the window: no banner, composer enabled", () => {
    show([inbound(2 * HOUR)]);
    expect(screen.queryByText(/reply window closed/)).toBeNull();
    expect(composer()).not.toBeDisabled();
  });

  it("the conversation's own last inbound time counts (a long chat whose newest message isn't loaded)", () => {
    show([inbound(30 * HOUR)], conv({ last_message_direction: "inbound", last_message_at: ago(HOUR) }));
    expect(screen.queryByText(/reply window closed/)).toBeNull();
  });

  // EDGEX-266: the loaded rows are the chat's newest, so a loaded inbound is the latest one.
  const outbound50 = () => Array.from({ length: 50 }, (_, i) => failed({ id: `out-${i}`, status: "sent", error: null, created_at: ago(HOUR - i) }));

  it("never locks on a guess: newest 50 loaded, no inbound among them, older pages exist → no banner", () => {
    show(outbound50(), conv(), undefined, undefined, true);
    expect(screen.queryByText(/hasn't messaged yet|reply window closed/)).toBeNull();
    expect(composer()).not.toBeDisabled();
  });

  it("newest 50 loaded, no inbound, nothing older → the hasn't-messaged-yet banner", () => {
    show(outbound50(), conv(), undefined, undefined, false);
    expect(screen.getByText(/The student hasn't messaged yet/)).toBeInTheDocument();
  });

  it("50 rows loaded holding an inbound older than 24 h → closed banner, even with older pages", () => {
    const rows = [inbound(40 * HOUR), ...Array.from({ length: 49 }, (_, i) => failed({ id: `out-${i}`, status: "sent", error: null, created_at: ago(39 * HOUR - i) }))];
    show(rows, conv(), undefined, undefined, true);
    expect(screen.getByText(/The 24-hour reply window closed on/)).toBeInTheDocument();
  });

  it("the website chat (chatwoot) never shows the banner", () => {
    show([inbound(30 * HOUR)], conv({ provider: "chatwoot", assignee_type: "human", assigned_to_user_id: "me" }));
    expect(screen.queryByText(/reply window closed/)).toBeNull();
    expect(composer()).not.toBeDisabled();
  });
});

describe("a send that didn't go out gives the typed text back", () => {
  it("onSend resolving false puts the text back in the box", async () => {
    const onSend = vi.fn(async () => false as boolean | void);
    show([inbound(HOUR)], conv(), vi.fn(async () => {}), onSend);
    fireEvent.change(composer(), { target: { value: "Your visa documents" } });
    fireEvent.keyDown(composer(), { key: "Enter" });
    await waitFor(() => expect(onSend).toHaveBeenCalled());
    await waitFor(() => expect(composer().value).toBe("Your visa documents"));
  });
});

describe("Send a template (EDGEX-272)", () => {
  const withTemplates = (messages: Row[], conversation: Row = conv()) => {
    const onSendTemplate = vi.fn(async () => true);
    render(
      <MessageThread conversation={conversation} messages={messages} loading={false} currentUserId="me" userRole="staff" onSend={vi.fn()} onApproveDraft={vi.fn()} onSendTemplate={onSendTemplate} />,
    );
    return onSendTemplate;
  };

  it("the closed-window banner has the new wording and a Send a template button that opens the picker", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, json: async () => ({ data: { templates: [], unsupportedCount: 0 } }) })));
    withTemplates([inbound(30 * HOUR)]);
    expect(screen.getByText(/Send an approved template to restart the chat\./)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Send a template" }));
    expect(await screen.findByText("No approved templates. Create one in WhatsApp Manager.")).toBeInTheDocument();
    vi.unstubAllGlobals();
  });

  it("the hasn't-messaged-yet banner also offers the button", () => {
    withTemplates([]);
    expect(screen.getByRole("button", { name: "Send a template" })).toBeInTheDocument();
  });

  it("no button inside the window, and none on the website chat", () => {
    withTemplates([inbound(2 * HOUR)]);
    expect(screen.queryByRole("button", { name: "Send a template" })).toBeNull();
    cleanup();
    withTemplates([inbound(30 * HOUR)], conv({ provider: "chatwoot", assignee_type: "human", assigned_to_user_id: "me" }));
    expect(screen.queryByRole("button", { name: "Send a template" })).toBeNull();
  });
});

describe("thread header (EDGEX-276)", () => {
  it("shows just 'WhatsApp' for a BSUID-only chat, and the number when there is one", () => {
    show([], conv({ external_contact_id: "NP.1763000000000000001", contact_phone: null }));
    expect(screen.queryByText(/NP\.1763/)).toBeNull();
    cleanup();
    show([], conv({ external_contact_id: "9779812345678", contact_phone: "+9779812345678" }));
    expect(screen.getByText(/9779812345678/)).toBeInTheDocument();
  });
});
