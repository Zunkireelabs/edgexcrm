// @vitest-environment jsdom
//
// EDGEX-246: the @mention box never fails silently. A failed people list shows a hint under the box;
// an empty list says "No one to mention" when @ is typed; a normal list opens the picker as before.
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, cleanup, fireEvent } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }) }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

import { NotesTab } from "./notes-tab";

afterEach(cleanup);

const mockPeople = (res: { ok: boolean; data?: unknown } | "network-error") => {
  globalThis.fetch = vi.fn(async () => {
    if (res === "network-error") throw new Error("offline");
    return { ok: res.ok, status: res.ok ? 200 : 404, json: async () => ({ data: res.data }) } as Response;
  }) as typeof fetch;
};

const renderTab = () => render(<NotesTab leadId="l1" notes={[]} onNotesChange={() => {}} currentUserId="u1" />);

const typeAt = () => {
  const box = screen.getByPlaceholderText(/Add a note/);
  fireEvent.change(box, { target: { value: "@", selectionStart: 1 } });
};

describe("NotesTab — @mention hints", () => {
  it.each([
    ["the server refuses (e.g. 404)", { ok: false }],
    ["the network fails", "network-error" as const],
  ])("shows \"Couldn't load people to mention\" when %s", async (_label, res) => {
    mockPeople(res);
    renderTab();
    expect(await screen.findByText(/Couldn't load people to mention/)).toBeInTheDocument();
    expect(screen.queryByText(/Type @ to mention/)).toBeNull();
  });

  it("an empty list says \"No one to mention\" when @ is typed", async () => {
    mockPeople({ ok: true, data: [] });
    renderTab();
    await screen.findByText(/Type @ to mention/);
    typeAt();
    expect(await screen.findByText("No one to mention")).toBeInTheDocument();
  });

  it("a normal list opens the picker with the people, and no hint", async () => {
    mockPeople({ ok: true, data: [{ user_id: "u2", name: "Kamana", email: "k@x.com" }] });
    renderTab();
    typeAt(); // the picker fills in as soon as the list arrives
    expect(await screen.findByText("Kamana")).toBeInTheDocument();
    expect(screen.queryByText("No one to mention")).toBeNull();
    expect(screen.queryByText(/Couldn't load people/)).toBeNull();
  });
});
