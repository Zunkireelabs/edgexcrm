// @vitest-environment jsdom
//
// EDGEX-224 part 3d: New email / Reply never close on an outside click, and closing with a changed draft asks
// "Discard your changes?" first. What the pop-up opened with (the lead's email in To, a reply's subject, the template
// on screen) is the starting point; choosing another template afterwards counts as a change.
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from "vitest";
import { act, render, screen, fireEvent, waitFor, cleanup, within } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { ComposeEmailDialog } from "./compose-email-dialog";
import type { EmailThread } from "../hooks/use-email-threads";

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
// Like the real editor, it re-emits its content on mount in its own markup (empty -> a trailing-break paragraph,
// spaces -> &nbsp;). That must never look like a change.
vi.mock("./tiptap-editor", async () => {
  const { useEffect } = await import("react");
  function TipTapEditor({ value, onChange }: { value: string; onChange: (v: string) => void }) {
    useEffect(() => {
      onChange(value === "" ? '<p><br class="ProseMirror-trailingBreak"></p>' : `<p>${value.replace(/ /g, "&nbsp;")}</p><p></p>`);
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);
    return <textarea data-testid="body" value={value} onChange={(e) => onChange(e.target.value)} />;
  }
  return { TipTapEditor };
});

const BRAND = { name: "Admizz Education", logoUrl: null, color: "#0D1282", accent: "#FDED22", helpEmail: "hello@admizz.com" };
const COMPANY = {
  email: "hello@mail.admizz.com", display_name: "Admizz Education",
  no_reply: { email: "no-reply@mail.admizz.com", display_name: "Admizz Education", brand: BRAND, mailing_address: "Putalisadak, Kathmandu" },
};
const NO_REPLY_LABEL = "Admizz Education <no-reply@mail.admizz.com>";
const values = { first_name: "Sita", last_name: "Sharma", university: "University of Melbourne", country: "Australia", course: "Master of IT", intake: "February 2027", counselor: "Rohan Karki", company: "Admizz Education" };

beforeAll(() => {
  const proto = Element.prototype as unknown as Record<string, unknown>;
  proto.hasPointerCapture ??= () => false;
  proto.setPointerCapture ??= () => {};
  proto.releasePointerCapture ??= () => {};
  proto.scrollIntoView ??= () => {};
});
beforeEach(() => {
  window.matchMedia = ((query: string) => ({
    matches: query.includes("1400px"), media: query, onchange: null,
    addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {}, dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    if (url.includes("/email/company-sender")) return { ok: true, json: async () => ({ data: COMPANY }) };
    if (url.includes("/email/inboxes")) return { ok: true, json: async () => ({ data: [] }) };
    if (url.includes("/email/template-values")) return { ok: true, json: async () => ({ data: { values, facts: {}, sender: { name: "Manish Sharma" } } }) };
    if (url.includes("/email/send")) return { ok: true, json: async () => ({ data: { thread_id: "t", email_id: "e" } }) };
    return { ok: false, json: async () => ({}) };
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

function renderDialog(props: Partial<React.ComponentProps<typeof ComposeEmailDialog>> = {}) {
  const onOpenChange = vi.fn();
  render(
    <ComposeEmailDialog open onOpenChange={onOpenChange} defaultTo="sita@example.com" leadId="lead-1" leadFirstName="Sita" leadLastName="Sharma" onSent={() => {}} {...props} />,
  );
  return onOpenChange;
}
const dialog = () => screen.getAllByRole("dialog")[0];
const ready = () => waitFor(() => expect(screen.getByText(/hello@mail\.admizz\.com/)).toBeInTheDocument());
const esc = () => act(async () => { fireEvent.keyDown(dialog(), { key: "Escape" }); });
const question = () => screen.queryByRole("alertdialog");
async function clickOutside() {
  await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
  await act(async () => { fireEvent.pointerDown(document.body); fireEvent.mouseDown(document.body); fireEvent.click(document.body); });
}
async function chooseFrom(label: string) {
  const trigger = await screen.findByRole("combobox");
  await waitFor(() => expect(trigger).toBeEnabled());
  trigger.focus();
  fireEvent.keyDown(trigger, { key: "Enter" });
  fireEvent.click(await screen.findByRole("option", { name: label }));
}

describe("New email: outside click and the discard question (EDGEX-224)", () => {
  it("an outside click never closes it (the draft stays)", async () => {
    const onOpenChange = renderDialog();
    await ready();
    fireEvent.change(screen.getByTestId("body"), { target: { value: "<p>Half a thought</p>" } });
    await clickOutside();
    expect(onOpenChange).not.toHaveBeenCalled();
    expect(screen.getByTestId("body")).toHaveValue("<p>Half a thought</p>");
  });

  it("opened with the lead's email in To and nothing typed: Esc closes straight away", async () => {
    const onOpenChange = renderDialog();
    await ready();
    await esc();
    expect(question()).toBeNull();
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("an emptied editor (<p></p>) counts as unchanged", async () => {
    const onOpenChange = renderDialog();
    await ready();
    fireEvent.change(screen.getByTestId("body"), { target: { value: "<p>x</p>" } });
    fireEvent.change(screen.getByTestId("body"), { target: { value: "<p></p>" } });
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
    expect(question()).toBeNull();
  });

  it("typed message + Esc asks; Keep editing keeps it; Discard closes", async () => {
    const onOpenChange = renderDialog();
    await ready();
    fireEvent.change(screen.getByTestId("body"), { target: { value: "<p>Half a thought</p>" } });
    await esc();
    const ask = await screen.findByRole("alertdialog");
    expect(within(ask).getByText("Discard your changes?")).toBeInTheDocument();
    expect(within(ask).getByText("What you typed will be lost.")).toBeInTheDocument();
    expect(onOpenChange).not.toHaveBeenCalled();
    fireEvent.click(within(ask).getByRole("button", { name: "Keep editing" }));
    await waitFor(() => expect(question()).toBeNull());
    expect(screen.getByTestId("body")).toHaveValue("<p>Half a thought</p>");
    await esc();
    fireEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Discard" }));
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
  });

  it("Cancel with a changed To asks too", async () => {
    const onOpenChange = renderDialog();
    await ready();
    fireEvent.change(screen.getByDisplayValue("sita@example.com"), { target: { value: "sita@example.com, ram@example.com" } });
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(await screen.findByRole("alertdialog")).toBeInTheDocument();
    expect(onOpenChange).not.toHaveBeenCalled();
  });

  it("an attached file counts as a change", async () => {
    const onOpenChange = renderDialog();
    await ready();
    fireEvent.click(screen.getByRole("button", { name: /Attach/ }));
    fireEvent.change(screen.getByTestId("device-file-input"), { target: { files: [new File([new Uint8Array(10)], "scan.pdf", { type: "application/pdf" })] } });
    await esc();
    expect(await screen.findByRole("alertdialog")).toBeInTheDocument();
    expect(onOpenChange).not.toHaveBeenCalled();
  });

  it("after Send it closes with no question", async () => {
    const onOpenChange = renderDialog();
    await ready();
    fireEvent.change(screen.getByPlaceholderText("Subject"), { target: { value: "Hello" } });
    fireEvent.change(screen.getByTestId("body"), { target: { value: "<p>Hi</p>" } });
    const send = screen.getByRole("button", { name: "Send" });
    await waitFor(() => expect(send).toBeEnabled());
    fireEvent.click(send);
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
    expect(question()).toBeNull();
  });

  it("a Reply opens prefilled (To, Re: subject); the editor re-emits its empty body in its own markup; Esc closes with no question", async () => {
    const thread = {
      id: "t1", lead_id: "lead-1", contact_id: null, connected_email_account_id: null, subject: "Hi",
      emails: [{ id: "e1", direction: "inbound", provider: "resend", from_email: "sita@example.com", subject: "Hi", rfc_references: [], rfc_message_id: "m" }],
    } as unknown as EmailThread;
    const onOpenChange = renderDialog({ replyContext: { thread, lastMessage: thread.emails[0] } });
    await waitFor(() => expect(screen.getByPlaceholderText("Subject")).toHaveValue("Re: Hi"));
    await waitFor(() => expect(screen.getByTestId("body")).toHaveValue('<p><br class="ProseMirror-trailingBreak"></p>'));
    await esc();
    expect(question()).toBeNull();
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });
});

describe("New email with templates (education)", () => {
  it("the template on screen at open is the starting point; picking another one is a change; Esc closes the panel first, then asks", async () => {
    const onOpenChange = renderDialog({ industryId: "education_consultancy" });
    await ready();
    await chooseFrom(NO_REPLY_LABEL);
    await screen.findByTestId("template-marketplace");
    // Nothing chosen yet: the first Esc closes the panel, the second closes the pop-up with no question.
    await esc();
    await waitFor(() => expect(screen.queryByTestId("template-marketplace")).not.toBeInTheDocument());
    expect(onOpenChange).not.toHaveBeenCalled();
    await esc();
    expect(question()).toBeNull();
    expect(onOpenChange).toHaveBeenCalledWith(false);
    onOpenChange.mockClear(); // the test keeps `open` true, so carry on in the same pop-up

    fireEvent.click(screen.getByTestId("templates-toggle"));
    const again = await screen.findByTestId("template-marketplace");
    fireEvent.click(within(within(again).getByTestId("ready-visa")).getByRole("button", { name: "Use this" }));
    await waitFor(() => expect(screen.getByPlaceholderText("Subject")).toHaveValue("Congratulations {{first_name}}, your visa is approved!"));
    await esc(); // closes the template panel only
    await waitFor(() => expect(screen.queryByTestId("template-marketplace")).not.toBeInTheDocument());
    expect(question()).toBeNull();
    await esc(); // now the draft: asks
    expect(await screen.findByRole("alertdialog")).toBeInTheDocument();
    expect(onOpenChange).not.toHaveBeenCalled();
  });
});

describe("message compared by its visible words (EDGEX-224 part 3d fix)", () => {
  it("re-typing the same words in different markup is unchanged; one changed word asks", async () => {
    const onOpenChange = renderDialog();
    await ready();
    fireEvent.change(screen.getByTestId("body"), { target: { value: "<p>Hi&nbsp;</p>" } });
    fireEvent.change(screen.getByTestId("body"), { target: { value: "<p><br></p><p></p>" } });
    await esc();
    expect(question()).toBeNull();
    expect(onOpenChange).toHaveBeenCalledWith(false);
    onOpenChange.mockClear();
    fireEvent.change(screen.getByTestId("body"), { target: { value: "<p>Hi Sita</p>" } });
    await esc();
    expect(await screen.findByRole("alertdialog")).toBeInTheDocument();
    expect(onOpenChange).not.toHaveBeenCalled();
  });
});
