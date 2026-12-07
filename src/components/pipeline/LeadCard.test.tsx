// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";
import type { PipelineLead } from "@/types/database";

vi.mock("./MoveToPipelineModal", () => ({ MoveToPipelineModal: () => null }));
vi.mock("next/link", () => ({ default: ({ children, href }: { children: React.ReactNode; href: string }) => <a href={href}>{children}</a> }));

import { LeadCard } from "./LeadCard";

const lead = (over: Partial<PipelineLead>) =>
  ({
    id: "l1",
    first_name: "Alexandria",
    last_name: "Montgomery",
    email: "a@example.com",
    phone: null,
    country: null,
    assigned_to: "u1",
    ai_priority: null,
    file_urls: {},
    stage_changed_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
    ...over,
  }) as unknown as PipelineLead;

afterEach(cleanup);

describe("LeadCard assignee avatar", () => {
  it("assigned with a name: shows the assignee's initials, not the lead's", () => {
    render(<LeadCard lead={lead({})} disabled assigneeName="Priya Sharma" />);
    expect(screen.getAllByText("PS")).toHaveLength(2); // row avatar + footer avatar
    expect(screen.queryByText("AM")).toBeNull();
    expect(screen.getByText("Priya Sharma")).toBeTruthy();
  });

  it("one-word assignee name: one letter", () => {
    render(<LeadCard lead={lead({})} disabled assigneeName="priya" />);
    expect(screen.getAllByText("P")).toHaveLength(2);
  });

  it("assigned with no name: shows the icon, no letters", () => {
    const { container } = render(<LeadCard lead={lead({})} disabled />);
    expect(screen.getByText("Assigned")).toBeTruthy();
    expect(screen.queryByText("AM")).toBeNull();
    expect(container.querySelectorAll("span.rounded-full svg").length).toBe(2);
  });

  it("unassigned: shows Unassigned and the icon", () => {
    const { container } = render(<LeadCard lead={lead({ assigned_to: null })} disabled />);
    expect(screen.getByText("Unassigned")).toBeTruthy();
    expect(container.querySelectorAll("span.rounded-full svg").length).toBe(2);
  });
});
