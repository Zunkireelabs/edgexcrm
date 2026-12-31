// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi } from "vitest";
import { render, screen, cleanup, fireEvent, within } from "@testing-library/react";
import { ActivityTab } from "./activity-tab";
import { mergeFeed } from "./lib/activity-merge";

const openFeedDocument = vi.hoisted(() => vi.fn());
vi.mock("@/components/dashboard/lead/activities/open-feed-document", () => ({ openFeedDocument }));

afterEach(cleanup);

const nameOf = (id: string | null | undefined, fb?: string | null) => (id === "u1" ? "Farhan Ali" : fb ?? null);
const feed = mergeFeed({
  notes: [
    { id: "n1", user_id: "u1", user_email: "f@x", content: "Prefers Sydney or Melbourne", created_at: new Date(2026, 10, 9, 10).toISOString() },
    { id: "n2", user_id: "u1", user_email: "f@x", content: "[CHECK-IN] Visited on 6 Nov at 14:55 — Walk-in visit", created_at: new Date(2026, 10, 6, 14, 55).toISOString() },
  ],
  logged: [{ id: "l1", user_id: "u1", activity_type: "call", subject: null, description: "Waiting on parents", call_outcome: null, duration_minutes: null, email_subject: null, email_body: null, created_at: new Date(2026, 10, 10, 9).toISOString() }],
  emails: [], audits: [], leadCreatedAt: new Date(2026, 9, 19).toISOString(), sourceLabel: "Website form", nameOf,
});

describe("ActivityTab", () => {
  it("chips with counts: All · Calls · Notes · Emails · Stage & owner · Check-ins", () => {
    render(<ActivityTab feed={feed} currentUserId="me" onLog={() => {}} onAddNote={() => {}} />);
    const group = screen.getByRole("group", { name: "Filter activity" });
    const labels = within(group).getAllByRole("button").map((b) => b.textContent);
    expect(labels).toEqual(["All4", "Calls1", "Notes1", "Emails0", "Stage & owner0", "Check-ins1"]);
  });

  it("shows the creation event and quoted bodies; a chip narrows the list", () => {
    render(<ActivityTab feed={feed} currentUserId="me" onLog={() => {}} onAddNote={() => {}} />);
    expect(screen.getByText("created")).toBeTruthy();
    expect(screen.getByText("Prefers Sydney or Melbourne").className).toContain("bg-[#f6f7f9]");
    fireEvent.click(within(screen.getByRole("group", { name: "Filter activity" })).getByRole("button", { name: /^Calls/ }));
    expect(screen.queryByText("Prefers Sydney or Melbourne")).toBeNull();
    expect(screen.getByText("Waiting on parents")).toBeTruthy();
    expect(screen.queryByText("created")).toBeNull();
  });

  it("a lead nobody recorded reads 'Lead created · Source: Referral · Added by: not recorded', never 'Referral created'", () => {
    const f = mergeFeed({ notes: [], logged: [], emails: [], audits: [], leadCreatedAt: new Date(2026, 9, 19).toISOString(), sourceLabel: "Referral", auditsComplete: true, nameOf });
    const { container } = render(<ActivityTab feed={f} currentUserId="me" onLog={() => {}} onAddNote={() => {}} />);
    const text = (container.textContent ?? "").replace(/\s+/g, " ");
    expect(text).toContain("Lead created · Source: Referral · Added by: not recorded");
    expect(text).not.toContain("Referral created");
  });

  it("an empty chip shows the empty state with its one button, which logs a call", () => {
    const onLog = vi.fn();
    render(<ActivityTab feed={feed} currentUserId="me" onLog={onLog} onAddNote={() => {}} />);
    fireEvent.click(within(screen.getByRole("group", { name: "Filter activity" })).getByRole("button", { name: /^Emails/ }));
    expect(screen.getByText("No emails yet")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Log an email" }));
    expect(onLog).toHaveBeenCalledWith("email");
  });

  it("loading: skeleton, no rows", () => {
    const { container } = render(<ActivityTab feed={null} currentUserId="me" onLog={() => {}} onAddNote={() => {}} />);
    expect(container.querySelector('[aria-busy="true"]')).not.toBeNull();
  });

  it("connector lines: between items of the SAME day only, none after a group's last item, none across days", () => {
    const { container } = render(<ActivityTab feed={feed} currentUserId="me" onLog={() => {}} onAddNote={() => {}} />);
    // 4 items in 3 day groups (Nov 10 call; Nov 9 note; Nov 6 check-in; Oct 19 created) -> every group has one item -> no line at all.
    expect(container.querySelectorAll("[data-connector]")).toHaveLength(0);

    const two = mergeFeed({
      notes: [
        { id: "n1", user_id: "u1", user_email: "", content: "first", created_at: new Date(2026, 10, 9, 15).toISOString() },
        { id: "n2", user_id: "u1", user_email: "", content: "second", created_at: new Date(2026, 10, 9, 10).toISOString() },
        { id: "n3", user_id: "u1", user_email: "", content: "other day", created_at: new Date(2026, 10, 8, 10).toISOString() },
      ],
      logged: [], emails: [], audits: [], leadCreatedAt: new Date(2026, 9, 19).toISOString(), sourceLabel: null, nameOf,
    });
    cleanup();
    const r = render(<ActivityTab feed={two} currentUserId="me" onLog={() => {}} onAddNote={() => {}} />);
    // Nov 9 has 2 items -> exactly ONE line (after the first, not after the last); Nov 8 and Oct 19 have 1 item each.
    expect(r.container.querySelectorAll("[data-connector]")).toHaveLength(1);
    const first = screen.getByText("first").closest(".flex.gap-2\\.5") as HTMLElement;
    expect(first.querySelector("[data-connector]")).not.toBeNull();
    const second = screen.getByText("second").closest(".flex.gap-2\\.5") as HTMLElement;
    expect(second.querySelector("[data-connector]")).toBeNull();
  });
});

describe("ActivityTab: files under application notes and documents (EDGEX-183)", () => {
  const withFiles = mergeFeed({
    notes: [], logged: [], emails: [], audits: [], leadCreatedAt: new Date(2026, 9, 19).toISOString(), sourceLabel: null, nameOf,
    appNotes: [
      { id: "appnote-entry-1", at: new Date(2026, 10, 9, 10).toISOString(), authorId: "u1", content: null, where: "UEL", fileCount: 2, documents: [{ id: "doc-1", label: "Offer letter · Offer Letter" }, { id: "doc-2", label: "Passport" }] },
      { id: "appnote-entry-2", at: new Date(2026, 10, 9, 9).toISOString(), authorId: "u1", content: "No files here", where: "UEL", fileCount: 1 },
    ],
    appDocs: [{ id: "appdoc-doc-3", documentId: "doc-3", at: new Date(2026, 10, 9, 8).toISOString(), authorId: "u1", line: "Transcript · Transcript", where: "UEL" }],
  });

  it("lists the files under the note with the count kept in the verb; clicking one opens it by document id", () => {
    openFeedDocument.mockClear();
    render(<ActivityTab feed={withFiles} currentUserId="me" onLog={() => {}} onAddNote={() => {}} />);
    expect(screen.getByText(/added an application note · 2 files/)).toBeTruthy();
    const lists = screen.getAllByTestId("feed-files");
    const first = within(lists[0]);
    fireEvent.click(first.getByRole("button", { name: "Open file Offer letter · Offer Letter" }));
    expect(openFeedDocument).toHaveBeenCalledWith("doc-1");
    fireEvent.click(first.getByRole("button", { name: "Open file Passport" }));
    expect(openFeedDocument).toHaveBeenLastCalledWith("doc-2");
  });

  it("a note with a file count but no document rows shows no list", () => {
    render(<ActivityTab feed={withFiles} currentUserId="me" onLog={() => {}} onAddNote={() => {}} />);
    expect(screen.getByText("No files here")).toBeTruthy();
    expect(screen.getAllByTestId("feed-files")).toHaveLength(2); // the first note + the document entry, not the second note
  });

  it("an 'added a document' entry is one clickable file and the quoted text is not repeated", () => {
    openFeedDocument.mockClear();
    render(<ActivityTab feed={withFiles} currentUserId="me" onLog={() => {}} onAddNote={() => {}} />);
    expect(screen.getAllByText(/Transcript · Transcript/)).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "Open file Transcript · Transcript" }));
    expect(openFeedDocument).toHaveBeenCalledWith("doc-3");
  });

  it("long names truncate (the label is a truncating button with the full name in its title)", () => {
    const long = "a-very-long-file-name-".repeat(8) + "pdf";
    const f = mergeFeed({ notes: [], logged: [], emails: [], audits: [], leadCreatedAt: new Date(2026, 9, 19).toISOString(), sourceLabel: null, nameOf,
      appNotes: [{ id: "x", at: new Date(2026, 10, 9).toISOString(), authorId: "u1", content: null, where: null, fileCount: 1, documents: [{ id: "d", label: long }] }] });
    render(<ActivityTab feed={f} currentUserId="me" onLog={() => {}} onAddNote={() => {}} />);
    const btn = screen.getByRole("button", { name: `Open file ${long}` });
    expect(btn.className).toContain("truncate");
    expect(btn.getAttribute("title")).toBe(long);
  });
});

describe("a merged lead's history (EDGEX-324)", () => {
  const audit = (id: string, action: string, created_at: string, user_id: string | null = null) =>
    ({ id, action, entity_type: "lead", changes: {}, user_id, created_at });
  const feed = (audits: ReturnType<typeof audit>[]) =>
    mergeFeed({ notes: [], logged: [], emails: [], audits, leadCreatedAt: "2026-02-01T00:00:00Z", sourceLabel: "Walk-in", auditsComplete: true, nameOf: (id) => id ?? null });
  const lines = (f: ReturnType<typeof feed>) => f.filter((e) => /created the lead|merged into this one/.test(e.verb)).map((e) => [e.verb, e.actor_id]);

  it("keeps one creation line for the kept lead, even when the other lead is older", () => {
    const f = feed([
      audit("m", "lead.merged", "2026-03-01T00:00:00Z", "admin"),
      audit("own", "lead.created", "2026-02-01T00:00:01Z", "ann"),
      audit("other", "lead.created", "2026-01-01T00:00:00Z", "bob"),
      audit("other2", "lead.created", "2026-01-01T00:00:02Z"),
    ]);
    expect(lines(f)).toEqual([["created the lead", "ann"], ["created a duplicate lead, merged into this one", "bob"]]);
  });

  it("without a merge there is one line, and a kept lead with no record of its own stays not recorded", () => {
    expect(lines(feed([audit("a", "lead.created", "2026-01-01T00:00:00Z", "bob"), audit("b", "lead.created", "2026-02-01T00:00:00Z")]))).toHaveLength(1);
    const f = feed([audit("m", "lead.merged", "2026-03-01T00:00:00Z"), audit("other", "lead.created", "2026-01-01T00:00:00Z", "bob")]);
    expect(f.find((e) => e.id === "created-synthetic")?.actor_id).toBeNull();
    expect(lines(f)).toContainEqual(["created a duplicate lead, merged into this one", "bob"]);
  });
});
