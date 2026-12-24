// @vitest-environment jsdom

import { describe, it, expect, vi, afterEach } from "vitest";
import { render, cleanup } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { ConversationList } from "./ConversationList";

afterEach(cleanup);

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Row = Record<string, any>;
const row = (over: Row): Row => ({
  id: "c1", provider: "whatsapp", channel_id: "ch1", contact_display_name: "Ram", last_message_preview: "Hi",
  last_message_at: "2026-11-24T10:00:00Z", unread_count: 0, status: "open", assignee_type: "unassigned", assigned_to_user_id: null,
  lead_id: null, ...over,
});
const show = (rows: Row[]) =>
  render(
    <ConversationList
      conversations={rows} channels={[]} selectedId={null} onSelect={vi.fn()}
      filterStatus="open" filterAssignee="all" filterChannel="all"
      onFilterStatus={vi.fn()} onFilterAssignee={vi.fn()} onFilterChannel={vi.fn()} currentUserId="me"
    />,
  );

describe("ConversationList lead Stage tag (EDGEX-277)", () => {
  it("shows the Stage name, and 'Lead' when there is none; nothing for an unlinked chat", () => {
    const { container } = show([
      row({ id: "a", lead_id: "L1", linked: true, lead_stage: { name: "Qualified", slug: "qualified", color: null } }),
      row({ id: "b", lead_id: "L2", linked: true, lead_stage: { name: null, slug: null, color: null } }),
      row({ id: "c", lead_id: "L3", linked: true }),
      row({ id: "d" }),
    ]);
    const tags = Array.from(container.querySelectorAll("[data-lead-stage]"));
    expect(tags.map((t) => t.textContent)).toEqual(["Qualified", "Lead", "Lead"]);
    expect(tags[0]).toHaveAttribute("title", "Lead · Stage: Qualified");
    expect(container.querySelector('[data-conversation-row="d"] [data-lead-stage]')).toBeNull();
  });
  it("no longer shows the link icon", () => {
    const { container } = show([row({ lead_id: "L1", linked: true, lead_stage: { name: "Qualified", slug: "qualified", color: null } })]);
    expect(container.querySelector('[aria-label="Linked to lead"]')).toBeNull();
  });
});

describe("ConversationList preview line (EDGEX-278)", () => {
  it("empty or missing preview with a timestamp reads 'Attachment'; with no timestamp 'No messages yet'", () => {
    const { container } = show([
      row({ id: "a", last_message_preview: "" }),
      row({ id: "b", last_message_preview: null }),
      row({ id: "c", last_message_preview: null, last_message_at: null }),
      row({ id: "d", last_message_preview: "Photo" }),
    ]);
    const text = (id: string) => container.querySelector(`[data-conversation-row="${id}"]`)?.textContent ?? "";
    expect(text("a")).toContain("Attachment");
    expect(text("b")).toContain("Attachment");
    expect(text("c")).toContain("No messages yet");
    expect(text("d")).toContain("Photo");
  });
});
