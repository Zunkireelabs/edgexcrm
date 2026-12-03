// "Heard from" — how a lead says they found the tenant (the Admizz Registration Form's `hear_about` question, stored at
// custom_fields.hear_about). One list, read by both the Leads filter compiler (registry/leads.ts) and its option dropdown
// (leads-table.tsx), so they can never drift. Lives under src/lib/filters/ because that folder imports nothing from the
// rest of the app (see types.ts).
//
// The website writes "Student referral: <name>" / "Social media: <platform>" for the first two, so a category matches the bare
// value OR that value followed by a colon. "affiliate" is not a hear_about value at all: it means the lead came through an
// affiliate link (a ref code, on the column or in custom_fields).
//
// Promoter / Branch / Employee come from the Admizz website form too: it sends "Promoter: <name>", "Branch: <name>" and
// "Employee: <name>" (or the bare word), so they follow the same bare-or-"X:" rule as the other categories.

export const HEARD_FROM_AFFILIATE = "affiliate";

export interface HeardFromOption {
  /** Stable string stored in saved filters / URLs. */
  value: string;
  /** What users see. */
  label: string;
}

export const HEARD_FROM_OPTIONS: readonly HeardFromOption[] = [
  { value: "Student referral", label: "Student referral" },
  { value: "Social media", label: "Social media" },
  { value: "Seminar / Event", label: "Seminar / Event" },
  { value: "Direct / Google", label: "Direct / Google" },
  { value: "Promoter", label: "Promoter" },
  { value: "Branch", label: "Branch" },
  { value: "Employee", label: "Employee" },
  { value: HEARD_FROM_AFFILIATE, label: "Affiliate link" },
];
