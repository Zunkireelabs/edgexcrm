// @vitest-environment jsdom
//
// EDGEX-192: Edit application is a Dialogs v1 form dialog (was inline editing on the detail page). The prefill and the
// save were MOVED here from the page with every guard unchanged — these tests pin that behaviour.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, cleanup, waitFor, within } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";

class RO { observe() {} unobserve() {} disconnect() {} }
(globalThis as unknown as { ResizeObserver: typeof RO }).ResizeObserver = RO;
Element.prototype.scrollIntoView = () => {};

const { toast } = vi.hoisted(() => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("sonner", () => ({ toast }));
vi.mock("@/components/dashboard/destinations-multi-select", () => ({ DestinationsMultiSelect: () => <div>DESTINATIONS</div> }));
vi.mock("./add-university-with-programs-dialog", () => ({ AddUniversityWithProgramsDialog: () => null }));
// EDGEX-228: the dialog reads the per-university programs from the shared hook (module-cached on the page).
const { refData } = vi.hoisted(() => ({
  refData: { programsByUniversity: {} as Record<string, { id: string; university_id: string; name: string }[]>, fetchPrograms: vi.fn() },
}));
vi.mock("../hooks/use-application-reference-data", async (orig) => ({
  ...(await orig<typeof import("../hooks/use-application-reference-data")>()),
  useApplicationReferenceData: () => refData,
}));
// Native selects: Radix Select is awkward in jsdom, and only the values matter here.
vi.mock("@/components/ui/select", () => ({
  Select: ({ value, onValueChange, children }: { value?: string; onValueChange?: (v: string) => void; children: React.ReactNode }) => (
    <select value={value} onChange={(e) => onValueChange?.(e.target.value)}>{children}</select>
  ),
  SelectTrigger: () => null,
  SelectValue: () => null,
  SelectContent: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  SelectItem: ({ value, children }: { value: string; children: React.ReactNode }) => <option value={value}>{children}</option>,
}));

import { EditApplicationDialog } from "./edit-application-dialog";
import type { Application } from "@/types/database";

const app = (over: Record<string, unknown> = {}) =>
  ({
    id: "a1", lead_id: "lead-1", stage_id: "s1", university_name: "Arden", program_name: "MBA", intake_term: "September 2026",
    countries: ["UK"], application_deadline: "2026-03-01", offer_type: null, offer_letter_url: null, notes: "a note",
    degree_level: "Masters", field_of_study: null, agent_id: null, applied_date: null, intake_start_date: null, ...over,
  }) as unknown as Application;

let fetchMock: ReturnType<typeof vi.fn>;
beforeEach(() => {
  toast.success.mockClear(); toast.error.mockClear();
  fetchMock = vi.fn(async () => ({ ok: true, json: async () => ({ data: { ...app(), university_name: "Saved" } }) }));
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

function renderDialog(application: Application = app(), props: Record<string, unknown> = {}) {
  const onOpenChange = vi.fn();
  const onSaved = vi.fn();
  render(
    <EditApplicationDialog
      open onOpenChange={onOpenChange} application={application} studentName="Asha Karki" onSaved={onSaved}
      agents={[]} partnerColleges={[]} countryOptions={[]} intakeMonths={["January", "September"]} intakeYears={["2026", "2027"]}
      studyLevels={["Masters"]} fieldsOfStudy={[]} createPartnerCollege={vi.fn()} createProgram={vi.fn()} fetchDistinctProgramNames={vi.fn()}
      {...props}
    />,
  );
  return { onOpenChange, onSaved };
}
const patches = () => fetchMock.mock.calls.filter(([, init]) => (init as RequestInit | undefined)?.method === "PATCH");
const university = () => document.getElementById("edit-app-university") as HTMLInputElement;
const program = () => document.getElementById("edit-app-program") as HTMLInputElement;
const save = () => screen.getByRole("button", { name: /Save changes/ });
// native selects in field order: degree level, field of study, intake month, intake year, agent
const selects = () => Array.from(document.querySelectorAll("select")) as HTMLSelectElement[];

describe("EditApplicationDialog", () => {
  it("is a dialog titled 'Edit application' for the student, prefilled from the application", () => {
    renderDialog();
    expect(screen.getByRole("dialog", { name: "Edit application" })).toBeInTheDocument();
    expect(screen.getByText("For Asha Karki")).toBeInTheDocument();
    expect(university().value).toBe("Arden");
    expect(program().value).toBe("MBA");
    expect(selects()[2].value).toBe("September"); // intake month parsed out of "September 2026"
    expect(selects()[3].value).toBe("2026");
    expect((document.getElementById("edit-app-deadline") as HTMLInputElement).value).toBe("2026-03-01");
    expect((document.getElementById("edit-app-notes") as HTMLTextAreaElement).value).toBe("a note");
  });

  it("Save is disabled while University or Program is empty", () => {
    renderDialog();
    expect(save()).toBeEnabled();
    fireEvent.change(university(), { target: { value: "  " } });
    expect(save()).toBeDisabled();
    fireEvent.change(university(), { target: { value: "Arden" } });
    fireEvent.change(program(), { target: { value: "" } });
    expect(save()).toBeDisabled();
  });

  it("Save sends the same PATCH (url + exact body keys), then toasts, calls onSaved and closes", async () => {
    const { onSaved, onOpenChange } = renderDialog();
    fireEvent.change(university(), { target: { value: " Arden Two " } });
    fireEvent.click(save());
    await waitFor(() => expect(patches()).toHaveLength(1));
    const [url, init] = patches()[0] as [string, RequestInit];
    expect(url).toBe("/api/v1/applications/a1");
    expect(Object.keys(JSON.parse(init.body as string)).sort()).toEqual(
      ["agent_id", "application_deadline", "application_fee_paid", "countries", "degree_level", "deposit_paid", "field_of_study", "intake_term",
        "notes", "offer_letter_url", "program_name", "tuition_fee", "university_name"].sort(),
    );
    expect(JSON.parse(init.body as string)).toMatchObject({ university_name: "Arden Two", program_name: "MBA", degree_level: "Masters", notes: "a note" });
    await waitFor(() => expect(onSaved).toHaveBeenCalledWith(expect.objectContaining({ university_name: "Saved" })));
    expect(toast.success).toHaveBeenCalledWith("Application saved");
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("EDGEX-270: Fee paid / Tuition fee / Deposit paid are fields, prefilled from the application and sent on save", async () => {
    renderDialog(app({ application_fee_paid: true, tuition_fee: 9500, deposit_paid: false }));
    expect((document.getElementById("edit-app-tuition") as HTMLInputElement).value).toBe("9500");
    expect(selects()[4].value).toBe("yes"); // Fee paid (after degree, field, intake month, intake year)
    expect(selects()[5].value).toBe("no"); // Deposit paid
    fireEvent.change(document.getElementById("edit-app-tuition")!, { target: { value: "12000" } });
    fireEvent.change(selects()[5], { target: { value: "yes" } });
    fireEvent.click(save());
    await waitFor(() => expect(patches()).toHaveLength(1));
    expect(JSON.parse((patches()[0][1] as RequestInit).body as string)).toMatchObject({ application_fee_paid: true, tuition_fee: 12000, deposit_paid: true });
  });

  it("EDGEX-270: an empty tuition fee is sent as null", async () => {
    renderDialog(app({ tuition_fee: null }));
    fireEvent.click(save());
    await waitFor(() => expect(patches()).toHaveLength(1));
    expect(JSON.parse((patches()[0][1] as RequestInit).body as string).tuition_fee).toBeNull();
  });

  it("EDGEX-270: an Add link opens it on the field it names", async () => {
    renderDialog(app(), { focusField: "tuition_fee" });
    await waitFor(() => expect(document.activeElement).toBe(document.getElementById("edit-app-tuition")));
  });

  it("legacy intake: touching only one half of an unreadable intake_term is blocked with the same message", async () => {
    renderDialog(app({ intake_term: "Autumn intake" })); // no month and no year can be read from this
    fireEvent.change(selects()[2], { target: { value: "January" } }); // touch Month only
    fireEvent.click(save());
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(
      "Original Intake Term (\"Autumn intake\") couldn't be fully read into Month + Year — please set both before saving.",
    ));
    expect(patches()).toHaveLength(0);
    // setting both halves is allowed and writes the combined value
    fireEvent.change(selects()[3], { target: { value: "2027" } });
    fireEvent.click(save());
    await waitFor(() => expect(patches()).toHaveLength(1));
    expect(JSON.parse((patches()[0][1] as RequestInit).body as string).intake_term).toBe("January 2027");
  });

  it("an untouched legacy intake_term is sent back unchanged (never silently truncated)", async () => {
    renderDialog(app({ intake_term: "Autumn intake" }));
    fireEvent.change(document.getElementById("edit-app-deadline")!, { target: { value: "2026-04-01" } });
    fireEvent.click(save());
    await waitFor(() => expect(patches()).toHaveLength(1));
    const body = JSON.parse((patches()[0][1] as RequestInit).body as string);
    expect(body.intake_term).toBe("Autumn intake");
    expect(body.application_deadline).toBe("2026-04-01");
  });

  it("a year outside Settings' window is still selectable (extra Year option) so the guard can be satisfied", () => {
    renderDialog(app({ intake_term: "September 2019" }));
    expect(selects()[3].value).toBe("2019");
    expect(Array.from(selects()[3].options).map((o) => o.value)).toContain("2019");
  });

  it("a failed save keeps the dialog open, shows the error, and does not call onSaved", async () => {
    fetchMock.mockResolvedValue({ ok: false, json: async () => ({ error: { message: "Stage locked" } }) });
    const { onSaved, onOpenChange } = renderDialog();
    fireEvent.click(save());
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("Stage locked"));
    expect(onSaved).not.toHaveBeenCalled();
    expect(onOpenChange).not.toHaveBeenCalledWith(false);
    expect(screen.getByRole("dialog", { name: "Edit application" })).toBeInTheDocument();
    await waitFor(() => expect(save()).toBeEnabled()); // can retry
  });
});

// EDGEX-224 part 3e: the shared "Discard your changes?" question. The application's saved values are the starting point.
describe("EditApplicationDialog — discard question", () => {
  const props = {
    studentName: "Asha Karki", onSaved: vi.fn(), agents: [], partnerColleges: [], countryOptions: [],
    intakeMonths: ["January", "September"], intakeYears: ["2026", "2027"], studyLevels: ["Masters"], fieldsOfStudy: [],
    createPartnerCollege: vi.fn(), createProgram: vi.fn(), fetchDistinctProgramNames: vi.fn(),
  };
  /** Esc on the pop-up. The focused University box may have its suggestion list open (its own layer): Esc closes that first. */
  const esc = async () => {
    if (screen.getAllByRole("dialog").length > 1) {
      fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
      await waitFor(() => expect(screen.getAllByRole("dialog")).toHaveLength(1));
    }
    fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
  };

  it("opening an application (its data filled in on open) does not count as a change: Esc closes with no question", async () => {
    const onOpenChange = vi.fn();
    const { rerender } = render(<EditApplicationDialog open={false} onOpenChange={onOpenChange} application={app()} {...props} />);
    rerender(<EditApplicationDialog open onOpenChange={onOpenChange} application={app({ id: "a2", university_name: "Coventry" })} {...props} />);
    await waitFor(() => expect(university().value).toBe("Coventry"));
    await esc();
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it("a changed field asks on Esc and on Cancel; Keep editing keeps it; Discard closes", async () => {
    const { onOpenChange } = renderDialog();
    fireEvent.change(program(), { target: { value: "MSc Finance" } });
    await esc();
    const ask = await screen.findByRole("alertdialog");
    expect(ask).toHaveTextContent("Discard your changes?");
    expect(ask).toHaveTextContent("What you typed will be lost.");
    fireEvent.click(screen.getByRole("button", { name: "Keep editing" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(program().value).toBe("MSc Finance");
    expect(onOpenChange).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    fireEvent.click(await screen.findByRole("button", { name: "Discard" }));
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
    expect(patches()).toHaveLength(0);
  });

  it("changing a field back to its saved value counts as unchanged", async () => {
    const { onOpenChange } = renderDialog();
    fireEvent.change(program(), { target: { value: "MSc" } });
    fireEvent.change(program(), { target: { value: "MBA" } });
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it("after a successful save it closes with no question", async () => {
    const { onOpenChange } = renderDialog();
    fireEvent.change(program(), { target: { value: "MSc Finance" } });
    fireEvent.click(save());
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });
});

// EDGEX-228: Program suggests as you type, like Add application — the university's programs first.
describe("EditApplicationDialog — Program suggestions (EDGEX-228)", () => {
  it("lists the chosen university's programs first, then other programs, and keeps a typed value", async () => {
    refData.programsByUniversity = {
      u1: [{ id: "p1", university_id: "u1", name: "BTech in Computer Science" }],
    };
    const fetchDistinctProgramNames = vi.fn(async () => ["BTech in Civil Engineering", "BTech in Computer Science", "MSc Data Science"]);
    renderDialog(app(), { partnerColleges: [{ id: "u1", name: "Arden", country: null }], fetchDistinctProgramNames });
    await waitFor(() => expect(refData.fetchPrograms).toHaveBeenCalledWith("u1"));

    const program = document.getElementById("edit-app-program") as HTMLInputElement;
    fireEvent.focus(program);
    fireEvent.change(program, { target: { value: "bt" } });

    const list = await screen.findByRole("listbox");
    await waitFor(() => expect(list.textContent).toContain("Other programs"));
    expect(list.textContent).toContain("Programs at Arden");
    const options = within(list).getAllByRole("option").map((o) => o.textContent);
    // University's own program first; the catalog duplicate is not repeated; MSc doesn't match "bt".
    expect(options).toEqual(["BTech in Computer Science", "BTech in Civil Engineering", 'Use "bt"']);
    expect(list.querySelector("b")?.textContent).toBe("BT");

    fireEvent.click(within(list).getByRole("option", { name: "BTech in Civil Engineering" }));
    expect(program.value).toBe("BTech in Civil Engineering");
  });
});

describe("EDGEX-230: Offer type is hidden and never sent (an Edit save must not wipe the stored value)", () => {
  it("shows no Offer type field, whatever the stored value is, but Offer letter URL stays (so a stored link is visible and editable)", () => {
    renderDialog(app({ offer_type: "conditional", offer_letter_url: "https://x.test/letter.pdf" }));
    expect(screen.queryByText("Offer type")).toBeNull();
    expect((document.getElementById("edit-app-offer-url") as HTMLInputElement).value).toBe("https://x.test/letter.pdf");
    expect(screen.queryByTestId("offer-check-note")).toBeNull();
    expect(screen.queryByText(/Conditional Offer|Unconditional Offer/)).toBeNull();
  });

  it("the save body has NO offer_type key at all (not null), and sends offer_letter_url as it is", async () => {
    renderDialog(app({ offer_type: "conditional", offer_letter_url: "https://x.test/letter.pdf" }));
    fireEvent.change(university(), { target: { value: "Arden Two" } });
    fireEvent.click(save());
    await waitFor(() => expect(patches()).toHaveLength(1));
    const body = JSON.parse((patches()[0][1] as RequestInit).body as string);
    expect("offer_type" in body).toBe(false);
    expect(body.offer_letter_url).toBe("https://x.test/letter.pdf");
    fireEvent.change(document.getElementById("edit-app-offer-url")!, { target: { value: "" } });
  });
});

describe("EDGEX-233: Applied date and Intake / start date are not fields, and never sent (a save must not wipe them)", () => {
  it("shows neither input", () => {
    renderDialog(app({ applied_date: "2026-03-01", intake_start_date: "2026-09-01" }));
    expect(screen.queryByText("Applied date")).toBeNull();
    expect(screen.queryByText("Intake / start date")).toBeNull();
    expect(document.getElementById("edit-app-applied-date")).toBeNull();
    expect(document.getElementById("edit-app-intake-start")).toBeNull();
  });
  it("the save body has none of offer_type / applied_date / intake_start_date, even when stored", async () => {
    renderDialog(app({ offer_type: "conditional", offer_letter_url: "https://x.test/a.pdf", applied_date: "2026-03-01", intake_start_date: "2026-09-01" }));
    fireEvent.change(university(), { target: { value: "Arden Two" } });
    fireEvent.click(save());
    await waitFor(() => expect(patches()).toHaveLength(1));
    const body = JSON.parse((patches()[0][1] as RequestInit).body as string);
    for (const k of ["offer_type", "applied_date", "intake_start_date"]) expect(k in body).toBe(false);
  });
});
