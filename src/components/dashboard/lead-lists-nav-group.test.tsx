// @vitest-environment jsdom
//
// EDGEX-281: education's New Leads is an ordinary first stage of All leads (same href, active state and dot as Qualified);
// the group has no special leading links any more.
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, cleanup, screen } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { LeadListsNavGroup } from "./lead-lists-nav-group";
import { LeadsOrganiseNavGroup } from "./leads-organise-nav-group";

const nav = vi.hoisted(() => ({ pathname: "/leads", list: null as string | null }));
vi.mock("next/navigation", () => ({
  usePathname: () => nav.pathname,
  useSearchParams: () => ({ get: () => nav.list }),
}));
vi.mock("@/contexts/settings-modal-context", () => ({ useSettingsModal: () => ({ openSettings: () => {} }) }));

afterEach(() => { cleanup(); nav.pathname = "/leads"; nav.list = null; });

const lists = [
  { id: "0", name: "New Leads", slug: "new-leads", sort_order: 0, color: null },
  { id: "1", name: "Pre-qualified", slug: "pre-qualified", sort_order: 1, color: null },
  { id: "2", name: "Qualified", slug: "qualified", sort_order: 2, color: null },
];
// An active row carries the bare `text-ds-ink` tone class; idle rows carry `text-ds-muted`.
const activeLabels = () => screen.getAllByRole("link").filter((a) => a.className.split(" ").includes("text-ds-ink")).map((a) => a.textContent);
const labels = () => screen.getAllByRole("link").map((a) => a.textContent);

describe("LeadListsNavGroup with New Leads as the first stage", () => {
  it("lists New Leads first and links it like every stage", () => {
    render(<LeadListsNavGroup lists={lists} onNavigate={() => {}} defaultExpanded />);
    expect(labels()).toEqual(["All Leads", "New Leads", "Pre-qualified", "Qualified"]);
    expect(screen.getByRole("link", { name: "New Leads" })).toHaveAttribute("href", "/leads?list=new-leads");
    expect(screen.getByRole("link", { name: "Qualified" })).toHaveAttribute("href", "/leads?list=qualified");
  });

  it("on ?list=new-leads New Leads is the only highlighted row (All leads is not)", () => {
    nav.list = "new-leads";
    render(<LeadListsNavGroup lists={lists} onNavigate={() => {}} defaultExpanded />);
    expect(activeLabels()).toEqual(["New Leads"]);
  });

  it("on ?list=new-leads the Organize group is not lit up (the bug in the screenshots)", () => {
    nav.list = "new-leads";
    render(
      <>
        <LeadListsNavGroup lists={lists} onNavigate={() => {}} defaultExpanded />
        <LeadsOrganiseNavGroup lists={[{ id: "9", name: "Migration (QC)", slug: "migration-qc" }]} onNavigate={() => {}} />
      </>,
    );
    expect(activeLabels()).toEqual(["New Leads"]);
  });

  it("an active stage opens the group even when it started closed", () => {
    nav.list = "new-leads";
    render(<LeadListsNavGroup lists={lists} onNavigate={() => {}} />);
    expect(screen.getByRole("button", { name: "Collapse All Leads" })).toHaveAttribute("aria-expanded", "true");
  });

  it("without defaultExpanded and no active stage it stays closed", () => {
    render(<LeadListsNavGroup lists={lists} onNavigate={() => {}} />);
    expect(screen.getByRole("button", { name: "Expand All Leads" })).toHaveAttribute("aria-expanded", "false");
  });
});
