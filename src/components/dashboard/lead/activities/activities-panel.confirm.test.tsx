// @vitest-environment jsdom
// EDGEX-200: deleting a logged call/meeting asks with the EdgeX pop-up, not the browser confirm().
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { answerConfirm } from "@/components/ui/confirm-test-utils";
import { render, screen, fireEvent, waitFor, cleanup, within } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import React from "react";

vi.mock("next/dynamic", () => ({ default: () => () => null }));
vi.mock("next/link", () => ({ default: ({ children, href }: { children: React.ReactNode; href: string }) => <a href={href}>{children}</a> }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }) }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("@/industries/_shared/features/email/hooks/use-connected-inboxes", () => ({ useConnectedInboxes: () => ({ inboxes: [] }) }));
vi.mock("@/industries/_shared/features/outreach/ui/lead-cadence-strip", () => ({ LeadCadenceStrip: () => null }));
vi.mock("@/components/dashboard/tasks/task-list", () => ({ TaskList: () => null }));
vi.mock("../management-panel", () => ({ ChecklistCard: () => null }));
vi.mock("@/components/dashboard/ai-written-badge", () => ({ AiWrittenBadge: () => null }));
const documentsCard = vi.fn();
vi.mock("@/industries/education-consultancy/features/applicant-documents/documents-card", () => ({
  ApplicantDocumentsCard: (props: Record<string, unknown>) => {
    documentsCard(props);
    return <div data-testid="documents-card">{String(props.variant ?? "page")}</div>;
  },
}));
const logModal = vi.fn();
vi.mock("./log-activity-modal", () => ({
  LogActivityModal: (props: { open: boolean; activityType: string }) => {
    logModal(props);
    return props.open ? <div data-testid="log-modal">{props.activityType}</div> : null;
  },
}));

import { ActivitiesPanel } from "./activities-panel";
import type { LeadNote } from "@/types/database";

const note = (id: string, content: string, created_at: string) =>
  ({ id, lead_id: "l1", user_id: "u1", user_email: "rep@x.com", content, created_at, updated_at: created_at }) as unknown as LeadNote;

const activity = (id: string, type: "call" | "meeting" | "email", subject: string, created_at: string) => ({
  id, lead_id: "l1", user_id: "u1", activity_type: type, subject, description: null, call_outcome: type === "call" ? "connected" : null, duration_minutes: null,
  email_subject: null, email_body: null, completed_at: created_at, created_at, metadata: null,
});

let activities: ReturnType<typeof activity>[];

beforeEach(() => {
  logModal.mockClear();
  documentsCard.mockClear();
  activities = [
    activity("a1", "call", "Counselling meeting", "2026-10-06T10:00:00Z"),
    activity("a2", "meeting", "Counselling meeting", "2026-10-10T10:00:00Z"),
    activity("a3", "email", "Sent brochure", "2026-10-05T10:00:00Z"),
  ];
  globalThis.fetch = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
    const u = String(url);
    if (init?.method === "DELETE") return { ok: true, json: async () => ({ data: {} }) } as Response;
    if (u.endsWith("/activities")) return { ok: true, json: async () => ({ data: activities }) } as Response;
    return { ok: true, json: async () => ({ data: [] }) } as Response;
  }) as typeof fetch;
});
afterEach(cleanup);

function renderPanel(over: Partial<React.ComponentProps<typeof ActivitiesPanel>> = {}) {
  return render(
    <ActivitiesPanel
      leadId="l1"
      notes={[note("n2", "Second note", "2026-10-09T10:00:00Z"), note("n1", "First note", "2026-10-03T10:00:00Z")]}
      systemActivities={[]}
      teamMemberEmails={{}}
      teamMemberNames={{}}
      isAdmin
      canEdit
      canManageNotes
      onNotesChange={() => {}}
      checklists={[]}
      onChecklistsChange={() => {}}
      currentUserId="u1"
      industryId="real_estate"
      leadEmail="sita@x.com"
      leadFirstName="Sita"
      leadLastName="Rai"
      threads={[]}
      setThreads={() => {}}
      threadsLoading={false}
      {...over}
    />
  );
}


const deletes = () => (globalThis.fetch as unknown as { mock: { calls: unknown[][] } }).mock.calls.filter((c) => (c[1] as RequestInit | undefined)?.method === "DELETE");

describe("ActivitiesPanel delete-activity pop-up (EDGEX-200)", () => {
  it("Cancel does not delete; Confirm deletes once", async () => {
    renderPanel();
    fireEvent.click(screen.getByRole("button", { name: /^Meetings/ }));
    await screen.findByText("Counselling meeting");
    const del = () => {
      const card = screen.getByText("Counselling meeting").closest(".group") as HTMLElement;
      const buttons = within(card).getAllByRole("button");
      fireEvent.click(buttons[buttons.length - 1]);
    };
    del();
    await answerConfirm("cancel");
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(deletes()).toHaveLength(0);
    del();
    await answerConfirm("confirm");
    await waitFor(() => expect(deletes()).toHaveLength(1));
    expect(String(deletes()[0][0])).toContain("/api/v1/leads/l1/activities/a2");
  });
});
