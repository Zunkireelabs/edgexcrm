// @vitest-environment jsdom

// EDGEX-183: attaching the lead's saved documents in the compose dialog.

import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor, cleanup, within } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { ComposeEmailDialog } from "./compose-email-dialog";
import { attachmentSummary, formatBytes } from "./attach-documents-picker";
import type { EmailThread } from "../hooks/use-email-threads";

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("./tiptap-editor", () => ({
  TipTapEditor: ({ value, onChange }: { value: string; onChange: (v: string) => void }) => (
    <textarea data-testid="body" value={value} onChange={(e) => onChange(e.target.value)} />
  ),
}));

const GMAIL = { id: "11111111-1111-1111-1111-111111111111", email: "m@gmail.com", display_name: "M", provider: "gmail", created_at: "x", health: "ok", last_synced_at: null, last_error: null };
const MB = 1024 * 1024;
const DOCS = [
  { id: "d1", name: "Offer letter", original_filename: "offer.pdf", document_type: "offer_letter", file_size: 1.4 * MB, current_version_id: "v1" },
  { id: "d2", name: "Passport", original_filename: "passport.jpg", document_type: "passport", file_size: 8 * MB, current_version_id: "v2" },
  { id: "d3", name: "Transcript", original_filename: "transcript.pdf", document_type: "transcript", file_size: 9 * MB, current_version_id: "v3" },
];

// Radix Select needs a few browser APIs jsdom does not have.
beforeAll(() => {
  const proto = Element.prototype as unknown as Record<string, unknown>;
  proto.hasPointerCapture ??= () => false;
  proto.setPointerCapture ??= () => {};
  proto.releasePointerCapture ??= () => {};
  proto.scrollIntoView ??= () => {};
});

let company: unknown = null;
let sendBodies: Record<string, unknown>[] = [];
let docs = DOCS;

beforeEach(() => {
  sendBodies = [];
  docs = DOCS;
  company = null;
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: { body?: string }) => {
    if (url.includes("/email/company-sender")) return { ok: true, json: async () => ({ data: company }) };
    if (url.includes("/email/inboxes")) return { ok: true, json: async () => ({ data: [GMAIL] }) };
    if (url.includes("/leads/lead-1/documents")) return { ok: true, json: async () => ({ data: { documents: docs } }) };
    if (url.includes("/email/send")) {
      sendBodies.push(JSON.parse(init!.body as string));
      return { ok: true, json: async () => ({ data: { thread_id: "t", email_id: "e" } }) };
    }
    return { ok: false, json: async () => ({}) };
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

function renderDialog(props: Partial<React.ComponentProps<typeof ComposeEmailDialog>> = {}) {
  return render(<ComposeEmailDialog open onOpenChange={() => {}} defaultTo="s@x.com" defaultSubject="Offer" leadId="lead-1" onSent={() => {}} {...props} />);
}
async function ready() { await waitFor(() => expect(screen.getByRole("button", { name: "Send" })).toBeInTheDocument()); }
async function openPicker() {
  fireEvent.click(await screen.findByRole("button", { name: /Attach/ }));
  fireEvent.click(await screen.findByRole("menuitem", { name: "From EdgeX" }));
  await screen.findByRole("group", { name: "Attach documents" });
  await screen.findByLabelText("offer.pdf");
}

describe("helpers", () => {
  it("formats sizes and summarises", () => {
    expect(formatBytes(500)).toBe("500 B");
    expect(formatBytes(2048)).toBe("2 KB");
    expect(formatBytes(1.4 * MB)).toBe("1.4 MB");
    const s = attachmentSummary([{ id: "a", name: "a", document_type: "x", file_size: 1 * MB }, { id: "b", name: "b", document_type: "x", file_size: 0.4 * MB }]);
    expect(s.label).toBe("2 files · 1.4 MB of 15 MB");
    expect(s.tooBig).toBe(false);
    expect(attachmentSummary([{ id: "a", name: "a", document_type: "x", file_size: 16 * MB }]).tooBig).toBe(true);
  });
});

describe("ComposeEmailDialog attachments", () => {
  it("without a lead id Attach offers only 'From computer' (no EdgeX documents)", async () => {
    renderDialog({ leadId: undefined });
    await ready();
    fireEvent.click(screen.getByRole("button", { name: /Attach/ }));
    expect(screen.getByRole("menuitem", { name: "From computer" })).toBeInTheDocument();
    expect(screen.queryByRole("menuitem", { name: "From EdgeX" })).toBeNull();
  });

  it("picker lists the lead's documents; select -> chip + size line; deselect removes it", async () => {
    renderDialog();
    await ready();
    await openPicker();
    expect(screen.getByLabelText("passport.jpg")).toBeInTheDocument();
    fireEvent.click(screen.getByLabelText("offer.pdf"));
    const chips = screen.getByTestId("attachment-chips");
    expect(within(chips).getByText("offer.pdf")).toBeInTheDocument();
    expect(screen.getByTestId("attachment-summary")).toHaveTextContent("1 file · 1.4 MB of 15 MB");
    fireEvent.click(screen.getByLabelText("passport.jpg"));
    expect(screen.getByTestId("attachment-summary")).toHaveTextContent("2 files · 9.4 MB of 15 MB");
    fireEvent.click(screen.getByLabelText("offer.pdf")); // deselect in the list
    expect(screen.getByTestId("attachment-summary")).toHaveTextContent("1 file · 8.0 MB of 15 MB");
  });

  it("the chip's x removes the file", async () => {
    renderDialog();
    await ready();
    await openPicker();
    fireEvent.click(screen.getByLabelText("offer.pdf"));
    fireEvent.click(screen.getByRole("button", { name: "Remove offer.pdf" }));
    expect(screen.queryByTestId("attachment-chips")).toBeNull();
  });

  it("a file that would pass 15 MB can't be added and the reason is shown", async () => {
    renderDialog();
    await ready();
    await openPicker();
    fireEvent.click(screen.getByLabelText("passport.jpg")); // 8 MB
    expect(screen.getByLabelText("transcript.pdf")).toBeDisabled(); // +9 MB > 15
    expect(screen.getByRole("status")).toHaveTextContent("at most 15 MB");
    expect(screen.getByLabelText("offer.pdf")).toBeEnabled();
  });

  it("at 10 files the rest are blocked", async () => {
    docs = Array.from({ length: 12 }, (_, i) => ({ id: `d${i}`, name: `n${i}`, original_filename: `f${i}.pdf`, document_type: "other", file_size: 1000, current_version_id: "v" }));
    renderDialog();
    await ready();
    fireEvent.click(await screen.findByRole("button", { name: /Attach/ }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "From EdgeX" }));
    for (let i = 0; i < 10; i++) fireEvent.click(await screen.findByLabelText(`f${i}.pdf`));
    expect(screen.getByLabelText("f10.pdf")).toBeDisabled();
    expect(screen.getByRole("status")).toHaveTextContent("up to 10 files");
  });

  it("send payload carries attachment_document_ids only (no bytes, no urls); omitted when none", async () => {
    renderDialog();
    await ready();
    fireEvent.change(screen.getByTestId("body"), { target: { value: "<p>Hi</p>" } });
    await waitFor(() => expect(screen.getByRole("button", { name: "Send" })).toBeEnabled());
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(sendBodies).toHaveLength(1));
    expect("attachment_document_ids" in sendBodies[0]).toBe(false);

    cleanup();
    renderDialog();
    await ready();
    fireEvent.change(screen.getByTestId("body"), { target: { value: "<p>Hi</p>" } });
    await openPicker();
    fireEvent.click(screen.getByLabelText("offer.pdf"));
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(sendBodies).toHaveLength(2));
    expect(sendBodies[1].attachment_document_ids).toEqual(["d1"]);
    expect(JSON.stringify(sendBodies[1])).not.toMatch(/content|http/);
  });

  it("with the company sender chosen, Attach stays and the chosen EdgeX files are kept and sent as ids", async () => {
    company = { email: "hello@mail.x.com", display_name: "Co" };
    renderDialog();
    await ready();
    fireEvent.change(screen.getByTestId("body"), { target: { value: "<p>Hi</p>" } });
    await openPicker();
    fireEvent.click(screen.getByLabelText("offer.pdf"));
    const trigger = screen.getByRole("combobox");
    await waitFor(() => expect(trigger).toBeEnabled());
    trigger.focus();
    fireEvent.keyDown(trigger, { key: "Enter" });
    fireEvent.click(await screen.findByRole("option", { name: "Co <hello@mail.x.com>" }));
    expect(screen.getByRole("button", { name: /Attach/ })).toBeInTheDocument();   // not hidden any more
    expect(screen.queryByText(/not supported for the company address/)).toBeNull();
    expect(within(screen.getByTestId("attachment-chips")).getByText("offer.pdf")).toBeInTheDocument();   // kept across the switch
    await waitFor(() => expect(screen.getByRole("button", { name: "Send" })).toBeEnabled());
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(sendBodies).toHaveLength(1));
    expect(sendBodies[0].from_account_id).toBe("company");
    expect(sendBodies[0].attachment_document_ids).toEqual(["d1"]);
  });

  it("a reply uses the thread's lead for the picker", async () => {
    const thread = { id: "th", lead_id: "lead-1", contact_id: null, connected_email_account_id: GMAIL.id, subject: "Hi", emails: [] } as unknown as EmailThread;
    const lastMessage = { id: "m", direction: "inbound", from_email: "s@x.com", subject: "Hi", rfc_message_id: "<a>", rfc_references: [] } as never;
    renderDialog({ leadId: undefined, replyContext: { thread, lastMessage } });
    await ready();
    expect(await screen.findByRole("button", { name: /Attach/ })).toBeInTheDocument();
  });
});
