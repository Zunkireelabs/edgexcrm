// @vitest-environment jsdom

// EDGEX-230: the same application renders the same offer verdict on the board card, the phone card,
// the drag overlay and the list row (sister-page check). The application page is covered in
// pages/application-detail.test.tsx.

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

const st = (o: Partial<ApplicationStage>): ApplicationStage =>
  ({ tenant_id: "t", created_at: "", updated_at: "", is_default: false, is_terminal: false, terminal_type: null, color: "#266df0", pipeline_id: "p1", ...o }) as ApplicationStage;
const applied = st({ id: "applied", slug: "applied", name: "Applied", position: 1 });
const cond = st({ id: "cond", slug: "conditional_offer", name: "Conditional Offer", position: 3 });
const deposit = st({ id: "dep", slug: "deposit", name: "Deposit", position: 5 });
const STAGES = [applied, cond, deposit];

const mkApp = (stage: ApplicationStage, offer_type: Application["offer_type"], o: Partial<Application> = {}): Application =>
  ({
    id: `a-${stage.id}-${offer_type}`, tenant_id: "t", lead_id: "l1", assigned_to: null, university_name: "Uni", program_name: "Prog",
    intake_term: null, countries: [], pipeline_id: "p1", stage_id: stage.id, status: "x", offer_type, application_deadline: null,
    stage_changed_at: new Date().toISOString(), created_at: "", updated_at: "", doc_count: 0, open_task_count: 0,
    leads: { id: "l1", first_name: "Aman", last_name: "M", email: null, assigned_to: null }, ...o,
  }) as unknown as Application;

type Surface = "board card" | "phone card" | "overlay" | "list row";

function mount(surface: Surface, app: Application, stage: ApplicationStage) {
  if (surface === "board card" || surface === "phone card") {
    return render(
      <DndContext>
        <SortableContext items={[app.id]}>
          <ApplicationCard
            application={app}
            disabled
            assigneeNames={{}}
            stage={stage}
            pipelineStages={STAGES}
            onMoveRequest={surface === "phone card" ? vi.fn() : undefined}
          />
        </SortableContext>
      </DndContext>,
    );
  }
  if (surface === "overlay") return render(<ApplicationCardOverlay application={app} assigneeNames={{}} stage={stage} pipelineStages={STAGES} />);
  const props: ApplicationsListProps = {
    stateQuery: "", fetchPage: vi.fn(async (): Promise<ListPage> => ({ rows: [app], total: 1, summary: { applications: 1, universities: 1, stages: 1, medianDaysInStage: 0, counsellors: 0, dueSoon: 0 }, truncated: false })),
    page: 1, pageSize: 25, onPage: vi.fn(), onPageSize: vi.fn(),
    layout: { keys: [...LIST_DEFAULT_KEYS, "offer_type"], pins: [] }, onLayoutChange: vi.fn(), sort: "stage", onSort: vi.fn(), onFilterRequest: vi.fn(),
    filterFieldKeys: new Set(["stage"]), stages: STAGES, teamMembers: [], assigneeNames: {}, canManageApplications: true, bulkAllowed: true,
    timezone: "UTC", detailHref: (id) => `/applications/${id}`, filtersActive: false, onClearFilters: vi.fn(), onChanged: vi.fn(),
  };
  return render(<ApplicationsList {...props} />);
}

/** What the offer tag area renders on a surface: "" (nothing), "Check offer", or the normal tag text. */
async function verdict(surface: Surface): Promise<string> {
  if (surface === "list row") {
    const row = await screen.findByTestId("list-row");
    const cell = row.querySelector('[data-col="offer_type"]') ?? row;
    if (screen.queryByTestId("offer-check-tag")) return "Check offer";
    const txt = cell.textContent ?? "";
    if (/Conditional|Unconditional/.test(txt.replace(/Conditional Offer/g, ""))) return /Unconditional/.test(txt) ? "Unconditional" : "Conditional";
    return "";
  }
  if (screen.queryByTestId("offer-check-tag")) return "Check offer";
  const card = screen.getByTestId(surface === "overlay" ? "application-card-overlay" : "application-card");
  const m = within(card).queryByText(/^(Conditional|Unconditional) offer$/);
  return m ? m.textContent! : "";
}

afterEach(cleanup);

const SURFACES: Surface[] = ["board card", "phone card", "overlay", "list row"];

describe("EDGEX-230 sister-page: one verdict on every surface", () => {
  const cases: Array<[string, ApplicationStage, Application["offer_type"], Record<Surface, string>]> = [
    ["none", applied, null, { "board card": "", "phone card": "", overlay: "", "list row": "" }],
    ["hidden (Conditional Offer + conditional)", cond, "conditional", { "board card": "", "phone card": "", overlay: "", "list row": "" }],
    ["show (Deposit + conditional)", deposit, "conditional", { "board card": "Conditional offer", "phone card": "Conditional offer", overlay: "Conditional offer", "list row": "Conditional" }],
    ["check (Applied + conditional)", applied, "conditional", { "board card": "Check offer", "phone card": "Check offer", overlay: "Check offer", "list row": "Check offer" }],
    ["check (Conditional Offer + unconditional)", cond, "unconditional", { "board card": "Check offer", "phone card": "Check offer", overlay: "Check offer", "list row": "Check offer" }],
  ];
  for (const [label, stage, offer, expected] of cases) {
    for (const surface of SURFACES) {
      it(`${label} -> ${surface}: ${expected[surface] || "nothing"}`, async () => {
        mount(surface, mkApp(stage, offer), stage);
        await waitFor(() => expect(screen.queryAllByTestId(surface === "list row" ? "list-row" : surface === "overlay" ? "application-card-overlay" : "application-card")).toHaveLength(1));
        expect(await verdict(surface)).toBe(expected[surface]);
      });
    }
  }

  it("a card rendered without its stage keeps today's normal tag (cannot judge, so does not flag)", () => {
    render(
      <DndContext>
        <SortableContext items={["x"]}>
          <ApplicationCard application={mkApp(applied, "conditional", { id: "x" })} disabled assigneeNames={{}} />
        </SortableContext>
      </DndContext>,
    );
    expect(screen.getByText("Conditional offer")).toBeInTheDocument();
    expect(screen.queryByTestId("offer-check-tag")).toBeNull();
  });

  it("the Check offer tag explains itself with the real kind and stage", () => {
    mount("board card", mkApp(applied, "conditional"), applied);
    expect(screen.getByTestId("offer-check-tag")).toHaveAttribute(
      "title",
      "Offer type says Conditional, but this application is in Applied. Move it to the right stage or clear the offer type.",
    );
  });
});
