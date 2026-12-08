// @vitest-environment jsdom
//
// EDGEX-183: the Application page's middle column reuses the lead page's components: the same tab bar, Highlights /
// Overview, Activity tab, and the student's Emails / Calls / Meetings panel (recorded on the LEAD, application.lead_id).
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, cleanup, waitFor, within } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";

const { panelProps, threadsFor } = vi.hoisted(() => ({ panelProps: vi.fn(), threadsFor: vi.fn() }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() } }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }), useSearchParams: () => new URLSearchParams() }));
vi.mock("../../applicant-documents/upload-document", () => ({ uploadApplicantDocument: vi.fn() }));
vi.mock("@/industries/_shared/features/email/hooks/use-email-threads", () => ({
  useEmailThreads: (leadId: string) => { threadsFor(leadId); return { threads: [], setThreads: vi.fn() }; },
}));
vi.mock("@/components/dashboard/lead/activities/activities-panel", async () => {
  const React = await import("react");
  return {
    ActivitiesPanel: React.forwardRef(function ActivitiesPanelStub(p: Record<string, unknown>) {
      panelProps(p);
      return <div data-testid="student-panel">{String(p.forcedTab)} for {String(p.leadId)}</div>;
    }),
  };
});
vi.mock("@/components/dashboard/lead/activities/log-activity-modal", () => ({ LogActivityModal: () => null }));

import { ApplicationTabs } from "./application-tabs";
import type { Application, ApplicationStage, Lead } from "@/types/database";
import type { LeadActivity } from "@/lib/supabase/queries";

const APP = "app-1";
const LEAD = "lead-9";
const stage = { id: "s1", name: "Applied", slug: "applied", color: "#123456", position: 1, terminal_type: null } as unknown as ApplicationStage;
const application = {
  id: APP, lead_id: LEAD, stage_id: "s1", university_name: "Arden University", program_name: "MBA", intake_term: "September 2027",
  countries: ["UK"], application_deadline: null, offer_type: null, created_at: "2026-10-01T00:00:00Z", updated_at: "2026-10-02T00:00:00Z", assigned_to: null,
} as unknown as Application;
const lead = { id: LEAD, email: "asha@x.com", first_name: "Asha", last_name: "K", assigned_to: "u2" } as unknown as Lead;
const timeline = [
  { id: "a1", action: "application.created", entity_type: "application", changes: {}, user_id: "u1", created_at: "2026-10-01T00:00:00Z" },
  { id: "a2", action: "application.stage_changed", entity_type: "application", changes: { patch: { old: null, new: { status: "applied" } } }, user_id: "u1", created_at: "2026-10-03T00:00:00Z" },
] as unknown as LeadActivity[];

beforeEach(() => {
  panelProps.mockClear(); threadsFor.mockClear();
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    if (String(url).endsWith("/documents")) return { ok: true, status: 200, json: async () => ({ data: { documents: [
      { id: "d1", name: "Offer", document_type: "offer_letter", application_id: APP, mime_type: "application/pdf", file_size: 1, original_filename: "o.pdf", uploaded_by: "u1", created_at: "2026-10-05T00:00:00Z" },
    ] } }) };
    return { ok: true, status: 200, json: async () => ({ data: [] }) };
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const renderTabs = () =>
  render(
    <ApplicationTabs
      applicationId={APP} timeline={timeline} teamMemberEmails={{ u1: "u1@x.com" }} teamMemberNames={{ u1: "Uma", u2: "Dev" }} currentUserId="u9"
      leadId={LEAD} canAttach offerType={null} isAdmin application={application} stage={stage} lead={lead} assigneeId="u2" canEdit
    />,
  );


// EDGEX-216 item 4: the Application page shows Overview · Activity · Tasks · Notes, the rest sits under "+4 more".
const openMore = async () => {
  fireEvent.pointerDown(await screen.findByRole("button", { name: /more tabs$/ }), { button: 0, ctrlKey: false });
  return screen.findAllByRole("menuitem");
};
const openTab = async (name: string) => {
  const items = await openMore();
  fireEvent.click(items.find((i) => (i.textContent ?? "").startsWith(name))!);
};

describe("Application page tabs reuse the lead page", () => {
  it("uses the lead page's tab bar: Overview · Activity · Tasks · Notes, then '+4 more' with every other old tab", async () => {
    renderTabs();
    const tabs = screen.getAllByRole("tab").map((t) => t.textContent ?? "");
    expect(tabs.map((t) => t.replace(/\d+$/, ""))).toEqual(["Overview", "Activity", "Tasks", "Notes"]);
    expect(screen.getByRole("tab", { name: /^Overview/ })).toHaveAttribute("aria-selected", "true");
    const more = (await openMore()).map((i) => (i.textContent ?? "").replace(/\d+$/, ""));
    expect(more).toEqual(["Emails", "Documents", "Calls", "Meetings"]);
  });

  it("A4 (EDGEX-211): counts follow the lead page's rule: a loaded zero shows as 0, like Tasks 0 / Notes 0", async () => {
    renderTabs();
    const label = (name: string) => screen.getAllByRole("tab").find((t) => (t.textContent ?? "").startsWith(name))?.textContent ?? "";
    expect(label("Activity")).toBe("Activity2"); // the two audit rows
    await waitFor(() => expect(label("Tasks")).toBe("Tasks0"));
    await waitFor(() => expect(label("Notes")).toBe("Notes0"));
    await waitFor(async () => {
      const items = (await openMore()).map((i) => i.textContent ?? "");
      expect(items).toContain("Documents1");
      expect(items).toContain("Emails"); // like the lead page: unread count only
    });
  });

  it("the Earlier note (saved on the application) is pinned first in Notes and counted", async () => {
    render(
      <ApplicationTabs
        applicationId={APP} timeline={timeline} teamMemberEmails={{}} currentUserId="u9" leadId={LEAD} application={{ ...application, notes: "Old line one\nOld line two" } as never}
        stage={stage} lead={lead} canEdit onEditApplication={vi.fn()}
      />,
    );
    await waitFor(() => expect(screen.getByRole("tab", { name: /^Notes/ }).textContent).toBe("Notes1"));
    fireEvent.click(screen.getByRole("tab", { name: /^Notes/ }));
    const pinned = await screen.findByTestId("earlier-note");
    expect(pinned).toHaveTextContent("Earlier note");
    expect(pinned).toHaveTextContent("saved on the application");
    expect(within(pinned).getByText(/Old line one/).className).toContain("whitespace-pre-wrap");
    expect(screen.queryByText("No notes yet")).toBeNull();
  });

  it("Overview shows Highlights cards filled with the APPLICATION's data and an Activity section", async () => {
    renderTabs();
    const panel = within(screen.getByRole("tabpanel"));
    expect(panel.getByText("Highlights")).toBeInTheDocument();
    for (const label of ["Stage · status", "Next step", "Last touch", "Assignee", "Agent", "Documents"]) {
      expect(panel.getByText(label)).toBeInTheDocument();
    }
    expect(panel.getByText("Applied")).toBeInTheDocument();           // the application's stage
    // EDGEX-216: "Plan" became "Agent" (the header already shows university, program, intake and country).
    expect(panel.queryByText("Plan")).toBeNull();
    expect(panel.queryByText("Arden University")).toBeNull();
    expect(panel.getByText("No agent")).toBeInTheDocument();
    expect(panel.getByText("Dev")).toBeInTheDocument();                // assignee (the student's, as the application has none)
    await waitFor(() => expect(panel.getByText("1 file")).toBeInTheDocument()); // documents on THIS application
    expect(panel.getByText("Activity")).toBeInTheDocument();
  });

  it("Activity tab uses the lead page's feed with filter chips, built from the application's own audit trail", () => {
    renderTabs();
    fireEvent.click(screen.getByRole("tab", { name: /^Activity/ }));
    expect(screen.getByRole("group", { name: "Filter activity" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Log activity/ })).toBeInTheDocument();
    expect(screen.getByText(/application created/i)).toBeInTheDocument();
  });

  it("Emails tab opens the lead's email panel for THIS application's student (emails are recorded on the lead)", async () => {
    renderTabs();
    await openTab("Emails");
    expect(within(screen.getByTestId("student-panel")).getByText(`emails for ${LEAD}`)).toBeInTheDocument();
    const props = panelProps.mock.calls.at(-1)![0] as Record<string, unknown>;
    expect(props.leadId).toBe(LEAD);          // threads, composer and the Attach picker (the lead's documents) all key off this id
    expect(props.forcedTab).toBe("emails");
    expect(props.leadEmail).toBe("asha@x.com");
    expect(threadsFor).toHaveBeenCalledWith(LEAD);
  });

  it("Calls and Meetings use the same student panel", async () => {
    renderTabs();
    await openTab("Calls");
    expect(screen.getByText(`calls for ${LEAD}`)).toBeInTheDocument();
    await openTab("Meetings");
    expect(screen.getByText(`meetings for ${LEAD}`)).toBeInTheDocument();
  });

  it("the student card's Note / Task requests open that tab and focus its add box (EDGEX-193)", async () => {
    const props = {
      applicationId: APP, timeline, teamMemberEmails: { u1: "u1@x.com" }, teamMemberNames: { u1: "Uma" }, currentUserId: "u9",
      leadId: LEAD, canAttach: true, offerType: null, isAdmin: true, application, stage, lead, assigneeId: "u2", canEdit: true,
    };
    const { rerender } = render(<ApplicationTabs {...props} request={null} />);
    rerender(<ApplicationTabs {...props} request={{ kind: "note", nonce: 1 }} />);
    await waitFor(() => expect(screen.getByPlaceholderText("Add a note...")).toHaveFocus());
    rerender(<ApplicationTabs {...props} request={{ kind: "task", nonce: 2 }} />);
    await waitFor(() => expect(screen.getByLabelText("Add a task")).toHaveFocus());
  });
});
