// @vitest-environment jsdom
//
// The New email pop-up from the user's OWN Gmail now offers the ready-made emails + designs too (the brand comes from the server), and
// a Reply (Gmail or company address, education only) gets a light branded look with a "Plain reply" switch.

import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor, cleanup, within } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { ComposeEmailDialog } from "./compose-email-dialog";
import type { EmailThread } from "../hooks/use-email-threads";

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("./tiptap-editor", () => ({
  TipTapEditor: ({ value, onChange }: { value: string; onChange: (v: string) => void }) => (
    <textarea data-testid="body" value={value} onChange={(e) => onChange(e.target.value)} />
  ),
}));
vi.mock("./attach-documents-picker", () => ({
  AttachDocumentsPicker: () => <div data-testid="attach-picker" />,
  AttachmentChips: () => null,
  attachmentSummary: () => ({ tooMany: false, tooBig: false }),
}));

const SERVER_BRAND = { name: "Admizz Education", logoUrl: "https://cdn.example.com/logo.png", color: "#0D1282", accent: "#FDED22", helpEmail: "hello@admizz.com" };
const GMAIL = { id: "acct-1", email: "manish@gmail.com", display_name: "Manish Sharma", provider: "gmail", created_at: "", health: "ok", last_synced_at: null, last_error: null };
const GMAIL_LABEL = "Manish Sharma <manish@gmail.com>";
let companySender: unknown;
let sendBodies: Record<string, unknown>[];

beforeAll(() => {
  const proto = Element.prototype as unknown as Record<string, unknown>;
  proto.hasPointerCapture ??= () => false;
  proto.setPointerCapture ??= () => {};
  proto.releasePointerCapture ??= () => {};
  proto.scrollIntoView ??= () => {};
});
beforeEach(() => {
  sendBodies = [];
  companySender = null; // the tenant has NO company sender set up
  window.matchMedia = ((q: string) => ({
    matches: q.includes("1400px"), media: q, onchange: null, addEventListener: () => {}, removeEventListener: () => {},
    addListener: () => {}, removeListener: () => {}, dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: { body?: string }) => {
    if (url.includes("/email/company-sender")) return { ok: true, json: async () => ({ data: companySender }) };
    if (url.includes("/email/inboxes")) return { ok: true, json: async () => ({ data: [GMAIL] }) };
    if (url.includes("/email/template-values")) {
      return { ok: true, json: async () => ({ data: {
        values: { first_name: "Sita", last_name: "Sharma", university: "University of Melbourne", country: "Australia", course: "Master of IT", intake: "February 2027", counselor: "Rohan Karki", company: "Admizz Education" },
        facts: { university: "University of Melbourne", country: "Australia" }, sender: { name: "Manish Sharma" }, brand: SERVER_BRAND, mailing_address: "Putalisadak, Kathmandu",
      } }) };
    }
    if (url.includes("/email/send")) { sendBodies.push(JSON.parse(init!.body as string)); return { ok: true, json: async () => ({ data: { thread_id: "t", email_id: "e" } }) }; }
    return { ok: false, json: async () => ({}) };
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

function renderDialog(props: Partial<React.ComponentProps<typeof ComposeEmailDialog>> = {}) {
  return render(
    <ComposeEmailDialog open onOpenChange={() => {}} defaultTo="sita@example.com" leadId="lead-1" leadFirstName="Sita" leadLastName="Sharma" industryId="education_consultancy" onSent={() => {}} {...props} />,
  );
}
const gmailThread = {
  id: "t1", lead_id: "lead-1", contact_id: null, connected_email_account_id: "acct-1", subject: "Documents", emails: [
    { id: "e1", direction: "inbound", from_email: "sita@example.com", subject: "Documents", rfc_references: [], rfc_message_id: "<m@x>" },
  ],
} as unknown as EmailThread;
const replyProps = () => ({ replyContext: { thread: gmailThread, lastMessage: gmailThread.emails[0] } });

describe("New email from the user's own Gmail", () => {
  it("shows the marketplace and the live designed email (brand from the server), even with no company sender set up", async () => {
    renderDialog();
    await waitFor(() => expect(screen.getByText(GMAIL_LABEL)).toBeInTheDocument()); // Gmail is the default From
    expect(await screen.findByTestId("template-marketplace")).toBeInTheDocument();
    expect(screen.getByTestId("template-live-email")).toBeInTheDocument();
    expect(screen.queryByTestId("template-loading")).not.toBeInTheDocument();
  });

  it("sends the template block from the Gmail account, and attachments stay available", async () => {
    renderDialog();
    const panel = await screen.findByTestId("template-marketplace");
    expect(screen.getByTestId("attach-picker")).toBeInTheDocument();
    fireEvent.click(within(within(panel).getByTestId("ready-visa")).getByRole("button", { name: "Use this" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Send" })).toBeEnabled());
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(sendBodies).toHaveLength(1));
    expect(sendBodies[0].from_account_id).toBe("acct-1");
    expect(sendBodies[0].template).toMatchObject({ email_id: "visa", design: "clean" });
    expect(sendBodies[0].reply_style).toBeUndefined();
  });

  it("a non-education tenant keeps the plain editor with Gmail", async () => {
    renderDialog({ industryId: "construction" });
    await waitFor(() => expect(screen.getByText(GMAIL_LABEL)).toBeInTheDocument());
    expect(screen.getByTestId("body")).toBeInTheDocument();
    expect(screen.queryByTestId("template-marketplace")).not.toBeInTheDocument();
    expect(screen.queryByTestId("template-live-email")).not.toBeInTheDocument();
  });
});

describe("Reply (education): the light branded look", () => {
  it("shows a logo header and a signature + footer around the editor, no marketplace, and sends reply_style branded", async () => {
    renderDialog(replyProps());
    const frame = await screen.findByTestId("reply-frame");
    expect(screen.getByTestId("reply-message").className).toContain("min-h-[320px]");
    expect(screen.getByTestId("reply-message").parentElement!.className).toContain("overflow-y-auto");
    expect(within(frame).getByTestId("reply-header").innerHTML).toContain("https://cdn.example.com/logo.png");
    const footer = within(frame).getByTestId("reply-footer").innerHTML;
    expect(footer).toContain("Manish Sharma");
    expect(footer).toContain("Putalisadak, Kathmandu");
    expect(screen.queryByTestId("template-marketplace")).not.toBeInTheDocument();
    expect(screen.queryByTestId("template-live-email")).not.toBeInTheDocument();
    fireEvent.change(screen.getByTestId("body"), { target: { value: "<p>Thanks Sita</p>" } });
    await waitFor(() => expect(screen.getByRole("button", { name: "Send" })).toBeEnabled());
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(sendBodies).toHaveLength(1));
    expect(sendBodies[0].reply_style).toBe("branded");
    expect(sendBodies[0].template).toBeUndefined();
    expect(sendBodies[0].reply_context).toMatchObject({ thread_id: "t1" });
  });

  it("the 'Plain reply' switch is off by default; turning it on removes the look and sends reply_style plain", async () => {
    renderDialog(replyProps());
    await screen.findByTestId("reply-frame");
    const sw = screen.getByRole("switch", { name: "Plain reply" });
    expect(sw).not.toBeChecked();
    fireEvent.click(sw);
    await waitFor(() => expect(screen.queryByTestId("reply-frame")).not.toBeInTheDocument());
    fireEvent.change(screen.getByTestId("body"), { target: { value: "<p>Thanks</p>" } });
    await waitFor(() => expect(screen.getByRole("button", { name: "Send" })).toBeEnabled());
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(sendBodies).toHaveLength(1));
    expect(sendBodies[0].reply_style).toBe("plain");
  });

  it("a non-education tenant's reply is exactly today's: no frame, no switch, no reply_style", async () => {
    renderDialog({ ...replyProps(), industryId: "construction" });
    await screen.findByTestId("body");
    expect(screen.queryByTestId("reply-frame")).not.toBeInTheDocument();
    expect(screen.queryByRole("switch", { name: "Plain reply" })).not.toBeInTheDocument();
    fireEvent.change(screen.getByTestId("body"), { target: { value: "<p>Thanks</p>" } });
    await waitFor(() => expect(screen.getByRole("button", { name: "Send" })).toBeEnabled());
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(sendBodies).toHaveLength(1));
    expect("reply_style" in sendBodies[0]).toBe(false);
  });

  it("Preview shows the finished light reply", async () => {
    renderDialog(replyProps());
    await screen.findByTestId("reply-frame");
    fireEvent.change(screen.getByTestId("body"), { target: { value: "<p>Thanks Sita</p>" } });
    fireEvent.click(screen.getByRole("button", { name: "Preview" }));
    await waitFor(() => expect(document.body.innerHTML).toContain("Thanks Sita"));
  });
});
