// EDGEX-234: the "Other applications" section on the Application page: the student's OTHER applications, so a counselor
// sees them before moving this one. Pure helpers only (shape, order, wording); the fetch lives in hooks/use-other-applications.ts.

export interface OtherApplication {
  id: string;
  university_name: string;
  program_name: string;
  intake_term: string | null;
  countries: string[];
  assigned_to: string | null;
  created_at: string;
  stage: { id: string; name: string; color: string | null; position: number; terminal_type: "won" | "lost" | null } | null;
}

/** An ended application: its stage is won or lost. */
export const isEnded = (a: Pick<OtherApplication, "stage">): boolean => !!a.stage?.terminal_type;

/** One row of GET /api/v1/applications (with its embedded stage) as the section needs it. */
export function toOtherApplication(row: Record<string, unknown>): OtherApplication {
  const st = (row.application_stages ?? null) as Record<string, unknown> | null;
  return {
    id: String(row.id),
    university_name: String(row.university_name ?? ""),
    program_name: String(row.program_name ?? ""),
    intake_term: (row.intake_term as string | null) ?? null,
    countries: Array.isArray(row.countries) ? (row.countries as string[]) : [],
    assigned_to: (row.assigned_to as string | null) ?? null,
    created_at: String(row.created_at ?? ""),
    stage: st
      ? {
          id: String(st.id), name: String(st.name ?? ""), color: (st.color as string | null) ?? null,
          position: Number(st.position ?? 0), terminal_type: (st.terminal_type as "won" | "lost" | null) ?? null,
        }
      : null,
  };
}

/** Active ones first (by stage position, then newest), ended ones last (newest first). */
export function orderOtherApplications(rows: OtherApplication[]): OtherApplication[] {
  const newest = (a: OtherApplication, b: OtherApplication) => (a.created_at < b.created_at ? 1 : a.created_at > b.created_at ? -1 : 0);
  const active = rows.filter((r) => !isEnded(r)).sort((a, b) => (a.stage?.position ?? 0) - (b.stage?.position ?? 0) || newest(a, b));
  const ended = rows.filter(isEnded).sort(newest);
  return [...active, ...ended];
}

/** The student's first name for the notice; null when there is none (the wording then says "This student"). */
export function firstNameOf(name: string | null | undefined): string | null {
  const first = (name ?? "").trim().split(/\s+/)[0];
  return first ? first : null;
}

/** The notice's two lines. Zero rows gets the quiet "only application" wording. */
export function otherApplicationsNotice(rows: OtherApplication[], firstName: string | null): { title: string; line: string; none: boolean } {
  const who = firstName ?? "This student";
  if (rows.length === 0) {
    return {
      none: true,
      title: firstName ? `This is ${firstName}'s only application` : "This is the student's only application",
      line: `New applications for ${firstName ?? "this student"} will show here.`,
    };
  }
  const ended = rows.filter(isEnded).length;
  const active = rows.length - ended;
  const parts = [active > 0 ? `${active} active` : null, ended > 0 ? `${ended} ended` : null].filter(Boolean).join(" · ");
  return {
    none: false,
    title: `${who} has ${rows.length} other application${rows.length === 1 ? "" : "s"}`,
    line: `${parts}. Check them before you move this one.`,
  };
}

/** How many cards show before "Show N more". */
export const OTHER_SHOWN = 3;
