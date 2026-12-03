// @vitest-environment jsdom

import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, cleanup, fireEvent, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

import { toast } from "sonner";
import { WebsiteChatAiReply } from "./website-chat-ai-reply";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

const stub = (put?: { status: number; body: unknown }) => {
  const fn = vi.fn(async () => new Response(JSON.stringify(put?.body ?? {}), { status: put?.status ?? 200 }));
  vi.stubGlobal("fetch", fn);
  return fn;
};
const OFF = { available: true, enabled: false, siteId: "" };

describe("WebsiteChatAiReply", () => {
  it("shows nothing when AI replies are not available (other industry, or server not set up)", () => {
    const fn = stub();
    const { container } = render(<WebsiteChatAiReply initial={{ available: false, enabled: false, siteId: "" }} />);
    expect(container).toBeEmptyDOMElement();
    cleanup();
    expect(render(<WebsiteChatAiReply />).container).toBeEmptyDOMElement();
    expect(fn).not.toHaveBeenCalled();     // and it never asks the server anything just by being shown
  });

  it("starts from the saved setting", () => {
    render(<WebsiteChatAiReply initial={{ available: true, enabled: true, siteId: "admizz-edu" }} />);
    expect(screen.getByRole("switch", { name: "AI replies" })).toBeChecked();
    expect(screen.getByLabelText("Admizz AI site ID")).toHaveValue("admizz-edu");
  });

  it("shows the saved setting and saves the switch with the site id", async () => {
    const fn = stub({ status: 200, body: { data: { enabled: true, siteId: "admizz-edu" } } });
    render(<WebsiteChatAiReply initial={OFF} />);
    const input = await screen.findByLabelText("Admizz AI site ID");
    fireEvent.change(input, { target: { value: "admizz-edu" } });
    fireEvent.click(screen.getByRole("switch", { name: "AI replies" }));
    fireEvent.click(screen.getByRole("button", { name: "Save AI replies" }));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("AI replies saved"));
    const put = (fn.mock.calls as unknown as [string, RequestInit][])[0];
    expect(put[0]).toBe("/api/v1/inbox/website-chat/ai-reply");
    expect(JSON.parse(put[1].body as string)).toEqual({ enabled: true, siteId: "admizz-edu", officeHours: { timezone: "Asia/Kathmandu", days: [0, 1, 2, 3, 4, 5], open: "10:00", close: "18:00" } });
  });

  it("shows the server's reason when it refuses", async () => {
    stub({
      status: 422,
      body: { error: { message: "Validation failed", details: { siteId: ["Enter the Admizz AI site ID to turn AI replies on"] } } },
    });
    render(<WebsiteChatAiReply initial={OFF} />);
    fireEvent.click(await screen.findByRole("button", { name: "Save AI replies" }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("Enter the Admizz AI site ID to turn AI replies on"));
  });
});

describe("WebsiteChatAiReply: office hours", () => {
  const HOURS = { timezone: "Asia/Kolkata", days: [1, 2, 3], open: "09:00", close: "17:30" };

  it("shows the saved office hours", () => {
    render(<WebsiteChatAiReply initial={{ ...OFF, officeHours: HOURS }} />);
    expect(screen.getByLabelText("Opens")).toHaveValue("09:00");
    expect(screen.getByLabelText("Closes")).toHaveValue("17:30");
    expect(screen.getByLabelText("Time zone")).toHaveValue("Asia/Kolkata");
    expect(screen.getByRole("checkbox", { name: "Mon" })).toBeChecked();
    expect(screen.getByRole("checkbox", { name: "Sun" })).not.toBeChecked();
  });

  it("falls back to the default hours (Sun-Fri 10:00-18:00 Nepal) when the server sent none", () => {
    render(<WebsiteChatAiReply initial={OFF} />);
    expect(screen.getByLabelText("Opens")).toHaveValue("10:00");
    expect(screen.getByLabelText("Time zone")).toHaveValue("Asia/Kathmandu");
    expect(screen.getByRole("checkbox", { name: "Sat" })).not.toBeChecked();
    expect(screen.getByRole("checkbox", { name: "Fri" })).toBeChecked();
  });

  it("saves the edited hours with the rest", async () => {
    const fn = stub({ status: 200, body: { data: {} } });
    render(<WebsiteChatAiReply initial={{ ...OFF, officeHours: HOURS }} />);
    fireEvent.change(screen.getByLabelText("Closes"), { target: { value: "18:00" } });
    fireEvent.click(screen.getByRole("checkbox", { name: "Thu" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Mon" }));
    fireEvent.click(screen.getByRole("button", { name: "Save AI replies" }));
    await waitFor(() => expect(toast.success).toHaveBeenCalled());
    const put = (fn.mock.calls as unknown as [string, RequestInit][])[0];
    expect(JSON.parse(put[1].body as string).officeHours).toEqual({ timezone: "Asia/Kolkata", days: [2, 3, 4], open: "09:00", close: "18:00" });
  });

  it("shows the server's reason when the hours are refused", async () => {
    stub({ status: 422, body: { error: { message: "Validation failed", details: { officeHours: ["Closing time must be after the opening time"] } } } });
    render(<WebsiteChatAiReply initial={{ ...OFF, officeHours: HOURS }} />);
    fireEvent.click(screen.getByRole("button", { name: "Save AI replies" }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("Closing time must be after the opening time"));
  });
});
