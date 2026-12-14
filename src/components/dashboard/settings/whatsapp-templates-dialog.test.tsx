// @vitest-environment jsdom
//
// EDGEX-273: the WhatsApp template manager dialog — status badges, rejected reason, a form that only submits what Meta
// would accept (one example per blank, live preview), and a delete confirm that warns about the 30-day name lock.

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, cleanup, waitFor, within } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";

const h = vi.hoisted(() => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("sonner", () => ({ toast: h.toast }));

import { WhatsAppTemplatesDialog } from "./whatsapp-templates-dialog";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Row = Record<string, any>;

const LIST = [
  { id: "1", name: "welcome_note", language: "en", category: "UTILITY", status: "APPROVED", rejectedReason: null, bodyText: "Welcome!" },
  { id: "2", name: "new_offer", language: "en", category: "MARKETING", status: "REJECTED", rejectedReason: "INVALID_FORMAT", bodyText: "Buy now" },
  { id: "3", name: "waiting_one", language: "en", category: "UTILITY", status: "PENDING", rejectedReason: null, bodyText: "Hi" },
  { id: "4", name: "appeal_one", language: "en", category: "UTILITY", status: "IN_APPEAL", rejectedReason: null, bodyText: "Hi" },
  { id: "5", name: "paused_one", language: "en", category: "UTILITY", status: "PAUSED", rejectedReason: null, bodyText: "Hi" },
];

let calls: Array<{ url: string; init?: RequestInit }>;
let postResult: { status: number; body: unknown };

beforeEach(() => {
  h.toast.success.mockClear();
  h.toast.error.mockClear();
  calls = [];
  postResult = { status: 200, body: { data: { id: "9", status: "PENDING", category: "UTILITY" } } };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url, init });
      if (init?.method === "POST") return { ok: postResult.status < 300, status: postResult.status, json: async () => postResult.body };
      if (init?.method === "DELETE") return { ok: true, status: 200, json: async () => ({ data: {} }) };
      return { ok: true, status: 200, json: async () => ({ data: { templates: LIST } }) };
    }),
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const show = () => render(<WhatsAppTemplatesDialog open onOpenChange={vi.fn()} channel={{ id: "ch1", display_name: "Meta Test Number" }} />);
const row = (name: string) => document.querySelector(`[data-template-row="${name}"]`) as HTMLElement;
const submitBtn = () => screen.getByRole("button", { name: "Submit for approval" });
const type = (label: RegExp | string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });

describe("WhatsAppTemplatesDialog — list", () => {
  it("shows a badge per status and the rejected reason", async () => {
    show();
    await screen.findByText("welcome_note");
    expect(within(row("welcome_note")).getByText("Approved")).toHaveAttribute("data-variant", "success");
    expect(within(row("waiting_one")).getByText("Waiting")).toHaveAttribute("data-variant", "warning");
    expect(within(row("appeal_one")).getByText("Waiting")).toHaveAttribute("data-variant", "warning");
    expect(within(row("new_offer")).getByText("Rejected")).toHaveAttribute("data-variant", "destructive");
    expect(within(row("new_offer")).getByText("Rejected: INVALID_FORMAT")).toBeInTheDocument();
    expect(within(row("paused_one")).getByText("Paused")).toHaveAttribute("data-variant", "secondary");
    expect(calls[0].url).toBe("/api/v1/inbox/channels/ch1/templates");
  });

  it("Refresh loads the list again", async () => {
    show();
    await screen.findByText("welcome_note");
    fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
    await waitFor(() => expect(calls.filter((c) => !c.init?.method)).toHaveLength(2));
  });

  it("delete asks first, warns about the 30-day name lock, then deletes by name", async () => {
    show();
    await screen.findByText("welcome_note");
    fireEvent.click(within(row("new_offer")).getByRole("button", { name: "Delete" }));
    expect(await screen.findByText("Delete new_offer?")).toBeInTheDocument();
    expect(screen.getByText("You can't reuse this name for 30 days.")).toBeInTheDocument();
    expect(calls.some((c) => c.init?.method === "DELETE")).toBe(false);
    fireEvent.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: /Delete/ }));
    await waitFor(() => expect(calls.find((c) => c.init?.method === "DELETE")?.url).toBe("/api/v1/inbox/channels/ch1/templates?name=new_offer"));
  });
});

describe("WhatsAppTemplatesDialog — new template", () => {
  const openForm = async () => {
    show();
    await screen.findByText("welcome_note");
    fireEvent.click(screen.getByRole("button", { name: "New template" }));
  };

  it("adds one example box per blank, previews live, and enables Submit only when valid", async () => {
    await openForm();
    expect(submitBtn()).toBeDisabled();
    type("Name", "Stage Check");
    expect((screen.getByLabelText("Name") as HTMLInputElement).value).toBe("stage_check");
    type("Body", "Hi {{1}}, your {{2}} application has an update. Reply to continue.");
    expect(screen.getByLabelText("Example for {{1}}")).toBeInTheDocument();
    expect(screen.getByLabelText("Example for {{2}}")).toBeInTheDocument();
    expect(screen.queryByLabelText("Example for header {{1}}")).toBeNull();
    expect(submitBtn()).toBeDisabled(); // examples missing
    type("Example for {{1}}", "Ram");
    type("Example for {{2}}", "UK");
    const preview = document.querySelector("[data-template-preview]") as HTMLElement;
    expect(preview.textContent).toBe("Hi Ram, your UK application has an update. Reply to continue.");
    expect(submitBtn()).not.toBeDisabled();

    type("Body", "{{1}} starts the message");
    expect(screen.getByText("Body: can't start or end with a blank.")).toBeInTheDocument();
    expect(submitBtn()).toBeDisabled();
  });

  it("a header blank gets its own example box", async () => {
    await openForm();
    type("Header (optional)", "Update for {{1}}");
    expect(screen.getByLabelText("Example for header {{1}}")).toBeInTheDocument();
  });

  it("posts the template (examples sized to the blanks), toasts, and goes back to a fresh list", async () => {
    await openForm();
    type("Name", "edgex_stage_check");
    type("Body", "Hi {{1}}, your application has an update. Reply to continue.");
    type("Example for {{1}}", "Ram");
    type("Footer (optional)", "Admizz");
    fireEvent.click(submitBtn());
    await waitFor(() => expect(h.toast.success).toHaveBeenCalledWith("Sent to WhatsApp for approval. This usually takes a few minutes."));
    const sent = calls.find((c) => c.init?.method === "POST")!;
    expect(sent.url).toBe("/api/v1/inbox/channels/ch1/templates");
    expect(JSON.parse(sent.init!.body as string) as Row).toEqual({
      name: "edgex_stage_check", language: "en", category: "UTILITY", headerText: "", footerText: "Admizz",
      bodyText: "Hi {{1}}, your application has an update. Reply to continue.", examples: { header: [], body: ["Ram"] },
    });
    expect(await screen.findByRole("button", { name: "New template" })).toBeInTheDocument();
    expect(calls.filter((c) => !c.init?.method)).toHaveLength(2);
  });

  it("a refused submit shows the server's reason and keeps the form", async () => {
    postResult = { status: 502, body: { error: { code: "WHATSAPP_ERROR", message: "Template name already used." } } };
    await openForm();
    type("Name", "dup_name");
    type("Body", "Hello there.");
    fireEvent.click(submitBtn());
    await waitFor(() => expect(h.toast.error).toHaveBeenCalledWith("Template name already used."));
    expect(submitBtn()).toBeInTheDocument();
  });
});
