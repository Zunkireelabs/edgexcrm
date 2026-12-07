// @vitest-environment jsdom

// EDGEX-211 step 1 (A5): an Overview with no activity shows the lead page's empty row, not an empty box.

import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));

import { ApplicationOverview } from "./application-overview";
import type { Application } from "@/types/database";

afterEach(cleanup);

const app = { id: "a1", university_name: "Arden", program_name: "MBA", intake_term: null, countries: [], application_deadline: null, offer_type: null, created_at: "2026-01-01T00:00:00Z" } as unknown as Application;
const base = { application: app, stage: null, tasks: [], documentCount: 0, assigneeId: null, currentUserId: "u1", memberNames: {}, goTab: vi.fn(), onAddTask: vi.fn(), onCompleteTask: vi.fn() };

describe("Overview > Activity", () => {
  it("no activity: one muted 'No activity yet' row", () => {
    render(<ApplicationOverview {...base} feed={[]} />);
    expect(screen.getByText("No activity yet")).toBeInTheDocument();
  });
  it("still loading: no empty message", () => {
    render(<ApplicationOverview {...base} feed={null} />);
    expect(screen.queryByText("No activity yet")).toBeNull();
  });
});
