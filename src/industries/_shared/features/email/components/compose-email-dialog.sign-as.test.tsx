// @vitest-environment jsdom
//
// EDGEX-214: the "Sign as" select in the New email pop-up: the owner only (the server sends the options), company / no-reply sender only.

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
let isOwner = true;
let templateValueUrls: string[] = [];
const SITA = "11111111-aaaa-4aaa-8aaa-111111111111";
const GMAIL = { id: "11111111-1111-1111-1111-111111111111", email: "manish@gmail.com", display_name: "Manish", provider: "gmail" };

beforeAll(() => {
  const proto = Element.prototype as unknown as Record<string, unknown>;
  proto.hasPointerCapture ??= () => false;
  proto.setPointerCapture ??= () => {};
  proto.releasePointerCapture ??= () => {};
  proto.scrollIntoView ??= () => {};
});
beforeEach(() => {
  viewportWide = true; mqListeners = []; stubMatchMedia();
  sendBodies = []; isOwner = true; templateValueUrls = [];
  values = { first_name: "Sita", last_name: "Sharma", university: "University of Melbourne", country: "Australia", course: "Master of IT", intake: "February 2027", counselor: "Rohan Karki", company: "Admizz Education" };
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: { body?: string }) => {
    if (url.includes("/email/company-sender")) return { ok: true, json: async () => ({ data: COMPANY }) };
    if (url.includes("/email/inboxes")) return { ok: true, json: async () => ({ data: [GMAIL] }) };
    if (url.includes("/email/template-values")) {
      const as = new URL(url, "http://x").searchParams.get("sign_as");
      templateValueUrls.push(url);
      const name = as === SITA ? "Sita Rai" : "Manish Sharma";
      return { ok: true, json: async () => ({ data: { values, facts: { university: values.university, country: values.country }, sender: { name }, ...(isOwner ? { sign_as_options: [{ user_id: "user-1", name: "Manish Sharma" }, { user_id: SITA, name: "Sita Rai" }] } : {}) } }) };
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
async function chooseFrom(label: string) {
  const trigger = (await screen.findAllByRole("combobox"))[0]; // the From picker comes first
  await waitFor(() => expect(trigger).toBeEnabled());
  trigger.focus();
  fireEvent.keyDown(trigger, { key: "Enter" });
  fireEvent.click(await screen.findByRole("option", { name: label }));
}

const GMAIL_LABEL = "Manish <manish@gmail.com>";

describe("Sign as (owner only, company / no-reply sender only)", () => {
  it("the owner sees it for the no-reply sender; picking a name refetches the preview and Send carries the id", async () => {
    renderDialog({ currentUserId: "user-1" });
    await chooseFrom(NO_REPLY_LABEL);
    await screen.findByTestId("template-marketplace");
    const box = await screen.findByTestId("sign-as");
    await waitFor(() => expect(screen.getByTestId("template-live-email").textContent).toContain("Manish Sharma"));
    const trigger = within(box).getByRole("combobox");
    trigger.focus();
    fireEvent.keyDown(trigger, { key: "Enter" });
    fireEvent.click(await screen.findByRole("option", { name: "Sita Rai" }));
    await waitFor(() => expect(screen.getByTestId("template-live-email").textContent).toContain("Sita Rai"));
    expect(templateValueUrls.some((u) => u.includes(`sign_as=${SITA}`))).toBe(true);
    const gallery = screen.getByTestId("template-marketplace");
    fireEvent.click(within(within(gallery).getByTestId("ready-visa")).getByRole("button", { name: "Use this" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Send" })).toBeEnabled());
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(sendBodies).toHaveLength(1));
    expect(sendBodies[0].sign_as_user_id).toBe(SITA);
    expect(sendBodies[0].from_account_id).toBe("no-reply");
  });

  it("is hidden for a personal Gmail sender, and switching from the company sender to Gmail resets the pick to Me", async () => {
    renderDialog({ currentUserId: "user-1" });
    await chooseFrom(NO_REPLY_LABEL);
    const box = await screen.findByTestId("sign-as");
    const trigger = within(box).getByRole("combobox");
    trigger.focus();
    fireEvent.keyDown(trigger, { key: "Enter" });
    fireEvent.click(await screen.findByRole("option", { name: "Sita Rai" }));
    await chooseFrom(GMAIL_LABEL);
    await waitFor(() => expect(screen.queryByTestId("sign-as")).not.toBeInTheDocument());
    await chooseFrom(NO_REPLY_LABEL);
    const back = await screen.findByTestId("sign-as");
    expect(within(back).getByRole("combobox")).toHaveTextContent(/^Me/);
  });

  it("a non-owner never sees it and Send has no sign_as_user_id", async () => {
    isOwner = false;
    renderDialog({ currentUserId: "user-1" });
    await chooseFrom(NO_REPLY_LABEL);
    const gallery = await screen.findByTestId("template-marketplace");
    expect(screen.queryByTestId("sign-as")).not.toBeInTheDocument();
    fireEvent.click(within(within(gallery).getByTestId("ready-visa")).getByRole("button", { name: "Use this" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Send" })).toBeEnabled());
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(sendBodies).toHaveLength(1));
    expect("sign_as_user_id" in sendBodies[0]).toBe(false);
  });
});
