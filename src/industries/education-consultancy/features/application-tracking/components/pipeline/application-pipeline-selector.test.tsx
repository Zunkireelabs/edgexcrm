// @vitest-environment jsdom

// EDGEX-183 follow-up: screen wording of the pipeline dropdown (total line, default label, hint).

import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, fireEvent, cleanup, within } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { ApplicationPipelineSelector } from "./application-pipeline-selector";
import { resolveBoardPlacement } from "../../lib/board-placement";
import { totalAcrossPipelines } from "../../lib/pipeline-labels";
import type { ApplicationPipelineWithCounts, ApplicationStage } from "@/types/database";

afterEach(cleanup);

const pl = (id: string, name: string, is_default: boolean, position: number) =>
  ({ id, name, is_default, position, stage_count: 1, application_count: 0 }) as unknown as ApplicationPipelineWithCounts;
const st = (id: string, pipeline_id: string) =>
  ({ id, pipeline_id, position: 0, is_default: true, color: "#000", name: id }) as unknown as ApplicationStage;

const pipelines = [pl("def", "Default Pipeline", true, 0), pl("nz", "New Zealand", false, 1), pl("au", "Australia", false, 2)];
const stages = [st("s-def", "def"), st("s-nz", "nz"), st("s-au", "au")];
// 3 apps with no pipeline of their own, 2 in NZ, 1 explicitly Default, 0 in Australia.
const apps: Parameters<typeof resolveBoardPlacement>[0] = [
  { id: "a1", stage_id: null as unknown as string, pipeline_id: null as unknown as string },
  { id: "a2", stage_id: null as unknown as string, pipeline_id: null as unknown as string },
  { id: "a3", stage_id: null as unknown as string, pipeline_id: null as unknown as string },
  { id: "a4", stage_id: null as unknown as string, pipeline_id: "nz" },
  { id: "a5", stage_id: null as unknown as string, pipeline_id: "nz" },
  { id: "a6", stage_id: null as unknown as string, pipeline_id: "def" },
];

function renderSel(over: { phone?: boolean; selected?: string } = {}) {
  const { countByPipeline, noPipelineCount } = resolveBoardPlacement(apps, stages, pipelines);
  const counts = Object.fromEntries(countByPipeline);
  render(
    <ApplicationPipelineSelector
      pipelines={pipelines}
      stages={stages}
      stageTotals={{}}
      pipelineCounts={counts}
      noPipelineCount={noPipelineCount}
      selectedPipelineId={over.selected ?? "def"}
      selectedCount={counts[over.selected ?? "def"] ?? 0}
      isAdmin
      phone={over.phone}
      onSelect={vi.fn()}
      onOpenSettings={vi.fn()}
      onCreate={vi.fn()}
    />,
  );
  return { counts, noPipelineCount };
}

describe("ApplicationPipelineSelector wording", () => {
  it("total line equals the sum of the rows and does not double count no-pipeline apps", () => {
    const { counts, noPipelineCount } = renderSel();
    expect(noPipelineCount).toBe(3); // only null-pipeline apps; the explicit Default one is not counted
    fireEvent.click(screen.getByTestId("pipeline-button"));
    // Rows: Default 4 (3 no-pipeline + 1 explicit), NZ 2, Australia 0 => 6 = apps.length.
    expect(totalAcrossPipelines(pipelines, counts)).toBe(apps.length);
    expect(screen.getByTestId("pipeline-total")).toHaveTextContent("All pipelines · 6 applications");
    const rowSum = Object.values(counts).reduce((a, b) => a + b, 0);
    expect(rowSum).toBe(6);
  });

  it("shows the default pipeline as 'Default (other countries)' on the button and in the menu; others keep their name", () => {
    renderSel();
    expect(screen.getByTestId("pipeline-button")).toHaveTextContent("Default (other countries)");
    fireEvent.click(screen.getByTestId("pipeline-button"));
    const menu = screen.getByRole("menu");
    expect(within(menu).getByText("Default (other countries)")).toBeInTheDocument();
    expect(within(menu).getByText("New Zealand")).toBeInTheDocument();
    expect(within(menu).queryByText("Default Pipeline")).toBeNull();
  });

  it("explains the first-country rule under the search box", () => {
    renderSel();
    fireEvent.click(screen.getByTestId("pipeline-button"));
    expect(screen.getByTestId("pipeline-hint")).toHaveTextContent(
      "An application uses the pipeline of its first country. Countries without a pipeline use Default.",
    );
  });

  it("phone: the button says plain 'Default' and the sheet carries the label, hint and total", () => {
    renderSel({ phone: true });
    expect(screen.getByTestId("pipeline-button")).toHaveTextContent(/^Default/);
    expect(screen.getByTestId("pipeline-button")).not.toHaveTextContent("other countries");
    fireEvent.click(screen.getByTestId("pipeline-button"));
    const sheet = screen.getByTestId("pipeline-sheet");
    expect(within(sheet).getByText("Default (other countries)")).toBeInTheDocument();
    expect(within(sheet).getByTestId("pipeline-hint")).toBeInTheDocument();
    expect(within(sheet).getByTestId("pipeline-total")).toHaveTextContent("6 applications");
  });

  it("search matches the display name", () => {
    renderSel();
    fireEvent.click(screen.getByTestId("pipeline-button"));
    fireEvent.change(screen.getByPlaceholderText("Find a pipeline…"), { target: { value: "other countries" } });
    const menu = screen.getByRole("menu");
    expect(within(menu).getByText("Default (other countries)")).toBeInTheDocument();
    expect(within(menu).queryByText("New Zealand")).toBeNull();
  });
});
