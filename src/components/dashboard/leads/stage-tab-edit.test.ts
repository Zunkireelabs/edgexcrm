// EDGEX-259: every way out of a locked stage tab (?list=) must leave it (router navigation in leads-table), carrying
// the other conditions; an edit that still means "this one tab" stays.
import { describe, it, expect } from "vitest";
import { stageTabEdit, SYNTHETIC_STAGE_ID } from "./stage-tab-edit";
import { addOrMergeCondition } from "@/components/filters/condition-defaults";
import type { FilterCondition, FilterTree } from "@/lib/filters/types";

const APPS = "list-applications";
const synthetic: FilterCondition = { id: SYNTHETIC_STAGE_ID, field: "stage", op: "is", value: APPS };
const form: FilterCondition = { id: "c-form", field: "form", op: "is_any_of", value: ["f1"] };
// What leads-table shows while the Applications tab is locked: the real conditions + the synthetic stage chip.
const shown: FilterTree = { conjunction: "and", conditions: [form, synthetic] };
const without = (id: string): FilterTree => ({ ...shown, conditions: shown.conditions.filter((c) => c.id !== id) });

describe("stageTabEdit (EDGEX-259)", () => {
  it("× on the stage chip → leave the tab, other conditions kept", () => {
    const r = stageTabEdit(without(SYNTHETIC_STAGE_ID), APPS);
    expect(r.leaveTab).toBe(true);
    expect(r.tree.conditions).toEqual([form]);
  });

  it("editing the stage chip to another stage → leave, the edited stage gets a real id", () => {
    const edited: FilterTree = { ...shown, conditions: [form, { ...synthetic, value: "list-qualified" }] };
    const r = stageTabEdit(edited, APPS);
    expect(r.leaveTab).toBe(true);
    const stage = r.tree.conditions.find((c) => c.field === "stage")!;
    expect(stage.value).toBe("list-qualified");
    expect(stage.id).not.toBe(SYNTHETIC_STAGE_ID);
    expect(r.tree.conditions).toContainEqual(form);
  });

  it("adding a second stage (+ Add filter) → leave, carrying both stages and the other conditions", () => {
    const added: FilterTree = {
      ...shown,
      conditions: addOrMergeCondition(shown.conditions, { id: "c-new", field: "stage", op: "is_any_of", value: ["list-qualified"] }),
    };
    const r = stageTabEdit(added, APPS);
    expect(r.leaveTab).toBe(true);
    expect(r.tree.conditions.some((c) => c.id === SYNTHETIC_STAGE_ID)).toBe(false);
    expect(JSON.stringify(r.tree.conditions)).toContain("list-qualified");
    expect(JSON.stringify(r.tree.conditions)).toContain(APPS);
    expect(r.tree.conditions).toContainEqual(form);
  });

  it("an edit that still means exactly this tab stays, and the synthetic chip never reaches ?f=", () => {
    const r = stageTabEdit(shown, APPS);
    expect(r.leaveTab).toBe(false);
    expect(r.tree.conditions).toEqual([form]);
  });
});
