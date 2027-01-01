// @vitest-environment jsdom
//
// TodayWorklist — the Outreach "Today" list at scale: paged with a TRUE total, rows can be ticked, ticking the page offers
// "select all N matching" (acted on server-side), and the bulk bar offers Send now / Schedule only where EdgeX can send.

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor, cleanup, within } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";

class ResizeObserverStub {
  observe() {}
  unobserve() {}
  disconnect() {}
}
(global as unknown as { ResizeObserver: typeof ResizeObserverStub }).ResizeObserver = ResizeObserverStub;

// the single-draft panel and the bulk dialog have their own tests — stubs that expose what the list hands them
vi.mock("./draft-review-panel", () => ({
  DraftReviewPanel: ({ draft }: { draft: { subject: string } | null }) => (draft ? <div data-testid="panel">{draft.subject}</div> : null),
}));
vi.mock("./sms-draft-review-panel", () => ({
  SmsDraftReviewPanel: ({ draft }: { draft: { body_html: string } | null }) => (draft ? <div data-testid="sms-panel">{draft.body_html}</div> : null),
}));
// menus draw their items at once: opening them is Radix's job, not ours
vi.mock("@/components/ui/dropdown-menu", () => ({
  DropdownMenu: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  DropdownMenuTrigger: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  DropdownMenuContent: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  DropdownMenuItem: ({ children, onClick }: { children: React.ReactNode; onClick: () => void }) => <button onClick={onClick}>{children}</button>,
}));
const dialogProps = vi.fn();
vi.mock("./bulk-draft-dialog", () => ({
  BulkDraftDialog: (props: Record<string, unknown>) => {
    dialogProps(props);
    return <div data-testid="bulk-dialog">{String(props.action)}</div>;
  },
}));

import { TodayWorklist } from "./today-worklist";
import type { OutreachSummary } from "../hooks/use-outreach-summary";

const PAST = new Date(Date.now() - 3600_000).toISOString();
const draft = (n: number) => ({
  id: `d${n}`, lead_id: `l${n}`, step_order: 1, due_at: PAST, subject: `Subject ${n}`, body_html: "", status: "pending", draft_source: "template",
  leads: { first_name: `Lead${n}`, last_name: "Rai", email: `l${n}@x.com` },
  sequence_enrollments: { sequence_id: "s1", status: "active", email_sequences: { name: "Welcome" } },
});

let urls: string[];
let total: number;
let capability: { enabled: boolean; sandbox: boolean; sms?: { enabled: boolean; sandbox: boolean } };
let smsRows = false;

beforeEach(() => {
  urls = [];
  total = 1234;
  capability = { enabled: true, sandbox: false };
  smsRows = false;
  dialogProps.mockClear();
  globalThis.fetch = vi.fn(async (url: RequestInfo | URL) => {
    const u = String(url);
    urls.push(u);
    if (u.includes("send-capability")) return { ok: true, json: async () => ({ data: capability }) } as Response;
    const page = Number(new URL(u, "http://x").searchParams.get("page") ?? 1);
    const make = (n: number) =>
      smsRows
        ? { ...draft(n), subject: "", body_html: `Text message ${n}`, channel: "sms", leads: { first_name: `Lead${n}`, last_name: "Rai", email: null, phone: `98012345${n}` } }
        : draft(n);
    const rows = Array.from({ length: 3 }, (_, i) => make((page - 1) * 3 + i + 1)); // 3 rows a page keeps the test small
    return { ok: true, json: async () => ({ data: rows, meta: { page, pageSize: 50, total, totalPages: Math.max(1, Math.ceil(total / 50)) } }) } as Response;
  }) as typeof fetch;
});
afterEach(cleanup);

const bar = () => within(screen.getByRole("region", { name: "Bulk actions" }));
const draftUrls = () => urls.filter((u) => u.includes("/outreach/drafts"));

describe("paging", () => {
  it("asks for ONE page and shows the true total — not the length of what was loaded", async () => {
    render(<TodayWorklist isAdmin />);
    await screen.findByText("Page 1 of 25");
    expect(draftUrls()[0]).toBe("/api/v1/outreach/drafts?due=today&page=1&pageSize=50&channel=email&needs=you");
    expect(screen.getByText("Page 1 of 25")).toBeInTheDocument();
    expect(screen.getByText("Lead1 Rai")).toBeInTheDocument();
  });

  it("Next loads the next page; Previous is disabled on page 1", async () => {
    render(<TodayWorklist isAdmin />);
    await screen.findByText("Page 1 of 25");
    expect(screen.getByRole("button", { name: "Previous" })).toBeDisabled();

    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    await screen.findByText("Page 2 of 25");
    expect(draftUrls().at(-1)).toContain("page=2");
    expect(screen.getByText("Lead4 Rai")).toBeInTheDocument();
  });

  it("no pager when everything fits on one page", async () => {
    total = 3;
    render(<TodayWorklist isAdmin />);
    await screen.findByText("Lead1 Rai");
    expect(screen.queryByRole("button", { name: "Next" })).toBeNull();
  });

  it("'Show later ones too' switches the filter and goes back to page 1", async () => {
    render(<TodayWorklist isAdmin />);
    await screen.findByText("Page 1 of 25");
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    await screen.findByText("Page 2 of 25");

    fireEvent.click(screen.getByRole("button", { name: "Show later ones too" }));
    await screen.findByRole("button", { name: "Show only what is due" });
    await waitFor(() => expect(draftUrls().at(-1)).toBe("/api/v1/outreach/drafts?due=all&page=1&pageSize=50&channel=email&needs=you"));
  });

  it("Edit opens the draft", async () => {
    render(<TodayWorklist isAdmin />);
    fireEvent.click(await screen.findByRole("button", { name: "Edit the message for Lead2 Rai" }));
    expect(screen.getByTestId("panel")).toHaveTextContent("Subject 2");
  });
});

describe("selection and bulk actions", () => {
  it("no bulk bar until something is ticked; ticking rows shows the count", async () => {
    render(<TodayWorklist isAdmin />);
    await screen.findByText("Lead1 Rai");
    expect(screen.queryByRole("region", { name: "Bulk actions" })).toBeNull();

    fireEvent.click(screen.getByLabelText("Select Lead1 Rai"));
    fireEvent.click(screen.getByLabelText("Select Lead2 Rai"));
    expect(screen.getByRole("region", { name: "Bulk actions" })).toHaveTextContent("2 selected");
  });

  it("ticking the whole page offers 'select all 1,234'; taking it acts on EVERY matching draft via the filter", async () => {
    render(<TodayWorklist isAdmin />);
    await screen.findByText("Lead1 Rai");
    fireEvent.click(screen.getByLabelText("Select all on this page"));

    expect(screen.getByText(/All 3 on this page are selected/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Select all 1,234 to send" }));
    expect(screen.getByRole("region", { name: "Bulk actions" })).toHaveTextContent("1,234 selected");
    expect(screen.getByText(/All 1,234 to send are selected, across every page/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Send 1,234" }));
    expect(dialogProps).toHaveBeenLastCalledWith(
      expect.objectContaining({ action: "send", count: 1234, selection: { mode: "all", due: "today", channel: "email", needs: "you" }, sandbox: false })
    );
  });

  it("picked rows are sent as ids", async () => {
    render(<TodayWorklist isAdmin />);
    await screen.findByText("Lead1 Rai");
    fireEvent.click(screen.getByLabelText("Select Lead1 Rai"));
    fireEvent.click(screen.getByLabelText("Select Lead3 Rai"));
    fireEvent.click(bar().getByRole("button", { name: "Skip" }));
    expect(dialogProps).toHaveBeenLastCalledWith(expect.objectContaining({ action: "skip", count: 2, selection: { mode: "ids", ids: ["d1", "d3"] } }));
  });

  it("Schedule… opens the schedule dialog", async () => {
    render(<TodayWorklist isAdmin />);
    fireEvent.click(await screen.findByLabelText("Select Lead1 Rai"));
    fireEvent.click(bar().getByRole("button", { name: "Schedule" }));
    expect(screen.getByTestId("bulk-dialog")).toHaveTextContent("schedule");
  });

  it("the selection is dropped when the page changes (it never silently carries ids from another page)", async () => {
    render(<TodayWorklist isAdmin />);
    fireEvent.click(await screen.findByLabelText("Select Lead1 Rai"));
    expect(screen.getByRole("region", { name: "Bulk actions" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    await screen.findByText("Page 2 of 25");
    expect(screen.queryByRole("region", { name: "Bulk actions" })).toBeNull();
  });

  it("Clear drops the selection", async () => {
    render(<TodayWorklist isAdmin />);
    fireEvent.click(await screen.findByLabelText("Select Lead1 Rai"));
    fireEvent.click(screen.getByRole("button", { name: "Clear" }));
    expect(screen.queryByRole("region", { name: "Bulk actions" })).toBeNull();
  });

  it("Send and Schedule are hidden when EdgeX can't send; Skip is always there", async () => {
    capability = { enabled: false, sandbox: true };
    render(<TodayWorklist isAdmin />);
    fireEvent.click(await screen.findByLabelText("Select Lead1 Rai"));
    await waitFor(() => expect(urls.some((u) => u.includes("send-capability"))).toBe(true));
    expect(bar().queryByRole("button", { name: /^Send \d/ })).toBeNull();
    expect(bar().queryByRole("button", { name: "Schedule" })).toBeNull();
    expect(bar().getByRole("button", { name: "Skip" })).toBeInTheDocument();
  });

  it("passes the sandbox flag on so the dialog can warn", async () => {
    capability = { enabled: true, sandbox: true };
    render(<TodayWorklist isAdmin />);
    fireEvent.click(await screen.findByLabelText("Select Lead1 Rai"));
    await waitFor(() => expect(bar().getByRole("button", { name: /^Send \d/ })).toBeInTheDocument());
    fireEvent.click(bar().getByRole("button", { name: /^Send \d/ }));
    expect(dialogProps).toHaveBeenLastCalledWith(expect.objectContaining({ sandbox: true }));
  });
});

describe("text (SMS) channel", () => {
  beforeEach(() => {
    smsRows = true;
    capability = { enabled: false, sandbox: true, sms: { enabled: true, sandbox: true } }; // email sending off, SMS on
  });

  it("asks only for SMS drafts and shows the message (there is no subject)", async () => {
    render(<TodayWorklist isAdmin channel="sms" />);
    await screen.findByText("Page 1 of 25");
    expect(draftUrls()[0]).toBe("/api/v1/outreach/drafts?due=today&page=1&pageSize=50&channel=sms&needs=you");
    expect(screen.getByText("Text message 1")).toBeInTheDocument();
    expect(screen.queryByText("No subject yet")).toBeNull();
  });

  it("a text row opens the SMS review dialog, not the email one", async () => {
    render(<TodayWorklist isAdmin channel="sms" />);
    fireEvent.click(await screen.findByRole("button", { name: "Edit the message for Lead1 Rai" }));
    expect((await screen.findByTestId("sms-panel")).textContent).toBe("Text message 1");
    expect(screen.queryByTestId("panel")).toBeNull();
  });

  it("offers bulk Send now / Schedule from the SMS grant, not the email one, and hands the dialog the SMS channel + sandbox flag", async () => {
    render(<TodayWorklist isAdmin channel="sms" />);
    await screen.findByText("Page 1 of 25");
    fireEvent.click(screen.getByLabelText("Select Lead1 Rai"));
    fireEvent.click(bar().getByRole("button", { name: /^Send \d/ }));
    await screen.findByTestId("bulk-dialog");
    expect(dialogProps).toHaveBeenLastCalledWith(expect.objectContaining({ channel: "sms", sandbox: true, action: "send" }));
  });

  it("hides bulk Send now / Schedule when SMS is not allowed (Skip stays), even though email sending is on", async () => {
    capability = { enabled: true, sandbox: false, sms: { enabled: false, sandbox: true } };
    render(<TodayWorklist isAdmin channel="sms" />);
    await screen.findByText("Page 1 of 25");
    fireEvent.click(screen.getByLabelText("Select Lead1 Rai"));
    expect(bar().queryByRole("button", { name: /^Send \d/ })).toBeNull();
    expect(bar().queryByRole("button", { name: "Schedule" })).toBeNull();
    expect(bar().getByRole("button", { name: "Skip" })).toBeInTheDocument();
  });

  it("'select all matching' carries the channel, so it can never reach the other channel's drafts", async () => {
    render(<TodayWorklist isAdmin channel="sms" />);
    await screen.findByText("Page 1 of 25");
    fireEvent.click(screen.getByLabelText("Select all on this page"));
    fireEvent.click(await screen.findByRole("button", { name: /Select all 1,234/ }));
    fireEvent.click(bar().getByRole("button", { name: "Skip" }));
    await screen.findByTestId("bulk-dialog");
    expect(dialogProps).toHaveBeenLastCalledWith(
      expect.objectContaining({ selection: { mode: "all", due: "today", channel: "sms", needs: "you" } })
    );
  });

  it("an EMAIL view is unaffected: bulk Send now still follows the email grant", async () => {
    smsRows = false;
    capability = { enabled: true, sandbox: false, sms: { enabled: false, sandbox: true } };
    render(<TodayWorklist isAdmin channel="email" />);
    await screen.findByText("Page 1 of 25");
    fireEvent.click(screen.getByLabelText("Select Lead1 Rai"));
    expect(bar().getByRole("button", { name: /^Send \d/ })).toBeInTheDocument();
  });
});


describe("one message", () => {
  const withDraft = (over: Record<string, unknown>) => {
    globalThis.fetch = vi.fn(async (url: RequestInfo | URL) => {
      const u = String(url);
      urls.push(u);
      if (u.includes("send-capability")) return { ok: true, json: async () => ({ data: capability }) } as Response;
      return { ok: true, json: async () => ({ data: [{ ...draft(1), ...over }], meta: { total: 1, totalPages: 1 } }) } as Response;
    }) as typeof fetch;
  };

  it("Send asks first and sends only that message", async () => {
    withDraft({ body_html: "<p>Hello</p>" });
    render(<TodayWorklist isAdmin />);
    fireEvent.click(await screen.findByRole("button", { name: "Send to Lead1 Rai" }));
    expect(screen.getByTestId("bulk-dialog")).toHaveTextContent("send");
    expect(dialogProps).toHaveBeenLastCalledWith(expect.objectContaining({ count: 1, selection: { mode: "ids", ids: ["d1"] } }));
    expect(urls.some((u) => u.includes("/bulk") || u.includes("/send?"))).toBe(false);
  });

  it.each([
    ["without a subject", { subject: "  ", body_html: "<p>Hello</p>" }, "No subject yet"],
    ["without text", { body_html: "<p> </p>" }, "Not written yet"],
  ])("has no Send %s", async (_when, over, said) => {
    withDraft(over);
    render(<TodayWorklist isAdmin />);
    await screen.findByText(said);
    await waitFor(() => expect(screen.getByRole("button", { name: "Edit the message for Lead1 Rai" })).toBeInTheDocument());
    expect(screen.queryByRole("button", { name: /Send to/ })).toBeNull();
  });

  it("says Open, and offers no Send, when EdgeX may not send", async () => {
    capability = { enabled: false, sandbox: true };
    withDraft({ body_html: "<p>Hello</p>" });
    render(<TodayWorklist isAdmin />);
    await screen.findByRole("button", { name: "Open the message for Lead1 Rai" });
    expect(screen.queryByRole("button", { name: /Send to|Schedule/ })).toBeNull();
  });

  it("shows HTML as text, never as HTML, and why a planned send failed", async () => {
    withDraft({ body_html: '<p>Hi <img src="x" alt=""><b>Asha</b></p><script>bad()</script>', scheduled_error: "No address" });
    const { container } = render(<TodayWorklist isAdmin />);
    await screen.findByText("Hi Asha");
    expect(container.querySelector("img, script, b")).toBeNull();
    expect(screen.getByText("Not sent: No address")).toBeInTheDocument();
  });

  it("counts late days in the company's time zone, and never says message 4 of 3", async () => {
    const plan = { sequence_id: "s1", status: "active", email_sequences: { name: "Welcome", email_sequence_steps: [{ count: 3 }] } };
    withDraft({ step_order: 4, due_at: new Date(Date.now() - 3 * 86_400_000).toISOString(), sequence_enrollments: plan });
    render(<TodayWorklist isAdmin />);
    await screen.findByText("3 days late");
    expect(screen.getByText("Welcome, message 4")).toBeInTheDocument();
  });

  it("offers Try again when the list can't be read", async () => {
    globalThis.fetch = vi.fn(async () => ({ ok: false, json: async () => ({}) }) as Response) as typeof fetch;
    render(<TodayWorklist isAdmin />);
    expect(await screen.findByRole("button", { name: "Try again" })).toBeInTheDocument();
  });

  it("the lines under the list swap it for the automatic messages and back", async () => {
    const summary = { edgexDue: 4, edgexLate: 1, failed: 2 } as OutreachSummary;
    render(<TodayWorklist isAdmin summary={summary} />);
    expect(await screen.findByText(/EdgeX sends 4 more by itself today, 1 is late/)).toBeInTheDocument();
    expect(screen.getByText(/2 messages could not be sent/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Show the automatic messages" }));
    await waitFor(() => expect(draftUrls().at(-1)).toContain("needs=edgex"));
    expect((await screen.findAllByText("Sends automatically")).length).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole("button", { name: "Back to messages for you" }));
    await waitFor(() => expect(draftUrls().at(-1)).toContain("needs=you"));
  });
});

describe("nothing to send", () => {
  const show = (all: number) => {
    total = 0;
    globalThis.fetch = vi.fn(async () => ({ ok: true, json: async () => ({ data: [], meta: { total: 0, totalPages: 1 } }) }) as Response) as typeof fetch;
    render(<TodayWorklist isAdmin summary={{ edgexDue: 0, edgexLate: 0, failed: 0, people: { all } } as OutreachSummary} />);
  };

  it("shows the three first steps only when nobody is in a plan yet", async () => {
    show(0);
    expect(await screen.findByText("Choose the days between them")).toBeInTheDocument();
  });

  it("says you're caught up when people are in plans", async () => {
    show(7);
    expect(await screen.findByText("You're all caught up.")).toBeInTheDocument();
    expect(screen.queryByText("Choose the days between them")).toBeNull();
  });
});

describe("the pill on a failed message", () => {
  const show = async (auto: boolean, over: Record<string, unknown>) => {
    const row = {
      ...draft(1),
      ...over,
      sequence_enrollments: { sequence_id: "s1", status: "active", email_sequences: { name: "Welcome", auto_send: auto } },
    };
    globalThis.fetch = vi.fn(async (url: RequestInfo | URL) => {
      const data = String(url).includes("send-capability") ? capability : [row];
      return { ok: true, json: async () => ({ data, meta: { total: 1, totalPages: 1 } }) } as Response;
    }) as typeof fetch;
    render(<TodayWorklist isAdmin />);
    await screen.findByText("Lead1 Rai");
    await screen.findByRole("button", { name: "Edit the message for Lead1 Rai" });
  };
  const inFourDays = new Date(Date.now() + 4 * 86_400_000).toISOString();

  it("says when an automatic plan tries again", async () => {
    await show(true, { scheduled_error: "no address", due_at: inFourDays });
    expect(screen.getByText("Tries again in 4 days")).toBeInTheDocument();
  });

  it("shows no date for a failed planned message", async () => {
    await show(false, { scheduled_error: "no address", due_at: inFourDays });
    expect(screen.queryByText(/Tries again|In 4 days/)).toBeNull();
  });

  it("keeps the due day on a normal row", async () => {
    await show(true, { due_at: inFourDays });
    expect(screen.getByText("In 4 days")).toBeInTheDocument();
  });
});
