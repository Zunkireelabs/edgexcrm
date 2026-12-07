import { and, or, pgLike, pgVal } from "../pgrst";
import { heldClauses, heldCutoff } from "../held-cutoff";
import { quietContactClauses, quietContactCutoff } from "../quiet-contact";
import { workableSteps, type WorkableTerminal } from "../workable-clauses";
import { operatorsForField } from "../operators";
import { HEARD_FROM_AFFILIATE, HEARD_FROM_OPTIONS } from "../heard-from";
import { FilterCompileError, type CompileCtx, type FieldDef, type FieldRegistry, type FilterCondition } from "../types";

// Mirrors DEFAULT_FOLLOW_UP_STALE_DAYS in
// industries/education-consultancy/features/team-performance/lib/thresholds.ts — not
// imported directly (src/lib/filters/ has zero imports from the rest of the app, by
// design; see types.ts's CompileCtx doc comment). The real per-tenant value always
// arrives via ctx.followUpStaleDays (route.ts resolves it through resolveThresholds());
// this literal is only the fallback for a caller that never sets it (e.g. a test ctx).
const FALLBACK_FOLLOW_UP_STALE_DAYS = 3;

// Lead field registry — Phase 2 of docs/ADVANCED-FILTERS-BRIEF.md. Covers the 9
// existing /api/v1/leads toolbar axes (status, search, form, tag, created,
// industry, source, assignees, collaborators) plus the "obvious first-class
// columns" the brief calls for. No `cf:*` custom fields yet — that's Phase 6.
//
// Every field here is deliberately scoped to match TODAY's legacy toolbar
// semantics byte-for-byte (see legacy-leads-params.ts + route.test.ts), not
// the more ambitious coalescing a few of the brief's registry notes describe.
//
//   - "status" -> the brief says virtual `stage_id ?? status`. This registry
//     is intentionally NOT that: it's strict single-column, targeting `status`
//     only — exactly what route.ts's `.eq('status', value)` does today. A
//     value-shape dispatch (UUID -> stage_id) was tried and reverted: it isn't
//     a no-op for every caller, because /api/v1/leads is reachable by any
//     authenticated session, not just the toolbar. `?status=<uuid>` today
//     resolves to `status.eq.<uuid>` -> zero rows (status is a VARCHAR(20)
//     CHECK-constrained column, so a UUID can never match); dispatching by
//     shape would silently turn that into a `stage_id.eq.<uuid>` match.
//     CORRECTION (this file previously planned a "Stage" FieldDef -> `stage_id`
//     here — do not build that): in the live dashboard UI, "Stage" already
//     means `list_id`/`lead_lists` (the sidebar tabs — Pre-qualified, Qualified,
//     Prospects, Applications; see CLAUDE.md's "Lead Lists = 'Stage' in UI").
//     `stage_id`/`pipeline_stages` is what the UI calls "Status" (columns-
//     registry.tsx), and this "status" field above already covers it via the
//     `status` mirror column, whose value is kept in lockstep with `stage_id`
//     (route.ts always writes both together) and is scoped per-list already
//     (see leads-table.tsx's statusFilterOptions). The real "Stage" FieldDef
//     (-> list_id) is below, next to this one.
//   - "source" -> same reasoning, strict single-column targeting
//     `intake_source` only, matching route.ts's `.in('intake_source', ...)`.
//     The SEPARATE `form` field below still targets form_config_id directly
//     and unconditionally, exactly like route.ts's existing `?form=` handling.

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function asList(value: FilterCondition["value"]): string[] {
  if (Array.isArray(value)) return value as string[];
  return value === undefined ? [] : [String(value)];
}

// ── status: virtual, strict single-column (status only) ────────────────────

function compileStatus(cond: FilterCondition): string {
  if (cond.op === "is_empty") return "status.is.null";
  if (cond.op === "is_not_empty") return "status.not.is.null";

  const values = asList(cond.value);
  if (values.length === 0) throw new FilterCompileError(`${cond.op} requires at least one value`, "invalid_value");

  const isNeg = cond.op === "is_not" || cond.op === "is_none_of";
  if (!isNeg) {
    return values.length === 1 ? `status.eq.${pgVal(values[0])}` : `status.in.(${values.map(pgVal).join(",")})`;
  }
  // is_not / is_none_of — NULL-inclusive negation rule.
  return or("status.is.null", values.length === 1 ? `status.neq.${pgVal(values[0])}` : `status.not.in.(${values.map(pgVal).join(",")})`);
}

// ── source: virtual, strict single-column (intake_source only) ─────────────

function compileSource(cond: FilterCondition): string {
  if (cond.op === "is_empty") return "intake_source.is.null";
  if (cond.op === "is_not_empty") return "intake_source.not.is.null";

  const values = asList(cond.value);
  if (values.length === 0) throw new FilterCompileError(`${cond.op} requires at least one value`, "invalid_value");

  const isNeg = cond.op === "is_not" || cond.op === "is_none_of";
  if (!isNeg) {
    return values.length === 1 ? `intake_source.eq.${pgVal(values[0])}` : `intake_source.in.(${values.map(pgVal).join(",")})`;
  }
  // is_not / is_none_of — NULL-inclusive negation rule.
  return or("intake_source.is.null", values.length === 1 ? `intake_source.neq.${pgVal(values[0])}` : `intake_source.not.in.(${values.map(pgVal).join(",")})`);
}

// ── heard_from: virtual — custom_fields.hear_about categories + the "affiliate" sentinel ─
// A category X matches hear_about = X or hear_about starting "X:" (the website writes "Student referral: <name>"). The prefix
// carries the colon so "Social media" never matches some other text by accident. "affiliate" matches a non-blank ref code on
// the column or in custom_fields (the public submit route does not copy custom_fields.ref_code into leads.ref_code).
// Negations are NULL-inclusive: a lead with no answer is "not" any category.

const HEAR = "custom_fields->>hear_about";
const CF_REF = "custom_fields->>ref_code";
const HEARD_FROM_VALUES = new Set(HEARD_FROM_OPTIONS.map((o) => o.value));

const nonBlank = (col: string) => and(`${col}.not.is.null`, `${col}.neq.${pgVal("")}`);
const blank = (col: string) => or(`${col}.is.null`, `${col}.eq.${pgVal("")}`);
const isAffiliate = () => or(nonBlank("ref_code"), nonBlank(CF_REF));
const notAffiliate = () => and(blank("ref_code"), blank(CF_REF));

function heardFromMatch(value: string): string {
  if (value === HEARD_FROM_AFFILIATE) return isAffiliate();
  return or(`${HEAR}.eq.${pgVal(value)}`, `${HEAR}.ilike.${pgLike(`${value}:`, "prefix")}`);
}

function heardFromMiss(value: string): string {
  if (value === HEARD_FROM_AFFILIATE) return notAffiliate();
  return or(`${HEAR}.is.null`, and(`${HEAR}.neq.${pgVal(value)}`, `${HEAR}.not.ilike.${pgLike(`${value}:`, "prefix")}`));
}

function compileHeardFrom(cond: FilterCondition): string {
  if (cond.op === "is_empty") return and(blank(HEAR), notAffiliate());
  if (cond.op === "is_not_empty") return or(nonBlank(HEAR), isAffiliate());

  const values = asList(cond.value);
  if (values.length === 0) throw new FilterCompileError(`${cond.op} requires at least one value`, "invalid_value");
  for (const v of values) {
    if (!HEARD_FROM_VALUES.has(v)) throw new FilterCompileError(`invalid heard_from value: ${JSON.stringify(v)}`, "invalid_value");
  }

  const isNeg = cond.op === "is_not" || cond.op === "is_none_of";
  return isNeg ? and(...values.map(heardFromMiss)) : or(...values.map(heardFromMatch));
}

// ── assignees: virtual — the "unassigned" sentinel + UUID-validated ids, ───
// matching route.ts's existing ?assignees= handling exactly, including its
// (surprising but current) fall-through-to-no-filter when every token is
// invalid and "unassigned" wasn't requested.

function compileAssignees(cond: FilterCondition): string | null {
  // assigned_to is a plain nullable column (unlike Collaborators' join table),
  // so is_empty/is_not_empty/is_none_of are ordinary column comparisons — no
  // !inner-join trap here, unlike Collaborators (see that field's comment in
  // leadFields() below for why is_empty/is_none_of stay OFF there).
  if (cond.op === "is_empty") return "assigned_to.is.null";
  if (cond.op === "is_not_empty") return "assigned_to.not.is.null";

  const values = asList(cond.value);
  const wantsUnassigned = values.includes("unassigned");
  const ids = values.filter((v) => v !== "unassigned" && UUID_RE.test(v));

  if (cond.op === "is_none_of") {
    // Mirrors the is_any_of branches below, negated — but "unassigned" stays
    // an explicit, independently-toggleable bucket rather than getting the
    // blanket NULL-inclusive safety net compileStatus/compileSource apply to
    // *unset* data. Here NULL already has its own first-class opt-in/opt-out
    // via the "unassigned" sentinel, so auto-including it would make it
    // impossible to express "exclude these people, but still show unassigned
    // leads" (the ids-only branch) as distinct from "exclude these people AND
    // unassigned leads" (the unassigned+ids branch).
    const negatedIds = () => (ids.length === 1 ? `assigned_to.neq.${pgVal(ids[0])}` : `assigned_to.not.in.(${ids.map(pgVal).join(",")})`);
    if (wantsUnassigned && ids.length > 0) return and("assigned_to.not.is.null", negatedIds());
    if (wantsUnassigned) return "assigned_to.not.is.null";
    if (ids.length > 0) return or("assigned_to.is.null", negatedIds());
    // No valid tokens — same no-op fallback as is_any_of below (§0 fix).
    return null;
  }

  if (wantsUnassigned && ids.length > 0) return or("assigned_to.is.null", `assigned_to.in.(${ids.map(pgVal).join(",")})`);
  if (wantsUnassigned) return "assigned_to.is.null";
  if (ids.length > 0) return ids.length === 1 ? `assigned_to.eq.${pgVal(ids[0])}` : `assigned_to.in.(${ids.map(pgVal).join(",")})`;
  // No valid tokens — legacy applies no filter in this case (route.ts's
  // tri-branch has no final else). Dropping the condition (rather than
  // emitting the tautology "id.not.is.null") is identical to a no-op inside
  // AND, but is ALSO correct inside an OR group — a tautology there would
  // make the whole group match every row. See §0 of the Phase 3 brief.
  return null;
}

// ── location: virtual, city + country combined — no legacy equivalent ──────

function compileLocation(cond: FilterCondition): string {
  // Blank-string-inclusive, matching the sibling "city"/"country" FieldDefs
  // (both text, both emptyIsBlankString: true) — city/country IS NULL alone
  // previously disagreed with filtering City or Country directly, which also
  // treats "" as empty.
  if (cond.op === "is_empty") {
    return and(or("city.is.null", `city.eq.${pgVal("")}`), or("country.is.null", `country.eq.${pgVal("")}`));
  }
  if (cond.op === "is_not_empty") {
    return or(and("city.not.is.null", `city.neq.${pgVal("")}`), and("country.not.is.null", `country.neq.${pgVal("")}`));
  }
  const value = String(cond.value);
  // starts_with/ends_with mirror contains exactly (OR across both columns) —
  // only the wildcard placement differs. No negative form exists for either
  // (matching every other text field in this registry — the FilterOperator
  // union has no "not_starts_with"/"not_ends_with" at all).
  if (cond.op === "contains" || cond.op === "starts_with" || cond.op === "ends_with") {
    const mode = cond.op === "contains" ? "contains" : cond.op === "starts_with" ? "prefix" : "suffix";
    const pattern = pgLike(value, mode);
    return or(`city.ilike.${pattern}`, `country.ilike.${pattern}`);
  }
  // not_contains — De Morgan over the OR'd positive match, each leg NULL-inclusive:
  // NOT(city ilike P OR country ilike P) = (city IS NULL OR city NOT ilike P) AND (country IS NULL OR country NOT ilike P)
  const pattern = pgLike(value, "contains");
  return and(or("city.is.null", `city.not.ilike.${pattern}`), or("country.is.null", `country.not.ilike.${pattern}`));
}

// ── follow_up_needed: virtual, NULL-inclusive cutoff on last_touched_at ─────
// (migration 250). Mirrors edu-team-relay.tsx's needsFollowUp() rule exactly:
// never-touched (NULL) OR last touch older than the threshold. Only one
// operator offered ("is_true") — this is a toggle ("follow-up needed" on/off),
// not a value comparison; there is no meaningful "is_false" (see compileCallbackDue
// below for the identical shape/reasoning on the callback-due field).
//
// on_hold (migration 251) excludes a lead from this signal entirely — "customer
// asked to wait" is a deliberate hold, not a forgotten lead. Callback-due has no
// equivalent exclusion: a missed-call callback stays time-sensitive regardless of
// hold status (see compileCallbackDue below, unchanged).

function compileFollowUpNeeded(cond: FilterCondition, ctx: CompileCtx): string {
  const staleDays = ctx.followUpStaleDays ?? FALLBACK_FOLLOW_UP_STALE_DAYS;
  const cutoff = new Date(ctx.now.getTime() - staleDays * 24 * 60 * 60 * 1000);
  return and(
    "on_hold.eq.false",
    or("last_touched_at.is.null", `last_touched_at.lt.${pgVal(cutoff.toISOString())}`),
  );
}

// ── untouched_new: virtual — never touched AND older than 48h (Pulse "untouched new leads") ─
// Same rule as education_intake_alarm / Pulse's `untouched` metric: no call/email/meeting and no note since it
// arrived. Migration 250's trigger sets last_touched_at on exactly those events, so NULL == never touched. The 48h
// is fixed (Pulse's alarm bucket), NOT tenant-configurable like follow_up_needed's stale days, and on-hold leads are
// NOT excluded (a lead nobody has touched is untouched, hold or not).

const UNTOUCHED_NEW_HOURS = 48;

function compileUntouchedNew(_cond: FilterCondition, ctx: CompileCtx): string {
  const cutoff = new Date(ctx.now.getTime() - UNTOUCHED_NEW_HOURS * 60 * 60 * 1000);
  return and("last_touched_at.is.null", `created_at.lt.${pgVal(cutoff.toISOString())}`);
}

// ── untouched_held: virtual — a held lead with no touch AND no stage move for 3+ days (Pulse "untouched") ─
// Pulse's absolute definition (lib/untouched.ts there): last_touched_at null/old AND stage_changed_at old, not archived.
// Window-independent, so the Pulse count and "See the N leads" are the same set.

const UNTOUCHED_HELD_DAYS = 3;

function compileUntouchedHeld(_cond: FilterCondition, ctx: CompileCtx): string {
  const cutoff = pgVal(new Date(ctx.now.getTime() - UNTOUCHED_HELD_DAYS * 86_400_000).toISOString());
  return and(or("last_touched_at.is.null", `last_touched_at.lt.${cutoff}`), `stage_changed_at.lt.${cutoff}`, "archived_at.is.null");
}

// ── no_contact_14d: virtual — no contact for 2+ tenant-local weeks (Home "N leads with no contact") ──
// The exact contact test Home's quiet-leads count uses (../quiet-contact.ts is the one definition; ctx.tz is the
// tenant's day). It is ONLY the contact test: "someone holds it" and "it is workable" are separate conditions the
// caller adds (Home's Review link adds `assignees is_not_empty` and the workable stage list).

function compileNoContact14d(_cond: FilterCondition, ctx: CompileCtx): string {
  return or(...quietContactClauses(quietContactCutoff(ctx.now, ctx.tz)));
}

// ── held_48h: virtual — the holder has had the lead for 48h+ (Home's "untouched, held" row; link only) ──
// `assigned_at` older than 48h, or null (older leads were never stamped). One definition with Home's count (../held-cutoff.ts).

function compileHeld48h(_cond: FilterCondition, ctx: CompileCtx): string {
  return or(...heldClauses(heldCutoff(ctx.now)));
}

// ── workable: virtual — Home's "a lead someone should be working" (links only; hidden from the picker) ──
// The SAME clauses `applyWorkable` puts on Home's counts (../workable-clauses.ts), so a Review link opens exactly the rows
// that were counted: not deleted, not archived, not on hold, not a walk-in, not in a terminal status for its pipeline. A filter
// compile cannot read the DB, so the tenant's terminal-stage plan travels in the condition's value (a JSON string, operator `is`). Everything
// in it is re-validated here (slugs and pipeline ids are interpolated into a PostgREST filter). "In an active list" is not part
// of this field: the link adds it as a `stage` condition.

const WORKABLE_SLUG_RE = /^[A-Za-z0-9_ -]{1,64}$/;

const NO_TERMINAL: WorkableTerminal = { terminalEverywhere: [], terminalSome: [] };

// A plan that is missing, unparseable or malformed is IGNORED (the base exclusions still apply) and none of its text is ever
// interpolated, so a hostile value can only widen back to "not archived / on hold / walk-in", never inject a predicate.
function parseWorkableTerminal(raw: unknown): WorkableTerminal {
  try {
    return parseStrict(raw);
  } catch {
    return NO_TERMINAL;
  }
}

function parseStrict(raw: unknown): WorkableTerminal {
  const bad = () => new FilterCompileError("workable: invalid terminal plan", "invalid_value");
  if (typeof raw !== "string") return NO_TERMINAL;
  let v: unknown;
  try {
    v = JSON.parse(raw);
  } catch {
    throw bad();
  }
  if (typeof v !== "object" || v === null) throw bad();
  const o = v as { terminalEverywhere?: unknown; terminalSome?: unknown };
  const slug = (x: unknown): string => {
    if (typeof x !== "string" || !WORKABLE_SLUG_RE.test(x)) throw bad();
    return x;
  };
  if (!Array.isArray(o.terminalEverywhere) || !Array.isArray(o.terminalSome)) throw bad();
  return {
    terminalEverywhere: o.terminalEverywhere.map(slug),
    terminalSome: o.terminalSome.map((t: { slug?: unknown; pipelineIds?: unknown }) => {
      if (!Array.isArray(t.pipelineIds)) throw bad();
      return {
        slug: slug(t.slug),
        pipelineIds: t.pipelineIds.map((p: unknown) => {
          if (p === null) return null;
          if (typeof p !== "string" || !UUID_RE.test(p)) throw bad();
          return p;
        }),
      };
    }),
  };
}

function compileWorkable(cond: FilterCondition): string {
  const parts: string[] = [];
  for (const step of workableSteps(parseWorkableTerminal(cond.value))) {
    if (step.kind === "is_null") parts.push(`${step.column}.is.null`);
    else if (step.kind === "or") parts.push(`or(${step.expr})`);
  }
  return and(...parts);
}

// ── callback_due: virtual — a pending callback window that has fully elapsed ─
// (migration 250). "Due" = window elapsed, not merely a missed call: a lead
// still inside its grace period has callback_due_at set but in the future —
// not due yet.

function compileCallbackDue(cond: FilterCondition, ctx: CompileCtx): string {
  return and("callback_due_at.not.is.null", `callback_due_at.lte.${pgVal(ctx.now.toISOString())}`);
}

// `ctx` is accepted (not yet read) so a future industry/permission-filtered
// registry — e.g. hiding field_of_study for a non-education tenant — is a
// change inside this function, not a signature change at every call site.
export function leadFields(ctx: CompileCtx): FieldRegistry {
  void ctx;
  const fields: FieldDef[] = [
    // ── toolbar axes ─────────────────────────────────────────────────────
    {
      key: "status",
      label: "Status",
      type: "select",
      source: { kind: "virtual", compile: compileStatus },
      operators: ["is", "is_not", "is_any_of", "is_none_of", "is_empty", "is_not_empty"],
      group: "Basic",
      filterable: true,
      sortable: false,
    },
    {
      key: "stage",
      label: "Stage",
      type: "uuid",
      source: { kind: "column", column: "list_id" },
      group: "Basic",
      filterable: true,
      // Lead Lists ("Stage" in the UI) is gated to the industries that have
      // FEATURES.LEAD_LISTS enabled — src/industries/_shared/features/lead-lists/meta.ts.
      // Literal industry ids here (not a registry import), matching field_of_study/
      // destinations below — keep in sync with that meta's `industries` if it changes.
      industries: ["education_consultancy", "travel_agency", "it_agency"],
    },
    {
      key: "search",
      label: "Search (name, email, phone, ID)",
      type: "text",
      source: { kind: "columns", columns: ["first_name", "last_name", "email", "phone", "display_id"], fullNamePairs: true },
      group: "Basic",
      filterable: true,
    },
    {
      key: "form",
      label: "Form",
      type: "uuid",
      source: { kind: "column", column: "form_config_id" },
      group: "Basic",
      filterable: true,
    },
    {
      key: "tags",
      label: "Tags",
      type: "tags",
      source: { kind: "array_column", column: "tags" },
      group: "Basic",
      filterable: true,
    },
    {
      key: "created",
      label: "Created",
      type: "date",
      source: { kind: "column", column: "created_at" },
      group: "Dates",
      filterable: true,
      // Same column as "created_at" below — this entry exists only so the
      // legacy `?created=thisweek`-style URLs (legacy-leads-params.ts) still
      // resolve. Hidden from the picker so users see one "Created" option,
      // not two identical ones.
      hiddenFromPicker: true,
    },
    {
      key: "industry",
      label: "Prospect industry",
      type: "select",
      source: { kind: "column", column: "prospect_industry" },
      emptyIsBlankString: false,
      group: "Basic",
      filterable: true,
      sortable: true,
      sortColumns: ["prospect_industry"],
      sortNullsFirst: false,
    },
    {
      key: "source",
      // EDGEX-204: the profile's name for this field (Edit profile -> Source -> Source category).
      label: "Source category",
      type: "select",
      source: { kind: "virtual", compile: compileSource },
      operators: ["is", "is_not", "is_any_of", "is_none_of", "is_empty", "is_not_empty"],
      group: "Basic",
      filterable: true,
      sortable: true,
      sortColumns: ["intake_source"],
      sortNullsFirst: false,
    },
    // ── EDGEX-204: the other three profile Source fields, filterable + sortable (education only) ─────────────────
    // Same column the profile edits; `emptyIsBlankString` makes "is empty" match NULL and "" alike. Their option lists
    // and per-value counts come from the list's own query (GET /api/v1/leads?facets=…, route.ts), so a count and the
    // rows it promises can never disagree. The sort-only `intake_medium` / `intake_campaign` / `form_source` entries below
    // stay for every industry and for old saved sorts.
    {
      key: "source_channel",
      label: "Source channel",
      type: "select",
      source: { kind: "column", column: "intake_medium" },
      operators: ["is", "is_not", "is_any_of", "is_none_of", "is_empty", "is_not_empty"],
      emptyIsBlankString: true,
      group: "Basic",
      filterable: true,
      sortable: true,
      sortColumns: ["intake_medium"],
      sortNullsFirst: false,
      industries: ["education_consultancy"],
    },
    {
      key: "source_account",
      label: "Source page / account",
      type: "select",
      source: { kind: "column", column: "intake_account" },
      operators: ["is", "is_not", "is_any_of", "is_none_of", "is_empty", "is_not_empty"],
      emptyIsBlankString: true,
      group: "Basic",
      filterable: true,
      sortable: true,
      sortColumns: ["intake_account"],
      sortNullsFirst: false,
      industries: ["education_consultancy"],
    },
    {
      key: "source_campaign",
      label: "Campaign",
      type: "select",
      source: { kind: "column", column: "intake_campaign" },
      operators: ["is", "is_not", "is_any_of", "is_none_of", "is_empty", "is_not_empty"],
      emptyIsBlankString: true,
      group: "Basic",
      filterable: true,
      sortable: true,
      sortColumns: ["intake_campaign"],
      sortNullsFirst: false,
      industries: ["education_consultancy"],
    },
    {
      key: "heard_from",
      label: "Heard from",
      type: "select",
      source: { kind: "virtual", compile: compileHeardFrom },
      operators: ["is", "is_not", "is_any_of", "is_none_of", "is_empty", "is_not_empty"],
      group: "Basic",
      filterable: true,
      sortable: false,
      // Education-only: the answer comes from the Admizz registration form's "How did you hear about us?" question.
      industries: ["education_consultancy"],
    },
    {
      key: "assignees",
      label: "Assigned to",
      type: "uuid",
      source: { kind: "virtual", compile: compileAssignees },
      operators: ["is_any_of", "is_none_of", "is_empty", "is_not_empty"],
      group: "Basic",
      filterable: true,
    },
    {
      key: "collaborators",
      label: "Collaborators",
      type: "relation",
      source: {
        kind: "embed",
        relation: "lead_collaborators",
        column: "user_id",
        embedSelect: "lead_collaborators!inner(user_id)",
        // Mig 210: a trigger-maintained counter on leads, used for is_empty
        // (count = 0) and is_not_empty (count > 0). The !inner join above can
        // prove a collaborator EXISTS, never that none does — this sidesteps
        // that instead of trying to express "no matching row" through the join
        // at all. See its comment in compile.ts's "embed" render case.
        emptyColumn: "collaborator_count",
      },
      // is_not_empty answers from the same counter as is_empty (collaborator_count > 0) — no join, so it also works
      // for branch managers / counselors, whose queries run over the leads_visible_to_user() RPC where an embedded
      // `!inner` filter 503s (42703 pgrst_call). It used to be an embed; the Nov 2026 stage smoke test caught the
      // branch-manager 503. is_any_of is still the only embed-backed operator here (and is lifted into SQL for RPC
      // callers — see collaborator-split.ts).
      // is_none_of (Nov 2026, migration 282) — "leads where NONE of these people is a collaborator". It is NOT
      // compilable as an embedded filter (compile.ts's requireOperator still rejects it there, deliberately), so it
      // is lifted out of the tree and answered in SQL by the leads list route — see splitCollaboratorNoneOf in
      // collaborator-split.ts. Only the leads list supports it: every other consumer of this registry (the email /
      // SMS / outreach audience builders) must drop it from the operator picker via withoutCollaboratorExclusion()
      // below, and their server side keeps rejecting it (422) — a wrong exclusion there would message the wrong people.
      operators: ["is_any_of", "is_none_of", "is_not_empty", "is_empty"],
      group: "Basic",
      filterable: true,
    },

    // ── promoted legacy custom_fields dual-read ──────────────────────────
    {
      key: "field_of_study",
      label: "Field of study",
      // Was `type: "text"` (free-typed `contains`/`starts_with` search) until the
      // Admizz request to make it a fixed dropdown instead — options now come from
      // the tenant's own Settings > Courses catalog (leads-table.tsx's
      // advancedFilterOptionOverrides.field_of_study, sourced via useEduTaxonomy()),
      // never a hardcoded list here. `select` gets is/is_not/is_any_of/is_none_of
      // instead of contains/starts_with — see OPERATORS_BY_TYPE.
      type: "select",
      source: { kind: "promoted", column: "field_of_study", jsonb: { column: "custom_fields", path: "field_of_study" } },
      emptyIsBlankString: true,
      group: "Education",
      filterable: true,
      // Education-only — these fields are meaningless outside education_consultancy
      // tenants (it_agency/travel_agency leads never populate them). Previously shown
      // in every tenant's "Add filter" picker regardless of industry (this `industries`
      // field on FieldDef existed but nothing read it yet — see compile.ts's
      // checkCondition + leads-table.tsx's advancedVisibleFields for enforcement).
      industries: ["education_consultancy"],
    },
    {
      key: "degree_level",
      label: "Level of study",
      // Same shape as field_of_study above (promoted scalar, dropdown, education-only)
      // — added alongside the field_of_study text->select conversion per the same
      // Admizz request. Options come from the tenant's Settings > Interested Degree
      // Level catalog (leads-table.tsx's advancedFilterOptionOverrides.degree_level,
      // via useEduTaxonomy()'s studyLevels), never a hardcoded list here.
      type: "select",
      source: { kind: "promoted", column: "degree_level", jsonb: { column: "custom_fields", path: "degree_level" } },
      emptyIsBlankString: true,
      group: "Education",
      filterable: true,
      industries: ["education_consultancy"],
    },
    {
      key: "destinations",
      label: "Destinations",
      type: "multiselect",
      source: { kind: "promoted", column: "destinations", jsonb: { column: "custom_fields", path: "countries" } },
      group: "Education",
      filterable: true,
      industries: ["education_consultancy"],
    },
    {
      key: "intake_term",
      label: "Intake",
      // Reuses the same "Intake Term" concept + intake_months/intake_years
      // catalogs Applications already has (migration 139) — see migration
      // 233_lead_intake_term.sql. Options come from those same two catalogs
      // (leads-table.tsx's advancedFilterOptionOverrides.intake_term, via
      // useEduTaxonomy()'s intakeMonths/intakeYears), never a hardcoded list.
      type: "select",
      source: { kind: "promoted", column: "intake_term", jsonb: { column: "custom_fields", path: "intake_term" } },
      emptyIsBlankString: true,
      group: "Education",
      filterable: true,
      industries: ["education_consultancy"],
    },

    // ── obvious first-class columns (also folds SORT_COLUMNS in) ─────────
    {
      key: "created_at",
      label: "Created at",
      type: "date",
      source: { kind: "column", column: "created_at" },
      group: "Dates",
      filterable: true,
      sortable: true,
      sortColumns: ["created_at"],
    },
    {
      key: "last_activity_at",
      label: "Last activity",
      type: "date",
      source: { kind: "column", column: "last_activity_at" },
      group: "Dates",
      filterable: true,
      sortable: true,
      sortColumns: ["last_activity_at"],
    },
    {
      key: "updated_at",
      label: "Updated at",
      type: "date",
      source: { kind: "column", column: "updated_at" },
      group: "Dates",
      filterable: true,
      sortable: true,
      sortColumns: ["updated_at"],
    },
    {
      key: "first_name",
      label: "Name",
      type: "text",
      source: { kind: "columns", columns: ["first_name", "last_name"], fullNamePairs: true },
      emptyIsBlankString: true,
      group: "Basic",
      filterable: true,
      sortable: true,
      sortColumns: ["first_name", "last_name"],
    },
    {
      key: "email",
      label: "Email",
      type: "text",
      source: { kind: "column", column: "email" },
      emptyIsBlankString: true,
      group: "Basic",
      filterable: true,
      sortable: true,
      sortColumns: ["email"],
    },
    {
      key: "phone",
      label: "Phone",
      type: "text",
      source: { kind: "column", column: "phone" },
      emptyIsBlankString: true,
      group: "Basic",
      filterable: true,
      sortable: true,
      sortColumns: ["phone"],
      sortNullsFirst: false,
    },
    {
      key: "city",
      label: "City",
      type: "text",
      source: { kind: "column", column: "city" },
      emptyIsBlankString: true,
      group: "Basic",
      filterable: true,
    },
    {
      key: "country",
      label: "Country",
      type: "text",
      source: { kind: "column", column: "country" },
      emptyIsBlankString: true,
      group: "Basic",
      filterable: true,
    },
    {
      key: "location",
      label: "Location",
      type: "text",
      source: { kind: "virtual", compile: compileLocation },
      // "is"/"is not" stay excluded — there's no single value to equal across
      // two combined columns (same reasoning as Collaborators/Assigned-to's
      // exclusions above). starts_with/ends_with now match City/Country's own
      // full operator set — see compileLocation.
      operators: ["contains", "not_contains", "starts_with", "ends_with", "is_empty", "is_not_empty"],
      group: "Basic",
      filterable: true,
      sortable: true,
      sortColumns: ["country", "city"],
      sortNullsFirst: false,
    },

    // ── follow-up-needed / callback-due signals (migration 250) ──────────
    {
      key: "follow_up_needed",
      label: "Follow-up needed",
      type: "boolean",
      source: { kind: "virtual", compile: compileFollowUpNeeded },
      operators: ["is_true"],
      group: "Basic",
      filterable: true,
      sortable: true,
      sortColumns: ["last_touched_at"],
      // Never-touched (NULL) must sort to the TOP on ascending — see
      // FieldDef.sortNullsFirst's doc comment in types.ts.
      sortNullsFirst: true,
      industries: ["education_consultancy"],
    },
    {
      key: "untouched_new",
      label: "Untouched for 48h+",
      type: "boolean",
      source: { kind: "virtual", compile: compileUntouchedNew },
      operators: ["is_true"],
      group: "Basic",
      filterable: true,
      industries: ["education_consultancy"],
    },
    {
      key: "untouched_held",
      label: "Untouched for 3+ days",
      type: "boolean",
      source: { kind: "virtual", compile: compileUntouchedHeld },
      operators: ["is_true"],
      group: "Basic",
      filterable: true,
      industries: ["education_consultancy"],
    },
    {
      key: "no_contact_14d",
      label: "No contact for 2+ weeks",
      type: "boolean",
      source: { kind: "virtual", compile: compileNoContact14d },
      operators: ["is_true"],
      group: "Basic",
      filterable: true,
      industries: ["education_consultancy"],
    },
    {
      key: "held_48h",
      label: "Held for 48h+",
      type: "boolean",
      source: { kind: "virtual", compile: compileHeld48h },
      operators: ["is_true"],
      group: "Basic",
      filterable: true,
      hiddenFromPicker: true,
      industries: ["education_consultancy"],
    },
    {
      key: "workable",
      label: "Workable",
      // `is` + a JSON string: the shared filter schema allows no value on is_true, and the terminal plan has to travel in the link.
      type: "text",
      source: { kind: "virtual", compile: compileWorkable },
      operators: ["is"],
      group: "Basic",
      filterable: true,
      hiddenFromPicker: true,
      fixedChipLabel: "Still being worked",
      industries: ["education_consultancy"],
    },
    {
      key: "callback_due",
      label: "Callback due",
      type: "boolean",
      source: { kind: "virtual", compile: compileCallbackDue },
      operators: ["is_true"],
      group: "Basic",
      filterable: true,
      sortable: true,
      sortColumns: ["callback_due_at"],
      industries: ["education_consultancy"],
    },

    // ── explicitly not filterable in Phase 2 ─────────────────────────────
    {
      key: "data_completeness",
      label: "Data completeness",
      type: "text",
      source: { kind: "column", column: "custom_fields" },
      group: "Basic",
      filterable: false,
    },
    {
      key: "next_task",
      label: "Next task",
      type: "text",
      source: { kind: "column", column: "custom_fields" },
      group: "Basic",
      filterable: false,
    },
    {
      key: "assigned_role",
      label: "Assigned role",
      type: "text",
      source: { kind: "column", column: "custom_fields" },
      group: "Basic",
      filterable: false,
    },
    // ── SORT-ONLY fields (Nov 2026, client request: click-to-sort on every Leads column) ──────────────────────
    // Each is a plain stored `leads` column the table already shows. They exist ONLY so GET /api/v1/leads can
    // allow-list them for ?sort= — filterable:false keeps them out of the filter picker and rejects them in filter
    // trees. Blanks always sort last (sortNullsFirst:false), in either direction.
    {
      key: "ref_code",
      label: "Ref code",
      type: "text",
      source: { kind: "column", column: "ref_code" },
      group: "Basic",
      filterable: false,
      sortable: true,
      sortColumns: ["ref_code"],
      sortNullsFirst: false,
    },
    {
      key: "form_source",
      label: "Form source",
      type: "text",
      source: { kind: "column", column: "form_source" },
      group: "Basic",
      filterable: false,
      sortable: true,
      sortColumns: ["form_source"],
      sortNullsFirst: false,
    },
    {
      key: "intake_medium",
      label: "Medium",
      type: "text",
      source: { kind: "column", column: "intake_medium" },
      group: "Basic",
      filterable: false,
      sortable: true,
      sortColumns: ["intake_medium"],
      sortNullsFirst: false,
    },
    {
      key: "intake_campaign",
      label: "Campaign",
      type: "text",
      source: { kind: "column", column: "intake_campaign" },
      group: "Basic",
      filterable: false,
      sortable: true,
      sortColumns: ["intake_campaign"],
      sortNullsFirst: false,
    },
    {
      key: "preferred_contact_method",
      label: "Preferred contact",
      type: "text",
      source: { kind: "column", column: "preferred_contact_method" },
      group: "Basic",
      filterable: false,
      sortable: true,
      sortColumns: ["preferred_contact_method"],
      sortNullsFirst: false,
    },
    {
      key: "ai_score",
      label: "AI score",
      type: "number",
      source: { kind: "column", column: "ai_score" },
      group: "Basic",
      filterable: false,
      sortable: true,
      sortColumns: ["ai_score"],
      sortNullsFirst: false,
    },
    {
      key: "company_name",
      label: "Company",
      type: "text",
      source: { kind: "column", column: "company_name" },
      group: "Basic",
      filterable: false,
      sortable: true,
      sortColumns: ["company_name"],
      sortNullsFirst: false,
    },
    {
      key: "designation",
      label: "Designation",
      type: "text",
      source: { kind: "column", column: "designation" },
      group: "Basic",
      filterable: false,
      sortable: true,
      sortColumns: ["designation"],
      sortNullsFirst: false,
    },
    {
      key: "salutation",
      label: "Salutation",
      type: "text",
      source: { kind: "column", column: "salutation" },
      group: "Basic",
      filterable: false,
      sortable: true,
      sortColumns: ["salutation"],
      sortNullsFirst: false,
    },
    {
      key: "company_email",
      label: "Company email",
      type: "text",
      source: { kind: "column", column: "company_email" },
      group: "Basic",
      filterable: false,
      sortable: true,
      sortColumns: ["company_email"],
      sortNullsFirst: false,
    },
    {
      key: "archived_at",
      label: "Archived date",
      type: "date",
      source: { kind: "column", column: "archived_at" },
      group: "Basic",
      filterable: false,
      sortable: true,
      sortColumns: ["archived_at"],
      sortNullsFirst: false,
    },
  ];

  const registry: FieldRegistry = {};
  for (const field of fields) registry[field.key] = field;
  return registry;
}

/**
 * The registry's fields with Collaborators' "is none of" removed — for every surface that does NOT run the leads
 * list's SQL exclusion path (email / SMS / outreach audience builders). Those server paths reject the operator
 * too; this just keeps it out of their pickers.
 */
export function withoutCollaboratorExclusion(fields: FieldDef[]): FieldDef[] {
  return fields.map((f) =>
    f.key === "collaborators" ? { ...f, operators: operatorsForField(f).filter((op) => op !== "is_none_of") } : f
  );
}

/** EDGEX-204 Source value fields whose option lists + counts come from the Leads table's own facets request. */
const SOURCE_VALUE_FIELD_KEYS = new Set(["source_channel", "source_account", "source_campaign"]);

/**
 * The field list for the email / SMS / outreach audience builders: no Collaborators "is none of" (see above) and none of the
 * three EDGEX-204 Source value fields — those pickers load no option list for them, so they would open empty. (Source category
 * keeps working there through its existing `source` facet.)
 */
export function forAudienceBuilder(fields: FieldDef[]): FieldDef[] {
  return withoutCollaboratorExclusion(fields).filter((f) => !SOURCE_VALUE_FIELD_KEYS.has(f.key));
}
