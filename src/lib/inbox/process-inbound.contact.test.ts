import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("@/lib/logger", () => ({ logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() } }));
vi.mock("@/lib/supabase/server", () => ({ createServiceClient: vi.fn() }));
vi.mock("@/lib/notifications", () => ({ NotificationTypes: {}, upsertThreadNotification: vi.fn() }));
vi.mock("@/lib/inbox/inbound-recipients", () => ({ resolveInboundRecipients: vi.fn() }));
vi.mock("@/lib/inbox/ai-reply/dispatch", () => ({ dispatchVisitorTurn: vi.fn() }));
const { updateCallbackTaskContact } = vi.hoisted(() => ({ updateCallbackTaskContact: vi.fn().mockResolvedValue(true) }));
vi.mock("@/lib/inbox/ai-reply/callback-task", () => ({ updateCallbackTaskContact }));

import { refreshContactDetails, type ContactRow } from "./process-inbound";

function fakeDb(error: string | null = null) {
  const updates: Array<{ values: Record<string, unknown>; filters: Array<[string, unknown]> }> = [];
  const db = {
    from: () => {
      const rec = { values: {} as Record<string, unknown>, filters: [] as Array<[string, unknown]> };
      const b: Record<string, unknown> = {};
      b.update = (v: Record<string, unknown>) => ((rec.values = v), updates.push(rec), b);
      b.eq = (c: string, v: unknown) => (rec.filters.push([c, v]), b);
      b.then = (resolve: (v: unknown) => void) => resolve({ error: error ? { message: error } : null });
      return b;
    },
  };
  return { db: db as never, updates };
}
const payload = (over: Record<string, unknown> = {}) => ({ tenant_id: "t1", ...over }) as never;
const conv = (over: Partial<ContactRow> = {}): ContactRow => ({ id: "c1", contact_phone: null, contact_display_name: null, meta: null, ...over });

beforeEach(() => vi.clearAllMocks());

describe("refreshContactDetails: details the visitor shares after the first message", () => {
  it("fills in a missing phone, name and email from the newest message's sender, inside the tenant", async () => {
    const { db, updates } = fakeDb();
    await refreshContactDetails(db, payload({ contact_phone: "+9779800000000", contact_display_name: "Sneha", contact_email: "s@example.com" }), conv({ meta: { keep: 1 } }));
    expect(updates).toHaveLength(1);
    expect(updates[0].values).toEqual({ contact_phone: "+9779800000000", contact_display_name: "Sneha", meta: { keep: 1, contact_email: "s@example.com" } });
    expect(updates[0].filters).toEqual([["id", "c1"], ["tenant_id", "t1"]]);
  });
  it("never overwrites what is already on the conversation", async () => {
    const { db, updates } = fakeDb();
    await refreshContactDetails(db, payload({ contact_phone: "+1111111111", contact_display_name: "Other", contact_email: "o@example.com" }), conv({ contact_phone: "+9779800000000", contact_display_name: "Sneha", meta: { contact_email: "s@example.com" } }));
    expect(updates).toHaveLength(0);
    expect(updateCallbackTaskContact).not.toHaveBeenCalled();
  });
  it("a phone that arrives later refreshes the callback task with the new number", async () => {
    const { db } = fakeDb();
    await refreshContactDetails(db, payload({ contact_phone: "+9779800000000" }), conv({ contact_display_name: "Sneha", meta: { contact_email: "s@example.com" } }));
    expect(updateCallbackTaskContact).toHaveBeenCalledWith("t1", "c1", { name: "Sneha", phone: "+9779800000000", email: "s@example.com" });
  });
  it("a new name or email alone does not touch the task", async () => {
    const { db } = fakeDb();
    await refreshContactDetails(db, payload({ contact_display_name: "Sneha" }), conv());
    expect(updateCallbackTaskContact).not.toHaveBeenCalled();
  });
  it("nothing new means no update at all; blanks count as nothing", async () => {
    const { db, updates } = fakeDb();
    await refreshContactDetails(db, payload({ contact_phone: "  ", contact_display_name: "", contact_email: null }), conv());
    expect(updates).toHaveLength(0);
  });
  it("never throws: a database error is swallowed (the message is still processed)", async () => {
    const { db } = fakeDb("db down");
    await expect(refreshContactDetails(db, payload({ contact_phone: "+9779800000000" }), conv())).resolves.toBeUndefined();
    expect(updateCallbackTaskContact).not.toHaveBeenCalled();
  });
});
