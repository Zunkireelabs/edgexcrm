import { describe, it, expect, vi, beforeEach } from "vitest";

const m = vi.hoisted(() => ({
  assign: vi.fn(), audit: vi.fn(), event: vi.fn(), notify: vi.fn(), admins: vi.fn(), forward: vi.fn(), email: vi.fn(),
}));
vi.mock("@/industries/education-consultancy/features/home/server/assignment/request", () => ({ requestSmartAssignment: m.assign }));
vi.mock("@/lib/api/audit", () => ({ createAuditLog: m.audit, emitEvent: m.event }));
vi.mock("@/lib/notifications", () => ({ upsertThreadNotification: m.notify, getTenantAdminRecipients: m.admins, NotificationTypes: { LEAD_CREATED: "lead_created" } }));
vi.mock("@/lib/email/email-forward", () => ({ processEmailForwardRules: m.forward }));
vi.mock("@/lib/email/notify", () => ({ dispatchNotificationEmail: m.email, newLeadEvent: { id: "new_lead" } }));
vi.mock("@/lib/leads/assign-display-ids", () => ({ assignDisplayIds: vi.fn(async () => {}) }));
vi.mock("@/industries/_shared/features/outreach/lib/stage-auto-enroll", () => ({ onLeadsEnteredStageSafe: vi.fn(async () => {}) }));

import { runNewLeadSideEffects, type NewLeadSideEffects } from "./new-lead-side-effects";

const base = (over: Partial<NewLeadSideEffects> = {}): NewLeadSideEffects => ({
  tenantId: "t1", leadId: "l1", assignedTo: null, firstName: "Asha", lastName: "Rai", email: null, phone: "+977", stageId: "s1", listId: "list1",
  source: "Website / Chat", audit: { changes: { source: { old: null, new: "website_chat" } } }, eventPayload: { source: "website_chat" }, log: { error: vi.fn() }, ...over,
});

beforeEach(() => {
  vi.clearAllMocks();
  m.assign.mockResolvedValue(undefined); m.audit.mockResolvedValue(undefined); m.event.mockResolvedValue(undefined);
  m.admins.mockResolvedValue(["a1", "a2"]); m.notify.mockResolvedValue(undefined); m.forward.mockResolvedValue(undefined); m.email.mockResolvedValue(undefined);
});

describe("runNewLeadSideEffects", () => {
  it("runs assignment, audit, event, one notification per admin, email rules and the new-lead email", async () => {
    runNewLeadSideEffects({} as never, base());
    await vi.waitFor(() => expect(m.notify).toHaveBeenCalledTimes(2));
    expect(m.assign).toHaveBeenCalledWith({ tenantId: "t1", leadId: "l1", assignedTo: null });
    expect(m.audit).toHaveBeenCalledWith(expect.objectContaining({ tenantId: "t1", action: "lead.created", entityId: "l1" }));
    expect(m.event).toHaveBeenCalledWith(expect.objectContaining({ type: "lead.created", entityId: "l1" }));
    expect(m.notify).toHaveBeenCalledWith(expect.objectContaining({ userId: "a1", title: "New lead", message: "Asha Rai", link: "/leads/l1" }));
    expect(m.forward).toHaveBeenCalledWith(expect.objectContaining({ tenantId: "t1", newStageId: "s1" }));
    expect(m.email).toHaveBeenCalledWith({ id: "new_lead" }, expect.objectContaining({ tenantId: "t1", leadId: "l1", source: "Website / Chat", listId: "list1" }));
  });

  it("skips the audit row when asked, and a failing step never throws", async () => {
    m.forward.mockRejectedValue(new Error("smtp"));
    m.admins.mockRejectedValue(new Error("db"));
    const log = { error: vi.fn() };
    expect(() => runNewLeadSideEffects({} as never, base({ audit: { skip: true, changes: {} }, log }))).not.toThrow();
    await vi.waitFor(() => expect(log.error).toHaveBeenCalled());
    expect(m.audit).not.toHaveBeenCalled();
  });
});
