// @vitest-environment jsdom

// EDGEX-230: a counsellor who left the team reads "Former team member" (muted, with a tooltip) on the board card,
// the phone card, the drag overlay, the list cell and the phone list row. Never "Assigned" / "?".

import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, cleanup, waitFor, within } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { DndContext } from "@dnd-kit/core";
import { SortableContext } from "@dnd-kit/sortable";

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn(), replace: vi.fn() }) }));
class RO { observe() {} unobserve() {} disconnect() {} }
(globalThis as unknown as { ResizeObserver: typeof RO }).ResizeObserver = RO;

import { ApplicationCard, ApplicationCardOverlay } from "./application-card";
import { ApplicationsList, type ApplicationsListProps, type ListPage } from "./applications-list";
import { LIST_DEFAULT_KEYS } from "../lib/list-view";
import type { Application, ApplicationStage } from "@/types/database";

const stage = { id: "s1", slug: "applied", name: "Applied", position: 1, pipeline_id: "p1", terminal_type: null, is_terminal: false, color: "#266df0" } as unknown as ApplicationStage;
const NAMES = { u1: "Dikshya Dahal" };
const mkApp = (assigned_to: string | null, leadAssignee: string | null = null): Application =>
  ({
    id: "a1", tenant_id: "t", lead_id: "l1", assigned_to, university_name: "University of East London", program_name: "MSc", intake_term: null, countries: [],
    pipeline_id: "p1", stage_id: "s1", status: "applied", offer_type: null, application_deadline: null, stage_changed_at: new Date().toISOString(),
    created_at: "", updated_at: "", doc_count: 0, open_task_count: 0,
    leads: { id: "l1", first_name: "Aman", last_name: "Mahaseth", email: null, assigned_to: leadAssignee },
  }) as unknown as Application;

type Surface = "board card" | "phone card" | "overlay" | "list row" | "phone list row";
const SURFACES: Surface[] = ["board card", "phone card", "overlay", "list row", "phone list row"];
const ROOT: Record<Surface, string> = { "board card": "application-card", "phone card": "application-card", overlay: "application-card-overlay", "list row": "list-row", "phone list row": "list-phone-row" };

function mount(surface: Surface, app: Application) {
  if (surface === "board card" || surface === "phone card") {
    return render(
      <DndContext><SortableContext items={[app.id]}>
        <ApplicationCard application={app} disabled assigneeNames={NAMES} stage={stage} pipelineStages={[stage]} onMoveRequest={surface === "phone card" ? vi.fn() : undefined} />
      </SortableContext></DndContext>,
    );
  }
  if (surface === "overlay") return render(<ApplicationCardOverlay application={app} assigneeNames={NAMES} stage={stage} pipelineStages={[stage]} />);
  const props: ApplicationsListProps = {
    stateQuery: "", fetchPage: vi.fn(async (): Promise<ListPage> => ({ rows: [app], total: 1, summary: { applications: 1, universities: 1, stages: 1, medianDaysInStage: 0, counsellors: 0, dueSoon: 0 }, truncated: false })),
    page: 1, pageSize: 25, onPage: vi.fn(), onPageSize: vi.fn(), layout: { keys: LIST_DEFAULT_KEYS, pins: [] }, onLayoutChange: vi.fn(), sort: "stage", onSort: vi.fn(),
    onFilterRequest: vi.fn(), filterFieldKeys: new Set(["stage"]), stages: [stage], teamMembers: [], assigneeNames: NAMES, canManageApplications: true, bulkAllowed: true,
    timezone: "UTC", detailHref: (id) => `/applications/${id}`, filtersActive: false, onClearFilters: vi.fn(), onChanged: vi.fn(),
    phone: surface === "phone list row",
  };
  return render(<ApplicationsList {...props} />);
}
const rootOf = async (surface: Surface) => {
  await waitFor(() => expect(screen.queryAllByTestId(ROOT[surface])).toHaveLength(1));
  return screen.getByTestId(ROOT[surface]);
};

afterEach(cleanup);

describe("EDGEX-230 sister-page: counsellor states on every surface", () => {
  for (const surface of SURFACES) {
    it(`${surface}: a counsellor who left reads 'Former team member' with the tooltip; no 'Assigned' and no '?'`, async () => {
      mount(surface, mkApp("gone-user"));
      const root = await rootOf(surface);
      const former = within(root).getByTestId("former-counsellor");
      expect(former).toHaveTextContent("Former team member");
      expect(former).toHaveAttribute("title", "The counselor on this application is no longer on your team. Reassign it.");
      expect(root.textContent).not.toMatch(/Assigned|\?/);
    });

    it(`${surface}: a real counsellor looks as today (name + initials), no former marker`, async () => {
      mount(surface, mkApp("u1"));
      const root = await rootOf(surface);
      expect(within(root).getByText("Dikshya Dahal")).toBeInTheDocument();
      expect(within(root).getByText("DD")).toBeInTheDocument();
      expect(within(root).queryByTestId("former-counsellor")).toBeNull();
    });

    it(`${surface}: no assignee still reads 'Set assignee'`, async () => {
      mount(surface, mkApp(null));
      const root = await rootOf(surface);
      expect(within(root).getByText("Set assignee")).toBeInTheDocument();
      expect(within(root).queryByTestId("former-counsellor")).toBeNull();
    });
  }

  it("the lead's counsellor is used when the application has none, and a departed lead counsellor reads Former team member too", async () => {
    mount("board card", mkApp(null, "gone-lead"));
    expect(within(await rootOf("board card")).getByTestId("former-counsellor")).toBeInTheDocument();
  });
});
