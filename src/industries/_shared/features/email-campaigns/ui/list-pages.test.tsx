// @vitest-environment jsdom
// EDGEX-321: the Email campaigns and SMS list pages.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, cleanup, fireEvent, act, within } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { answerConfirm } from "@/components/ui/confirm-test-utils";

const push = vi.hoisted(() => vi.fn());
const draws = vi.hoisted(() => ({ n: 0 }));
vi.mock("@/industries/education-consultancy/features/email-templates/lib/render", async (original) => {
  const real = await original<typeof import("@/industries/education-consultancy/features/email-templates/lib/render")>();
  return { ...real, renderTemplateEmail: (input: Parameters<typeof real.renderTemplateEmail>[0]) => (draws.n++, real.renderTemplateEmail(input)) };
});
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() } }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push, refresh: vi.fn() }) }));
// Radix menus need pointer events jsdom does not have: the items are drawn open.
vi.mock("@/components/ui/dropdown-menu", () => ({
  DropdownMenu: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  DropdownMenuTrigger: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  DropdownMenuContent: ({ children }: { children: React.ReactNode }) => <div data-testid="menu">{children}</div>,
  DropdownMenuItem: ({ children, onClick }: { children: React.ReactNode; onClick: () => void }) => <button role="menuitem" onClick={onClick}>{children}</button>,
}));

import { EmailCampaignsDashboard } from "./email-campaigns-dashboard";
import { SmsDashboard } from "../../sms/ui/sms-dashboard";

class RO { observe() {} unobserve() {} disconnect() {} }
(globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = RO;

type Row = Record<string, unknown> & { id: string };
const row = (id: string, status = "sent", over: Record<string, unknown> = {}): Row => ({
  id, name: `Campaign ${id}`, status, subject_template: "Hello", body: "Hello", body_template: "<p>Mine</p>", design: null, audience_filter: null,
  recipients_total: status === "sent" ? 10 : 0, recipients_sent: status === "sent" ? 9 : 0, recipients_suppressed: status === "sent" ? 1 : 0, recipients_failed: 0,
  scheduled_for: null, started_at: null, completed_at: null, failure_reason: null, updated_at: "2026-12-29T10:00:00Z", reserved_credits: null, ...over,
});

const calls: { url: string; method: string; body?: string }[] = [];
let rows: Row[] = [];
let summaryFails = false;
let problem: { id: string; name: string; failure_reason: string } | null = null;
/** Set to hold back the answer for a matching list request. */
let hold: ((url: string) => Promise<void> | undefined) | null = null;

const json = (body: unknown, ok = true) => ({ ok, status: ok ? 200 : 503, json: async () => body });

beforeEach(() => {
  calls.length = 0;
  rows = [];
  summaryFails = false;
  problem = null;
  draws.n = 0;
  hold = null;
  push.mockClear();
  vi.useFakeTimers();
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    calls.push({ url, method, body: init?.body as string | undefined });
    const [path, query] = url.split("?");
    if (path.endsWith("/summary")) {
      if (summaryFails) return json({ error: { code: "X", message: "no" } }, false);
      const n = rows.length;
      return json({ data: { counts: { all: n, draft: 0, scheduled: 0, sent: n, attention: 0 }, last30: { sent: 5, failed: 1, campaigns: 1 }, weeks: [0, 0, 0, 0, 0, 5], next: null, problem } });
    }
    if (path.endsWith("/credits")) return json({ data: { account: { balance: 100, reserved: 5 } } });
    if (path.endsWith("/settings")) return json({ data: { low_credit_threshold: 10, quiet_hours_enabled: false, resolved_timezone: "Asia/Kathmandu" } });
    if (path.endsWith("/template-values")) return json({ data: { brand: { name: "Acme", logoUrl: null, color: null, accent: null, helpEmail: null }, mailing_address: null } });
    if (path.endsWith("/audience-count")) return json({ data: { sendable: 412 } });
    if (method === "POST" && path.endsWith("blasts")) return json({ data: { id: "new1" } });
    if (method !== "GET") return json({ data: {} });
    await hold?.(url);
    const q = new URLSearchParams(query);
    const found = rows.filter((r) => String(r.name).toLowerCase().includes((q.get("q") ?? "").toLowerCase()));
    const page = Number(q.get("page"));
    return json({ data: found.slice((page - 1) * 20, page * 20), meta: { total: found.length } });
  }));
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); });

const wait = (ms = 0) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const email = async () => { render(<EmailCampaignsDashboard canSendEmail timeZone="Asia/Kathmandu" designs={false} />); await wait(); };
const sms = async () => { render(<SmsDashboard canSendSms isAdmin timeZone="Asia/Kathmandu" />); await wait(); };
const posts = () => calls.filter((c) => c.method === "POST" && /blasts$/.test(c.url));
const names = () => screen.queryAllByRole("heading", { level: 3 }).map((h) => h.textContent);
const type = async (label: string, value: string) => { fireEvent.change(screen.getByRole("searchbox", { name: label }), { target: { value } }); await wait(350); };

describe.each([["email", email], ["sms", sms]])("%s: new campaign", (_name, page) => {
  it("Cancel saves nothing", async () => {
    await page();
    fireEvent.click(screen.getAllByRole("button", { name: "New campaign" })[0]);
    fireEvent.change(screen.getByRole("textbox", { name: "Name" }), { target: { value: "Intake" } });
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await wait();
    expect(posts()).toEqual([]);
  });

  it("Create saves once however often it is pressed, then opens the write page", async () => {
    await page();
    fireEvent.click(screen.getAllByRole("button", { name: "New campaign" })[0]);
    expect(screen.getByRole("button", { name: "Create" })).toBeDisabled();
    fireEvent.change(screen.getByRole("textbox", { name: "Name" }), { target: { value: "  Intake " } });
    const form = screen.getByRole("textbox", { name: "Name" }).closest("form")!;
    fireEvent.submit(form);
    fireEvent.submit(form);
    await wait();
    expect(posts()).toHaveLength(1);
    expect(JSON.parse(posts()[0].body!).name).toBe("Intake");
    expect(push).toHaveBeenCalledTimes(1);
  });
});

describe("list", () => {
  const many = (n: number) => Array.from({ length: n }, (_, i) => row(`${i + 1}`));

  it("Show more adds the rest without repeats", async () => {
    rows = many(45);
    await email();
    expect(names()).toHaveLength(20);
    rows = [row("late"), ...rows]; // someone else created one meanwhile
    fireEvent.click(screen.getByRole("button", { name: "Show more" }));
    await wait();
    expect(names()).toHaveLength(39);
    expect(new Set(names()).size).toBe(39);
    expect(screen.getByText(/Showing 39 of 46/)).toBeInTheDocument();
  });

  const showMore = async () => { fireEvent.click(screen.getByRole("button", { name: "Show more" })); await wait(); };

  it("Show more always moves forward when campaigns are created between pages, and goes away at the end", async () => {
    rows = many(60);
    await email();
    await showMore();
    rows = [row("late"), ...rows];
    await showMore();
    expect(names()).toHaveLength(59);
    await showMore(); // page 3 again is all repeats, so it goes on to page 4
    expect(names()).toHaveLength(60);
    expect(new Set(names()).size).toBe(60);
    expect(screen.getByText(/Showing 60 of 61/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Show more" })).toBeNull();
  });

  it("Show more after a delete asks for the page that now holds the moved row", async () => {
    rows = many(45);
    await sms();
    await showMore();
    fireEvent.click(within(screen.getAllByTestId("campaign-row")[0]).getByRole("menuitem", { name: "Delete" }));
    vi.useRealTimers();
    await answerConfirm("confirm");
    await vi.waitFor(() => expect(names()).toHaveLength(39));
    rows = rows.slice(1);
    calls.length = 0;
    fireEvent.click(screen.getByRole("button", { name: "Show more" }));
    await vi.waitFor(() => expect(names()).toHaveLength(40));
    expect(calls.filter((c) => c.url.includes("page=")).map((c) => c.url)).toEqual(["/api/v1/sms/blasts?pageSize=20&page=2"]);
  });

  it.each([
    ["queued", 0, "Counting people…"],
    ["sending", 0, "Counting people…"],
    ["cancelled", 0, "Nobody got it"],
    ["draft", 0, "No people yet"],
  ])("%s with %i people says %s", async (status, total, text) => {
    rows = [row("x", status, { recipients_total: total })];
    await email();
    expect(screen.getByText(text)).toBeInTheDocument();
  });

  it("dates a failed campaign that had people as Tried", async () => {
    rows = [row("x", "failed", { recipients_total: 5, completed_at: "2026-12-29T10:00:00Z" })];
    await email();
    const el = screen.getByTestId("campaign-row");
    expect(within(el).getByText("Tried")).toBeInTheDocument();
    expect(within(el).queryByText("Sent")).toBeNull();
  });

  it("Fix it reopens once however often it is pressed", async () => {
    problem = { id: "x", name: "Visa", failure_reason: "No leads matched." };
    rows = [row("x", "failed")];
    await email();
    const fix = screen.getByRole("button", { name: "Fix it" });
    fireEvent.click(fix);
    fireEvent.click(fix);
    await wait();
    expect(calls.filter((c) => c.url.endsWith("/reopen"))).toHaveLength(1);
  });

  it("does not draw the emails again while typing a search", async () => {
    const design = { design: "clean", eyebrow: "", heading: "Hi", body_html: "<p>x</p>", cta_label: "", cta_url: "", signoff: "" };
    rows = [row("apple", "sent", { design })];
    render(<EmailCampaignsDashboard canSendEmail timeZone="Asia/Kathmandu" designs />);
    await wait();
    const drawn = draws.n;
    expect(drawn).toBeGreaterThan(0);
    await type("Search campaigns", "app");
    expect(draws.n).toBe(drawn);
  });

  it("ignores the answer to an older search", async () => {
    rows = [row("apple"), row("pear")];
    await email();
    let release = () => {};
    hold = (url) => (url.includes("q=apple") ? new Promise<void>((r) => (release = r)) : undefined);
    await type("Search campaigns", "apple");
    await type("Search campaigns", "pear");
    release();
    await wait();
    expect(names()).toEqual(["Campaign pear"]);
  });

  it("keeps the list, without numbers, when the summary fails", async () => {
    rows = many(2);
    summaryFails = true;
    await email();
    expect(names()).toHaveLength(2);
    expect(screen.queryByTestId("page-title-count")).toBeNull();
    expect(screen.queryByText("Emails sent, last 30 days")).toBeNull();
    expect(screen.getByRole("radio", { name: "All" })).toBeInTheDocument();
  });

  it("offers to clear a search that finds nothing, and shows the first-time page with no campaigns", async () => {
    rows = many(1);
    await email();
    await type("Search campaigns", "zzz");
    fireEvent.click(screen.getByRole("button", { name: "Clear search and filter" }));
    await wait(350);
    expect(names()).toHaveLength(1);
    cleanup();
    rows = [];
    await email();
    expect(screen.getByText("No email campaigns yet")).toBeInTheDocument();
  });

  const STATUSES = [
    ["draft", "Draft", "Continue", ["Rename", "Delete"]],
    ["scheduled", "Scheduled", "View", []],
    ["queued", "Waiting to send", "View", []],
    ["sending", "Sending", "View", []],
    ["throttled", "Sending, daily limit reached", "View", []],
    ["sent", "Sent", "View", ["Delete"]],
    ["partially_failed", "Some failed", "View", ["Delete"]],
    ["failed", "Not sent", "Fix", ["Delete"]],
    ["cancelled", "Cancelled", "View", ["Delete"]],
  ] as const;

  it.each(STATUSES)("%s: word, button and menu", async (status, word, button, menu) => {
    rows = [row("x", status, { scheduled_for: status === "scheduled" ? "2027-01-03T04:15:00Z" : null })];
    await email();
    const el = screen.getByTestId("campaign-row");
    expect(el.querySelector('[data-slot=status-dot]')).toHaveTextContent(word);
    expect(within(el).getByRole(button === "Fix" ? "button" : "link", { name: button })).toBeInTheDocument();
    expect(within(el).queryAllByRole("menuitem").map((m) => m.textContent)).toEqual(menu);
    if (status === "scheduled") expect(within(el).getByText("About 412 people")).toBeInTheDocument();
    if (status === "sent") expect(within(el).getByTitle("On the do-not-contact list")).toHaveTextContent("1 left out");
  });

  it("Fix reopens, then opens the write page", async () => {
    rows = [row("x", "failed", { failure_reason: "No leads matched." })];
    await email();
    fireEvent.click(screen.getByRole("button", { name: "Fix" }));
    await wait();
    expect(calls.some((c) => c.method === "POST" && c.url === "/api/v1/email-blasts/x/reopen")).toBe(true);
    expect(push).toHaveBeenCalledWith("/email-campaigns/x");
  });

  it("SMS has no Fix, shows people and credits held, and reads a blank message as nothing written", async () => {
    rows = [row("x", "failed"), row("y", "scheduled", { body: " ", recipients_total: 231, reserved_credits: 240, scheduled_for: "2027-01-04T05:15:00Z" })];
    await sms();
    expect(screen.queryByRole("button", { name: "Fix" })).toBeNull();
    expect(screen.getByText("231 people")).toBeInTheDocument();
    expect(screen.getByText("240 credits held")).toBeInTheDocument();
    expect(screen.getByText("Nothing written yet")).toBeInTheDocument();
  });

  it("asks before deleting, then drops the row and reads the numbers again", async () => {
    rows = many(2);
    await sms();
    const before = calls.filter((c) => c.url.endsWith("/summary")).length;
    fireEvent.click(within(screen.getAllByTestId("campaign-row")[0]).getByRole("menuitem", { name: "Delete" }));
    vi.useRealTimers();
    await answerConfirm("confirm");
    await vi.waitFor(() => expect(names()).toEqual(["Campaign 2"]));
    expect(calls.some((c) => c.method === "DELETE" && c.url === "/api/v1/sms/blasts/1")).toBe(true);
    expect(calls.filter((c) => c.url.endsWith("/summary")).length).toBe(before + 1);
  });
});
