// @vitest-environment jsdom
// EDGEX-312: designs in the composer, send later in the review window, and the scheduled / not sent views.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, cleanup, fireEvent, act } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { toast } from "sonner";
import { pickDay } from "../../outreach/ui/test-pick-day";
import type { EmailBlastRow } from "../lib/types";

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() } }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }) }));
vi.mock("@/components/filters/advanced-filter-bar", () => ({ AdvancedFilterBar: () => null }));
vi.mock("@/hooks/use-edu-taxonomy", () => ({ useEduTaxonomy: () => ({ fieldsOfStudy: [], studyLevels: [] }) }));
vi.mock("@/industries/_shared/features/email/components/html-source-editor", () => ({
  HtmlSourceEditor: ({ value }: { value: string }) => <textarea aria-label="HTML" readOnly value={value} />,
}));

import { BlastComposer } from "./blast-composer";
import { BlastDetail } from "./blast-detail";
import { SendConfirmDialog } from "./send-confirm-dialog";
import { wallClockLabel, toCompanyLocal } from "../lib/company-time";

class RO { observe() {} unobserve() {} disconnect() {} }
(globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = RO;

const patches: Record<string, unknown>[] = [];
beforeEach(() => {
  patches.length = 0;
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    if (init?.method === "PATCH") patches.push(JSON.parse(String(init.body)));
    const data = url.includes("template-values")
      ? { brand: { name: "Acme Study", logoUrl: null, color: null, accent: null, helpEmail: null }, mailing_address: null }
      : url.includes("audience-count") ? { matched: 3, sendable: 3, sampleNames: [] } : url.includes("settings") ? {} : [];
    return { ok: true, json: async () => ({ data }) };
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.useRealTimers(); });

const blast = (over: Partial<EmailBlastRow> = {}) => ({
  id: "b1", name: "Intake", subject_template: "Hello", body_template: "<p>Mine</p>", from_name_override: null, audience_filter: null, status: "draft",
  design: null, scheduled_for: null, scheduled_by: null, failure_reason: null, recipients_total: 0, recipients_sent: 0, recipients_failed: 0, recipients_suppressed: 0, ...over,
}) as EmailBlastRow;
const composer = (b: EmailBlastRow, designs = true) =>
  render(<BlastComposer blast={b} designs={designs} timeZone="Asia/Kathmandu" onSent={vi.fn()} canSendEmail isAdmin />);
const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

describe("composer", () => {
  beforeEach(() => vi.useFakeTimers());

  it("opens an HTML draft as Own HTML and saves nothing by itself", async () => {
    composer(blast());
    await wait(3000);
    expect(screen.getByRole("button", { name: /Own HTML/ })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByLabelText("HTML")).toHaveValue("<p>Mine</p>");
    expect(patches).toEqual([]);
  });

  it("starts a new campaign on Clean, keeps the words when the design changes, and saves both", async () => {
    composer(blast({ body_template: " " }));
    await wait(3000);
    expect(screen.getByRole("button", { name: /Clean/ })).toHaveAttribute("aria-pressed", "true");
    expect(patches).toEqual([]);
    fireEvent.click(screen.getByRole("button", { name: /Letterhead/ }));
    await wait(1000);
    expect(patches).toHaveLength(1);
    expect(patches[0].design).toMatchObject({ design: "letter", heading: "Hi {{first_name}},", cta_url: "" });
  });

  it("has no Design row for a company without designs, and sends no design", async () => {
    composer(blast({ body_template: " " }), false);
    await wait(100);
    expect(screen.queryByRole("group", { name: "Design" })).toBeNull();
    fireEvent.change(screen.getByLabelText("Campaign name"), { target: { value: "x" } });
    await wait(1000);
    expect(patches).toHaveLength(1);
    expect(patches[0]).not.toHaveProperty("design");
  });
});

describe("a campaign that is not ready", () => {
  it("says what is missing and keeps the review window closed", async () => {
    const base = global.fetch;
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) =>
      url.endsWith("/preview")
        ? { ok: false, status: 422, json: async () => ({ error: { code: "VALIDATION_ERROR", message: "Validation failed", details: { design: ["Write your message first."] } } }) }
        : base(url, init)));
    composer(blast({ body_template: " " }));
    fireEvent.click(screen.getByRole("button", { name: "Review & send" }));
    await vi.waitFor(() => expect(toast.error).toHaveBeenCalledWith("Write your message first."));
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});

describe("review and send", () => {
  it("schedules the picked company time, and only after the count is typed", () => {
    const onConfirm = vi.fn();
    const preview = {
      audience: { matched: 3, sendable: 3, excluded: { noEmail: 0, malformed: 0, suppressed: 0, duplicateEmail: 0 } },
      message: { personalized: false }, sender: { from: "a@b.c", replyTo: null }, cap: { dailyCap: 100, sentToday: 0, remaining: 100, overCapBy: 0, willThrottle: false }, samples: [],
    };
    render(<SendConfirmDialog open onOpenChange={vi.fn()} preview={preview} sending={false} error={null} timeZone="Asia/Kathmandu" onConfirm={onConfirm} />);
    expect(screen.getByRole("button", { name: "Send now" })).toBeDisabled();
    fireEvent.click(screen.getByRole("radio", { name: "Send later" }));
    expect(screen.getByText("Nepal Time")).toBeInTheDocument();
    pickDay("Send on", "January 4, 2030");
    fireEvent.change(screen.getByLabelText(/Type/), { target: { value: "3" } });
    fireEvent.click(screen.getByRole("button", { name: "Schedule for Jan 4, 2030, 9:00 AM" }));
    expect(onConfirm).toHaveBeenCalledWith("2030-01-04T09:00");
  });

  it("reads and writes company time, not the browser's", () => {
    expect(toCompanyLocal("2027-01-04T04:15:00Z", "Asia/Kathmandu")).toBe("2027-01-04T10:00");
    expect(wallClockLabel("2030-01-04T10:00")).toBe("Jan 4, 2030, 10:00 AM");
  });
});

describe("after scheduling", () => {
  const detail = (b: EmailBlastRow) => render(<BlastDetail blast={b} canSendEmail onRefresh={vi.fn()} designs timeZone="Asia/Kathmandu" />);

  it("shows when it goes out, with no counts or empty table", async () => {
    detail(blast({ status: "scheduled", scheduled_for: "2030-01-04T04:15:00Z", scheduled_by_name: "Sam" }));
    expect(screen.getByText("Goes out Fri, Jan 4, 2030, 10:00 AM")).toBeInTheDocument();
    expect(await screen.findByText("Nepal Time · about 3 people · scheduled by Sam")).toBeInTheDocument();
    for (const name of ["Change time", "Cancel and edit"]) expect(screen.getByRole("button", { name })).toBeInTheDocument();
    expect(screen.queryByText("Recipients")).toBeNull();
    expect(screen.queryByRole("button", { name: "Cancel campaign" })).toBeNull();
  });

  it("says who it goes to in words, and All leads for an empty filter", async () => {
    detail(blast({ status: "scheduled", scheduled_for: "2030-01-04T04:15:00Z" }));
    expect(screen.getByText("Audience: All leads")).toBeInTheDocument();
    cleanup();
    const tree = { conjunction: "and", conditions: [{ id: "1", field: "status", op: "is", value: "contacted" }] };
    detail(blast({ status: "scheduled", scheduled_for: "2030-01-04T04:15:00Z", audience_filter: tree as never }));
    expect(await screen.findByText("Audience: Status: Contacted")).toBeInTheDocument();
  });

  it("says Not sent and why", () => {
    detail(blast({ status: "failed", failure_reason: "No leads matched the filter." }));
    expect(screen.getByText("Not sent")).toBeInTheDocument();
    expect(screen.getByText("No leads matched the filter.")).toBeInTheDocument();
    expect(screen.queryByText("Recipients")).toBeNull();
  });
});

describe("send to missing people (EDGEX-330)", () => {
  const detail = (over: Partial<EmailBlastRow>, canSendEmail = true) =>
    render(<BlastDetail blast={blast(over)} canSendEmail={canSendEmail} onRefresh={vi.fn()} designs timeZone="Asia/Kathmandu" />);
  const button = () => screen.queryByRole("button", { name: "Send to missing people" });

  it.each([
    ["sent", 5, true], ["partially_failed", 5, true], ["failed", 5, true], ["failed", 0, false],
    ["draft", 0, false], ["scheduled", 0, false], ["sending", 5, false], ["cancelled", 5, false],
  ] as const)("%s with %i on the list: button %s", (status, recipients_total, shown) => {
    detail({ status, recipients_total });
    expect(!!button()).toBe(shown);
  });

  it("is hidden from someone who cannot send", () => {
    detail({ status: "sent", recipients_total: 5 }, false);
    expect(button()).toBeNull();
  });

  const open = async (willGet: number) => {
    vi.stubGlobal("fetch", vi.fn(async (url: string) => ({
      ok: true,
      json: async () => ({
        data: url.includes("send-missing")
          ? { willGet, leftOut: { onList: 200, sameSubject: 0, sameSubjectCampaigns: [], noEmail: 0, malformed: 2, suppressed: 0, duplicateEmail: 0, maybeSent: 0 }, cap: { dailyCap: 10000, sentToday: 0, remaining: 10000 } }
          : [],
      }),
    })));
    detail({ status: "sent", recipients_total: 200 });
    fireEvent.click(button()!);
    await screen.findByText("Already on this campaign's list");
  };

  it("keeps Send off until the number is typed, and shows only the lines above 0", async () => {
    await open(3709);
    const send = screen.getByRole("button", { name: "Send" });
    expect(send).toBeDisabled();
    expect(screen.queryByText("Unsubscribed")).toBeNull();
    fireEvent.change(screen.getByLabelText(/Type/), { target: { value: "3709" } });
    expect(send).toBeEnabled();
  });

  it("nobody missing: says so and offers no Send", async () => {
    await open(0);
    expect(screen.getByText("Everyone who matches is already on the list.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Send" })).toBeNull();
  });
});
