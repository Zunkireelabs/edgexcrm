// @vitest-environment jsdom

// EDGEX-183 restyle: the application page uses the Lead page's frame (strip + 3 columns) and gains prev/next.
// Behaviour under test is unchanged: the edit PATCH payload, the delete -> back navigation.
// EDGEX-216 item 4: stage button in the header, notes out of the left column, each fact once, no "—" rows.

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, cleanup, waitFor, within } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";

// Radix dialog (the Edit dialog) needs these in jsdom.
class RO { observe() {} unobserve() {} disconnect() {} }
(globalThis as unknown as { ResizeObserver: typeof RO }).ResizeObserver = RO;
Element.prototype.scrollIntoView = () => {};

const push = vi.fn();
const refresh = vi.fn();
let search = "";
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push, refresh, replace: vi.fn() }),
  useSearchParams: () => new URLSearchParams(search),
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() } }));
vi.mock("next/link", () => ({ default: ({ href, children, ...r }: { href: string; children: React.ReactNode }) => <a href={href} {...r}>{children}</a> }));
vi.mock("../components/consent-card", () => ({ ConsentCard: (p: { hideTitle?: boolean }) => <div data-testid="consent-mock" data-hide-title={String(!!p.hideTitle)}>CONSENT CARD</div> }));
vi.mock("../components/application-tabs", () => ({ ApplicationTabs: () => <div>TABS CONTENT</div> }));
vi.mock("../components/stage-stepper-horizontal", () => ({
  StageStepperHorizontal: ({ stages }: { stages: { name: string }[] }) => <div data-testid="stepper">{stages.map((x) => x.name).join("|")}</div>,
}));
vi.mock("../components/add-university-with-programs-dialog", () => ({ AddUniversityWithProgramsDialog: () => null }));
vi.mock("../components/autocomplete-input", () => ({
  // EDGEX-228: Program uses the suggestion box too; label each box by its id.
  AutocompleteInput: ({ id, value, onChange }: { id?: string; value: string; onChange: (v: string) => void }) => (
    <input aria-label={id === "edit-app-program" ? "Program" : "University"} value={value} onChange={(e) => onChange(e.target.value)} />
  ),
}));
vi.mock("@/components/dashboard/destinations-multi-select", () => ({ DestinationsMultiSelect: () => <div>DESTINATIONS</div> }));
vi.mock("@/hooks/use-edu-taxonomy", () => ({ useEduTaxonomy: () => ({ studyLevels: [], fieldsOfStudy: [] }) }));
vi.mock("../hooks/use-application-reference-data", () => ({
  useApplicationReferenceData: () => ({
    agents: [], partnerColleges: [], countries: [], intakeMonths: [], intakeYears: [],
    createPartnerCollege: vi.fn(), createProgram: vi.fn(), fetchDistinctProgramNames: vi.fn(),
    programsByUniversity: {}, fetchPrograms: vi.fn(),
  }),
  getCollegeSuggestions: () => [],
}));

import { ApplicationDetailPage } from "./application-detail";
import { APPLICATION_NAV_KEY } from "../lib/application-nav";
import type { Application, ApplicationStage, Lead } from "@/types/database";

const stages = [
  { id: "s1", pipeline_id: "p1", name: "New", slug: "new", color: "#000", position: 0, terminal_type: null, is_default: true },
] as unknown as ApplicationStage[];
const app = (id: string) =>
  ({
    id, lead_id: "lead-1", stage_id: "s1", status: "new", university_name: "Arden", program_name: "MBA", intake_term: "Sep 2026",
    countries: ["UK"], application_deadline: null, offer_type: null, notes: "a note", created_at: "2026-01-01T00:00:00Z", updated_at: "2026-01-02T00:00:00Z",
    leads: { id: "lead-1", first_name: "Asha", last_name: "K", email: "a@x.com" }, pipeline_id: "p1",
  }) as unknown as Application;
const filled = {
  ...app("a2"), offer_type: "conditional", degree_level: "Master's", field_of_study: "Computing", applied_date: "2026-05-25", intake_start_date: "2026-09-15",
} as unknown as Application;
const lead = { id: "lead-1", tenant_id: "t1", first_name: "Asha", last_name: "K", email: "a@x.com" } as unknown as Lead;

let fetchMock: ReturnType<typeof vi.fn>;
beforeEach(() => {
  push.mockClear(); refresh.mockClear(); search = ""; sessionStorage.clear();
  fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    if (String(url).startsWith("/api/v1/team")) return { ok: true, json: async () => ({ data: [] }) };
    if (init?.method === "PATCH") return { ok: true, json: async () => ({ data: { ...app("a2"), university_name: "Arden Two" } }) };
    if (init?.method === "DELETE") return { ok: true, json: async () => ({}) };
    return { ok: true, json: async () => ({ data: {} }) };
  });
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

function ctx(over: Record<string, unknown> = {}) {
  sessionStorage.setItem(APPLICATION_NAV_KEY, JSON.stringify({
    kind: "list", viewLabel: "Applications", href: "/applications?view=list", query: "", page: 1, pageSize: 3, ids: ["a1", "a2", "a3"], total: 3, ...over,
  }));
}
const openHeaderMenu = async () => {
  const trigger = within(screen.getByTestId("application-header-strip")).getByRole("button", { name: "More actions" });
  fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false });
  await screen.findAllByRole("menuitem");
};
function renderPage(id = "a2") {
  return render(
    <ApplicationDetailPage application={app(id)} stages={stages} fullLead={lead} activityTimeline={[]} canEdit canDelete canManageFee currentUserId="u1" />,
  );
}

describe("ApplicationDetailPage layout", () => {
  it("renders the strip, left, middle and right sections", () => {
    renderPage();
    expect(screen.getByTestId("application-header-strip")).toBeInTheDocument();
    const left = screen.getByTestId("application-left");
    expect(within(left).getByRole("heading", { name: "Asha K" })).toBeInTheDocument();
    // EDGEX-216: notes left the left column; Pre-application moved in.
    expect(within(left).queryByText("a note")).toBeNull();
    expect(within(left).getByText("CONSENT CARD")).toBeInTheDocument();
    // The student link sits INSIDE the student card, not floating between cards.
    expect(within(within(left).getByTestId("application-student-card")).getByText(/View student record/)).toBeInTheDocument();
    const mid = screen.getByTestId("application-middle");
    expect(within(mid).getByRole("heading", { name: "Arden" })).toBeInTheDocument();
    // The stage bar moved out of the middle column into its own card above the columns.
    expect(within(screen.getByTestId("application-stage-card")).getByTestId("stepper")).toBeInTheDocument();
    expect(within(mid).getByText("TABS CONTENT")).toBeInTheDocument();
    // EDGEX-234: three columns again. Details is in the right column, not under Pre-application.
    const right = screen.getByTestId("application-right");
    expect(screen.getByRole("complementary", { name: "Application details" })).toBe(right);
    expect(within(left).queryByTestId("app-details")).toBeNull();
    const details = within(right).getByTestId("app-details");
    expect(within(details).getByText("Details")).toBeInTheDocument();
    expect(within(details).queryByText("CONSENT CARD")).toBeNull();
    expect(within(right).queryByTestId("app-consent")).toBeNull();
    // EDGEX-234: Other applications sits under Details, in the right column only.
    expect(within(right).getByTestId("app-others")).toBeInTheDocument();
    expect(within(left).queryByTestId("app-others")).toBeNull();
    expect(details.compareDocumentPosition(within(right).getByTestId("app-others")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // Stacked (under 1200px) the middle column is only as tall as its content, so there is no blank gap before Details.
    expect(mid.className).toContain("max-[1199px]:flex-none");
    // The right column follows the middle one (left, middle, right).
    expect(mid.compareDocumentPosition(right) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("EDGEX-230: no offer tag of any kind on the application page, for any stage / offer_type pair", () => {
    const pl = [
      { id: "s0", pipeline_id: "p1", name: "Applied", slug: "applied", color: "#000", position: 1, terminal_type: null, is_default: true },
      { id: "s1", pipeline_id: "p1", name: "Conditional Offer", slug: "conditional-offer", color: "#000", position: 3, terminal_type: null, is_default: false },
      { id: "s2", pipeline_id: "p1", name: "Deposit", slug: "deposit", color: "#000", position: 5, terminal_type: null, is_default: false },
    ] as unknown as ApplicationStage[];
    for (const [stage_id, offer_type] of [["s1", "conditional"], ["s1", "unconditional"], ["s0", "conditional"], ["s2", "conditional"], ["s0", null]] as const) {
      const r = render(<ApplicationDetailPage application={{ ...app("a2"), stage_id, offer_type } as never} stages={pl} fullLead={lead} activityTimeline={[]} canEdit canDelete canManageFee currentUserId="u1" />);
      const mid = within(screen.getByTestId("application-middle"));
      expect(screen.queryByTestId("offer-check-tag")).toBeNull();
      expect(mid.queryByText(/Unconditional Offer$/)).toBeNull();
      expect(mid.queryByText("Check offer")).toBeNull();
      expect(screen.queryByText(/^Offer type$/)).toBeNull();
      r.unmount();
    }
  });

  it("Edit opens the dialog, and the page itself has no inline inputs", async () => {
    renderPage();
    expect(screen.queryByRole("dialog")).toBeNull();
    for (const id of ["application-left", "application-middle"]) {
      expect(within(screen.getByTestId(id)).queryAllByRole("textbox")).toHaveLength(0);
      expect(within(screen.getByTestId(id)).queryAllByRole("combobox")).toHaveLength(0);
    }
    expect(screen.queryByRole("button", { name: "Save changes" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Edit application" }));
    expect(await screen.findByRole("dialog", { name: "Edit application" })).toBeInTheDocument();
  });

  it("the student card has the lead page's action row in order: Email, Call, WhatsApp, Note, Task, ···", () => {
    render(<ApplicationDetailPage application={app("a2")} stages={stages} fullLead={{ ...lead, phone: "+977 9800000000" } as never} activityTimeline={[]} canEdit canDelete canManageFee currentUserId="u1" />);
    const card = screen.getByTestId("application-student-card");
    const order = ["Email", "Call", "WhatsApp", "Add note", "Add task", "More actions"];
    const labels = within(card).getAllByRole("button").concat(within(card).queryAllByRole("link")).map((e) => e.getAttribute("aria-label"));
    const positions = order.map((l) => labels.indexOf(l));
    expect(positions.every((i) => i >= 0)).toBe(true);
    // DOM order == requested order (Call is a tel: link when there is a phone, so compare by DOM position)
    const all = Array.from(card.querySelectorAll("[aria-label]")).map((e) => e.getAttribute("aria-label"));
    expect(order.map((l) => all.indexOf(l))).toEqual([...order.map((l) => all.indexOf(l))].sort((x, y) => x - y));
    expect(within(card).getByRole("link", { name: "Call" })).toHaveAttribute("href", expect.stringContaining("tel:"));
    expect(screen.getByRole("button", { name: "WhatsApp" })).toBeEnabled();
  });

  it("Call and WhatsApp are disabled with the 'no phone' label when the student has no phone; Email says so when there is no address", () => {
    render(<ApplicationDetailPage application={app("a2")} stages={stages} fullLead={{ ...lead, phone: null, email: null } as never} activityTimeline={[]} canEdit canDelete canManageFee currentUserId="u1" />);
    const card = screen.getByTestId("application-student-card");
    for (const b of within(card).getAllByRole("button", { name: "No phone number" })) expect(b).toBeDisabled();
    expect(within(card).getAllByRole("button", { name: "No phone number" })).toHaveLength(2);
    expect(within(card).getByRole("button", { name: "Email" })).toBeDisabled();
    expect(within(card).getByRole("button", { name: "Email" })).toHaveAttribute("title", "No email address");
  });

  it("the ··· menu has only application items (no delete / merge)", async () => {
    renderPage();
    const trigger = within(screen.getByTestId("application-student-card")).getByRole("button", { name: "More actions" });
    fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false });
    const items = await screen.findAllByRole("menuitem");
    expect(items.map((i) => i.textContent)).toEqual(["Copy link to this application", "Copy application ID"]);
    expect(screen.queryByText(/delete|merge/i)).toBeNull();
  });

  it("back keeps today's logic: board with filters, or the lead", () => {
    search = "back=%2Fapplications%3Ftab%3Dmine";
    const { unmount } = renderPage();
    expect(screen.getByRole("link", { name: /Uni applications/ })).toHaveAttribute("href", "/applications?tab=mine");
    unmount();
    search = "from=lead&leadId=lead-1";
    renderPage();
    expect(screen.getByRole("link", { name: /Back to Lead/ })).toHaveAttribute("href", "/leads/lead-1");
  });

  // EDGEX-211 step 1 (A1, A3, A6, A7, A9)
  it("A3: the header is Edit + ···; Delete application lives in the ··· (danger colour) and opens the same pop-up", async () => {
    renderPage();
    const strip = screen.getByTestId("application-header-strip");
    expect(within(strip).queryByRole("button", { name: "Delete application" })).toBeNull(); // no red bin any more
    expect(within(strip).getByRole("button", { name: "Edit application" })).toBeInTheDocument();
    await openHeaderMenu();
    const del = screen.getByRole("menuitem", { name: "Delete application" });
    expect(del.className).toContain("text-[#c4321f]");
    fireEvent.click(del);
    const dlg = await screen.findByRole("alertdialog");
    expect(within(dlg).getByText("Delete application?")).toBeInTheDocument();
    expect(within(dlg).getByText(/This action cannot be undone/)).toBeInTheDocument();
    expect(push).not.toHaveBeenCalled(); // nothing is deleted until the pop-up is confirmed
  });

  it("A3: without delete permission there is no ··· in the header at all", () => {
    render(<ApplicationDetailPage application={app("a2")} stages={stages} fullLead={lead} activityTimeline={[]} canEdit canDelete={false} canManageFee currentUserId="u1" />);
    expect(within(screen.getByTestId("application-header-strip")).queryByRole("button", { name: "More actions" })).toBeNull();
  });

  it("A1: the student block has no box around it; 'View student record' is a plain link", () => {
    renderPage();
    const card = screen.getByTestId("application-student-card");
    expect(card.className).not.toMatch(/shadow|border|rounded/);
    const link = within(card).getByRole("link", { name: /View student record/ });
    expect(link.parentElement?.className ?? "").not.toMatch(/border/);
  });

  it("A6: labels are sentence case", () => {
    render(<ApplicationDetailPage application={filled} stages={[{ ...stages[0], position: 3 }] as never} fullLead={lead} activityTimeline={[]} canEdit canDelete canManageFee currentUserId="u1" />);
    const right = screen.getByTestId("app-details");
    for (const t of ["Degree level", "Field of study", "Applied date"]) expect(within(right).getByText(t)).toBeInTheDocument();
    expect(within(right).queryByText("Intake / start")).toBeNull(); // EDGEX-233: removed (Intake is already in the header)
    // Offer type is said once, by the header's pill / the stage name (EDGEX-216), never in Details.
    expect(within(right).queryByText(/^Offer type$/i)).toBeNull();
    expect(within(screen.getByTestId("application-middle")).queryByText("Conditional Offer")).toBeNull(); // offer type is hidden (EDGEX-230)
    for (const t of ["Degree Level", "Field of Study", "Offer Type", "Applied Date", "Intake / Start"]) expect(within(right).queryByText(t)).toBeNull();
  });

  it("A2: the Details heading sits outside its box; 'Agent & dates' is merged in (no second section)", () => {
    renderPage();
    const sec = screen.getByTestId("app-details");
    const box = sec.querySelector("div.rounded-\\[12px\\]");
    expect(box).not.toBeNull();
    expect(box!.textContent).not.toContain("Details");
    expect(screen.queryByTestId("app-agent-dates")).toBeNull();
    expect(screen.queryByText("Agent & dates")).toBeNull();
  });

  it("1b: Pre-application is a section like the others, now in the left column under the student (EDGEX-216 E)", () => {
    renderPage();
    const sec = screen.getByTestId("app-consent");
    expect(within(screen.getByTestId("application-left")).getByTestId("app-consent")).toBe(sec);
    expect(screen.getByTestId("application-student-card").compareDocumentPosition(sec) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(within(sec).getByText("Pre-application")).toBeInTheDocument();
    expect(within(sec).getByTestId("consent-mock")).toHaveAttribute("data-hide-title", "true");
    expect(sec.querySelector("[data-testid=consent-mock]")!.textContent).not.toContain("Pre-application");
  });

  it("Created by is a property row when someone is recorded, and hidden when nobody is (no '—' row)", async () => {
    const { unmount } = renderPage();
    expect(within(screen.getByTestId("application-left")).queryByText("Created by")).toBeNull();
    expect(screen.queryByText("—")).toBeNull();
    unmount();
    fetchMock.mockImplementation(async (url: string) =>
      String(url).startsWith("/api/v1/team")
        ? { ok: true, json: async () => ({ data: [{ user_id: "u9", email: "maya@x.com", name: "Maya" }] }) }
        : { ok: true, json: async () => ({ data: {} }) });
    const timeline = [{ id: "t1", action: "application.created", user_id: "u9", created_at: "2026-01-01T00:00:00Z" }] as never;
    render(<ApplicationDetailPage application={app("a2")} stages={stages} fullLead={lead} activityTimeline={timeline} canEdit canDelete canManageFee currentUserId="u1" />);
    const left = screen.getByTestId("application-left");
    expect(await within(left).findByText("Maya")).toBeInTheDocument();
    expect(within(left).getByText("Created by").closest("[class*=min-h-8]")).not.toBeNull();
  });

  it("EDGEX-271: the lead's status shows as a read-only row in the left column, and is left out when there is none", () => {
    const r = render(<ApplicationDetailPage application={app("a2")} stages={stages} fullLead={lead} leadStatus={{ name: "Contacted", color: "#266df0" }} activityTimeline={[]} canEdit canDelete canManageFee currentUserId="u1" />);
    const left = screen.getByTestId("application-left");
    expect(within(left).getByText("Lead status")).toBeInTheDocument();
    expect(within(left).getByTestId("lead-status-value")).toHaveTextContent("Contacted");
    expect(within(left).queryAllByRole("combobox")).toHaveLength(0); // read-only: nothing to change here
    r.unmount();
    renderPage();
    expect(within(screen.getByTestId("application-left")).queryByText("Lead status")).toBeNull();
  });

  it("no notes in the left column, short or long (they live in the Notes tab / Overview)", () => {
    const long = "Line one of a long note.\nLine two keeps its break.";
    render(<ApplicationDetailPage application={{ ...app("a2"), notes: long } as never} stages={stages} fullLead={lead} activityTimeline={[]} canEdit canDelete canManageFee currentUserId="u1" />);
    const left = screen.getByTestId("application-left");
    expect(within(left).queryByText(/Line one of a long note/)).toBeNull();
    expect(within(left).queryByRole("heading", { name: "Notes" })).toBeNull();
  });

  it("A9: the ID line reads 'ADM-xxx · Added <date> · <source>' from the loaded lead, and leaves out what is missing", () => {
    const l = { ...lead, display_id: "ADM-717", created_at: "2020-07-20T10:00:00Z", intake_source: "manual_entry" } as unknown as Lead;
    const { unmount } = render(<ApplicationDetailPage application={app("a2")} stages={stages} fullLead={l} activityTimeline={[]} canEdit canDelete canManageFee currentUserId="u1" />);
    const card = screen.getByTestId("application-student-card");
    expect(within(card).getByText("ADM-717")).toBeInTheDocument();
    expect(within(card).getByText(/^Added Jul 20, 2020 · Manual entry$/)).toBeInTheDocument();
    unmount();
    const bare = { ...lead, display_id: "ADM-9", created_at: "2020-07-20T10:00:00Z", intake_source: null } as unknown as Lead;
    render(<ApplicationDetailPage application={app("a2")} stages={stages} fullLead={bare} activityTimeline={[]} canEdit canDelete canManageFee currentUserId="u1" />);
    expect(within(screen.getByTestId("application-student-card")).getByText(/^Added Jul 20, 2020$/)).toBeInTheDocument();
  });

  it("hides Edit/Delete without permission", () => {
    render(<ApplicationDetailPage application={app("a2")} stages={stages} fullLead={lead} activityTimeline={[]} canEdit={false} canDelete={false} canManageFee={false} currentUserId="u1" />);
    expect(screen.queryByRole("button", { name: "Edit application" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Delete application" })).toBeNull();
  });
});

describe("prev / next", () => {
  it("no arrows or counter without a context, or when this id is not in it", () => {
    renderPage();
    expect(screen.queryByTestId("application-nav")).toBeNull();
    cleanup();
    ctx();
    renderPage("zzz");
    expect(screen.queryByTestId("application-nav")).toBeNull();
    expect(screen.queryByTestId("application-nav-counter")).toBeNull();
  });

  it("shows arrows + 'N of T in Applications' with a matching context and steps with ?back kept", async () => {
    ctx();
    renderPage("a2");
    await waitFor(() => expect(screen.getByTestId("application-nav-counter")).toHaveTextContent("2 of 3 in Applications"));
    fireEvent.click(screen.getByRole("button", { name: "Next application" }));
    expect(push).toHaveBeenCalledWith("/applications/a3?back=%2Fapplications%3Fview%3Dlist");
    fireEvent.click(screen.getByRole("button", { name: "Previous application" }));
    expect(push).toHaveBeenLastCalledWith("/applications/a1?back=%2Fapplications%3Fview%3Dlist");
  });

  it("ends of the list disable the arrow", async () => {
    ctx();
    renderPage("a1");
    await waitFor(() => expect(screen.getByRole("button", { name: "Previous application" })).toBeDisabled());
    expect(screen.getByRole("button", { name: "Next application" })).toBeEnabled();
  });

  it("J / K step; they do not fire while typing or while editing", async () => {
    ctx();
    renderPage("a2");
    await waitFor(() => screen.getByTestId("application-nav"));
    fireEvent.keyDown(document.body, { key: "j" });
    expect(push).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "Edit application" }));
    expect(await screen.findByRole("dialog", { name: "Edit application" })).toBeInTheDocument();
    fireEvent.keyDown(document.body, { key: "k" });
    expect(push).toHaveBeenCalledTimes(1); // edit dialog open: no stepping
    expect(screen.getByRole("button", { name: "Next application", hidden: true })).toBeDisabled();
  });

  it("a page edge fetches the adjacent page and keeps ?back", async () => {
    ctx({ ids: ["a1", "a2"], pageSize: 2, total: 5 });
    fetchMock.mockImplementation(async (url: string) => {
      if (String(url).startsWith("/api/v1/applications/board-page")) return { ok: true, json: async () => ({ data: { cards: [{ id: "a3" }, { id: "a4" }], total: 5 } }) };
      return { ok: true, json: async () => ({ data: [] }) };
    });
    renderPage("a2");
    await waitFor(() => screen.getByTestId("application-nav"));
    fireEvent.click(screen.getByRole("button", { name: "Next application" }));
    await waitFor(() => expect(push).toHaveBeenCalledWith("/applications/a3?back=%2Fapplications%3Fview%3Dlist%26page%3D2"));
  });
});

describe("unchanged behaviour", () => {
  it("edit -> change a field -> save PATCHes the same payload and refreshes", async () => {
    renderPage("a2");
    fireEvent.click(screen.getByRole("button", { name: "Edit application" }));
    fireEvent.change(await screen.findByLabelText("University"), { target: { value: "Arden Two" } });
    fireEvent.click(screen.getByRole("button", { name: /Save changes/ }));
    await waitFor(() => expect(refresh).toHaveBeenCalled());
    const call = fetchMock.mock.calls.find(([, init]) => (init as RequestInit | undefined)?.method === "PATCH")!;
    expect(call[0]).toBe("/api/v1/applications/a2");
    expect(JSON.parse((call[1] as RequestInit).body as string)).toEqual({
      university_name: "Arden Two", program_name: "MBA", intake_term: "Sep 2026", countries: ["UK"], degree_level: null,
      field_of_study: null, application_deadline: null, offer_letter_url: null, notes: "a note", agent_id: null,
      application_fee_paid: false, tuition_fee: null, deposit_paid: false, // EDGEX-270: the checklist facts, sent back as stored
    }); // no offer_type / applied_date / intake_start_date keys at all (EDGEX-230/233)
  });

  it("after a save the dialog closes and the page shows the new values", async () => {
    renderPage("a2");
    fireEvent.click(screen.getByRole("button", { name: "Edit application" }));
    fireEvent.change(await screen.findByLabelText("University"), { target: { value: "Arden Two" } });
    fireEvent.click(screen.getByRole("button", { name: /Save changes/ }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(within(screen.getByTestId("application-middle")).getByRole("heading", { name: "Arden Two" })).toBeInTheDocument();
  });

  it("delete goes back to the board URL with its filters", async () => {
    search = "back=%2Fapplications%3Ftab%3Dmine";
    renderPage("a2");
    await openHeaderMenu();
    fireEvent.click(await screen.findByRole("menuitem", { name: "Delete application" }));
    fireEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: /^Delete/ }));
    await waitFor(() => expect(push).toHaveBeenCalledWith("/applications?tab=mine"));
    expect(fetchMock.mock.calls.some(([u, i]) => u === "/api/v1/applications/a2" && (i as RequestInit)?.method === "DELETE")).toBe(true);
  });
});

describe("stage bar placement + one pipeline only (EDGEX-183)", () => {
  it("the stage bar sits in its own full-width card above the two columns, not in the middle column", () => {
    renderPage();
    const card = screen.getByTestId("application-stage-card");
    expect(within(card).getByTestId("stepper")).toBeInTheDocument();
    expect(within(screen.getByTestId("application-middle")).queryByTestId("stepper")).toBeNull();
    for (const id of ["application-left", "application-middle"]) {
      expect(card.compareDocumentPosition(screen.getByTestId(id)) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    }
    // below the header strip
    expect(screen.getByTestId("application-header-strip").compareDocumentPosition(card) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("an application with no pipeline shows only the pipeline of its current stage (no repeated names)", () => {
    const mk = (id: string, pipeline: string, name: string, position: number, terminal: string | null = null) =>
      ({ id, pipeline_id: pipeline, name, slug: id, color: "#000", position, terminal_type: terminal, is_default: position === 0 }) as unknown as ApplicationStage;
    const all = [
      mk("a0", "pA", "Need to Start", 0), mk("a1", "pA", "Applied", 1), mk("a2", "pA", "Offer", 2), mk("a3", "pA", "Enrolled", 3, "won"),
      mk("b0", "pB", "Need to Start", 0), mk("b1", "pB", "Applied", 1), mk("b2", "pB", "Offer", 2), mk("b3", "pB", "Enrolled", 3, "won"),
    ];
    const noPipeline = { ...app("a2"), pipeline_id: null, stage_id: "b1" } as unknown as Application;
    render(<ApplicationDetailPage application={noPipeline} stages={all} fullLead={lead} activityTimeline={[]} canEdit canDelete canManageFee currentUserId="u1" />);
    expect(screen.getByTestId("stepper")).toHaveTextContent("Need to Start|Applied|Offer|Enrolled");
    // ...and the header's "Move to <next>" uses that same pipeline.
    expect(screen.getByTestId("stage-move-next")).toHaveTextContent("Move to Offer");
  });
});

// EDGEX-216 item 4
describe("application page clean-up (EDGEX-216)", () => {
  it("Details shows each fact once: no University / Program / Destination / Intake / Deadline / Agent rows, only filled rows", () => {
    render(<ApplicationDetailPage application={{ ...filled, application_deadline: "2026-09-01" } as never} stages={[{ ...stages[0], position: 3 }] as never} fullLead={lead} activityTimeline={[]} canEdit canDelete canManageFee currentUserId="u1" />);
    const right = screen.getByTestId("app-details");
    for (const t of ["University", "Program", "Destination", "Intake", "Deadline", "Agent"]) expect(within(right).queryByText(t)).toBeNull();
    expect(within(right).getByText("Master's")).toBeInTheDocument();
    expect(within(right).queryByText("—")).toBeNull();
    // A partly filled application: the empty rows are left out, not dashed.
    cleanup();
    render(<ApplicationDetailPage application={{ ...app("a2"), degree_level: "Master's" } as never} stages={stages} fullLead={lead} activityTimeline={[]} canEdit canDelete canManageFee currentUserId="u1" />);
    const r2 = screen.getByTestId("app-details");
    expect(within(r2).getByText("Degree level")).toBeInTheDocument();
    for (const t of ["Field of study", "Applied date", "Intake / start"]) expect(within(r2).queryByText(t)).toBeNull();
  });

  it("empty Details: empty state (title, one line, '+ Add details', which opens the Edit dialog); read-only users get no button", async () => {
    const { unmount } = renderPage();
    const empty = screen.getByTestId("app-details-empty");
    expect(within(screen.getByTestId("application-right")).getByTestId("app-details-empty")).toBe(empty);
    expect(empty).toHaveTextContent("No extra details yet");
    expect(empty).toHaveTextContent("Degree level, field of study, applied date and start date.");
    expect(empty.querySelector("svg")).not.toBeNull(); // the icon tile
    fireEvent.click(within(empty).getByRole("button", { name: "+ Add details" }));
    expect(await screen.findByRole("dialog", { name: "Edit application" })).toBeInTheDocument();
    unmount();
    render(<ApplicationDetailPage application={app("a2")} stages={stages} fullLead={lead} activityTimeline={[]} canEdit={false} canDelete={false} canManageFee={false} currentUserId="u1" />);
    expect(within(screen.getByTestId("app-details-empty")).queryByRole("button")).toBeNull();
    expect(screen.getByTestId("app-details-empty")).toHaveTextContent("No extra details yet");
  });

  it("the header has no status pill, no progress %, and no 'Created · Updated' line", () => {
    renderPage();
    const mid = screen.getByTestId("application-middle");
    expect(within(mid).queryByText("New")).toBeNull();
    expect(within(mid).queryByText("progress")).toBeNull();
    expect(within(mid).queryByText(/^Created .* · Updated /)).toBeNull();
  });

  it("the Move block sits in the left column under the quick actions and above 'View student record', only for people who can edit (EDGEX-234)", () => {
    const three = [0, 1, 2].map((i) => ({ ...stages[0], id: `s${i}`, name: ["New", "Shortlisted", "Applied"][i], slug: `s${i}`, position: i, is_default: i === 0 })) as never;
    const { unmount } = render(<ApplicationDetailPage application={{ ...app("a2"), stage_id: "s1" } as never} stages={three} fullLead={lead} activityTimeline={[]} canEdit canDelete canManageFee currentUserId="u1" />);
    // Not in the top bar any more.
    expect(within(screen.getByTestId("application-header-strip")).queryByTestId("stage-move-next")).toBeNull();
    const left = screen.getByTestId("application-left");
    const block = within(left).getByTestId("stage-move-block");
    expect(within(block).getByTestId("stage-move-next")).toHaveTextContent("Move to Applied");
    expect(within(block).getByTestId("stage-move-revert")).toHaveTextContent("Revert to New");
    expect(within(block).getByTestId("stage-move-menu")).toHaveTextContent("Move to…");
    const quick = within(left).getByRole("button", { name: "Add task" });
    expect(quick.compareDocumentPosition(block) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(block.compareDocumentPosition(within(left).getByText(/View student record/)) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    unmount();
    render(<ApplicationDetailPage application={{ ...app("a2"), stage_id: "s0" } as never} stages={three} fullLead={lead} activityTimeline={[]} canEdit={false} canDelete={false} canManageFee={false} currentUserId="u1" />);
    expect(screen.queryByTestId("stage-move-block")).toBeNull();
  });
});
