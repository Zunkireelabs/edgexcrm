// @vitest-environment jsdom
//
// EDGEX-203: the Applications page now uses this dialog (the side AddApplicationSheet is gone). Without a leadId it shows a
// Student search; the owner bypass (EDGEX-183) and the old sheet's POST body carry over.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, cleanup, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";

class RO { observe() {} unobserve() {} disconnect() {} }
(globalThis as unknown as { ResizeObserver: typeof RO }).ResizeObserver = RO;
Element.prototype.scrollIntoView = () => {};

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() } }));
vi.mock("../hooks/use-application-status-options", () => ({
  useApplicationStatusOptions: () => ({
    stages: [{ id: "st-1", name: "Shortlisted", is_default: true }, { id: "st-2", name: "Applied", is_default: false }],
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

import { AddApplicationDialog } from "./add-application-dialog";
import type { ApplicationStage } from "@/types/database";

const LEAD = { id: "lead-1", first_name: "Ci", last_name: "Row", email: null };
let fetchMock: ReturnType<typeof vi.fn>;
let profile: { complete: boolean; missing: string[] };
let consent: { consent_enabled: boolean; status: string };

beforeEach(() => {
  profile = { complete: false, missing: ["Email"] };
  consent = { consent_enabled: true, status: "pending" };
  fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    const u = String(url);
    if (u.startsWith("/api/v1/leads?search=")) return { ok: true, status: 200, json: async () => ({ data: [LEAD] }) };
    if (u.endsWith("/consent")) return { ok: true, status: 200, json: async () => ({ data: consent }) };
    if (u.endsWith("/profile-completeness")) return { ok: true, status: 200, json: async () => ({ data: profile }) };
    if (u === "/api/v1/applications" && init?.method === "POST") return { ok: true, status: 201, json: async () => ({ data: {} }) };
    return { ok: true, status: 200, json: async () => ({ data: {} }) };
  });
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const calls = (suffix: string) => fetchMock.mock.calls.filter(([url]) => String(url).endsWith(suffix));
const posts = () => fetchMock.mock.calls.filter(([, init]) => init?.method === "POST");
const saveBtn = (opts: { hidden?: boolean } = {}) => screen.getByRole("button", { name: /Add application/, ...opts });

function renderPicker(over: Partial<React.ComponentProps<typeof AddApplicationDialog>> = {}) {
  return render(
    <AddApplicationDialog open onOpenChange={() => {}} stages={[] as ApplicationStage[]} onSaved={() => {}} canManageApplications {...over} />,
  );
}
async function pickLead() {
  fireEvent.change(screen.getByPlaceholderText("Search by name or email..."), { target: { value: "Ci" } });
  fireEvent.click(await screen.findByRole("button", { name: /Ci Row/ }, { timeout: 2000 }));
}
const fill = () => {
  fireEvent.change(screen.getByLabelText("app-university"), { target: { value: "Uni" } });
  fireEvent.change(screen.getByLabelText("app-program"), { target: { value: "MSc" } });
};

describe("AddApplicationDialog without a leadId (the Applications page)", () => {
  it("shows the Student search; Save is disabled until a student is picked; POST goes to /api/v1/applications with lead_id", async () => {
    const onSaved = vi.fn();
    renderPicker({ isOwner: true, onSaved });
    expect(screen.getByPlaceholderText("Search by name or email...")).toBeInTheDocument();
    fill();
    expect(saveBtn()).toBeDisabled(); // university + program filled, but no student
    await pickLead();
    await waitFor(() => expect(saveBtn()).toBeEnabled());
    fireEvent.click(saveBtn());
    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(posts()[0][0]).toBe("/api/v1/applications");
    expect(JSON.parse(posts()[0][1].body)).toEqual({ lead_id: "lead-1", university_name: "Uni", program_name: "MSc", stage_id: "st-1" });
    await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));
  });

  it("initialStageId (board column +) is the status sent; an id not in the list is ignored", async () => {
    renderPicker({ isOwner: true, initialStageId: "st-2" });
    await pickLead(); fill();
    fireEvent.click(saveBtn());
    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(JSON.parse(posts()[0][1].body).stage_id).toBe("st-2");
    cleanup(); fetchMock.mockClear();
    renderPicker({ isOwner: true, initialStageId: "nope" });
    await pickLead(); fill();
    fireEvent.click(saveBtn());
    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(JSON.parse(posts()[0][1].body).stage_id).toBe("st-1");
  });

  it("without permission it renders nothing", () => {
    renderPicker({ canManageApplications: false });
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("owner: no consent / profile checks, no banners or pop-up, Save enabled", async () => {
    renderPicker({ isOwner: true });
    await pickLead(); fill();
    await waitFor(() => expect(saveBtn()).toBeEnabled());
    expect(calls("/consent")).toHaveLength(0);
    expect(calls("/profile-completeness")).toHaveLength(0);
    expect(screen.queryByText(/profile is incomplete/)).not.toBeInTheDocument();
    expect(screen.queryByText(/must sign consent first/)).not.toBeInTheDocument();
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
  });

  it("admin (not owner): still blocked — pop-up, both banners, Save disabled", async () => {
    renderPicker({ isOwner: false });
    await pickLead(); fill();
    expect(await screen.findByText(/profile is incomplete/)).toBeInTheDocument();
    expect(await screen.findByText(/must sign consent first/)).toBeInTheDocument();
    expect(await screen.findByRole("alertdialog")).toBeInTheDocument();
    expect(saveBtn({ hidden: true })).toBeDisabled();
    expect(posts()).toHaveLength(0);
  });
});

describe("AddApplicationDialog with a leadId (the lead page) is unchanged", () => {
  it("has no Student search and none of the pre-checks", async () => {
    render(<AddApplicationDialog open onOpenChange={() => {}} leadId="lead-9" stages={[]} onSaved={() => {}} leadName="Aarav" />);
    expect(screen.queryByPlaceholderText("Search by name or email...")).not.toBeInTheDocument();
    fill();
    await waitFor(() => expect(saveBtn()).toBeEnabled());
    expect(calls("/consent")).toHaveLength(0);
    expect(calls("/profile-completeness")).toHaveLength(0);
    expect(fetchMock.mock.calls.some(([u]) => String(u) === "/api/v1/applications/suggestions")).toBe(false);
  });
});
