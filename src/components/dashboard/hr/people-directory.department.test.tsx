// @vitest-environment jsdom
// EDGEX-203: "New department" opens as a centred dialog (was a side sheet). Same create call, same toasts.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { PeopleDirectory } from "./people-directory";

class RO { observe() {} unobserve() {} disconnect() {} }
(globalThis as unknown as { ResizeObserver: typeof RO }).ResizeObserver = RO;
Element.prototype.scrollIntoView = () => {};

const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock("sonner", () => ({ toast }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn(), replace: vi.fn() }), usePathname: () => "/x", useSearchParams: () => new URLSearchParams() }));

let fetchMock: ReturnType<typeof vi.fn>;
beforeEach(() => {
  toast.success.mockClear(); toast.error.mockClear();
  fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    if (init?.method === "POST") return { ok: true, status: 201, json: async () => ({ data: { id: "d1", name: "Engineering" } }) } as Response;
    return { ok: true, status: 200, json: async () => ({ data: [] }) } as Response;
  });
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const posts = () => fetchMock.mock.calls.filter(([, init]) => init?.method === "POST");
async function open() {
  render(<PeopleDirectory canManageHR currentUserId="u1" />);
  fireEvent.click(await screen.findByRole("button", { name: /New department/ }));
  return screen.findByRole("dialog");
}

describe("New department dialog (EDGEX-203)", () => {
  it("opens as a dialog", async () => {
    await open();
    expect(screen.getByRole("heading", { name: "New department" })).toBeInTheDocument();
    expect(screen.getByLabelText("Name")).toBeInTheDocument();
  });

  it("Create sends the same POST body, toasts and closes", async () => {
    await open();
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: " Engineering " } });
    fireEvent.click(screen.getByRole("button", { name: "Create" }));
    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(posts()[0][0]).toBe("/api/v1/departments");
    expect(JSON.parse(posts()[0][1].body)).toEqual({ name: "Engineering" });
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Department created"));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("Cancel closes without a create call", async () => {
    await open();
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "X" } });
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(posts()).toHaveLength(0);
  });
});
