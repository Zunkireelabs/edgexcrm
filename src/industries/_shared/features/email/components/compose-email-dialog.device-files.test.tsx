// @vitest-environment jsdom

// EDGEX-202: attach files from the computer (and from EdgeX) when sending from the company addresses.

import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor, cleanup, within } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { ComposeEmailDialog } from "./compose-email-dialog";
import { AttachmentChips } from "./attach-documents-picker";
import type { EmailThread } from "../hooks/use-email-threads";

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("./tiptap-editor", () => ({
  TipTapEditor: ({ value, onChange }: { value: string; onChange: (v: string) => void }) => (
    <textarea data-testid="body" value={value} onChange={(e) => onChange(e.target.value)} />
  ),
}));

const MB = 1024 * 1024;
const GMAIL = { id: "11111111-1111-1111-1111-111111111111", email: "m@gmail.com", display_name: "M", provider: "gmail", created_at: "x", health: "ok", last_synced_at: null, last_error: null };
const BRAND = { name: "Admizz", logoUrl: null, color: "#0D1282", accent: "#FDED22", helpEmail: "hello@admizz.com" };
const COMPANY = { email: "hello@mail.admizz.com", display_name: "Admizz", no_reply: { email: "no-reply@mail.admizz.com", display_name: "Admizz", brand: BRAND } };
const DOCS = [{ id: "d1", name: "Offer letter", original_filename: "offer.pdf", document_type: "offer_letter", file_size: 1.4 * MB, current_version_id: "v1" }];

beforeAll(() => {
  const proto = Element.prototype as unknown as Record<string, unknown>;
  proto.hasPointerCapture ??= () => false;
  proto.setPointerCapture ??= () => {};
  proto.releasePointerCapture ??= () => {};
  proto.scrollIntoView ??= () => {};
});

let inboxes: unknown[] = [];
let company: unknown = null;
let sends: { body: unknown; headers?: Record<string, string> }[] = [];

beforeEach(() => {
  sends = [];
  inboxes = [];
  company = COMPANY;
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: { body?: unknown; headers?: Record<string, string> }) => {
    if (url.includes("/email/company-sender")) return { ok: true, json: async () => ({ data: company }) };
    if (url.includes("/email/inboxes")) return { ok: true, json: async () => ({ data: inboxes }) };
    if (url.includes("/leads/lead-1/documents")) return { ok: true, json: async () => ({ data: { documents: DOCS } }) };
    if (url.includes("/email/send")) {
      sends.push({ body: init!.body, headers: init!.headers });
      return { ok: true, json: async () => ({ data: { thread_id: "t", email_id: "e" } }) };
    }
    return { ok: false, json: async () => ({}) };
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

function renderDialog(props: Partial<React.ComponentProps<typeof ComposeEmailDialog>> = {}) {
  return render(<ComposeEmailDialog open onOpenChange={() => {}} defaultTo="s@x.com" defaultSubject="Offer" leadId="lead-1" onSent={() => {}} {...props} />);
}
async function ready() {
  await waitFor(() => expect(screen.getByRole("button", { name: "Send" })).toBeInTheDocument());
  await waitFor(() => expect(screen.getByText(/hello@mail\.admizz\.com/)).toBeInTheDocument());   // the company sender is chosen
}
const file = (name: string, type: string, size = 100) => new File([new Uint8Array(size)], name, { type });
function pick(...files: File[]) {
  fireEvent.click(screen.getByRole("button", { name: /Attach/ }));
  fireEvent.change(screen.getByTestId("device-file-input"), { target: { files } });
}
const chipNames = () => within(screen.getByTestId("attachment-chips")).getAllByRole("listitem").map((li) => li.querySelector("span")?.textContent);

describe("Attach for the company sender", () => {
  it("the Attach button shows for the company address on a new email, with both sources", async () => {
    renderDialog();
    await ready();
    fireEvent.click(screen.getByRole("button", { name: /Attach/ }));
    expect(screen.getByRole("menuitem", { name: "From EdgeX" })).toBeInTheDocument();
    expect(screen.getByRole("menuitem", { name: "From computer" })).toBeInTheDocument();
    expect(screen.queryByText(/not supported for the company address/)).toBeNull();
  });

  it("and for a reply from the company address (the thread's lead feeds From EdgeX)", async () => {
    const thread = {
      id: "th", lead_id: "lead-1", contact_id: null, connected_email_account_id: null, subject: "Hi",
      emails: [{ id: "o", direction: "outbound", provider: "resend", from_email: "hello@mail.admizz.com" }],
    } as unknown as EmailThread;
    const lastMessage = { id: "m", direction: "outbound", from_email: "s@x.com", subject: "Hi", rfc_message_id: "<a>", rfc_references: [] } as never;
    renderDialog({ leadId: undefined, replyContext: { thread, lastMessage } });
    await waitFor(() => expect(screen.getByRole("button", { name: /Attach/ })).toBeInTheDocument());
    fireEvent.click(screen.getByRole("button", { name: /Attach/ }));
    expect(screen.getByRole("menuitem", { name: "From EdgeX" })).toBeInTheDocument();
  });

  it("picking files from the computer shows a chip each and the count / size line", async () => {
    renderDialog();
    await ready();
    pick(file("scan.pdf", "application/pdf", 1 * MB), file("id.png", "image/png", 2 * MB));
    expect(chipNames()).toEqual(["scan.pdf", "id.png"]);
    expect(screen.getByTestId("attachment-summary")).toHaveTextContent("2 files · 3.0 MB of 15 MB");
  });

  it("the ✕ on a chip removes a computer file", async () => {
    renderDialog();
    await ready();
    pick(file("scan.pdf", "application/pdf"), file("id.png", "image/png"));
    fireEvent.click(screen.getByRole("button", { name: "Remove scan.pdf" }));
    expect(chipNames()).toEqual(["id.png"]);
    fireEvent.click(screen.getByRole("button", { name: "Remove id.png" }));
    expect(screen.queryByTestId("attachment-chips")).toBeNull();
  });

  it("a blocked type or a mismatched MIME is refused in the browser with a clear message, and not added", async () => {
    renderDialog();
    await ready();
    pick(file("setup.exe", "application/x-msdownload"), file("fake.pdf", "text/html"), file("ok.pdf", "application/pdf"));
    const problems = screen.getByTestId("device-file-problems");
    expect(problems).toHaveTextContent("setup.exe");
    expect(problems).toHaveTextContent("Allowed types");
    expect(problems).toHaveTextContent("fake.pdf");
    expect(chipNames()).toEqual(["ok.pdf"]);
  });

  it("an 11th file and a file that would pass 15 MB are refused with the reason", async () => {
    renderDialog();
    await ready();
    pick(...Array.from({ length: 11 }, (_, i) => file(`f${i}.pdf`, "application/pdf", 1000)));
    expect(chipNames()).toHaveLength(10);
    expect(screen.getByTestId("device-file-problems")).toHaveTextContent("up to 10 files");

    cleanup();
    renderDialog();
    await ready();
    pick(file("a.pdf", "application/pdf", 9 * MB));
    pick(file("b.pdf", "application/pdf", 7 * MB));
    expect(chipNames()).toEqual(["a.pdf"]);
    expect(screen.getByTestId("device-file-problems")).toHaveTextContent("over 15 MB");
  });

  it("EdgeX documents and computer files are counted together", async () => {
    renderDialog();
    await ready();
    fireEvent.click(screen.getByRole("button", { name: /Attach/ }));
    fireEvent.click(screen.getByRole("menuitem", { name: "From EdgeX" }));
    fireEvent.click(await screen.findByLabelText("offer.pdf"));
    fireEvent.change(screen.getByTestId("device-file-input"), { target: { files: [file("scan.pdf", "application/pdf", 1 * MB)] } });
    expect(screen.getByTestId("attachment-summary")).toHaveTextContent("2 files · 2.4 MB of 15 MB");
  });

  it("sending with computer files posts multipart form data: the JSON in 'payload' (ids only, no bytes) and each file as 'files'", async () => {
    renderDialog();
    await ready();
    fireEvent.change(screen.getByTestId("body"), { target: { value: "<p>Hi</p>" } });
    fireEvent.click(screen.getByRole("button", { name: /Attach/ }));
    fireEvent.click(screen.getByRole("menuitem", { name: "From EdgeX" }));
    fireEvent.click(await screen.findByLabelText("offer.pdf"));
    fireEvent.change(screen.getByTestId("device-file-input"), { target: { files: [file("scan.pdf", "application/pdf", 50)] } });
    await waitFor(() => expect(screen.getByRole("button", { name: "Send" })).toBeEnabled());
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(sends).toHaveLength(1));

    const form = sends[0].body as FormData;
    expect(form).toBeInstanceOf(FormData);
    expect(sends[0].headers).toBeUndefined();               // the browser sets the multipart boundary itself
    const payload = JSON.parse(String(form.get("payload")));
    expect(payload).toMatchObject({ from_account_id: "company", subject: "Offer", attachment_document_ids: ["d1"] });
    expect(JSON.stringify(payload)).not.toMatch(/base64|content/);
    const files = form.getAll("files") as File[];
    expect(files.map((f) => f.name)).toEqual(["scan.pdf"]);
    expect(files[0].size).toBe(50);
  });

  it("without computer files the request is the plain JSON it always was", async () => {
    renderDialog();
    await ready();
    fireEvent.change(screen.getByTestId("body"), { target: { value: "<p>Hi</p>" } });
    await waitFor(() => expect(screen.getByRole("button", { name: "Send" })).toBeEnabled());
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(sends).toHaveLength(1));
    expect(typeof sends[0].body).toBe("string");
    expect(sends[0].headers).toEqual({ "Content-Type": "application/json" });
  });

  it("switching From between senders keeps the attachments", async () => {
    inboxes = [GMAIL];
    renderDialog();
    await waitFor(() => expect(screen.getByRole("button", { name: "Send" })).toBeInTheDocument());
    pick(file("scan.pdf", "application/pdf"));
    const trigger = screen.getByRole("combobox");
    await waitFor(() => expect(trigger).toBeEnabled());
    trigger.focus();
    fireEvent.keyDown(trigger, { key: "Enter" });
    fireEvent.click(await screen.findByRole("option", { name: /hello@mail\.admizz\.com/ }));
    expect(chipNames()).toEqual(["scan.pdf"]);
    expect(screen.getByRole("button", { name: /Attach/ })).toBeInTheDocument();
  });
});

describe("AttachmentChips reasons", () => {
  it("over the file count or the size, the reason is shown (and the dialog disables Send on it)", () => {
    const many = Array.from({ length: 11 }, (_, i) => file(`f${i}.pdf`, "application/pdf", 10));
    render(<AttachmentChips items={[]} deviceFiles={many} onRemove={() => {}} />);
    expect(screen.getByRole("alert")).toHaveTextContent("up to 10 files");
    cleanup();
    render(<AttachmentChips items={[{ id: "a", name: "big.pdf", document_type: "x", file_size: 16 * MB }]} onRemove={() => {}} />);
    expect(screen.getByRole("alert")).toHaveTextContent("at most 15 MB");
  });
});
