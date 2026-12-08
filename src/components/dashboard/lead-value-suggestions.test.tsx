// @vitest-environment jsdom
//
// EDGEX-229: values already in the tenant's leads, suggested as you type — the Leads filter (City / Country /
// Location, no counts) and the City + School / college boxes on Add lead, Check-in, Edit profile and the GPA step.
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import type { FieldDef, FilterTree } from "@/lib/filters/types";
import type { Lead } from "@/types/database";
import { ConditionBody, type OptionContext } from "@/components/filters/toolbar/condition-body";
import { LeadValueInput, leadSuggestionLoader, resetLeadValueSuggestionCache } from "./lead-value-suggestions";
import { AddLeadSheet } from "./add-lead-sheet";
import { GpaGateDialog } from "@/industries/education-consultancy/features/lead-detail/move-dialogs";
import { PersonalDetailsDialog } from "@/industries/education-consultancy/features/student-record/components/personal-details-dialog";
import { CheckInPage } from "@/industries/_shared/features/check-in/ui";

vi.setConfig({ testTimeout: 30_000 });
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn(), replace: vi.fn() }), usePathname: () => "/leads", useSearchParams: () => new URLSearchParams() }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() } }));
class RO { observe() {} unobserve() {} disconnect() {} }
(globalThis as unknown as { ResizeObserver: typeof RO }).ResizeObserver = RO;
Element.prototype.scrollIntoView = () => {};

const VALUES: Record<string, string[]> = {
  city: ["Kathmandu", "Pokhara", "Lalitpur", "Kathar"],
  country: ["Nepal", "India"],
  location: ["Kathmandu", "Nepal"],
  plus_two_institution: ["Trinity International College", "St. Xavier's College"],
  see_institution: ["Budhanilkantha School"],
};
let fetchMock: ReturnType<typeof vi.fn>;
const suggestCalls = () => fetchMock.mock.calls.map(([u]) => String(u)).filter((u) => u.includes("suggest="));
beforeEach(() => {
  resetLeadValueSuggestionCache();
  fetchMock = vi.fn(async (input: unknown) => {
    const url = String(input);
    const m = url.match(/[?&]suggest=([^&]+)/);
    if (m) return { ok: true, status: 200, json: async () => ({ data: { field: m[1], values: VALUES[m[1]] ?? [] } }) };
    if (url.includes("/api/v1/leads/check-in?q=") || url.includes("/api/v1/check-ins") || url.includes("/api/v1/lead-types")) {
      return { ok: true, status: 200, json: async () => ({ data: [] }) };
    }
    return { ok: true, status: 200, json: async () => ({ data: {} }) };
  });
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const listOptions = () => within(screen.getByRole("listbox")).getAllByRole("option").map((o) => o.textContent);

/** Focus a box, type, and check the list shows `expected` and that a new value is kept as typed. */
async function suggestsAndKeepsTyped(box: HTMLElement, typed: string, expected: string[]) {
  fireEvent.focus(box);
  fireEvent.change(box, { target: { value: typed } });
  await waitFor(() => expect(listOptions()).toEqual(expect.arrayContaining(expected)));
  fireEvent.change(box, { target: { value: "Brand New Place" } });
  await waitFor(() => expect(listOptions()).toEqual(['Use "Brand New Place"']));
  expect(box).toHaveValue("Brand New Place");
}

describe("LeadValueInput", () => {
  function Box() {
    const [v, setV] = useState("");
    return <LeadValueInput field="city" aria-label="City" value={v} onChange={setV} />;
  }

  it("fetches nothing until first focus, then once per field; picks and keeps typed values", async () => {
    render(<><Box /><Box /></>);
    expect(suggestCalls()).toHaveLength(0);
    const [a, b] = screen.getAllByRole("combobox");
    await suggestsAndKeepsTyped(a, "kath", ["Kathmandu", "Kathar"]);
    fireEvent.focus(b);
    fireEvent.change(b, { target: { value: "pok" } });
    await waitFor(() => expect(listOptions()).toEqual(["Pokhara", 'Use "pok"']));
    fireEvent.click(screen.getByRole("option", { name: "Pokhara" }));
    expect(b).toHaveValue("Pokhara");
    expect(suggestCalls()).toEqual(["/api/v1/leads?suggest=city"]); // one fetch, shared
  });

  it("a failed load leaves a plain free-text box and retries on the next focus", async () => {
    fetchMock.mockResolvedValueOnce({ ok: false, status: 503, json: async () => ({}) });
    render(<Box />);
    const box = screen.getByRole("combobox");
    fireEvent.focus(box);
    fireEvent.change(box, { target: { value: "Anywhere" } });
    expect(box).toHaveValue("Anywhere");
    await waitFor(() => expect(suggestCalls()).toHaveLength(1));
    fireEvent.blur(box);
    fireEvent.focus(box);
    await waitFor(() => expect(suggestCalls()).toHaveLength(2));
  });
});

describe("Leads filter (EDGEX-229)", () => {
  const text = (key: string, label: string) => ({ key, label, type: "text", filterable: true, group: "Basic", source: { kind: "column", column: key } }) as unknown as FieldDef;
  const ctx: OptionContext = { getOptions: () => [], countSources: {}, suggestionLoader: leadSuggestionLoader };
  const EMPTY: FilterTree = { conjunction: "and", conditions: [] };
  const open = (field: FieldDef, onChange = vi.fn()) => {
    render(<ConditionBody field={field} conditionId="c1" tree={EMPTY} onChange={onChange} onDone={() => {}} ctx={ctx} canAdd />);
    return onChange;
  };

  it("City suggests values with NO counts, starts on contains, and picking sets the value", async () => {
    const onChange = open(text("city", "City"));
    expect(screen.getByTestId("filter-operator-trigger")).toHaveTextContent("contains");
    const box = screen.getByRole("combobox");
    fireEvent.change(box, { target: { value: "kath" } });
    const list = await screen.findByRole("listbox");
    await waitFor(() => expect(within(list).getAllByRole("option").map((o) => o.textContent)).toEqual(["Kathmandu", "Kathar"]));
    expect(list.querySelector(".tabular-nums")).toBeNull(); // no count badges
    fireEvent.click(within(list).getByRole("option", { name: "Kathmandu" }));
    fireEvent.click(screen.getByRole("button", { name: "Apply" }));
    expect((onChange.mock.calls[0][0] as FilterTree).conditions[0]).toMatchObject({ field: "city", op: "contains", value: "Kathmandu" });
  });

  it("Country and Location are supported; Email (no source) stays a plain input on 'is'", () => {
    expect(leadSuggestionLoader.supports("country")).toBe(true);
    expect(leadSuggestionLoader.supports("location")).toBe(true);
    for (const k of ["email", "phone", "first_name", "search"]) expect(leadSuggestionLoader.supports(k)).toBe(false);
    open(text("email", "Email"));
    expect(screen.queryByRole("combobox")).toBeNull();
    expect(screen.getByPlaceholderText("Value…")).toBeInTheDocument();
    expect(screen.getByTestId("filter-operator-trigger")).toHaveTextContent(/^is$/);
    expect(suggestCalls()).toHaveLength(0);
  });
});

describe("forms (EDGEX-229)", () => {
  it("Add lead: City and School / college suggest from leads and keep a typed value", async () => {
    render(<AddLeadSheet open onOpenChange={() => {}} tenantId="t1" pipelineId="p1" stages={[]} teamMembers={[]} role="admin" currentUserId="u1" industryId="education_consultancy" />);
    await waitFor(() => expect(document.getElementById("city")).not.toBeNull());
    await suggestsAndKeepsTyped(document.getElementById("city")!, "pok", ["Pokhara"]);
    fireEvent.click(screen.getByText(/Academic & test details/));
    await suggestsAndKeepsTyped(await screen.findByRole("combobox", { name: "Intermediate / +2 school / college" }), "trin", ["Trinity International College"]);
    expect(suggestCalls()).toEqual(expect.arrayContaining(["/api/v1/leads?suggest=city", "/api/v1/leads?suggest=plus_two_institution"]));
  });

  it("Edit profile: City suggests from leads and keeps a typed value", async () => {
    render(<PersonalDetailsDialog lead={{ id: "lead-1", custom_fields: {}, destinations: [] } as unknown as Lead} open onOpenChange={() => {}} openInEditMode />);
    await suggestsAndKeepsTyped(await waitFor(() => document.getElementById("city")!), "lal", ["Lalitpur"]);
  });

  it("GPA step: School / college suggests from that level's schools and keeps a typed value", async () => {
    render(<GpaGateDialog open lead={{ id: "l1" }} canSkip={false} onSave={() => {}} onSkip={() => {}} onCancel={() => {}} />);
    await suggestsAndKeepsTyped(document.getElementById("gpa-school")!, "xav", ["St. Xavier's College"]);
    expect(suggestCalls()).toEqual(["/api/v1/leads?suggest=plus_two_institution"]);
    // Switching level switches the column.
    fireEvent.click(screen.getByRole("radio", { name: "SEE" }));
    fireEvent.blur(document.getElementById("gpa-school")!);
    fireEvent.focus(document.getElementById("gpa-school")!);
    await waitFor(() => expect(suggestCalls()).toContain("/api/v1/leads?suggest=see_institution"));
  });

  it("Check-in (any industry): City and School / college on the new-lead form suggest and keep a typed value", async () => {
    render(
      <CheckInPage tenantId="t1" pipelines={[]} stages={[]} teamMembers={[]} allBranchMembers={[]} industryId="education_consultancy"
        canAssignAny canAssignOwnCheckIns currentUserId="u1" isAdmin />,
    );
    const search = (await screen.findAllByRole("textbox")).find((el) => /search|name|phone/i.test(el.getAttribute("placeholder") ?? ""))!;
    fireEvent.change(search, { target: { value: "Nobody Here" } });
    await waitFor(() => expect(document.getElementById("city")).not.toBeNull(), { timeout: 5000 });
    await suggestsAndKeepsTyped(document.getElementById("city")!, "kath", ["Kathmandu"]);
    fireEvent.click(screen.getAllByRole("button").find((b) => /academic/i.test(b.textContent ?? ""))!);
    await suggestsAndKeepsTyped(await screen.findByRole("combobox", { name: "SEE / 10th Grade school / college" }), "budh", ["Budhanilkantha School"]);
  });
});
