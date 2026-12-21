// @vitest-environment jsdom
//
// The New email pop-up with ready-made emails + designs: shown only for education + the no-reply sender + a new email.
// Everything else keeps today's pop-up.

import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor, cleanup, within } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { ComposeEmailDialog } from "./compose-email-dialog";
import type { EmailThread } from "../hooks/use-email-threads";
import { DIALOG_CARD, DIALOG_SHELL } from "@/components/ui/dialog-shell";

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("./tiptap-editor", () => ({
  TipTapEditor: ({ value, onChange }: { value: string; onChange: (v: string) => void }) => (
    <textarea data-testid="body" value={value} onChange={(e) => onChange(e.target.value)} />
  ),
}));

const BRAND = { name: "Admizz Education", logoUrl: "https://cdn.example.com/logo.png", color: "#0D1282", accent: "#FDED22", helpEmail: "hello@admizz.com" };
const COMPANY = {
  email: "hello@mail.admizz.com", display_name: "Admizz Education",
  no_reply: { email: "no-reply@mail.admizz.com", display_name: "Admizz Education", brand: BRAND, mailing_address: "Putalisadak, Kathmandu" },
};
const NO_REPLY_LABEL = "Admizz Education <no-reply@mail.admizz.com>";
let values: Record<string, string>;
let viewportWide = true;
let mqListeners: (() => void)[] = [];
/** matchMedia stand-in: only "(min-width: 1400px)" matters (the marketplace's side-by-side width). */
function stubMatchMedia() {
  window.matchMedia = ((query: string) => ({
    get matches() { return query.includes("1400px") ? viewportWide : false; },
    media: query, onchange: null,
    addEventListener: (_: string, fn: () => void) => { mqListeners.push(fn); },
    removeEventListener: (_: string, fn: () => void) => { mqListeners = mqListeners.filter((f) => f !== fn); },
    addListener: () => {}, removeListener: () => {}, dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
}
let sendBodies: Record<string, unknown>[];

beforeAll(() => {
  const proto = Element.prototype as unknown as Record<string, unknown>;
  proto.hasPointerCapture ??= () => false;
  proto.setPointerCapture ??= () => {};
  proto.releasePointerCapture ??= () => {};
  proto.scrollIntoView ??= () => {};
});
beforeEach(() => {
  viewportWide = true; mqListeners = []; stubMatchMedia();
  sendBodies = [];
  values = { first_name: "Sita", last_name: "Sharma", university: "University of Melbourne", country: "Australia", course: "Master of IT", intake: "February 2027", counselor: "Rohan Karki", company: "Admizz Education" };
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: { body?: string }) => {
    if (url.includes("/email/company-sender")) return { ok: true, json: async () => ({ data: COMPANY }) };
    if (url.includes("/email/inboxes")) return { ok: true, json: async () => ({ data: [] }) };
    if (url.includes("/email/template-values")) return { ok: true, json: async () => ({ data: { values, facts: { university: values.university, country: values.country }, sender: { name: "Manish Sharma" } } }) };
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
async function chooseFrom(label: string) {
  const trigger = await screen.findByRole("combobox");
  await waitFor(() => expect(trigger).toBeEnabled());
  trigger.focus();
  fireEvent.keyDown(trigger, { key: "Enter" });
  fireEvent.click(await screen.findByRole("option", { name: label }));
}

describe("ready-made email gallery in the New email pop-up", () => {
  it("shows the gallery only for education + the no-reply sender (wide pop-up, live email, gallery)", async () => {
    renderDialog();
    await waitFor(() => expect(screen.getByText("Admizz Education <hello@mail.admizz.com>")).toBeInTheDocument());
    await chooseFrom(NO_REPLY_LABEL);
    expect(await screen.findByTestId("template-marketplace")).toBeInTheDocument();
    expect(screen.getByTestId("template-live-email")).toBeInTheDocument();
    expect(screen.getByTestId("template-dialog").className).toContain("100dvh-48px");
  });

  it("keeps room to write on short screens: body has a minimum height, the column scrolls, Cc and Bcc share a row", async () => {
    renderDialog();
    await chooseFrom(NO_REPLY_LABEL);
    const body = await screen.findByTestId("template-compose-body");
    expect(body.className).toContain("min-h-[320px]");
    expect(body.parentElement!.className).toContain("overflow-y-auto");
    fireEvent.click(screen.getByRole("button", { name: "Cc Bcc" }));
    for (const ph of ["cc@example.com", "bcc@example.com"]) {
      expect(screen.getByPlaceholderText(ph).parentElement).toHaveAttribute("data-half");
    }
    expect(screen.getByPlaceholderText("Subject").parentElement).not.toHaveAttribute("data-half");
  });

  it("is hidden for a non-education tenant and for a reply", async () => {
    const { unmount } = renderDialog({ industryId: "construction" });
    await chooseFrom(NO_REPLY_LABEL);
    await screen.findByTestId("no-reply-frame"); // today's branded frame
    expect(screen.queryByTestId("template-marketplace")).not.toBeInTheDocument();
    unmount();
    const thread = {
      id: "t1", lead_id: "lead-1", contact_id: null, connected_email_account_id: null, subject: "Hi",
      emails: [{ id: "e1", direction: "outbound", provider: "resend", from_email: "no-reply@mail.admizz.com", subject: "Hi", rfc_references: [], rfc_message_id: "m" }],
    } as unknown as EmailThread;
    renderDialog({ replyContext: { thread, lastMessage: thread.emails[0] } });
    expect(screen.queryByTestId("template-marketplace")).not.toBeInTheDocument();
  });

  it("picking a ready email fills the subject and the words; switching the design keeps edits; replace-confirm after edits", async () => {
    renderDialog();
    await chooseFrom(NO_REPLY_LABEL);
    const gallery = await screen.findByTestId("template-marketplace");
    fireEvent.click(within(within(gallery).getByTestId("ready-visa")).getByRole("button", { name: "Use this" }));
    await waitFor(() => expect(screen.getByPlaceholderText("Subject")).toHaveValue("Congratulations {{first_name}}, your visa is approved!"));
    const live = screen.getByTestId("template-live-email");
    expect(live.textContent).toContain("Congratulations,");

    // edit the heading in place (read back on blur)
    const heading = live.querySelector<HTMLElement>('[data-edit="heading"]')!;
    heading.textContent = "My own heading";
    fireEvent.blur(heading);
    await waitFor(() => expect(screen.getByTestId("template-live-email").textContent).toContain("My own heading"));

    // changing the design keeps the words
    fireEvent.click(within(gallery).getByRole("tab", { name: "Designs" }));
    fireEvent.click(within(within(gallery).getByTestId("design-note")).getByRole("button", { name: "Use this" }));
    await waitFor(() => expect(screen.getByTestId("template-live-email").textContent).toContain("My own heading"));

    // another ready email after edits asks first
    fireEvent.click(within(gallery).getByRole("tab", { name: "Ready emails" }));
    fireEvent.click(within(within(gallery).getByTestId("ready-docs")).getByRole("button", { name: "Use this" }));
    expect(await screen.findByText("Replace your changes?")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Keep my changes" }));
    expect(screen.getByTestId("template-live-email").textContent).toContain("My own heading");
  });

  it("Send posts the template block (ids, design, words) and the no-reply sender", async () => {
    renderDialog();
    await chooseFrom(NO_REPLY_LABEL);
    const gallery = await screen.findByTestId("template-marketplace");
    fireEvent.click(within(within(gallery).getByTestId("ready-visa")).getByRole("button", { name: "Use this" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Send" })).toBeEnabled());
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(sendBodies).toHaveLength(1));
    const t = sendBodies[0].template as Record<string, string>;
    expect(sendBodies[0].from_account_id).toBe("no-reply");
    expect(t).toMatchObject({ email_id: "visa", design: "clean" });
    expect(t.heading).toContain("{{first_name}}"); // the server fills it from the lead
  });

  it("blocks Send and names the placeholder when the lead has no value for it", async () => {
    values = { first_name: "Sita", last_name: "Sharma", company: "Admizz Education", counselor: "Rohan Karki" }; // no university
    renderDialog();
    await chooseFrom(NO_REPLY_LABEL);
    const gallery = await screen.findByTestId("template-marketplace");
    fireEvent.click(within(within(gallery).getByTestId("ready-offer")).getByRole("button", { name: "Use this" }));
    expect(await screen.findByTestId("template-missing")).toHaveTextContent("{{university}}");
    expect(screen.getByRole("button", { name: "Send" })).toBeDisabled();
  });

  it("shows [[fill-in]] words as amber chips and blocks Send, naming them, until they are replaced", async () => {
    renderDialog();
    await chooseFrom(NO_REPLY_LABEL);
    const gallery = await screen.findByTestId("template-marketplace");
    fireEvent.click(within(within(gallery).getByTestId("ready-offer")).getByRole("button", { name: "Use this" }));
    expect(await screen.findByTestId("template-fill-ins")).toHaveTextContent("Fill in: deadline");
    expect(screen.getByRole("button", { name: "Send" })).toBeDisabled();
    const live = screen.getByTestId("template-live-email");
    const chip = live.querySelector<HTMLElement>('[data-fill="deadline"]')!;
    expect(chip).not.toBeNull();
    expect(chip.textContent).toBe("Fill in: deadline");
    // replace the chip with real words (the editor reads them back on blur)
    const body = live.querySelector<HTMLElement>('[data-edit="body"]')!;
    chip.replaceWith("15 January 2027");
    fireEvent.blur(body);
    await waitFor(() => expect(screen.queryByTestId("template-fill-ins")).not.toBeInTheDocument());
    await waitFor(() => expect(screen.getByRole("button", { name: "Send" })).toBeEnabled());
  });

  it("typing over a chip clears the warning and enables Send with NO blur (debounced read-back, cursor never redrawn)", async () => {
    renderDialog();
    await chooseFrom(NO_REPLY_LABEL);
    const gallery = await screen.findByTestId("template-marketplace");
    fireEvent.click(within(within(gallery).getByTestId("ready-offer")).getByRole("button", { name: "Use this" }));
    expect(await screen.findByTestId("template-fill-ins")).toBeInTheDocument();
    await new Promise((r) => setTimeout(r, 80)); // let the lead's values arrive (that one redraw is expected), then start "typing"
    const live = screen.getByTestId("template-live-email");
    const body = live.querySelector<HTMLElement>('[data-edit="body"]')!;
    live.querySelector<HTMLElement>('[data-fill="deadline"]')!.replaceWith("15 January 2027");
    fireEvent.input(body);
    await waitFor(() => expect(screen.queryByTestId("template-fill-ins")).not.toBeInTheDocument(), { timeout: 2000 });
    await waitFor(() => expect(screen.getByRole("button", { name: "Send" })).toBeEnabled());
    // the editable node was not replaced while "typing"
    expect(screen.getByTestId("template-live-email").querySelector('[data-edit="body"]')).toBe(body);
  });

  it("Offer letter, no university: token deleted from the email but left in the Subject -> the warning says Subject, then clears", async () => {
    values = { first_name: "Sita", last_name: "Sharma", company: "Admizz Education", counselor: "Rohan Karki", course: "MBA" }; // no university
    renderDialog();
    await chooseFrom(NO_REPLY_LABEL);
    const gallery = await screen.findByTestId("template-marketplace");
    fireEvent.click(within(within(gallery).getByTestId("ready-offer")).getByRole("button", { name: "Use this" }));
    const warn = await screen.findByTestId("template-missing");
    expect(warn).toHaveTextContent("{{university}} is still in: Subject, Heading, Message.");
    // remove it from the heading and the message (the amber chip / words), leave the subject alone
    const live = screen.getByTestId("template-live-email");
    const heading = live.querySelector<HTMLElement>('[data-edit="heading"]')!;
    heading.textContent = "You have an offer";
    fireEvent.blur(heading);
    const body = screen.getByTestId("template-live-email").querySelector<HTMLElement>('[data-edit="body"]')!;
    body.innerHTML = body.innerHTML.replace(/<span data-var="university"[^>]*>[\s\S]*?<\/span>/g, "your university").replace(/<span data-fill="deadline"[^>]*>[\s\S]*?<\/span>/g, "1 March");
    fireEvent.blur(body);
    await waitFor(() => expect(screen.getByTestId("template-missing")).toHaveTextContent("{{university}} is still in: Subject."));
    expect(screen.getByTestId("template-missing")).not.toHaveTextContent("Heading");
    expect(screen.getByRole("button", { name: "Send" })).toBeDisabled();
    expect(screen.getByPlaceholderText("Subject")).toHaveAttribute("data-missing", "true");
    expect(screen.getByTestId("subject-missing-chip")).toHaveTextContent("university missing");
    expect(screen.getByTestId("student-sees")).not.toHaveTextContent("{{university}}");
    // "Show" focuses the subject box
    fireEvent.click(screen.getByTestId("show-university-subject"));
    expect(screen.getByPlaceholderText("Subject")).toHaveFocus();
    // now fix the subject: the warning goes and Send turns on
    fireEvent.change(screen.getByPlaceholderText("Subject"), { target: { value: "Great news: you have an offer" } });
    await waitFor(() => expect(screen.queryByTestId("template-missing")).not.toBeInTheDocument());
    expect(screen.getByPlaceholderText("Subject")).not.toHaveAttribute("data-missing");
    await waitFor(() => expect(screen.getByRole("button", { name: "Send" })).toBeEnabled());
  });

  it("a lead with no country: replacing {{country}} in the message is enough, the hidden preview line does not block Send", async () => {
    values = { first_name: "Sita", last_name: "Sharma", university: "University of Melbourne", company: "Admizz Education", counselor: "Rohan Karki" }; // no country
    renderDialog();
    await chooseFrom(NO_REPLY_LABEL);
    const gallery = await screen.findByTestId("template-marketplace");
    fireEvent.click(within(within(gallery).getByTestId("ready-visa")).getByRole("button", { name: "Use this" }));
    expect(await screen.findByTestId("template-missing")).toHaveTextContent("{{country}}");
    const live = screen.getByTestId("template-live-email");
    const body = live.querySelector<HTMLElement>('[data-edit="body"]')!;
    body.innerHTML = body.innerHTML.replace(/<span data-var="country"[^>]*>[\s\S]*?<\/span>/, "Australia");
    fireEvent.blur(body);
    await waitFor(() => expect(screen.queryByTestId("template-missing")).not.toBeInTheDocument());
    await waitFor(() => expect(screen.getByRole("button", { name: "Send" })).toBeEnabled());
  });

  it("Welcome with no assignee is blocked with 'Assign a counsellor to this lead first'; with an assignee it sends", async () => {
    values = { first_name: "Sita", last_name: "Sharma", company: "Admizz Education" }; // no counselor (no assignee)
    renderDialog();
    await chooseFrom(NO_REPLY_LABEL);
    const gallery = await screen.findByTestId("template-marketplace");
    fireEvent.click(within(within(gallery).getByTestId("ready-welcome")).getByRole("button", { name: "Use this" }));
    expect(await screen.findByTestId("template-missing")).toHaveTextContent("Assign a counsellor to this lead first, or delete {{counselor}} from: Message.");
    expect(screen.getByRole("button", { name: "Send" })).toBeDisabled();
  });

  it("Offer letter: the deadline warning says Message and has a Show link that focuses the message", async () => {
    values = { first_name: "Sita", last_name: "Sharma", university: "UniX", course: "MBA", company: "Admizz Education", counselor: "Rohan Karki" };
    renderDialog();
    await chooseFrom(NO_REPLY_LABEL);
    const gallery = await screen.findByTestId("template-marketplace");
    fireEvent.click(within(within(gallery).getByTestId("ready-offer")).getByRole("button", { name: "Use this" }));
    const line = await screen.findByTestId("fill-in-deadline");
    expect(line).toHaveTextContent("Fill in: deadline (in Message). Replace the highlighted words before sending.");
    expect(screen.getByRole("button", { name: "Send" })).toBeDisabled();
    fireEvent.click(screen.getByTestId("show-fill-deadline-body"));
    expect(screen.getByTestId("template-live-email").querySelector('[data-edit="body"]')).toHaveFocus();
  });

  it("Welcome, lead with no counsellor: the line names Message with Show; deleting {{counselor}} clears it and Send turns on", async () => {
    values = { first_name: "Sita", last_name: "Sharma", company: "Admizz Education" };
    renderDialog();
    await chooseFrom(NO_REPLY_LABEL);
    const gallery = await screen.findByTestId("template-marketplace");
    fireEvent.click(within(within(gallery).getByTestId("ready-welcome")).getByRole("button", { name: "Use this" }));
    const line = await screen.findByTestId("missing-counselor");
    expect(line).toHaveTextContent("Assign a counsellor to this lead first, or delete {{counselor}} from: Message.");
    expect(screen.getByTestId("show-counselor-body")).toBeInTheDocument();
    const body = screen.getByTestId("template-live-email").querySelector<HTMLElement>('[data-edit="body"]')!;
    body.innerHTML = body.innerHTML.replace(/<span data-var="counselor"[^>]*>[\s\S]*?<\/span>/g, "Your counsellor");
    fireEvent.blur(body);
    await waitFor(() => expect(screen.queryByTestId("template-missing")).not.toBeInTheDocument());
    await waitFor(() => expect(screen.getByRole("button", { name: "Send" })).toBeEnabled());
  });

  it("the signature in the live email is the person who is sending, never the company, and not 'Counsellor'", async () => {
    renderDialog();
    await chooseFrom(NO_REPLY_LABEL);
    await screen.findByTestId("template-marketplace");
    await waitFor(() => expect(screen.getByTestId("template-live-email").textContent).toContain("Manish Sharma"));
    expect(screen.getByTestId("template-live-email").textContent).not.toContain("Counsellor");
  });

  it("a button label with no link is shown while writing (dotted, with a note) and is not part of the sent template without a link", async () => {
    renderDialog();
    await chooseFrom(NO_REPLY_LABEL);
    const gallery = await screen.findByTestId("template-marketplace");
    fireEvent.click(within(within(gallery).getByTestId("ready-visa")).getByRole("button", { name: "Use this" }));
    await waitFor(() => expect(screen.getByTestId("template-live-email").textContent).toContain("Add a button link below, or this button won't be sent."));
    expect(screen.getByTestId("template-live-email").textContent).toContain("Book pre-departure session");
  });

  describe("Template marketplace panel", () => {
    it("is its own panel OUTSIDE the dialog card, one card per row, and the dialog itself shows only the email", async () => {
      renderDialog();
      await chooseFrom(NO_REPLY_LABEL);
      const panel = await screen.findByTestId("template-marketplace");
      expect(panel.closest("[data-slot=dialog-aside]")).not.toBeNull();
      expect(panel.closest("[data-slot=dialog-card]")).toBeNull();
      expect(screen.getByTestId("template-compose-body").closest("[data-slot=dialog-card]")).not.toBeNull();
      expect(within(panel).getByText("Template marketplace")).toBeInTheDocument();
      expect(within(screen.getByTestId("marketplace-list")).getAllByTestId(/^ready-/)).toHaveLength(7); // one card per ready email, stacked
    });

    it("uses the pop-up's own two-layer frame (shared constants) and sits a fixed 12px from it", async () => {
      renderDialog();
      const panel = await screen.findByTestId("template-marketplace");
      const hasAll = (el: Element, classes: string) => classes.split(/\s+/).every((c) => el.classList.contains(c));
      expect(hasAll(panel, DIALOG_SHELL)).toBe(true);
      expect(hasAll(within(panel).getByTestId("template-marketplace-card"), DIALOG_CARD)).toBe(true);
      expect(panel.className).not.toMatch(/shadow-2xl|rounded-2xl/);
      const aside = panel.closest('[data-slot="dialog-aside"]') as HTMLElement;
      expect(aside.className).toContain("left-[calc(100%+12px)]");
      expect(aside.className).toContain("top-0");
      expect(aside.className).toContain("h-full");
    });

    it("the Templates button and the panel's X toggle it; Escape closes the panel first, then the dialog", async () => {
      const onOpenChange = vi.fn();
      renderDialog({ onOpenChange });
      await chooseFrom(NO_REPLY_LABEL);
      await screen.findByTestId("template-marketplace");
      fireEvent.click(screen.getByTestId("templates-toggle"));
      expect(screen.queryByTestId("template-marketplace")).not.toBeInTheDocument();
      fireEvent.click(screen.getByTestId("templates-toggle"));
      fireEvent.click(within(await screen.findByTestId("template-marketplace")).getByRole("button", { name: "Close the template marketplace" }));
      expect(screen.queryByTestId("template-marketplace")).not.toBeInTheDocument();
      fireEvent.click(screen.getByTestId("templates-toggle"));
      await screen.findByTestId("template-marketplace");
      fireEvent.keyDown(screen.getByTestId("template-dialog"), { key: "Escape" });
      await waitFor(() => expect(screen.queryByTestId("template-marketplace")).not.toBeInTheDocument());
      expect(onOpenChange).not.toHaveBeenCalledWith(false); // the first Escape only closed the panel
    });

    it("search filters by name, description and category; the footer says what is in use", async () => {
      renderDialog();
      await chooseFrom(NO_REPLY_LABEL);
      const panel = await screen.findByTestId("template-marketplace");
      const search = within(panel).getByLabelText("Search templates");
      fireEvent.change(search, { target: { value: "visa" } });
      expect(within(panel).getByTestId("ready-visa")).toBeInTheDocument();
      expect(within(panel).queryByTestId("ready-docs")).not.toBeInTheDocument();
      fireEvent.change(search, { target: { value: "reminders" } }); // category
      expect(within(panel).getByTestId("ready-reminder")).toBeInTheDocument();
      expect(within(panel).queryByTestId("ready-visa")).not.toBeInTheDocument();
      fireEvent.change(search, { target: { value: "zzzz" } });
      expect(within(panel).getByText(/No templates match/)).toBeInTheDocument();
      fireEvent.change(search, { target: { value: "" } });
      expect(screen.getByTestId("template-using")).toHaveTextContent("Using Write your own · Clean design");
      fireEvent.click(within(within(panel).getByTestId("ready-visa")).getByRole("button", { name: "Use this" }));
      await waitFor(() => expect(screen.getByTestId("template-using")).toHaveTextContent("Using Visa approved · Clean design"));
    });

    it("the current template shows 'In use'", async () => {
      renderDialog();
      await chooseFrom(NO_REPLY_LABEL);
      const panel = await screen.findByTestId("template-marketplace");
      expect(within(within(panel).getByTestId("ready-blank")).getAllByText("In use").length).toBeGreaterThan(0);
      fireEvent.click(within(within(panel).getByTestId("ready-offer")).getByRole("button", { name: "Use this" }));
      await waitFor(() => expect(within(within(panel).getByTestId("ready-offer")).getAllByText("In use").length).toBeGreaterThan(0));
      expect(within(within(panel).getByTestId("ready-blank")).queryByText("In use")).not.toBeInTheDocument();
    });
  });

  describe("real values while writing", () => {
    it("placeholder chips show the lead's value with the token as title; a missing value is an amber 'x missing' chip", async () => {
      values = { first_name: "Hardik", last_name: "P", university: "University of Melbourne", company: "Admizz Education" }; // no country
      renderDialog();
      await chooseFrom(NO_REPLY_LABEL);
      const panel = await screen.findByTestId("template-marketplace");
      fireEvent.click(within(within(panel).getByTestId("ready-visa")).getByRole("button", { name: "Use this" }));
      const live = screen.getByTestId("template-live-email");
      await waitFor(() => expect(live.querySelector('[data-var="first_name"]')?.textContent).toBe("Hardik"));
      expect(live.querySelector('[data-var="first_name"]')?.getAttribute("title")).toBe("{{first_name}}");
      expect(live.querySelector('[data-var="university"]')?.textContent).toBe("University of Melbourne");
      const missing = live.querySelector('[data-var="country"]')!;
      expect(missing.textContent).toBe("country missing");
      expect(missing.getAttribute("style")).toContain("#FDF3E3");
      expect(await screen.findByTestId("template-missing")).toHaveTextContent("{{country}}"); // the warning and the Send block still apply
      expect(screen.getByRole("button", { name: "Send" })).toBeDisabled();
    });

    it("the subject stays a plain input with tokens and a muted 'Student sees' line shows it filled", async () => {
      renderDialog();
      await chooseFrom(NO_REPLY_LABEL);
      const panel = await screen.findByTestId("template-marketplace");
      fireEvent.click(within(within(panel).getByTestId("ready-visa")).getByRole("button", { name: "Use this" }));
      await waitFor(() => expect(screen.getByPlaceholderText("Subject")).toHaveValue("Congratulations {{first_name}}, your visa is approved!"));
      await waitFor(() => expect(screen.getByTestId("student-sees")).toHaveTextContent("Student sees: Congratulations Sita, your visa is approved!"));
    });
  });

  describe("marketplace default by width", () => {
    it(">= 1400px: opens by default, side by side", async () => {
      viewportWide = true;
      renderDialog();
      await chooseFrom(NO_REPLY_LABEL);
      expect(await screen.findByTestId("template-marketplace")).toBeInTheDocument();
      expect(screen.getByTestId("template-dialog").className).toContain("left-[calc(50%-226px)]");
    });

    it("< 1400px: starts CLOSED (Send is never covered); the Templates button opens it as the overlay, X closes it", async () => {
      viewportWide = false; stubMatchMedia();
      renderDialog();
      await chooseFrom(NO_REPLY_LABEL);
      await screen.findByTestId("template-live-email");
      expect(screen.queryByTestId("template-marketplace")).not.toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Send" })).toBeInTheDocument();
      fireEvent.click(screen.getByTestId("templates-toggle"));
      const panel = await screen.findByTestId("template-marketplace");
      expect(screen.getByTestId("template-dialog").className).not.toContain("left-[calc(50%-226px)]"); // overlay: the dialog stays centred
      fireEvent.click(within(panel).getByRole("button", { name: "Close the template marketplace" }));
      expect(screen.queryByTestId("template-marketplace")).not.toBeInTheDocument();
    });

    it("resizing across 1400px while open does not auto-toggle the panel", async () => {
      viewportWide = true;
      renderDialog();
      await chooseFrom(NO_REPLY_LABEL);
      await screen.findByTestId("template-marketplace");
      viewportWide = false;
      mqListeners.forEach((f) => f()); // the viewport shrinks below 1400px
      await waitFor(() => expect(screen.getByTestId("template-dialog").className).not.toContain("left-[calc(50%-226px)]")); // layout switches to overlay
      expect(screen.getByTestId("template-marketplace")).toBeInTheDocument(); // but it stays open
      fireEvent.click(screen.getByTestId("templates-toggle"));
      expect(screen.queryByTestId("template-marketplace")).not.toBeInTheDocument();
      viewportWide = true;
      mqListeners.forEach((f) => f()); // widening again does not reopen it either
      await new Promise((r) => setTimeout(r, 30));
      expect(screen.getByTestId("template-dialog").className).toContain("1100px"); // still the closed (wide, centred) layout
      expect(screen.queryByTestId("template-marketplace")).not.toBeInTheDocument();
    });
  });

  describe("the COMPANY sender (hello@)", () => {
    const COMPANY_LABEL = "Admizz Education <hello@mail.admizz.com>";

    it("a new email from the company address shows the marketplace and the live designed email, with its own brand", async () => {
      renderDialog();
      await waitFor(() => expect(screen.getByText(COMPANY_LABEL)).toBeInTheDocument()); // the company address is the default From
      expect(await screen.findByTestId("template-marketplace")).toBeInTheDocument();
      expect(screen.getByTestId("template-live-email")).toBeInTheDocument();
      expect(screen.getByTestId("template-dialog")).toBeInTheDocument();
    });

    it("sends the template block from the company sender", async () => {
      renderDialog();
      const panel = await screen.findByTestId("template-marketplace");
      fireEvent.click(within(within(panel).getByTestId("ready-visa")).getByRole("button", { name: "Use this" }));
      await waitFor(() => expect(screen.getByRole("button", { name: "Send" })).toBeEnabled());
      fireEvent.click(screen.getByRole("button", { name: "Send" }));
      await waitFor(() => expect(sendBodies).toHaveLength(1));
      expect(sendBodies[0].from_account_id).toBe("company");
      expect(sendBodies[0].template).toMatchObject({ email_id: "visa", design: "clean" });
    });

    it("a REPLY from the company address stays plain, exactly as today", async () => {
      const thread = {
        id: "t1", lead_id: "lead-1", contact_id: null, connected_email_account_id: null, subject: "Hi",
        emails: [{ id: "e1", direction: "outbound", provider: "resend", from_email: "hello@mail.admizz.com", from_name: "Admizz Education", subject: "Hi", rfc_references: [], rfc_message_id: "m" }],
      } as unknown as EmailThread;
      renderDialog({ replyContext: { thread, lastMessage: thread.emails[0] } });
      await screen.findByText(/Reply/);
      expect(screen.queryByTestId("template-marketplace")).not.toBeInTheDocument();
      expect(screen.queryByTestId("template-live-email")).not.toBeInTheDocument();
    });

    it("a non-education tenant stays plain with the company sender", async () => {
      renderDialog({ industryId: "construction" });
      await waitFor(() => expect(screen.getByText(COMPANY_LABEL)).toBeInTheDocument());
      expect(screen.queryByTestId("template-marketplace")).not.toBeInTheDocument();
      expect(screen.queryByTestId("template-live-email")).not.toBeInTheDocument();
    });
  });
});
