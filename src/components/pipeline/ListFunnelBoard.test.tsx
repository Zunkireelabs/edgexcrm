// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import type { Lead, LeadList } from "@/types/database";

vi.mock("next/link", () => ({ default: ({ children, href }: { children: React.ReactNode; href: string }) => <a href={href}>{children}</a> }));

import { ListFunnelBoard } from "./ListFunnelBoard";
afterEach(cleanup);

const list = { id: "L1", name: "Prospects", color: "#2563eb" } as unknown as LeadList;
const lead = { id: "l1", first_name: "Sita", last_name: "Sharma", email: "sita@example.com", phone: "9800000000", assigned_to: "u1", status: "new", created_at: "2026-12-01T10:00:00Z" } as unknown as Lead;

describe("ListFunnelBoard cards and headers", () => {
  it("shows the column name and count, and the card shows name, details, assignee and date", () => {
    render(<ListFunnelBoard lists={[list]} leadsByListId={{ L1: [lead] }} memberNames={{ u1: "Rohan Karki" }} listCounts={{ L1: 1 }} listStatuses={{ L1: ["new", "won"] }} />);
    expect(screen.getByText("Prospects")).toBeTruthy();
    expect(screen.getByText("1 lead")).toBeTruthy();
    expect(screen.getByText("Sita Sharma")).toBeTruthy();
    expect(screen.getByText("sita@example.com")).toBeTruthy();
    expect(screen.getByText("9800000000")).toBeTruthy();
    expect(screen.getByText("Rohan Karki")).toBeTruthy();
    expect(screen.getByText(/2026|Dec/)).toBeTruthy();
    expect(screen.getByRole("link").getAttribute("href")).toBe("/leads/l1");
  });
  it("keeps the status filter behind the column menu, with no count box", () => {
    render(<ListFunnelBoard lists={[list]} leadsByListId={{ L1: [] }} memberNames={{}} listCounts={{ L1: 0 }} listStatuses={{ L1: ["new"] }} />);
    expect(screen.getByLabelText("Column menu: filter by status")).toBeTruthy();
    expect(screen.getByText("0 leads")).toBeTruthy();
    expect(screen.getByText("No leads")).toBeTruthy();
  });
});
