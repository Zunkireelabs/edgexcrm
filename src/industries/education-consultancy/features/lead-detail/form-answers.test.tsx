// @vitest-environment jsdom
import { describe, it, expect, afterEach } from "vitest";
import { render, screen, fireEvent, cleanup } from "@testing-library/react";
import type { LeadSubmissionSnapshot } from "@/lib/leads/submission-history";
import { ActivityTab } from "./activity-tab";
import { FormAnswers } from "./form-answers";
import { mergeFeed } from "./lib/activity-merge";
import { matchSubmission } from "./lib/form-answers";

afterEach(cleanup);

const field = (name: string, label: string) => ({ name, label, type: "text", required: false });
const form = (name: string, ...names: string[]) => ({ name, steps: [{ title: "", fields: names.map((n) => field(n, `L ${n}`)) }] }) as never;
const sub = (id: string, at: string, f: LeadSubmissionSnapshot["form"], custom: Record<string, unknown>, extra: Partial<LeadSubmissionSnapshot> = {}): LeadSubmissionSnapshot =>
  ({ id, created_at: at, form: f, custom_fields: custom, ...extra });

const names = ["a", "b", "c", "d", "e", "f", "g"];
const OLD = sub("s1", "2026-01-01T00:00:00Z", form("Old Form", "a"), { a: "old answer" });
const NEW = sub("s2", "2026-02-01T00:00:00Z", form("Test Prep Form", ...names), Object.fromEntries(names.map((n) => [n, `v-${n}`])), {
  first_name: "Rita", last_name: "Basnet", phone: "+977980", email: "r@x.test",
});

describe("FormAnswers", () => {
  it("groups newest first, shows 5 rows then all, and folds older groups with a count", () => {
    render(<FormAnswers history={[OLD, NEW]} />);
    const heads = screen.getAllByRole("button", { expanded: true }).concat(screen.getAllByRole("button", { expanded: false }));
    expect(heads[0].textContent).toContain("Test Prep Form · ");
    expect(heads[1].textContent).toMatch(/Old Form · .* · 1 answer$/);
    expect(screen.getByText("v-e")).toBeTruthy();
    expect(screen.queryByText("v-f")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Show all 7 answers" }));
    expect(screen.getByText("v-g")).toBeTruthy();
    expect(screen.queryByText("old answer")).toBeNull();
    fireEvent.click(heads[1]);
    expect(screen.getByText("old answer")).toBeTruthy();
  });

  it("is hidden with nothing to show", () => {
    const { container } = render(<FormAnswers history={[sub("s", "2026-01-01T00:00:00Z", null, {})]} customFields={{ a: "not used" }} />);
    expect(container.innerHTML).toBe("");
  });

  it("a lead with no submissions shows its own custom_fields, without what Details already lists", () => {
    render(<FormAnswers history={[]} customFields={{ class_type: "Online", city: "Pokhara", destinations: ["UK"] }} />);
    expect(screen.getByText("Answers")).toBeTruthy();
    expect(screen.getByText("Online")).toBeTruthy();
    expect(screen.queryByText("Pokhara")).toBeNull();
    expect(screen.queryByText("UK")).toBeNull();
  });

  it("reads lead-column answers from the body as sent", () => {
    render(<FormAnswers history={[sub("s", "2026-01-01T00:00:00Z", form("F", "degree_level"), {}, { raw_payload: { degree_level: "Masters" } })]} />);
    expect(screen.getByText("Masters")).toBeTruthy();
  });
});

const audit = (id: string, at: string, submissionId: string | null, isFirst: boolean) => ({
  id, action: "lead.submission", entity_type: "lead", user_id: null, created_at: at,
  changes: { submission_id: { old: null, new: submissionId }, is_first: { old: null, new: isFirst }, form_name: { old: null, new: "Test Prep Form" } },
});
const feedOf = (audits: ReturnType<typeof audit>[]) =>
  mergeFeed({ notes: [], logged: [], emails: [], audits, leadCreatedAt: "2026-01-01T00:00:00Z", sourceLabel: null, nameOf: () => null });
const tab = (audits: ReturnType<typeof audit>[], history: LeadSubmissionSnapshot[]) =>
  render(<ActivityTab feed={feedOf(audits)} submissionHistory={history} currentUserId="me" onLog={() => {}} onAddNote={() => {}} />);
const carets = () => screen.queryAllByRole("button", { expanded: false }).filter((b) => b.textContent?.includes("▸"));

describe("ActivityTab: what a submission sent", () => {
  it("each line opens its own submission: who, answers, source", () => {
    tab([audit("1", "2026-01-01T00:00:00Z", "s1", true), audit("2", "2026-02-01T00:00:00Z", "s2", false)], [OLD, NEW]);
    const [resubmission, created] = carets();
    fireEvent.click(resubmission);
    for (const t of ["Rita Basnet", "+977980", "r@x.test", "v-g"]) expect(screen.getByText(t)).toBeTruthy();
    expect(screen.getByText(/^Source: Test Prep Form · /)).toBeTruthy();
    expect(screen.queryByText("old answer")).toBeNull();
    fireEvent.click(created);
    expect(screen.getByText("old answer")).toBeTruthy();
  });

  it("no caret when there is nothing to show", () => {
    tab([audit("1", "2026-01-01T00:00:00Z", "gone", true)], [OLD]);
    expect(carets()).toHaveLength(0);
  });

  it("matches by time only when there is no id, and only when close", () => {
    expect(matchSubmission({ at: "2026-01-01T00:00:30Z" }, [OLD, NEW])?.id).toBe("s1");
    expect(matchSubmission({ at: "2026-01-02T00:00:00Z" }, [OLD, NEW])).toBeNull();
  });
});

describe("FormAnswers: imported leads and leads with no saved submission", () => {
  it("hides import keys but keeps a real answer next to them", () => {
    render(<FormAnswers history={[]} customFields={{ legacy_crm_id: "ADMIZZ-1", migration_sources: ["Legacy"], pending_application: { a: 1 }, match_label: "Final" }} />);
    expect(screen.getByText("Final")).toBeTruthy();
    expect(screen.queryByText("ADMIZZ-1")).toBeNull();
    expect(screen.queryByText("Migration sources")).toBeNull();
  });

  it("hides import keys in a saved submission too", () => {
    render(<FormAnswers history={[sub("s", "2026-01-01T00:00:00Z", form("F", "a"), { a: "kept", legacy_crm_id: "ADMIZZ-1" })]} />);
    expect(screen.getByText("kept")).toBeTruthy();
    expect(screen.queryByText("ADMIZZ-1")).toBeNull();
  });

  it("no import keys at all means no box", () => {
    const { container } = render(<FormAnswers history={[]} customFields={{ legacy_crm_id: "ADMIZZ-1" }} />);
    expect(container.innerHTML).toBe("");
  });

  it("uses the lead's own form for the heading and option labels", () => {
    const leadForm = { name: "Test Prep Form", steps: [{ title: "", fields: [{ name: "office", label: "Office", type: "select", required: false, options: [{ label: "Kathmandu Office", value: "kathmandu_office" }] }] }] } as never;
    render(<FormAnswers history={[]} customFields={{ office: "kathmandu_office" }} leadForm={leadForm} />);
    expect(screen.getByText("Test Prep Form")).toBeTruthy();
    expect(screen.getByText("Kathmandu Office")).toBeTruthy();
    expect(screen.queryByText("kathmandu_office")).toBeNull();
  });
});
