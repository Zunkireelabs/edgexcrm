// @vitest-environment jsdom
// EDGEX-216 item 4: the application Overview's Stage tile link, Agent tile, Notes section and Last-touch dates.

import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, cleanup, fireEvent, within } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));

import { ApplicationOverview } from "./application-overview";
import type { Application, ApplicationStage } from "@/types/database";

afterEach(cleanup);

const app = {
  id: "a1", university_name: "Arden", program_name: "MBA", intake_term: null, countries: [], application_deadline: null, offer_type: null,
  agent_id: null, created_at: "2026-01-01T00:00:00Z", updated_at: "2026-02-03T00:00:00Z",
} as unknown as Application;
const stage = { id: "s0", name: "Need to Start", color: "#000", position: 0, terminal_type: null } as unknown as ApplicationStage;
const base = {
  application: app, stage, feed: [], tasks: [], documentCount: 0, assigneeId: null, currentUserId: "u1", memberNames: { u2: "Dev" },
  goTab: vi.fn(), onAddTask: vi.fn(), onCompleteTask: vi.fn(),
};
const note = (id: string, content: string, user_id = "u2") =>
  ({ id, application_id: "a1", user_id, user_email: `${user_id}@x.com`, content, created_at: "2026-03-01T10:00:00Z" });

describe("Stage tile", () => {
  it("'<days> in stage', then 'Move to <next> →' on its own line, runs the page's move", () => {
    const onMoveNext = vi.fn();
    render(<ApplicationOverview {...base} nextStageName="Shortlisted" onMoveNext={onMoveNext} />);
    const link = screen.getByTestId("stage-tile-move-next");
    expect(link).toHaveTextContent("Move to Shortlisted →");
    // EDGEX-216 item 5: its own line under "<n> days in stage", never truncated.
    expect(link.previousElementSibling?.textContent).toMatch(/in stage$/);
    expect(link.parentElement?.className).toContain("flex-col");
    expect(link.className).not.toContain("truncate");
    expect(link.parentElement?.textContent).not.toContain("·");
    fireEvent.click(link);
    expect(onMoveNext).toHaveBeenCalledTimes(1);
  });
  it("no link without a next stage (or without edit rights: the page passes null)", () => {
    render(<ApplicationOverview {...base} nextStageName={null} />);
    expect(screen.queryByTestId("stage-tile-move-next")).toBeNull();
    expect(screen.getByText(/in stage/)).toBeInTheDocument();
  });
});

describe("Agent tile (was Plan)", () => {
  it("no agent: 'No agent' + '+ Add agent' opens the Edit dialog", () => {
    const onEdit = vi.fn();
    render(<ApplicationOverview {...base} onEditApplication={onEdit} />);
    expect(screen.queryByText("Plan")).toBeNull();
    expect(screen.getByText("No agent")).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("add-agent"));
    expect(onEdit).toHaveBeenCalledTimes(1);
  });
  it("with an agent: the name, no add link; read-only users never get the add link", () => {
    const { unmount } = render(<ApplicationOverview {...base} application={{ ...app, agent_id: "ag1" } as never} agentName="Global Bridge" onEditApplication={vi.fn()} />);
    expect(screen.getByText("Global Bridge")).toBeInTheDocument();
    expect(screen.queryByTestId("add-agent")).toBeNull();
    unmount();
    render(<ApplicationOverview {...base} />);
    expect(screen.queryByTestId("add-agent")).toBeNull();
  });
});

describe("Last touch", () => {
  it("keeps the relative value; the exact created / updated dates are the tile's hover title", () => {
    render(<ApplicationOverview {...base} />);
    const tile = screen.getByText("Last touch").closest("[title]") as HTMLElement;
    expect(tile.getAttribute("title")).toMatch(/^Created Jan 1(, 2026)? · Updated Feb 3(, 2026)?$/);
  });
});

describe("Notes section", () => {
  it("shows the Earlier note and the latest 2 notes; View all opens the Notes tab", () => {
    const goTab = vi.fn();
    render(<ApplicationOverview {...base} goTab={goTab} earlierNote={"NOC pending\nNOC done"} notes={[note("n1", "Newest"), note("n2", "Second"), note("n3", "Third")]} />);
    const sec = screen.getByTestId("overview-notes");
    expect(within(sec).getByTestId("earlier-note")).toHaveTextContent("NOC pending");
    expect(within(sec).getByText("Newest")).toBeInTheDocument();
    expect(within(sec).getByText("Second")).toBeInTheDocument();
    expect(within(sec).queryByText("Third")).toBeNull();
    expect(within(sec).getAllByText(/^Dev · /)).toHaveLength(2);
    const viewAll = screen.getAllByRole("button", { name: "View all" })[0];
    fireEvent.click(viewAll);
    expect(goTab).toHaveBeenCalledWith("notes");
  });
  it("sits between Highlights and Activity", () => {
    render(<ApplicationOverview {...base} notes={[]} />);
    const order = ["Highlights", "Notes", "Activity"].map((t) => screen.getByText(t, { selector: "h3" }));
    expect(order[0].compareDocumentPosition(order[1]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(order[1].compareDocumentPosition(order[2]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
  it("none at all: 'No notes yet' + '+ Add note' (same action as the student card's Note button)", () => {
    const onAddNote = vi.fn();
    render(<ApplicationOverview {...base} notes={[]} onAddNote={onAddNote} />);
    const empty = screen.getByTestId("overview-notes-empty");
    expect(empty).toHaveTextContent("No notes yet");
    fireEvent.click(within(empty).getByRole("button", { name: "+ Add note" }));
    expect(onAddNote).toHaveBeenCalledTimes(1);
  });
  it("only an Earlier note: no empty row; still loading: no empty row either", () => {
    const { unmount } = render(<ApplicationOverview {...base} notes={[]} earlierNote="Old" />);
    expect(screen.queryByTestId("overview-notes-empty")).toBeNull();
    unmount();
    render(<ApplicationOverview {...base} notes={null} />);
    expect(screen.queryByTestId("overview-notes-empty")).toBeNull();
  });
});
