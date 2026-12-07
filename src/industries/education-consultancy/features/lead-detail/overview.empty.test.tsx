// @vitest-environment jsdom
// EDGEX-211 step 1b: the lead Overview with no activity shows the same "No activity yet" row as the application page.
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock("./orca-brief", () => ({ OrcaBrief: () => null }));

import { Overview, type OverviewProps } from "./overview";
import type { Lead } from "@/types/database";

afterEach(cleanup);

const base = {
  lead: { id: "l1", first_name: "A", last_name: "B", tags: [] } as unknown as Lead, data: null, aiEnabled: false, currentUserId: "u1", memberNames: {}, stages: [], leadLists: [],
  followUpStaleDays: 7, tasks: [], noteCount: 0, latestNote: null, isAdmin: false, applicationsTabOpen: false,
  goTab: vi.fn(), onAddTask: vi.fn(), onCompleteTask: vi.fn(), onMerged: vi.fn(),
} as unknown as OverviewProps;

describe("lead Overview > Activity", () => {
  it("no rows: 'No activity yet'", () => {
    render(<Overview {...base} feed={[]} />);
    expect(screen.getByText("No activity yet")).toBeInTheDocument();
  });
  it("still loading: no empty message", () => {
    render(<Overview {...base} feed={null} />);
    expect(screen.queryByText("No activity yet")).toBeNull();
  });
});
