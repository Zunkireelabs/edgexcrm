import { describe, it, expect } from "vitest";
import { conversationGroup, groupConversations } from "./group-conversations";

type Row = Record<string, unknown>;
const NEEDS_HUMAN = { needs_human: { at: "2026-12-08T10:00:00Z", reason: "asked_for_person" } };
const web = (over: Row): Row => ({ id: "w", provider: "chatwoot", assignee_type: "unassigned", assigned_to_user_id: null, ai_autonomy: "off", meta: {}, ...over });
const wa = (over: Row): Row => ({ id: "x", provider: "whatsapp", assignee_type: "unassigned", assigned_to_user_id: null, meta: {}, ...over });

describe("conversationGroup: website chats (claim channel)", () => {
  it("no owner + needs a human → Needs you (even while the AI is on)", () => {
    expect(conversationGroup(web({ meta: NEEDS_HUMAN }), "me")).toBe("needs_you");
    expect(conversationGroup(web({ meta: NEEDS_HUMAN, ai_autonomy: "autonomous" }), "me")).toBe("needs_you");
  });
  it("no owner + AI not replying → Needs you (waiting to accept)", () => {
    expect(conversationGroup(web({}), "me")).toBe("needs_you");
    expect(conversationGroup(web({ ai_autonomy: "draft" }), "me")).toBe("needs_you");
  });
  it("owned by me → You're handling; by someone else → Teammates handling", () => {
    expect(conversationGroup(web({ assignee_type: "human", assigned_to_user_id: "me" }), "me")).toBe("yours");
    expect(conversationGroup(web({ assignee_type: "human", assigned_to_user_id: "bijay" }), "me")).toBe("teammates");
  });
  it("no owner, AI autonomous, not needs-human → AI replying", () => {
    expect(conversationGroup(web({ ai_autonomy: "autonomous" }), "me")).toBe("ai");
  });
  it("a human assignee whose user was deleted counts as nobody (same as the tags)", () => {
    expect(conversationGroup(web({ assignee_type: "human", assigned_to_user_id: null }), "me")).toBe("needs_you");
  });
});

describe("conversationGroup: other channels", () => {
  it("assigned to me → You're handling; to another user → Teammates handling", () => {
    expect(conversationGroup(wa({ assigned_to_user_id: "me", assignee_type: "human" }), "me")).toBe("yours");
    expect(conversationGroup(wa({ assigned_to_user_id: "bijay", assignee_type: "human" }), "me")).toBe("teammates");
  });
  it("unassigned → Other (never Needs you or AI replying)", () => {
    expect(conversationGroup(wa({}), "me")).toBe("other");
    expect(conversationGroup(wa({ ai_autonomy: "autonomous", meta: NEEDS_HUMAN }), "me")).toBe("other");
  });
});

describe("groupConversations", () => {
  it("returns groups in the fixed order and leaves empty ones out", () => {
    const rows = [
      wa({ id: "other1" }),
      web({ id: "ai1", ai_autonomy: "autonomous" }),
      web({ id: "mine1", assignee_type: "human", assigned_to_user_id: "me" }),
      web({ id: "wait1" }),
    ];
    const groups = groupConversations(rows, "me");
    expect(groups.map((g) => g.title)).toEqual(["Needs you", "You're handling", "AI replying", "Other"]);
    expect(groups.map((g) => g.rows.map((r) => r.id))).toEqual([["wait1"], ["mine1"], ["ai1"], ["other1"]]);
  });

  it("inside Needs you, needs-a-human chats come first; otherwise server order is kept", () => {
    const rows = [web({ id: "wait1" }), web({ id: "human1", meta: NEEDS_HUMAN }), web({ id: "wait2" }), web({ id: "human2", meta: NEEDS_HUMAN })];
    expect(groupConversations(rows, "me")[0].rows.map((r) => r.id)).toEqual(["human1", "human2", "wait1", "wait2"]);
  });

  it("keeps server order inside every other group", () => {
    const rows = [wa({ id: "b", assigned_to_user_id: "me" }), web({ id: "a", assignee_type: "human", assigned_to_user_id: "me" }), wa({ id: "c", assigned_to_user_id: "me" })];
    expect(groupConversations(rows, "me")).toEqual([{ key: "yours", title: "You're handling", rows }]);
  });

  it("no rows → no groups", () => {
    expect(groupConversations([], "me")).toEqual([]);
  });
});
