// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, fireEvent, cleanup } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { CampaignsList } from "./campaigns-list";
import { manifest } from "../../../manifest";

vi.mock("next/link", () => ({ default: ({ children, prefetch, ...p }: React.ComponentProps<"a"> & { prefetch?: boolean }) => <a data-prefetch={String(prefetch)} {...p}>{children}</a> }));

const contest = (id: string, status: string) => ({ id, name: `Cup ${id}`, status, updated_at: "2026-03-01T00:00:00Z" });
const answers = (...list: { ok: boolean; data?: unknown }[]) => {
  const next = vi.fn();
  for (const a of list) next.mockResolvedValueOnce({ ok: a.ok, json: async () => ({ data: a.data }) });
  globalThis.fetch = next as typeof fetch;
};
afterEach(cleanup);

describe("Contests", () => {
  it("is called Contests in the menu", () => {
    expect(manifest.sidebar.find((i) => "href" in i && i.href === "/campaigns")).toMatchObject({ label: "Contests" });
  });

  it("shows each status in plain words", async () => {
    answers({ ok: true, data: [contest("a", "active"), contest("b", "final"), contest("c", "draft")] });
    render(<CampaignsList />);
    for (const word of ["Active", "Finished", "Draft"]) expect(await screen.findByText(word)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Open Cup a" })).toHaveAttribute("href", "/campaigns/a");
  });

  it("says when there are none", async () => {
    answers({ ok: true, data: [] });
    render(<CampaignsList />);
    expect(await screen.findByText("No contests yet")).toBeInTheDocument();
  });

  it("offers Try again when the list can't be read", async () => {
    answers({ ok: false }, { ok: true, data: [] });
    render(<CampaignsList />);
    fireEvent.click(await screen.findByRole("button", { name: "Try again" }));
    expect(await screen.findByText("No contests yet")).toBeInTheDocument();
  });
});
