import { describe, it, expect, vi, beforeEach } from "vitest";

// Shared dispatch-loop side-effects (Round 1). The bar: email is best-effort
// (never throws), self-pings are suppressed, and the tenant-level gate is the
// only switch.

const createNotificationsExcept = vi.hoisted(() => vi.fn());
const sendTaskAssignedEmail = vi.hoisted(() => vi.fn(async () => ({ success: true })));
const sendTaskCompletedEmail = vi.hoisted(() => vi.fn(async () => ({ success: true })));
const sendTasksAssignedDigestEmail = vi.hoisted(() => vi.fn(async () => ({ success: true })));
const isTaskEmailEnabled = vi.hoisted(() => vi.fn(() => true));

vi.mock("@/lib/notifications", () => ({
  createNotificationsExcept,
  NotificationTypes: { TASK_COMPLETED: "task.completed", TASK_ASSIGNED: "task.assigned" },
}));
vi.mock("@/lib/email/send-task-assigned", () => ({
  sendTaskAssignedEmail,
  sendTaskCompletedEmail,
  sendTasksAssignedDigestEmail,
}));
vi.mock("@/lib/email/task-email-gate", () => ({ isTaskEmailEnabled }));

import { notifyTaskAssigned, notifyTaskCompleted, notifyTasksAssignedBatch } from "./dispatch-notify";

function ctx(overrides: Record<string, unknown> = {}) {
  return {
    db: {
      raw: () => ({
        auth: { admin: { getUserById: async () => ({ data: { user: { email: "doer@x.co" } } }) } },
        from: () => ({
          select: () => ({
            eq: () => ({ single: async () => ({ data: { name: "Zunkiree", primary_color: null } }) }),
          }),
        }),
      }),
    },
    log: { warn: vi.fn(), error: vi.fn() },
    tenantId: "tenant-A",
    actorUserId: "u-actor",
    actorEmail: "actor@x.co",
    industryId: "it_agency",
    ...overrides,
  } as never;
}

beforeEach(() => {
  createNotificationsExcept.mockClear();
  sendTaskAssignedEmail.mockClear();
  sendTaskCompletedEmail.mockClear();
  sendTasksAssignedDigestEmail.mockClear();
  isTaskEmailEnabled.mockReturnValue(true);
});

describe("notifyTaskCompleted", () => {
  it("writes the in-app notification and sends the completed email to the assigner", async () => {
    notifyTaskCompleted(ctx(), { taskId: "t1", taskTitle: "Ship", assignedById: "u-dispatch", projectId: "p1" });
    expect(createNotificationsExcept).toHaveBeenCalledWith("u-actor", [
      expect.objectContaining({ userId: "u-dispatch", type: "task.completed", link: "/tasks/t1" }),
    ]);
    await vi.waitFor(() => expect(sendTaskCompletedEmail).toHaveBeenCalled());
  });

  // Round 2 slice A gave every task a real address — /tasks/<id> now renders
  // for a project-less task too (docs/IT-AGENCY-ROUND2-TASK-OBJECT-BRIEF.md
  // §2), superseding the /home fallback Round 1 shipped (#526).
  it("links to /tasks/<id> even when there is no project", () => {
    notifyTaskCompleted(ctx(), { taskId: "t1", taskTitle: "Ship", assignedById: "u-dispatch", projectId: null });
    expect(createNotificationsExcept.mock.calls[0][1][0]).toMatchObject({ link: "/tasks/t1" });
  });

  it("does not email when the assigner is the actor (self-completion)", async () => {
    notifyTaskCompleted(ctx(), { taskId: "t1", taskTitle: "Ship", assignedById: "u-actor", projectId: "p1" });
    await new Promise((r) => setTimeout(r, 10));
    expect(sendTaskCompletedEmail).not.toHaveBeenCalled();
  });

  it("does not email when the tenant gate is off, but still writes the in-app notification", async () => {
    isTaskEmailEnabled.mockReturnValue(false);
    notifyTaskCompleted(ctx({ industryId: "education_consultancy" }), {
      taskId: "t1",
      taskTitle: "Ship",
      assignedById: "u-dispatch",
      projectId: "p1",
    });
    expect(createNotificationsExcept).toHaveBeenCalled();
    await new Promise((r) => setTimeout(r, 10));
    expect(sendTaskCompletedEmail).not.toHaveBeenCalled();
  });

  it("a throwing email sender never propagates", async () => {
    sendTaskCompletedEmail.mockRejectedValueOnce(new Error("resend down"));
    const c = ctx();
    expect(() =>
      notifyTaskCompleted(c, { taskId: "t1", taskTitle: "Ship", assignedById: "u-dispatch", projectId: "p1" }),
    ).not.toThrow();
    await vi.waitFor(() => expect((c as { log: { error: ReturnType<typeof vi.fn> } }).log.error).toHaveBeenCalled());
  });
});

describe("notifyTaskAssigned", () => {
  it("sends the assigned email to the new assignee", async () => {
    notifyTaskAssigned(ctx(), { taskId: "t1", taskTitle: "Ship", assigneeUserId: "u-new", taskPath: "/projects/p1" });
    await vi.waitFor(() => expect(sendTaskAssignedEmail).toHaveBeenCalled());
  });

  it("never emails the actor", async () => {
    notifyTaskAssigned(ctx(), { taskId: "t1", taskTitle: "Ship", assigneeUserId: "u-actor", taskPath: "/tasks" });
    await new Promise((r) => setTimeout(r, 10));
    expect(sendTaskAssignedEmail).not.toHaveBeenCalled();
  });
});

describe("notifyTasksAssignedBatch", () => {
  it("sends exactly ONE digest email for the whole batch, not one per title", async () => {
    notifyTasksAssignedBatch(ctx(), {
      assigneeUserId: "u-new",
      titles: ["Call vendor", "Send invoice", "Book flights"],
      link: "/home",
    });
    await vi.waitFor(() => expect(sendTasksAssignedDigestEmail).toHaveBeenCalledTimes(1));
    const [params] = sendTasksAssignedDigestEmail.mock.calls[0] as unknown as [{ titles: string[]; link: string }];
    expect(params.titles).toEqual(["Call vendor", "Send invoice", "Book flights"]);
    expect(sendTaskAssignedEmail).not.toHaveBeenCalled();
  });

  it("never emails the actor (self-assigned batch)", async () => {
    notifyTasksAssignedBatch(ctx(), { assigneeUserId: "u-actor", titles: ["Solo task"], link: "/home" });
    await new Promise((r) => setTimeout(r, 10));
    expect(sendTasksAssignedDigestEmail).not.toHaveBeenCalled();
  });

  it("respects the tenant email gate", async () => {
    isTaskEmailEnabled.mockReturnValue(false);
    notifyTasksAssignedBatch(ctx(), { assigneeUserId: "u-new", titles: ["Task"], link: "/home" });
    await new Promise((r) => setTimeout(r, 10));
    expect(sendTasksAssignedDigestEmail).not.toHaveBeenCalled();
  });

  it("a throwing digest sender never propagates", async () => {
    sendTasksAssignedDigestEmail.mockRejectedValueOnce(new Error("resend down"));
    const c = ctx();
    expect(() =>
      notifyTasksAssignedBatch(c, { assigneeUserId: "u-new", titles: ["Task"], link: "/home" }),
    ).not.toThrow();
    await vi.waitFor(() => expect((c as { log: { error: ReturnType<typeof vi.fn> } }).log.error).toHaveBeenCalled());
  });
});

describe("EDGEX-307: masking", () => {
  const masked = () =>
    ctx({
      db: {
        raw: () => ({
          auth: { admin: { getUserById: async () => ({ data: { user: { email: "doer@x.co" } } }) } },
          from: () => ({
            select: () => ({
              eq: () => ({
                single: async () => ({ data: { name: "Zunkiree", primary_color: null } }),
                maybeSingle: async () => ({ data: { inbox_mask_contacts: true }, error: null }),
              }),
            }),
          }),
        }),
      },
    });

  it("no task email shows a number from the title, single or batch", async () => {
    notifyTaskAssigned(masked(), { taskId: "t1", taskTitle: "Call back 9741234276", assigneeUserId: "u-other", taskPath: "/tasks/t1" });
    notifyTasksAssignedBatch(masked(), { assigneeUserId: "u-other", titles: ["Call back 9741234276"], link: "/tasks" });
    await vi.waitFor(() => expect(sendTasksAssignedDigestEmail).toHaveBeenCalled());
    await vi.waitFor(() => expect(sendTaskAssignedEmail).toHaveBeenCalled());
    expect(sendTaskAssignedEmail).toHaveBeenCalledWith(expect.objectContaining({ taskTitle: "Call back 97•• ••• 276" }));
    expect(sendTasksAssignedDigestEmail).toHaveBeenCalledWith(expect.objectContaining({ titles: ["Call back 97•• ••• 276"] }));
  });
});
