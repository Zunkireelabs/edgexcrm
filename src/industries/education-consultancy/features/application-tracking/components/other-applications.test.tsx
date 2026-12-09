// @vitest-environment jsdom
// EDGEX-234: the "Other applications" section through its real hook. fetch is mocked: no network, no database.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, cleanup, waitFor, within } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";

vi.mock("next/link", () => ({ default: ({ href, children, ...r }: { href: string; children: React.ReactNode }) => <a href={href} {...r}>{children}</a> }));

import { OtherApplicationsSection } from "./other-applications";

const row = (id: string, name: string, position: number, terminal_type: "won" | "lost" | null = null, extra: Record<string, unknown> = {}) => ({
  id, university_name: name, program_name: "MSc Data Science", intake_term: "Sep 2026", countries: ["UK"], assigned_to: null, created_at: `2026-0${position + 1}-01`,
  application_stages: { id: `st${id}`, name: terminal_type === "lost" ? "Rejected" : "Applied", color: "#266df0", position, terminal_type }, ...extra,
});

let fetchMock: ReturnType<typeof vi.fn>;
function answer(data: unknown[] | "fail") {
  fetchMock = vi.fn(async () => (data === "fail" ? { ok: false, status: 503, json: async () => ({}) } : { ok: true, json: async () => ({ data }) }));
  vi.stubGlobal("fetch", fetchMock);
}
beforeEach(() => { vi.unstubAllGlobals(); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const renderSection = (over: Partial<Parameters<typeof OtherApplicationsSection>[0]> = {}) =>
  render(<OtherApplicationsSection leadId="lead-1" currentId="cur" studentName="Asha" teamMemberNames={{ u1: "Ravi Sharma" }} boardQuery="" {...over} />);

describe("OtherApplicationsSection", () => {
  it("asks for the student's applications once, drops the current one, shows the notice, count and cards (active first, ended faded last)", async () => {
    answer([row("cur", "This one", 1), row("e", "Ended Uni", 4, "lost"), row("a", "Active Uni", 2, null, { assigned_to: "u1" })]);
    renderSection();
    expect(screen.getByTestId("other-applications-loading")).toBeInTheDocument();
    const notice = await screen.findByTestId("other-applications-notice");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toBe("/api/v1/applications?lead_id=lead-1&pageSize=50");
    expect(notice).toHaveTextContent("Asha has 2 other applications");
    expect(notice).toHaveTextContent("1 active · 1 ended. Check them before you move this one.");
    expect(screen.getByTestId("other-applications-count")).toHaveTextContent("2");
    const cards = screen.getAllByTestId("other-application-card");
    expect(cards.map((c) => c.textContent)).toEqual([expect.stringContaining("Active Uni"), expect.stringContaining("Ended Uni")]);
    expect(cards[0]).toHaveAttribute("data-ended", "false");
    expect(cards[1]).toHaveAttribute("data-ended", "true");
    expect(cards[1].className).toContain("opacity-60");
    expect(cards[0]).toHaveTextContent("Ravi Sharma");
    expect(cards[1]).not.toHaveTextContent("Ravi");
    expect(cards[0]).toHaveAttribute("href", "/applications/a");
    expect(screen.queryByText("This one")).toBeNull();
    expect(screen.queryByTestId("other-applications-toggle")).toBeNull();
  });

  it("keeps the board's back link on each card", async () => {
    answer([row("a", "Active Uni", 2)]);
    renderSection({ boardQuery: "q=asha&tab=mine" });
    const card = await screen.findByTestId("other-application-card");
    expect(card.getAttribute("href")).toBe(`/applications/a?back=${encodeURIComponent("/applications?q=asha&tab=mine")}`);
  });

  it("shows 3, then 'Show N more' / 'Show less'", async () => {
    answer([1, 2, 3, 4, 5].map((i) => row(`x${i}`, `Uni ${i}`, i)));
    renderSection();
    await screen.findByTestId("other-applications-notice");
    expect(screen.getAllByTestId("other-application-card")).toHaveLength(3);
    const toggle = screen.getByTestId("other-applications-toggle");
    expect(toggle).toHaveTextContent("Show 2 more");
    fireEvent.click(toggle);
    expect(screen.getAllByTestId("other-application-card")).toHaveLength(5);
    expect(toggle).toHaveTextContent("Show less");
    fireEvent.click(toggle);
    expect(screen.getAllByTestId("other-application-card")).toHaveLength(3);
  });

  it("the quiet 'only application' state when there are no others (the current one alone doesn't count)", async () => {
    answer([row("cur", "This one", 1)]);
    renderSection();
    const none = await screen.findByTestId("other-applications-none");
    expect(none).toHaveTextContent("This is Asha's only application");
    expect(screen.queryByTestId("other-applications-count")).toBeNull();
    expect(screen.queryByTestId("other-application-card")).toBeNull();
  });

  it("a failed request is one muted line; the page doesn't break", async () => {
    answer("fail");
    renderSection();
    expect(await screen.findByTestId("other-applications-error")).toHaveTextContent("Couldn't load other applications");
    expect(screen.queryByTestId("other-applications-loading")).toBeNull();
  });

  it("does not ask at all without a student", () => {
    answer([]);
    renderSection({ leadId: null });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("long names stay inside the card (truncate / clamp) and the card is a link a keyboard can reach", async () => {
    answer([row("long", "The Very Long University of Applied Sciences and Technology Studies", 2, null, { program_name: "Master of Science in Computational Biology and Bioinformatics Engineering" })]);
    renderSection();
    const card = await screen.findByTestId("other-application-card");
    expect(card.tagName).toBe("A");
    expect(card.className).toContain("focus-visible:ring-2");
    expect(within(card).getByText(/The Very Long University/).className).toContain("line-clamp-2");
    expect(within(card).getByText(/Master of Science/).className).toContain("truncate");
  });
});
