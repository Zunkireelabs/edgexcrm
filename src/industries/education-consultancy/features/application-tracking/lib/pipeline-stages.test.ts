import { describe, it, expect } from "vitest";
import { resolvePipelineStages } from "./pipeline-stages";
import type { ApplicationStage } from "@/types/database";

const st = (id: string, pipeline_id: string | null, name: string, position: number) =>
  ({ id, pipeline_id, name, position }) as unknown as ApplicationStage;

const A = [st("a0", "pA", "Need to Start", 0), st("a1", "pA", "Applied", 1)];
const B = [st("b0", "pB", "Need to Start", 0), st("b1", "pB", "Applied", 1)];
const legacy = [st("l0", null, "Old start", 0), st("l1", null, "Old end", 1)];
const names = (xs: ApplicationStage[]) => xs.map((s) => s.id);

describe("resolvePipelineStages", () => {
  it("uses the application's own pipeline", () => {
    expect(names(resolvePipelineStages([...A, ...B], "pB", "b0"))).toEqual(["b0", "b1"]);
  });
  it("no pipeline: the pipeline of the current stage, never all of them", () => {
    const out = resolvePipelineStages([...A, ...B], null, "b1", "pA");
    expect(names(out)).toEqual(["b0", "b1"]);
    expect(new Set(out.map((s) => s.name)).size).toBe(out.length);
  });
  it("current stage unresolved: the default pipeline", () => {
    expect(names(resolvePipelineStages([...A, ...B], null, "gone", "pB"))).toEqual(["b0", "b1"]);
  });
  it("current stage in no pipeline: the legacy (pipeline-less) set", () => {
    expect(names(resolvePipelineStages([...A, ...legacy], null, "l1", "pA"))).toEqual(["l0", "l1"]);
  });
  it("nothing resolves: pipeline-less stages, else just the current stage — never every pipeline", () => {
    expect(names(resolvePipelineStages([...A, ...B, ...legacy], null, "gone"))).toEqual(["l0", "l1"]);
    expect(names(resolvePipelineStages([...A, ...B], null, "a1"))).toEqual(["a0", "a1"]);
    expect(resolvePipelineStages([...A, ...B], null, "gone")).toEqual([]);
  });
});
