import { describe, it, expect } from "vitest";
import { compileFilter, planFilter, type QueryBuilder } from "../compile";
import { FilterCompileError, type CompileCtx, type FilterCondition, type FilterTree } from "../types";
import { leadFields, withoutCollaboratorExclusion } from "./leads";
import { legacyLeadsParamsToTree } from "../legacy-leads-params";

// Spot-checks that the leads registry's legacy-facing fields (status, source,
// assignees) compile to the SAME predicate route.ts's hand-rolled chain emits
// today. status/source are strict single-column (status / intake_source) —
// see the doc comment at the top of leads.ts for why value-shape dispatch was
// tried and reverted.

class FakeBuilder implements QueryBuilder {
  calls: string[] = [];
  private record(entry: string): this {
    this.calls.push(entry);
    return this;
  }
  eq(c: string, v: unknown): this {
    return this.record(`eq(${c},${JSON.stringify(v)})`);
  }
  neq(c: string, v: unknown): this {
    return this.record(`neq(${c},${JSON.stringify(v)})`);
  }
  is(c: string, v: null | boolean): this {
    return this.record(`is(${c},${JSON.stringify(v)})`);
  }
  in(c: string, vs: readonly unknown[]): this {
    return this.record(`in(${c},${JSON.stringify(vs)})`);
  }
  gt(c: string, v: unknown): this {
    return this.record(`gt(${c},${JSON.stringify(v)})`);
  }
  gte(c: string, v: unknown): this {
    return this.record(`gte(${c},${JSON.stringify(v)})`);
  }
  lt(c: string, v: unknown): this {
    return this.record(`lt(${c},${JSON.stringify(v)})`);
  }
  lte(c: string, v: unknown): this {
    return this.record(`lte(${c},${JSON.stringify(v)})`);
  }
  ilike(c: string, p: string): this {
    return this.record(`ilike(${c},${p})`);
  }
  contains(c: string, v: readonly unknown[] | Record<string, unknown>): this {
    return this.record(`contains(${c},${JSON.stringify(v)})`);
  }
  overlaps(c: string, v: readonly unknown[]): this {
    return this.record(`overlaps(${c},${JSON.stringify(v)})`);
  }
  not(c: string, op: string, v: unknown): this {
    return this.record(`not(${c},${op},${JSON.stringify(v)})`);
  }
  or(f: string): this {
    return this.record(`or(${f})`);
  }
}

const ctx: CompileCtx = { tz: "UTC", now: new Date("2026-01-15T12:00:00.000Z"), industryId: null, permissions: {} };
const registry = leadFields(ctx);

function cond(id: string, field: string, op: FilterCondition["op"], value?: FilterCondition["value"]): FilterCondition {
  return value === undefined ? { id, field, op } : { id, field, op, value };
}

function andTree(...conditions: FilterCondition[]): FilterTree {
  return { conjunction: "and", conditions };
}

function compile(tree: FilterTree): FakeBuilder {
  return compileFilter(new FakeBuilder(), tree, registry, ctx);
}

describe("leads registry — legacy value-shape equivalence", () => {
  it("status: a text slug (never a UUID from the legacy toolbar) targets the status column, matching route.ts's .eq('status', value)", () => {
    const b = compile(andTree(cond("c1", "status", "is", "contacted")));
    expect(b.calls).toEqual(["or(status.eq.contacted)"]);
  });

  it("status: is_any_of with several values targets the status column with .in()", () => {
    const b = compile(andTree(cond("c1", "status", "is_any_of", ["connected", "in_progress"])));
    expect(b.calls).toEqual(["or(status.in.(connected,in_progress))"]);
  });

  it("status: is_any_of with one value is the same as 'is'", () => {
    const b = compile(andTree(cond("c1", "status", "is_any_of", ["connected"])));
    expect(b.calls).toEqual(["or(status.eq.connected)"]);
  });

  it("status: is_none_of is NULL-inclusive so leads with no status are not silently dropped", () => {
    const b = compile(andTree(cond("c1", "status", "is_none_of", ["connected", "in_progress"])));
    expect(b.calls[0]).toContain("status.is.null");
    expect(b.calls[0]).toContain("status.not.in.(connected,in_progress)");
  });

  it("status: an empty value list throws instead of matching everything (fail-closed)", () => {
    const status = registry.status.source;
    if (status.kind !== "virtual") throw new Error("expected virtual source");
    expect(() => status.compile({ id: "c1", field: "status", op: "is_any_of", value: [] }, ctx)).toThrow(FilterCompileError);
    expect(() => status.compile({ id: "c1", field: "status", op: "is_none_of", value: [] }, ctx)).toThrow(FilterCompileError);
  });

  it("source: a text slug list targets intake_source, matching route.ts's .in('intake_source', sourceFilter)", () => {
    const b = compile(andTree(cond("c1", "source", "is_any_of", ["google_ads", "referral"])));
    expect(b.calls).toEqual(["or(intake_source.in.(google_ads,referral))"]);
  });

  it("status: a UUID-shaped value still targets status (no stage_id dispatch), matching route.ts's .eq('status', value)", () => {
    const b = compile(andTree(cond("c1", "status", "is", "11111111-2222-4333-8444-555555555555")));
    expect(b.calls).toEqual(["or(status.eq.11111111-2222-4333-8444-555555555555)"]);
  });

  it("source: a UUID-shaped value still targets intake_source (no form_config_id dispatch)", () => {
    const b = compile(andTree(cond("c1", "source", "is_any_of", ["11111111-2222-4333-8444-555555555555"])));
    expect(b.calls).toEqual(["or(intake_source.eq.11111111-2222-4333-8444-555555555555)"]);
  });

  it("source: an empty value list throws instead of compiling to a silent match-everything predicate (R12 fail-closed)", () => {
    const source = registry.source.source;
    if (source.kind !== "virtual") throw new Error("expected virtual source");
    expect(() => source.compile({ id: "c1", field: "source", op: "is_any_of", value: [] }, ctx)).toThrow(FilterCompileError);
    expect(() => source.compile({ id: "c1", field: "source", op: "is_none_of", value: [] }, ctx)).toThrow(FilterCompileError);
  });

  it("form: a UUID targets form_config_id directly, matching route.ts's .eq('form_config_id', formFilter)", () => {
    const b = compile(andTree(cond("c1", "form", "is", "11111111-2222-4333-8444-555555555555")));
    expect(b.calls).toEqual(["eq(form_config_id,\"11111111-2222-4333-8444-555555555555\")"]);
  });

  // ── the actual production bug: a malformed uuid on Stage/Form used to throw
  // a raw Postgres error (22P02 "invalid input syntax for type uuid"),
  // surfaced to the client as "Failed to fetch leads" — killing the ENTIRE
  // leads list over one bad value, confirmed live against a real
  // Postgres/PostgREST instance. Both fields now drop a malformed value
  // instead of ever reaching the database with it.
  it("form: a malformed (non-uuid-shaped) value is dropped, not sent to Postgres — the exact class of value that used to 503 the whole leads list", () => {
    const b = compile(andTree(cond("c1", "form", "is", "not-a-real-uuid")));
    expect(b.calls).toEqual([]);
  });

  it("stage: a malformed (non-uuid-shaped) list_id value is dropped the same way", () => {
    const b = compile(andTree(cond("c1", "stage", "is", "garbage")));
    expect(b.calls).toEqual([]);
  });

  it("stage: a malformed value inside is_any_of is filtered out, valid ones survive", () => {
    const b = compile(andTree(cond("c1", "stage", "is_any_of", ["11111111-2222-4333-8444-555555555555", "not-a-uuid"])));
    expect(b.calls).toEqual(['in(list_id,["11111111-2222-4333-8444-555555555555"])']);
  });

  it("legacy ?form= param (no UUID_RE guard of its own, unlike ?stage=) is protected by the SAME shared compiler-level guard, not a per-path fix", () => {
    const tree = legacyLeadsParamsToTree(new URLSearchParams({ form: "not-a-real-uuid" }));
    const plan = planFilter(tree, registry, ctx);
    expect(plan.ok).toBe(true); // never even reaches "invalid" — just contributes nothing
    const b = compile(tree);
    expect(b.calls).toEqual([]);
  });

  it("legacy ?collaborators= param (also no UUID_RE guard of its own) is protected by the same guard, widened to cover Collaborators' relation type", () => {
    const tree = legacyLeadsParamsToTree(new URLSearchParams({ collaborators: "not-a-real-uuid" }));
    const plan = planFilter(tree, registry, ctx);
    expect(plan.ok).toBe(true);
    const b = compile(tree);
    expect(b.calls).toEqual([]);
  });

  it("assignees: the 'unassigned' sentinel (deliberately non-uuid-shaped) is untouched by the guard — virtual fields own their own value handling", () => {
    // Proves the guard's virtual-field exclusion against the REAL production
    // field, not just a synthetic fixture: assignees is type:'uuid' same as
    // form/stage, but compileAssignees legitimately depends on a non-uuid
    // token reaching it unfiltered.
    const b = compile(andTree(cond("c1", "assignees", "is_any_of", ["unassigned"])));
    expect(b.calls).toEqual(["or(assigned_to.is.null)"]);
  });

  it("assignees: unassigned + ids matches route.ts's or(assigned_to.is.null,assigned_to.in.(...))", () => {
    const b = compile(andTree(cond("c1", "assignees", "is_any_of", ["unassigned", "11111111-2222-4333-8444-555555555555"])));
    expect(b.calls).toEqual(["or(or(assigned_to.is.null,assigned_to.in.(11111111-2222-4333-8444-555555555555)))"]);
  });

  it("assignees: only unassigned matches route.ts's .is('assigned_to', null)", () => {
    const b = compile(andTree(cond("c1", "assignees", "is_any_of", ["unassigned"])));
    expect(b.calls).toEqual(["or(assigned_to.is.null)"]);
  });

  it("assignees: every token invalid and no 'unassigned' falls through to no filter, matching route.ts's silent no-op", () => {
    const b = compile(andTree(cond("c1", "assignees", "is_any_of", ["garbage"])));
    // §0 fix: dropped, not compiled to the tautology "id.not.is.null" — see
    // compile.test.ts's "or(<dropped>, X)" coverage for why that matters once
    // this condition can land inside an OR group.
    expect(b.calls).toEqual([]);
  });

  it("assignees: is_none_of with only ids excludes them but keeps unassigned leads (NULL-inclusive negation)", () => {
    const b = compile(andTree(cond("c1", "assignees", "is_none_of", ["11111111-2222-4333-8444-555555555555"])));
    expect(b.calls).toEqual(["or(or(assigned_to.is.null,assigned_to.neq.11111111-2222-4333-8444-555555555555))"]);
  });

  it("assignees: is_none_of with multiple ids uses not.in, still NULL-inclusive", () => {
    const b = compile(
      andTree(cond("c1", "assignees", "is_none_of", ["11111111-2222-4333-8444-555555555555", "22222222-3333-4444-8555-666666666666"]))
    );
    expect(b.calls).toEqual([
      "or(or(assigned_to.is.null,assigned_to.not.in.(11111111-2222-4333-8444-555555555555,22222222-3333-4444-8555-666666666666)))",
    ]);
  });

  it("assignees: is_none_of with only 'unassigned' means 'must have an assignee' — assigned_to.not.is.null, no NULL-inclusive wrap", () => {
    const b = compile(andTree(cond("c1", "assignees", "is_none_of", ["unassigned"])));
    expect(b.calls).toEqual(["or(assigned_to.not.is.null)"]);
  });

  it("assignees: is_none_of with 'unassigned' + ids excludes both the unassigned bucket and the named ids (AND, not the NULL-inclusive OR)", () => {
    const b = compile(andTree(cond("c1", "assignees", "is_none_of", ["unassigned", "11111111-2222-4333-8444-555555555555"])));
    expect(b.calls).toEqual(["or(and(assigned_to.not.is.null,assigned_to.neq.11111111-2222-4333-8444-555555555555))"]);
  });

  it("assignees: is_none_of with only invalid tokens drops out as a no-op, same as is_any_of's fallback", () => {
    const b = compile(andTree(cond("c1", "assignees", "is_none_of", ["garbage"])));
    expect(b.calls).toEqual([]);
  });

  it("assignees: is_empty compiles to a plain assigned_to.is.null check (no !inner-join trap — assigned_to is a scalar column)", () => {
    const b = compile(andTree(cond("c1", "assignees", "is_empty")));
    expect(b.calls).toEqual(["or(assigned_to.is.null)"]);
  });

  it("assignees: is_not_empty compiles to assigned_to.not.is.null", () => {
    const b = compile(andTree(cond("c1", "assignees", "is_not_empty")));
    expect(b.calls).toEqual(["or(assigned_to.not.is.null)"]);
  });

  it("assignees: every token invalid, inside an OR group, drops out rather than making the group match every row (§0 fix)", () => {
    const b = compile({
      conjunction: "and",
      conditions: [],
      groups: [{ conjunction: "or", conditions: [cond("c1", "assignees", "is_any_of", ["garbage"]), cond("c2", "status", "is", "contacted")] }],
    });
    expect(b.calls).toEqual(["or(status.eq.contacted)"]);
  });

  it("collaborators is embed-kind and is planned as the exact !inner select route.ts's selectColumns ternary builds today", () => {
    const plan = planFilter(andTree(cond("c1", "collaborators", "is_any_of", ["11111111-2222-4333-8444-555555555555"])), registry, ctx);
    expect(plan).toEqual({ ok: true, embeds: ["lead_collaborators!inner(user_id)"] });
  });

  // Found by the Nov 2026 stage smoke test: as an !inner embed, is_not_empty 503'd ("Failed to fetch leads") for branch
  // managers / counselors, whose queries run over the leads_visible_to_user() RPC (an embedded filter is resolved against
  // pgrst_call there). It now reads the same mig 210 counter as is_empty — a plain base column, no embed, no join.
  it("collaborators: is_not_empty compiles to the counter column (count > 0), NOT the !inner join — no embed added, no referencedTable", () => {
    const plan = planFilter(andTree(cond("c1", "collaborators", "is_not_empty")), registry, ctx);
    expect(plan).toEqual({ ok: true, embeds: [] });

    const b = compile(andTree(cond("c1", "collaborators", "is_not_empty")));
    // A plain .or(...) with NO { referencedTable } option — the base-table path (is_empty does the same).
    expect(b.calls).toEqual(["or(collaborator_count.gt.0)"]);
  });

  it("collaborators: is_not_empty never needs the embed, so it works beside is_any_of lifted to SQL (branch / own scope)", () => {
    const tree = andTree(cond("c1", "collaborators", "is_not_empty"), cond("c2", "status", "is", "new"));
    const plan = planFilter(tree, registry, ctx);
    expect(plan).toEqual({ ok: true, embeds: [] });
  });

  it("collaborators: is_empty compiles to the mig 210 counter column, NOT the !inner join — no embed added, no referencedTable", () => {
    const plan = planFilter(andTree(cond("c1", "collaborators", "is_empty")), registry, ctx);
    // No embed: is_empty answers from leads.collaborator_count directly, so
    // the caller never needs to add lead_collaborators to .select() for it.
    expect(plan).toEqual({ ok: true, embeds: [] });

    const b = compile(andTree(cond("c1", "collaborators", "is_empty")));
    expect(b.calls).toEqual(["or(collaborator_count.eq.0)"]);
  });

  it("collaborators: is_empty OR'd with is_any_of on the SAME field is correctly rejected — is_empty targets the base table's counter, is_any_of targets the embedded table, and .or({referencedTable}) can't scope a single filter string to both at once", () => {
    const plan = planFilter(
      { conjunction: "or", conditions: [cond("c1", "collaborators", "is_empty"), cond("c2", "collaborators", "is_any_of", ["11111111-2222-4333-8444-555555555555"])] },
      registry,
      ctx
    );
    expect(plan.ok).toBe(false);
    if (!plan.ok) expect(plan.errors.collaborators?.[0]).toMatch(/cannot mix/);
  });

  it("collaborators: is_none_of is offered (migration 282) but is NOT compilable as an embedded filter — planFilter still rejects it, so a request only works when the leads route lifts it out into SQL first (splitCollaboratorNoneOf)", () => {
    expect(registry.collaborators.operators).toContain("is_none_of");
    const plan = planFilter(andTree(cond("c1", "collaborators", "is_none_of", ["11111111-2222-4333-8444-555555555555"])), registry, ctx);
    expect(plan.ok).toBe(false);
    if (!plan.ok) expect(plan.errors.collaborators?.[0]).toMatch(/is_none_of is not supported on relation fields/);
  });

  it("withoutCollaboratorExclusion drops only Collaborators' is_none_of (audience builders must not offer it)", () => {
    const fields = withoutCollaboratorExclusion(Object.values(registry));
    const collab = fields.find((f) => f.key === "collaborators")!;
    expect(collab.operators).toEqual(["is_any_of", "is_not_empty", "is_empty"]);
    // other fields keep theirs (Assigned to has none_of)
    expect(fields.find((f) => f.key === "assignees")!.operators).toContain("is_none_of");
    // the source registry object is not mutated
    expect(registry.collaborators.operators).toContain("is_none_of");
  });

  it("tags has_all matches route.ts's .contains('tags', [tagFilter]) via the native path", () => {
    const b = compile(andTree(cond("c1", "tags", "has_all", ["vip"])));
    expect(b.calls).toEqual(['contains(tags,["vip"])']);
  });

  it("industry __none__ (is_empty) matches route.ts's .is('prospect_industry', null) via the native path", () => {
    const b = compile(andTree(cond("c1", "industry", "is_empty")));
    expect(b.calls).toEqual(["is(prospect_industry,null)"]);
  });

  it("data_completeness / next_task / assigned_role are not filterable in Phase 2", () => {
    for (const key of ["data_completeness", "next_task", "assigned_role"]) {
      const plan = planFilter(andTree(cond("c1", key, "is", "x")), registry, ctx);
      expect(plan.ok).toBe(false);
    }
  });

  it("SORT_COLUMNS is folded in: created_at/last_activity_at/updated_at/first_name/email all carry sortColumns", () => {
    expect(registry.created_at.sortColumns).toEqual(["created_at"]);
    expect(registry.last_activity_at.sortColumns).toEqual(["last_activity_at"]);
    expect(registry.updated_at.sortColumns).toEqual(["updated_at"]);
    expect(registry.first_name.sortColumns).toEqual(["first_name", "last_name"]);
    expect(registry.email.sortColumns).toEqual(["email"]);
  });

  it('"created" is hidden from the manual picker but stays fully filterable — the legacy ?created= URL path (legacy-leads-params.ts) still resolves through it', () => {
    expect(registry.created.filterable).toBe(true);
    expect(registry.created.hiddenFromPicker).toBe(true);
    expect(registry.created_at.hiddenFromPicker).toBeUndefined();
  });
});

describe("field_of_study / degree_level — fixed-dropdown Education filters (Admizz request)", () => {
  it("field_of_study is a select (dropdown), not text (free typing) — options come from leads-table.tsx's Settings-catalog optionOverrides, not a static list here", () => {
    expect(registry.field_of_study.type).toBe("select");
    expect(registry.field_of_study.options).toBeUndefined();
    expect(registry.field_of_study.industries).toEqual(["education_consultancy"]);
  });

  it("field_of_study as a select offers is/is_not/is_any_of/is_none_of, not text's contains/starts_with", () => {
    const plan = planFilter(andTree(cond("c1", "field_of_study", "contains", "Comp")), registry, ctx);
    expect(plan.ok).toBe(false);
    const b = compile(andTree(cond("c1", "field_of_study", "is_any_of", ["Engineering & Technology"])));
    expect(b.calls[0]).toContain("field_of_study.in.");
  });

  it("degree_level exists, mirrors field_of_study's shape exactly (promoted, select, Education group, education_consultancy-only)", () => {
    expect(registry.degree_level).toBeDefined();
    expect(registry.degree_level.label).toBe("Level of study");
    expect(registry.degree_level.type).toBe("select");
    expect(registry.degree_level.group).toBe("Education");
    expect(registry.degree_level.industries).toEqual(["education_consultancy"]);
    expect(registry.degree_level.source).toEqual({
      kind: "promoted",
      column: "degree_level",
      jsonb: { column: "custom_fields", path: "degree_level" },
    });
  });

  it("degree_level dual-reads the legacy custom_fields leg exactly like field_of_study (no legacy Admizz row silently excluded)", () => {
    const b = compile(andTree(cond("c1", "degree_level", "is", "Undergraduate")));
    expect(b.calls[0]).toBe("or(or(degree_level.eq.Undergraduate,custom_fields->>degree_level.eq.Undergraduate))");
  });
});

describe("location — city+country combined virtual field", () => {
  it('"is_empty" requires BOTH city and country to be blank (NULL or "") — matches the blank-string-inclusive semantics city/country each have individually', () => {
    const b = compile(andTree(cond("c1", "location", "is_empty")));
    expect(b.calls[0]).toBe('or(and(or(city.is.null,city.eq.""),or(country.is.null,country.eq."")))');
  });

  it('"is_not_empty" matches if EITHER city or country has real (non-null, non-blank) data', () => {
    const b = compile(andTree(cond("c1", "location", "is_not_empty")));
    expect(b.calls[0]).toBe('or(or(and(city.not.is.null,city.neq.""),and(country.not.is.null,country.neq."")))');
  });

  it("a row with city='' (blank string, not NULL) is still reported empty — matches filtering city directly (emptyIsBlankString: true)", () => {
    const cityEmpty = compile(andTree(cond("c1", "city", "is_empty")));
    const locationEmpty = compile(andTree(cond("c1", "location", "is_empty")));
    expect(cityEmpty.calls[0]).toContain('city.eq.""');
    expect(locationEmpty.calls[0]).toContain('city.eq.""');
  });

  it('"starts_with" ORs the prefix match across both columns — same pgLike("prefix") pattern City/Country use individually', () => {
    const b = compile(andTree(cond("c1", "location", "starts_with", "Kathmandu")));
    expect(b.calls[0]).toBe("or(or(city.ilike.Kathmandu%,country.ilike.Kathmandu%))");
    const cityAlone = compile(andTree(cond("c1", "city", "starts_with", "Kathmandu")));
    expect(cityAlone.calls[0]).toBe("ilike(city,Kathmandu%)"); // native path — no OR needed for a single column
  });

  it('"ends_with" ORs the suffix match across both columns', () => {
    const b = compile(andTree(cond("c1", "location", "ends_with", "pur")));
    expect(b.calls[0]).toBe("or(or(city.ilike.%pur,country.ilike.%pur))");
  });

  it("starts_with/ends_with still escape the user's own %/_ wildcards via pgLike, same as contains", () => {
    const b = compile(andTree(cond("c1", "location", "starts_with", "50%_off")));
    expect(b.calls[0]).toBe('or(or(city.ilike."50\\\\%\\\\_off%",country.ilike."50\\\\%\\\\_off%"))');
  });

  it("is/is_not are still NOT offered on location — no single value to equal across two combined columns (same reasoning as Collaborators/Assigned-to)", () => {
    const plan = planFilter(andTree(cond("c1", "location", "is", "Kathmandu")), registry, ctx);
    expect(plan.ok).toBe(false);
    if (!plan.ok) expect(plan.errors.location?.[0]).toMatch(/operator is is not allowed/);
  });
});

describe("follow_up_needed / callback_due — touch-signal virtual fields (migration 250)", () => {
  it("follow_up_needed: ctx.followUpStaleDays set (5) drives the cutoff — now minus 5 days", () => {
    const customCtx: CompileCtx = { ...ctx, followUpStaleDays: 5 };
    const b = compileFilter(new FakeBuilder(), andTree(cond("c1", "follow_up_needed", "is_true")), registry, customCtx);
    expect(b.calls).toEqual(['or(and(on_hold.eq.false,or(last_touched_at.is.null,last_touched_at.lt."2026-01-10T12:00:00.000Z")))']);
  });

  it("follow_up_needed: ctx.followUpStaleDays unset falls back to the default (3 days)", () => {
    const b = compile(andTree(cond("c1", "follow_up_needed", "is_true")));
    expect(b.calls).toEqual(['or(and(on_hold.eq.false,or(last_touched_at.is.null,last_touched_at.lt."2026-01-12T12:00:00.000Z")))']);
  });

  it("callback_due is_true compiles to and(callback_due_at.not.is.null, callback_due_at.lte.<ctx.now>)", () => {
    const b = compile(andTree(cond("c1", "callback_due", "is_true")));
    expect(b.calls).toEqual(['or(and(callback_due_at.not.is.null,callback_due_at.lte."2026-01-15T12:00:00.000Z"))']);
  });

  it("both fields are education_consultancy-gated — a non-education ctx.industryId denies the condition", () => {
    const nonEduCtx: CompileCtx = { ...ctx, industryId: "it_agency" };
    const followUp = planFilter(andTree(cond("c1", "follow_up_needed", "is_true")), registry, nonEduCtx);
    expect(followUp.ok).toBe(false);

    const callback = planFilter(andTree(cond("c1", "callback_due", "is_true")), registry, nonEduCtx);
    expect(callback.ok).toBe(false);
  });

  it("both fields allow when ctx.industryId is education_consultancy", () => {
    const eduCtx: CompileCtx = { ...ctx, industryId: "education_consultancy" };
    const followUp = planFilter(andTree(cond("c1", "follow_up_needed", "is_true")), registry, eduCtx);
    expect(followUp.ok).toBe(true);

    const callback = planFilter(andTree(cond("c1", "callback_due", "is_true")), registry, eduCtx);
    expect(callback.ok).toBe(true);
  });

  it("follow_up_needed carries sortNullsFirst: true (never-touched leads sort to the top on ascending) — callback_due deliberately does NOT (asymmetry is intentional, not a bug to 'fix')", () => {
    expect(registry.follow_up_needed.sortNullsFirst).toBe(true);
    expect(registry.callback_due.sortNullsFirst).toBeUndefined();
  });

  it("both fields carry sortColumns pointing at their backing timestamp column", () => {
    expect(registry.follow_up_needed.sortColumns).toEqual(["last_touched_at"]);
    expect(registry.callback_due.sortColumns).toEqual(["callback_due_at"]);
  });
});

// ── embed-kind fields need a standing GRANT, or they 503 for every non-admin scope ──
//
// A `kind: "embed"` field (Collaborators today) filters via a real PostgREST
// resource-embed (`relation!inner(column)`) added to `.select()`. For own/branch
// scope callers, the base query is an RPC (leads_visible_to_user, SECURITY
// DEFINER) run over the RLS-context client — and PostgREST executes the
// embedded join to `relation` as the CONNECTING `authenticated` role, not as
// the RPC's definer. Migration 195 revoked SELECT on every public table from
// `authenticated` (only re-granting `messages`), so any embed relation without
// its own follow-up GRANT throws Postgres 42501 "permission denied for table
// <relation>" the moment a non-owner/admin user (own-scope counselor,
// branch-scope manager) applies that filter — surfaced to the client as the
// leads route's 503 "Failed to fetch leads". Owner/admin never see it (they
// query via the service-role client, which ignores grants), which is exactly
// why this shipped unnoticed until a branch manager (Bijay Dahal, KTM) hit it
// in production (2026-08-24) — see migration 212_grant_lead_collaborators_select.sql
// for the incident + the GRANT that fixed it.
//
// This test is the tripwire: every embed relation in the registry MUST be on
// GRANTED_EMBED_RELATIONS below, and each entry there must be backed by a real
// `GRANT SELECT ON public.<relation> TO authenticated;` migration (RLS on that
// table then carries the actual tenant-safety, same pattern as `messages`).
// Adding a new `kind: "embed"` field WITHOUT writing that migration first is
// exactly how this bug reappears — this test fails loudly instead of shipping
// silently broken for every restricted-scope user.
describe("embed-kind fields must have a standing GRANT (see migration 212 + the comment above)", () => {
  const GRANTED_EMBED_RELATIONS = new Set(["lead_collaborators"]);

  it("every embed relation referenced by the leads registry is on the granted allowlist", () => {
    const embedRelations = Object.values(registry)
      .map((field) => field.source)
      .filter((source): source is Extract<typeof source, { kind: "embed" }> => source.kind === "embed")
      .map((source) => source.relation);

    expect(embedRelations.length).toBeGreaterThan(0); // sanity: this test isn't vacuous
    for (const relation of embedRelations) {
      expect(GRANTED_EMBED_RELATIONS.has(relation)).toBe(true);
    }
  });
});

describe("heard_from — the Admizz registration form's 'hear about' answer (education only)", () => {
  const src = registry.heard_from.source;
  if (src.kind !== "virtual") throw new Error("expected virtual source");
  const out = (op: FilterCondition["op"], value?: FilterCondition["value"]) => src.compile(cond("c1", "heard_from", op, value), ctx);
  const HEAR = "custom_fields->>hear_about";
  const CF_REF = "custom_fields->>ref_code";
  const REF_SET = `or(and(ref_code.not.is.null,ref_code.neq.""),and(${CF_REF}.not.is.null,${CF_REF}.neq.""))`;
  const REF_UNSET = `and(or(ref_code.is.null,ref_code.eq.""),or(${CF_REF}.is.null,${CF_REF}.eq.""))`;
  const missOf = (v: string) => `or(${HEAR}.is.null,and(${HEAR}.neq.${v},${HEAR}.not.ilike."${v.replace(/"/g, "")}:%"))`;

  it("is education-only, a Basic-group select, filterable and not sortable, with the six operators", () => {
    const f = registry.heard_from;
    expect(f.industries).toEqual(["education_consultancy"]);
    expect(f.type).toBe("select");
    expect(f.group).toBe("Basic");
    expect(f.filterable).toBe(true);
    expect(f.sortable).toBe(false);
    expect(f.operators).toEqual(["is", "is_not", "is_any_of", "is_none_of", "is_empty", "is_not_empty"]);
    const plan = (industryId: string | null) => planFilter(andTree(cond("c1", "heard_from", "is", "Social media")), registry, { ...ctx, industryId });
    expect(plan("education_consultancy").ok).toBe(true);
    expect(plan("it_agency").ok).toBe(false);
    expect(plan("travel_agency").ok).toBe(false);
    expect(plan(null).ok).toBe(false);
  });

  it("a category matches the bare value OR the value followed by a colon", () => {
    expect(out("is", "Student referral")).toBe(`or(${HEAR}.eq."Student referral",${HEAR}.ilike."Student referral:%")`);
    expect(out("is", "Social media")).toBe(`or(${HEAR}.eq."Social media",${HEAR}.ilike."Social media:%")`);
    expect(out("is", "Seminar / Event")).toBe(`or(${HEAR}.eq."Seminar / Event",${HEAR}.ilike."Seminar / Event:%")`);
    expect(out("is", "Direct / Google")).toBe(`or(${HEAR}.eq."Direct / Google",${HEAR}.ilike."Direct / Google:%")`);
  });

  it("Promoter / Branch / Employee use the same bare-or-'X:' shape", () => {
    for (const v of ["Promoter", "Branch", "Employee"]) {
      expect(out("is", v)).toBe(`or(${HEAR}.eq.${v},${HEAR}.ilike."${v}:%")`);
      expect(out("is_not", v)).toBe(missOf(v));
    }
    expect(out("is_any_of", ["Promoter", "Employee"])).toBe(`or(or(${HEAR}.eq.Promoter,${HEAR}.ilike."Promoter:%"),or(${HEAR}.eq.Employee,${HEAR}.ilike."Employee:%"))`);
  });

  it("the colon rule: 'Branch' matches 'Branch' and 'Branch: Pokhara' but never other text that merely starts with it", () => {
    const sql = out("is", "Branch");
    expect(sql).toContain(`${HEAR}.eq.Branch`);
    expect(sql).toContain(`${HEAR}.ilike."Branch:%"`);
    // No bare prefix pattern (which would also match "Branches" or "Branch office"):
    expect(sql).not.toMatch(/ilike\.?"?Branch%/);
    expect(sql).not.toContain('ilike."Branch%');
  });

  it("'affiliate' matches a non-blank ref code on the column or in custom_fields", () => {
    expect(out("is", "affiliate")).toBe(REF_SET);
  });

  it("is_any_of ORs the values together", () => {
    expect(out("is_any_of", ["Social media", "affiliate"])).toBe(
      `or(or(${HEAR}.eq."Social media",${HEAR}.ilike."Social media:%"),${REF_SET})`,
    );
  });

  it("is_empty: no answer (null or blank) AND not an affiliate; is_not_empty is its inverse", () => {
    expect(out("is_empty")).toBe(`and(or(${HEAR}.is.null,${HEAR}.eq.""),${REF_UNSET})`);
    expect(out("is_not_empty")).toBe(`or(and(${HEAR}.not.is.null,${HEAR}.neq.""),${REF_SET})`);
  });

  it("is_not / is_none_of are NULL-inclusive (a lead with no answer is 'not' any category)", () => {
    expect(out("is_not", "Social media")).toBe(missOf('"Social media"'));
    expect(out("is_not", "affiliate")).toBe(REF_UNSET);
    expect(out("is_none_of", ["Social media", "affiliate"])).toBe(`and(${missOf('"Social media"')},${REF_UNSET})`);
  });

  it("an unknown value throws invalid_value (fail-closed), as does an empty list", () => {
    expect(() => out("is", "Newspaper")).toThrow(FilterCompileError);
    expect(() => out("is_any_of", ["Social media", "Newspaper"])).toThrow(FilterCompileError);
    expect(() => out("is_none_of", [])).toThrow(FilterCompileError);
    try { out("is", "Newspaper"); } catch (e) { expect((e as FilterCompileError).code).toBe("invalid_value"); }
  });

  it("compiles through compileFilter as a single OR clause", () => {
    const b = compile(andTree(cond("c1", "heard_from", "is", "Social media")));
    expect(b.calls).toEqual([`or(${out("is", "Social media")})`]);
  });
});
