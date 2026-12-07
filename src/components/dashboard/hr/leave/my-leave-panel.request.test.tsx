// @vitest-environment jsdom
// EDGEX-203: Request leave opens as a centred dialog (was a side sheet). Same form, same POST body, same toast.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { LeaveWorkspace } from "./leave-workspace";

class RO { observe() {} unobserve() {} disconnect() {} }
(globalThis as unknown as { ResizeObserver: typeof RO }).ResizeObserver = RO;
Element.prototype.scrollIntoView = () => {};
Element.prototype.hasPointerCapture = () => false;
Element.prototype.releasePointerCapture = () => {};

const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock("sonner", () => ({ toast }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn(), replace: vi.fn() }), usePathname: () => "/x", useSearchParams: () => new URLSearchParams() }));

let fetchMock: ReturnType<typeof vi.fn>;
beforeEach(() => {
  toast.success.mockClear(); toast.error.mockClear();
  fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    const u = String(url);
    if (init?.method === "POST") return { ok: true, status: 201, json: async () => ({ data: { total_days: 2 } }) } as Response;
    if (u.includes("/leave/balances")) return { ok: true, status: 200, json: async () => ({ data: [{ leave_type_id: "lt1", name: "Annual leave", balance: 10, allow_half_day: false }] }) } as Response;
    return { ok: true, status: 200, json: async () => ({ data: [] }) } as Response;
  });
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const posts = () => fetchMock.mock.calls.filter(([, init]) => init?.method === "POST");
async function open() {
  render(<LeaveWorkspace canManageHR={false} isManager={false} currentUserId="u1" />);
  fireEvent.click(await screen.findByRole("button", { name: /Request leave/ }));
  return screen.findByRole("dialog");
}

describe("Request leave dialog (EDGEX-203)", () => {
  it("opens as a dialog with the same fields; Submit is disabled until the form is filled", async () => {
    await open();
    expect(screen.getByRole("heading", { name: "Request leave" })).toBeInTheDocument();
    expect(screen.getByLabelText("Start date")).toBeInTheDocument();
    expect(screen.getByLabelText("End date")).toBeInTheDocument();
    expect(screen.getByLabelText(/Reason/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Submit request" })).toBeDisabled();
  });

  it("Cancel closes without a request", async () => {
    await open();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(posts()).toHaveLength(0);
  });

  it("submit sends the same POST body, toasts the days and closes", async () => {
    await open();
    fireEvent.keyDown(screen.getByRole("combobox"), { key: "Enter" });
    fireEvent.click(await screen.findByRole("option", { name: /Annual leave/ }));
    fireEvent.change(screen.getByLabelText("Start date"), { target: { value: "2026-03-02" } });
    fireEvent.change(screen.getByLabelText("End date"), { target: { value: "2026-03-03" } });
    fireEvent.change(screen.getByLabelText(/Reason/), { target: { value: " trip " } });
    fireEvent.click(screen.getByRole("button", { name: "Submit request" }));
    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(posts()[0][0]).toBe("/api/v1/leave/requests");
    expect(JSON.parse(posts()[0][1].body)).toEqual({ leave_type_id: "lt1", start_date: "2026-03-02", end_date: "2026-03-03", start_half: false, end_half: false, reason: "trip" });
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Leave requested — 2 days"));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });
});
