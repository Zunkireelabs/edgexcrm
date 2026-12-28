// @vitest-environment jsdom
// EDGEX-311: one Details row per study detail, and a saved intake shows at once.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, cleanup, fireEvent, renderHook, act } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import type { ComponentProps } from "react";
import type { Lead } from "@/types/database";

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() } }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock("./orca-brief", () => ({ OrcaBrief: () => null }));
vi.mock("@/hooks/use-edu-taxonomy", () => ({
  useEduTaxonomy: () => ({ destinations: ["UK"], fieldsOfStudy: ["Business", "Law"], studyLevels: ["Diploma", "Under Graduate"], intakeMonths: ["January", "September"], intakeYears: ["2026", "2027"] }),
}));

import { DetailsList } from "./details";
import { Overview, type OverviewProps } from "./overview";
import { notifyIntakeSaved, useFreshIntake, type PreviewPayload } from "../record-preview/use-preview-data";

class RO { observe() {} unobserve() {} disconnect() {} }
(globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = RO;
Element.prototype.scrollIntoView = () => {};
beforeEach(() => vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, json: async () => ({ data: {} }) }))));
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const onPatch = vi.fn(async () => true);
beforeEach(() => onPatch.mockClear());
const full = { destinations: ["UK"], intake_term: "January 2027", degree_level: "Under Graduate", field_of_study: "Business", ielts_score: "6.5" };
function show(lead: Record<string, unknown> = full, over: Partial<ComponentProps<typeof DetailsList>> = {}) {
  return render(
    <DetailsList
      lead={{ id: "l1", tags: [], custom_fields: {}, ...lead } as unknown as Lead} currentUserId="u" memberNames={{}} branchName="KTM" sourceName="Google" intake={null}
      canEdit canPickCounsellor isAdmin counsellorOptions={[]} roster={[]} onAssign={vi.fn()} onPatch={onPatch} hideStudy={false} part="rest" {...over}
    />,
  );
}
const row = (label: string) => screen.getByText(label).parentElement!;
const open = (label: string) => fireEvent.click(screen.getByRole("button", { name: `Edit ${label}` }));
const options = () => screen.getAllByRole("option").map((o) => o.textContent);
const pick = (name: string) => fireEvent.click(screen.getByRole("option", { name }));

describe("Details study rows", () => {
  it("one row each, in order, with no Course row and no intake inside Study in", () => {
    show();
    expect(screen.getByRole("list").textContent).toMatch(/Study inUKIntakeJan 2027Degree levelUnder GraduateField of studyBusinessTest scoreIELTS 6\.5/);
    expect(screen.queryByText("Course")).toBeNull();
  });
  it("picks an intake and saves the full value", () => {
    show();
    open("Intake");
    pick("September 2027");
    expect(onPatch).toHaveBeenCalledWith({ intake_term: "September 2027" }, "intake");
    expect(screen.queryByRole("option")).toBeNull();
  });
  it.each([
    ["Degree level", "Diploma", ["Diploma", "Under Graduate"], { degree_level: "Diploma" }],
    ["Field of study", "Law", ["Business", "Law"], { field_of_study: "Law" }],
  ])("%s lists only its own options and saves only its own field", (label, value, list, patch) => {
    show();
    open(label);
    expect(options()).toEqual([...list, `Clear ${label.toLowerCase()}`]);
    pick(value);
    expect(onPatch).toHaveBeenCalledTimes(1);
    expect(onPatch).toHaveBeenCalledWith(patch, label.toLowerCase());
  });
  it.each([["Intake", "intake_term"], ["Degree level", "degree_level"], ["Field of study", "field_of_study"]])("Clear on %s sends null", (label, field) => {
    show();
    open(label);
    pick(`Clear ${label.toLowerCase()}`);
    expect(onPatch).toHaveBeenCalledWith({ [field]: null }, label.toLowerCase());
  });
  it("no Clear on an empty column; empty rows say what to set; no test score row", () => {
    show({});
    for (const text of ["Set study countries", "Set intake", "Set degree level", "Set field of study"]) expect(screen.getByText(text)).toBeInTheDocument();
    expect(screen.queryByText("Test score")).toBeNull();
    open("Intake");
    expect(screen.queryByRole("option", { name: /Clear/ })).toBeNull();
  });
  it("picking the ticked value sends nothing, including an old spelling of it", () => {
    show({ ...full, intake_term: "Sep 2026" });
    expect(row("Intake")).toHaveTextContent("Sep 2026");
    open("Intake");
    expect(screen.getAllByRole("option").filter((o) => o.querySelector("svg")).map((o) => o.textContent)).toEqual(["September 2026"]);
    pick("September 2026");
    expect(onPatch).not.toHaveBeenCalled();
  });
  it("shows saved free text as it is", () => {
    show({ intake_term: "Next year", degree_level: "Old level" });
    expect(row("Intake")).toHaveTextContent("Next year");
    expect(row("Degree level")).toHaveTextContent("Old level");
  });
  it("the lead's own intake wins over the fetched one", () => {
    show({ intake_term: "September 2027" }, { intake: "January 2027" });
    expect(row("Intake")).toHaveTextContent("Sep 2027");
    cleanup();
    const props = {
      lead: { id: "l1", tags: [], intake_term: "September 2027", destinations: ["UK"] }, data: { intake: "January 2027", activity: [], tasks: { items: [] }, applications: { count: 0, items: [] }, readiness: { items: [] } },
      aiEnabled: false, currentUserId: "u", memberNames: {}, stages: [], leadLists: [], followUpStaleDays: 7, tasks: [], noteCount: 0, latestNote: null,
      isAdmin: false, applicationsTabOpen: false, feed: [], goTab: vi.fn(), onAddTask: vi.fn(), onCompleteTask: vi.fn(), onMerged: vi.fn(),
    } as unknown as OverviewProps;
    render(<Overview {...props} />);
    expect(screen.getByText("UK · Sep 2027")).toBeInTheDocument();
  });
  it("read-only users get no buttons; hideStudy draws none of the rows", () => {
    show(full, { canEdit: false });
    for (const label of ["Study in", "Intake", "Degree level", "Field of study"]) expect(screen.queryByRole("button", { name: `Edit ${label}` })).toBeNull();
    cleanup();
    show(full, { hideStudy: true });
    for (const label of ["Study in", "Intake", "Degree level", "Field of study", "Test score"]) expect(screen.queryByText(label)).toBeNull();
  });
});

describe("useFreshIntake", () => {
  const payload = (intake: string | null) => ({ intake }) as PreviewPayload;
  it("drops the fetched intake once the lead's own value changes, until it is fetched again", () => {
    const refresh = vi.fn();
    const old = payload("January 2027");
    const hook = renderHook(({ term, data }) => useFreshIntake("l1", term, data, refresh), { initialProps: { term: "January 2027" as string | null, data: old } });
    expect(hook.result.current).toBe("January 2027");
    hook.rerender({ term: null, data: old }); // cleared: the old value must not come back
    expect(hook.result.current).toBeNull();
    hook.rerender({ term: "January 2027", data: old }); // the save failed and was rolled back
    expect(hook.result.current).toBe("January 2027");
    hook.rerender({ term: null, data: old });
    act(() => notifyIntakeSaved());
    expect(refresh).toHaveBeenCalledWith("l1");
    hook.rerender({ term: null, data: payload("September 2026") }); // fetched after the save: the application intake
    expect(hook.result.current).toBe("September 2026");
  });
});
