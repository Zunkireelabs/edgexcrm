// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, fireEvent, cleanup } from "@testing-library/react";
import { SendConfirmDialog } from "./send-confirm-dialog";
import { pickDay } from "../../outreach/ui/test-pick-day";
import type { SmsSettings } from "../lib/types";

vi.mock("@/components/ui/select", () => import("../../outreach/ui/test-select-mock"));

afterEach(cleanup);

const settings: SmsSettings = {
  sender_label: null, optout_footer: null, timezone: null, resolved_timezone: "Asia/Kathmandu", quiet_hours_start: 8, quiet_hours_end: 20,
  quiet_hours_enabled: true, max_recipients_per_blast: 500, low_credit_threshold: 200,
};

function open(s: SmsSettings = settings) {
  const onConfirm = vi.fn();
  render(<SendConfirmDialog open onOpenChange={vi.fn()} recipientCount={231} credits={240} settings={s} sandboxed={false} sending={false} error={null} onConfirm={onConfirm} />);
  return onConfirm;
}

const later = (time: string) => {
  fireEvent.click(screen.getByRole("radio", { name: "Send later" }));
  pickDay("Send on", "January 3, 2030");
  fireEvent.change(screen.getByLabelText("Send on — time"), { target: { value: time } });
};

describe("SMS confirm dialog", () => {
  it("sends now with no time", () => {
    const onConfirm = open();
    fireEvent.change(screen.getByLabelText(/Type/), { target: { value: "231" } });
    fireEvent.click(screen.getByRole("button", { name: "Send now" }));
    expect(onConfirm).toHaveBeenCalledWith(undefined);
  });

  it("schedules the company time, and names the real credit number", () => {
    const onConfirm = open();
    later("10:00");
    expect(screen.getByText(/240 credits are held/)).toBeInTheDocument();
    expect(screen.queryByText(/quiet hours/)).toBeNull();
    fireEvent.change(screen.getByLabelText(/Type/), { target: { value: "231" } });
    fireEvent.click(screen.getByRole("button", { name: "Schedule for Jan 3, 2030, 10:00 AM" }));
    expect(onConfirm).toHaveBeenCalledWith("2030-01-03T10:00");
  });

  it.each([
    ["06:00", "Jan 3, 2030, 8:00 AM"],
    ["21:00", "Jan 4, 2030, 8:00 AM"],
  ])("says when a time inside quiet hours (%s) will really go out", (time, real) => {
    open();
    later(time);
    expect(screen.getByText(/quiet hours/)).toHaveTextContent(real);
  });

  it("says nothing about quiet hours when they are off", () => {
    open({ ...settings, quiet_hours_enabled: false });
    later("21:00");
    expect(screen.queryByText(/quiet hours/)).toBeNull();
  });
});
