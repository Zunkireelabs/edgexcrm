// @vitest-environment jsdom
//
// EDGEX-265: leadingLinks (education's New Leads) sit above the stages, an active one marks All leads as having the
// selected child, and without them the group is what it was.
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, cleanup, screen } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { LeadListsNavGroup } from "./lead-lists-nav-group";

const nav = vi.hoisted(() => ({ pathname: "/leads", list: null as string | null }));
vi.mock("next/navigation", () => ({
  usePathname: () => nav.pathname,
  useSearchParams: () => ({ get: () => nav.list }),
}));
vi.mock("@/contexts/settings-modal-context", () => ({ useSettingsModal: () => ({ openSettings: () => {} }) }));

afterEach(() => { cleanup(); nav.pathname = "/leads"; nav.list = null; });

const lists = [
  { id: "1", name: "Pre-qualified", slug: "pre-qualified", sort_order: 1, color: null },
  { id: "2", name: "Qualified", slug: "qualified", sort_order: 2, color: null },
];
const lead = (active: boolean) => [{ key: "nl", href: "/leads-organise/new-leads", label: "New Leads", active }];
const labels = () => screen.getAllByRole("link").map((a) => a.textContent);

describe("LeadListsNavGroup leadingLinks", () => {
  it("puts the leading link before the stages", () => {
    render(<LeadListsNavGroup lists={lists} onNavigate={() => {}} leadingLinks={lead(false)} defaultExpanded />);
    expect(labels()).toEqual(["All Leads", "New Leads", "Pre-qualified", "Qualified"]);
    expect(screen.getByRole("link", { name: "New Leads" })).toHaveAttribute("href", "/leads-organise/new-leads");
  });

  it("an active leading link opens the group even when it started closed", () => {
    nav.pathname = "/leads-organise/new-leads";
    render(<LeadListsNavGroup lists={lists} onNavigate={() => {}} leadingLinks={lead(true)} />);
    expect(screen.getByRole("button", { name: "Collapse All Leads" })).toHaveAttribute("aria-expanded", "true");
  });

  it("without leadingLinks or defaultExpanded it is the same as before: stages only, closed", () => {
    render(<LeadListsNavGroup lists={lists} onNavigate={() => {}} />);
    expect(labels()).toEqual(["All Leads", "Pre-qualified", "Qualified"]);
    expect(screen.getByRole("button", { name: "Expand All Leads" })).toHaveAttribute("aria-expanded", "false");
  });
});
