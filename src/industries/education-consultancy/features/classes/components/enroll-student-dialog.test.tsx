// @vitest-environment jsdom
// EDGEX-203: Enroll student opens as a centred dialog (was a side sheet). Same fields, same enroll call, same toasts.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, cleanup, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";

class RO { observe() {} unobserve() {} disconnect() {} }
(globalThis as unknown as { ResizeObserver: typeof RO }).ResizeObserver = RO;
Element.prototype.scrollIntoView = () => {};

const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock("sonner", () => ({ toast }));

import { EnrollStudentDialog } from "./enroll-student-dialog";

const LEAD = { id: "lead-1", first_name: "Ci", last_name: "Row", email: "ci@x.com" };
let fetchMock: ReturnType<typeof vi.fn>;
beforeEach(() => {
  toast.success.mockClear(); toast.error.mockClear();
  fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    if (String(url).startsWith("/api/v1/leads?search=")) return { ok: true, status: 200, json: async () => ({ data: [LEAD] }) };
    if (init?.method === "POST") return { ok: true, status: 201, json: async () => ({ data: {} }) };
    return { ok: true, status: 200, json: async () => ({ data: {} }) };
  });
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const posts = () => fetchMock.mock.calls.filter(([, init]) => init?.method === "POST");
function setup() {
  const onOpenChange = vi.fn(); const onSuccess = vi.fn();
  render(<EnrollStudentDialog open onOpenChange={onOpenChange} classes={[{ id: "c1", name: "IELTS", default_fee: 100 }]} onSuccess={onSuccess} />);
  return { onOpenChange, onSuccess };
}
const pickStudent = async () => {
  fireEvent.change(screen.getByPlaceholderText("Search by name or email..."), { target: { value: "Ci" } });
  fireEvent.click(await screen.findByRole("button", { name: /Ci Row/ }, { timeout: 2000 }));
};

describe("EnrollStudentDialog (EDGEX-203)", () => {
  it("opens as a dialog; Enroll is disabled until a student is picked", async () => {
    setup();
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Enroll student" })).toBeInTheDocument();
    const enroll = screen.getByRole("button", { name: /Enroll student/ });
    expect(enroll).toBeDisabled();
    await pickStudent();
    expect(enroll).toBeEnabled();
  });

  it("sends the same enroll call as before, toasts and closes", async () => {
    const { onOpenChange, onSuccess } = setup();
    await pickStudent();
    fireEvent.change(screen.getByPlaceholderText("Optional notes"), { target: { value: " hello " } });
    fireEvent.click(screen.getByRole("button", { name: /Enroll student/ }));
    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(posts()[0][0]).toBe("/api/v1/class-enrollments");
    expect(JSON.parse(posts()[0][1].body)).toEqual({ lead_id: "lead-1", class_id: "c1", enrollment_type: "actual", fee_paid: false, notes: "hello" });
    await waitFor(() => expect(onSuccess).toHaveBeenCalledTimes(1));
    expect(toast.success).toHaveBeenCalledWith("Student enrolled");
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("Cancel closes without any enroll call", async () => {
    const { onOpenChange } = setup();
    await pickStudent();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(posts()).toHaveLength(0);
  });
});
