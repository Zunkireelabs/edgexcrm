// @vitest-environment jsdom

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, cleanup, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() } }));
// Only the owner / non-owner pre-check behaviour is under test — stub the form's data hooks and widgets.
vi.mock("../hooks/use-application-status-options", () => ({
  useApplicationStatusOptions: () => ({
    stages: [{ id: "st-1", name: "Shortlisted", is_default: true }],
    loading: false,
  }),
}));
vi.mock("../hooks/use-application-reference-data", () => ({
  useApplicationReferenceData: () => ({
    agents: [], partnerColleges: [], countries: [], intakeMonths: [], intakeYears: [],
    createPartnerCollege: vi.fn(), programsByUniversity: {}, fetchPrograms: vi.fn(), createProgram: vi.fn(),
    fetchDistinctProgramNames: vi.fn(),
  }),
  getCollegeSuggestions: () => [],
}));
vi.mock("@/hooks/use-edu-taxonomy", () => ({ useEduTaxonomy: () => ({ studyLevels: [], fieldsOfStudy: [] }) }));
vi.mock("@/components/dashboard/destinations-multi-select", () => ({ DestinationsMultiSelect: () => null }));
vi.mock("./add-university-with-programs-dialog", () => ({ AddUniversityWithProgramsDialog: () => null }));
vi.mock("./autocomplete-input", () => ({
  AutocompleteInput: ({ id, value, onChange }: { id: string; value: string; onChange: (v: string) => void }) => (
    <input id={id} aria-label={id} value={value} onChange={(e) => onChange(e.target.value)} />
  ),
}));

import { AddApplicationSheet } from "./add-application-sheet";
import type { ApplicationStage } from "@/types/database";

const LEAD = { id: "lead-1", first_name: "Ci", last_name: "Row", email: null };
let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    const u = String(url);
    if (u.startsWith("/api/v1/leads?search=")) return { ok: true, status: 200, json: async () => ({ data: [LEAD] }) };
    if (u.endsWith("/consent")) return { ok: true, status: 200, json: async () => ({ data: { consent_enabled: true, status: "pending" } }) };
    if (u.endsWith("/profile-completeness")) {
      return { ok: true, status: 200, json: async () => ({ data: { complete: false, missing: ["Email"] } }) };
    }
    if (u === "/api/v1/applications" && init?.method === "POST") return { ok: true, status: 201, json: async () => ({ data: {} }) };
    return { ok: true, status: 200, json: async () => ({ data: {} }) };
  });
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const calls = (suffix: string) => fetchMock.mock.calls.filter(([url]) => String(url).endsWith(suffix));

async function openAndPickLead(isOwner?: boolean) {
  render(
    <AddApplicationSheet
      open
      onOpenChange={() => {}}
      stages={[] as ApplicationStage[]}
      canManageApplications
      onSuccess={() => {}}
      isOwner={isOwner}
    />,
  );
  fireEvent.change(screen.getByPlaceholderText("Search by name or email..."), { target: { value: "Ci" } });
  fireEvent.click(await screen.findByRole("button", { name: /Ci Row/ }, { timeout: 2000 }));
  fireEvent.change(screen.getByLabelText("app-university"), { target: { value: "Uni" } });
  fireEvent.change(screen.getByLabelText("app-program"), { target: { value: "MSc" } });
}

describe("AddApplicationSheet — owner bypass of the pre-checks (EDGEX-183)", () => {
  it("owner: no consent / profile checks, no banners or pop-up, Create enabled, submit sends", async () => {
    await openAndPickLead(true);

    const create = screen.getByRole("button", { name: "Create Application" });
    await waitFor(() => expect(create).toBeEnabled());
    expect(calls("/consent")).toHaveLength(0);
    expect(calls("/profile-completeness")).toHaveLength(0);
    expect(screen.queryByText(/profile is incomplete/)).not.toBeInTheDocument();
    expect(screen.queryByText(/must sign consent first/)).not.toBeInTheDocument();
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();

    fireEvent.click(create);
    await waitFor(() => expect(fetchMock.mock.calls.some(([u, i]) => u === "/api/v1/applications" && i?.method === "POST")).toBe(true));
  });

  it("admin (not owner): still blocked — pop-up, both banners, Create disabled", async () => {
    await openAndPickLead(false);

    expect(await screen.findByText(/profile is incomplete/)).toBeInTheDocument();
    expect(await screen.findByText(/must sign consent first/)).toBeInTheDocument();
    expect(await screen.findByRole("alertdialog")).toBeInTheDocument();
    // hidden: the pop-up marks the rest of the page aria-hidden while it is open.
    expect(screen.getByRole("button", { name: "Create Application", hidden: true })).toBeDisabled();
  });
});
