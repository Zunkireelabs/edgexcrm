import { afterEach, beforeEach, vi } from "vitest";

/**
 * EDGEX-211 step 3d: dates on screen drop the year when it is "this year" (formatDate), so a test whose expected text is
 * "Nov 9" for a 2026 fixture is only right while the real clock is in 2026. Call this once at the top of such a test file to
 * pin "now" (Date only, timers keep running) and restore it after each test.
 */
export function pinClock(iso = "2026-12-07T12:00:00Z"): void {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(iso));
  });
  afterEach(() => {
    vi.useRealTimers();
  });
}
