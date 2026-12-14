// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, fireEvent, cleanup, act, within } from "@testing-library/react";
import { LeadApplicationsCell, intakeLabel, applicationsMinWidth, APPLICATION_CHIP_MIN_PX } from "./lead-applications-cell";
import type { LeadApplicationSummary } from "../lib/lead-application-summaries";

// TruncatedText watches its size; jsdom has no ResizeObserver.
vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const app = (id: string, o: Partial<LeadApplicationSummary> = {}): LeadApplicationSummary => ({
  id, university_name: `Uni ${id}`, program_name: "MBA", intake_term: null, intake_start_date: null, countries: [], stage: { name: "Applied", color: "#123456", terminal_type: null }, ...o,
});
const show = (applications: LeadApplicationSummary[] | null | undefined, error = false) =>
  render(<LeadApplicationsCell applications={applications} error={error} studentName="Ram Hari" />);

describe("LeadApplicationsCell states", () => {
  it("loading shows a muted marker, never 'None'", () => {
    show(null);
    expect(screen.getByTestId("applications-loading")).toBeTruthy();
    expect(screen.queryByText("None")).toBeNull();
  });
  it("an error or no data for this industry shows a dash, never 'None'", () => {
    const a = show([], true);
    expect(a.container.textContent).toBe("—");
    cleanup();
    const b = show(undefined);
    expect(b.container.textContent).toBe("—");
  });
  it("zero applications shows 'None'", () => {
    show([]);
    expect(screen.getByText("None")).toBeTruthy();
  });
});

describe("LeadApplicationsCell with applications", () => {
  it("one application: count chip + its university, no +N; the trigger is a real button with a label", () => {
    show([app("a")]);
    const btn = screen.getByRole("button", { name: "1 application for Ram Hari" });
    expect(btn.tagName).toBe("BUTTON");
    expect(btn.textContent).toContain("1");
    expect(btn.textContent).toContain("Uni a");
    expect(btn.textContent).not.toContain("+");
  });
  it("EDGEX-235: 1 / 3 / 6 applications render the count and one chip each, never a +N", () => {
    for (const n of [1, 3, 6]) {
      const list = Array.from({ length: n }, (_, i) => app(String.fromCharCode(97 + i)));
      show(list);
      const btn = screen.getByRole("button", { name: `${n} ${n === 1 ? "application" : "applications"} for Ram Hari` });
      expect(within(btn).getAllByTestId("application-chip")).toHaveLength(n);
      for (const a of list) expect(btn.textContent).toContain(a.university_name);
      expect(btn.textContent).not.toMatch(/\+\d/);
      expect(btn.textContent?.startsWith(String(n))).toBe(true); // the count badge comes first
      cleanup();
    }
  });
  it("EDGEX-235 always one line: the row never wraps (nowrap, clipped, no row gap); chips shrink from their text size down to 64px (EDGEX-240)", () => {
    show([app("a"), app("b"), app("c"), app("d"), app("e")]);
    const btn = screen.getByRole("button", { name: /applications for Ram Hari/ });
    expect(btn.className).toContain("flex-nowrap");
    expect(btn.className).not.toMatch(/(^|\s)flex-wrap(\s|$)/);
    expect(btn.className).not.toContain("gap-y");
    expect(btn.className).toContain("overflow-hidden");
    expect(btn.className).toContain("min-w-0");
    for (const chip of within(btn).getAllByTestId("application-chip")) {
      expect(chip.className).toContain("flex-[0_1_auto]");
      expect(chip.className).toContain("min-w-[64px]");
      expect(chip.className).not.toContain("72px");
      expect(chip.className).not.toContain("max-w-fit");
    }
    // the count badge never shrinks
    expect(within(btn).getByText("5").className).toContain("shrink-0");
  });
  it("EDGEX-235: the pop-up second line ends with the country in ink: one country, two countries, none (no dangling dot)", () => {
    show([
      app("a", { countries: ["UK"] }),
      app("b", { countries: ["UK", "Ireland"], intake_term: "Fall 2026" }),
      app("c", { countries: [] }),
      app("d", { countries: ["UK", "uk"] }),
    ]);
    fireEvent.click(screen.getByRole("button", { name: /applications for Ram Hari/ }));
    const links = screen.getAllByRole("link");
    expect(links[0].textContent).toContain("MBA · Intake not set · UK");
    expect(within(links[0]).getByTestId("application-country").className).toContain("text-ds-ink");
    expect(links[1].textContent).toContain("MBA · Fall 2026 · UK, Ireland");
    expect(links[2].textContent).toContain("MBA · Intake not set");
    expect(links[2].textContent).not.toMatch(/·\s*$/);
    expect(within(links[2]).queryByTestId("application-country")).toBeNull();
    expect(within(links[3]).getByTestId("application-country").textContent).toBe("UK"); // cleaned/deduped like the board card
    expect(screen.getByRole("dialog").className).toContain("w-[380px]");
  });
  it("click opens the pop-up: header, one linked row per application with university, stage, course · intake", () => {
    show([
      app("a", { intake_term: "Fall 2026" }),
      app("b", { intake_start_date: "2027-02-01", program_name: "MSc", stage: { name: "Enrolled", color: null, terminal_type: "won" } }),
      app("c", { program_name: null }),
    ]);
    fireEvent.click(screen.getByRole("button", { name: /applications for Ram Hari/ }));
    expect(screen.getByText("Ram Hari · 3 applications")).toBeTruthy();
    const links = screen.getAllByRole("link");
    expect(links.map((l) => l.getAttribute("href"))).toEqual(["/applications/a", "/applications/b", "/applications/c"]);
    expect(links[0].textContent).toContain("Uni a");
    expect(links[0].textContent).toContain("Applied");
    expect(links[0].textContent).toContain("MBA · Fall 2026");
    expect(links[1].textContent).toContain("Enrolled");
    expect(links[1].textContent).toContain("MSc · Feb 2027");
    expect(links[2].textContent).toContain("Intake not set"); // no course -> just the intake line
    expect(links[2].textContent).not.toContain(" · ");
  });
  it("hover opens it after a short delay and leaving closes it", () => {
    vi.useFakeTimers();
    const { container } = show([app("a")]);
    const wrap = container.firstElementChild as HTMLElement;
    fireEvent.mouseEnter(wrap);
    expect(screen.queryAllByRole("link")).toHaveLength(0); // not instantly: no flicker
    act(() => { vi.advanceTimersByTime(200); });
    expect(screen.getAllByRole("link")).toHaveLength(1);
    fireEvent.mouseLeave(wrap);
    act(() => { vi.advanceTimersByTime(300); });
    expect(screen.queryAllByRole("link")).toHaveLength(0);
  });
  it("hover opens it, then a click keeps it open (no flash shut)", () => {
    vi.useFakeTimers();
    const { container } = show([app("a")]);
    fireEvent.mouseEnter(container.firstElementChild as HTMLElement);
    act(() => { vi.advanceTimersByTime(200); });
    expect(screen.getAllByRole("link")).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: /application for Ram Hari/ }));
    expect(screen.getAllByRole("link")).toHaveLength(1);
    act(() => { vi.advanceTimersByTime(500); });
    expect(screen.getAllByRole("link")).toHaveLength(1);
  });
  it("a click opens it, and a second click leaves it open", () => {
    show([app("a")]);
    const btn = screen.getByRole("button", { name: /application for Ram Hari/ });
    fireEvent.click(btn);
    expect(screen.getAllByRole("link")).toHaveLength(1);
    fireEvent.click(btn);
    expect(screen.getAllByRole("link")).toHaveLength(1);
  });
  it("keyboard: the trigger is a focusable native button, so Enter / Space (which a browser turns into a click on a button) open it", () => {
    show([app("a")]);
    const btn = screen.getByRole("button", { name: /application for Ram Hari/ }) as HTMLButtonElement;
    expect(btn.tagName).toBe("BUTTON");
    expect(btn.type).toBe("button");
    expect(btn.tabIndex).toBeGreaterThanOrEqual(0);
    btn.focus();
    expect(document.activeElement).toBe(btn);
    fireEvent.click(btn); // what Enter / Space do on a focused <button>
    expect(screen.getAllByRole("link")).toHaveLength(1);
  });
  it("Escape closes it", () => {
    show([app("a")]);
    fireEvent.click(screen.getByRole("button", { name: /application for Ram Hari/ }));
    expect(screen.getAllByRole("link")).toHaveLength(1);
    fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
    expect(screen.queryAllByRole("link")).toHaveLength(0);
  });
  it("clicks inside the cell and the pop-up do not reach the row (no preview / selection)", () => {
    const rowClick = vi.fn();
    render(<div onClick={rowClick}><LeadApplicationsCell applications={[app("a")]} studentName="Ram Hari" /></div>);
    fireEvent.click(screen.getByRole("button", { name: /application for Ram Hari/ }));
    fireEvent.click(screen.getByRole("link"));
    expect(rowClick).not.toHaveBeenCalled();
  });
});

describe("intakeLabel", () => {
  it("term, else the start date as 'Feb 2027', else 'Intake not set'", () => {
    expect(intakeLabel({ intake_term: "September 2026", intake_start_date: "2027-02-01" })).toBe("September 2026");
    expect(intakeLabel({ intake_term: " ", intake_start_date: "2027-02-01" })).toBe("Feb 2027");
    expect(intakeLabel({ intake_term: null, intake_start_date: "2027-02-01" })).toBe("Feb 2027");
    expect(intakeLabel({ intake_term: null, intake_start_date: null })).toBe("Intake not set");
    expect(intakeLabel({ intake_term: null, intake_start_date: "garbage" })).toBe("Intake not set");
  });
});

describe("EDGEX-240: the column minimum keeps every chip in view", () => {
  it("each chip keeps at least ~4 letters and the dots (64px); the minimum grows with the widest row, 0 with no chips", () => {
    expect(APPLICATION_CHIP_MIN_PX).toBe(64);
    expect(applicationsMinWidth(0)).toBe(0);
    const one = applicationsMinWidth(1), three = applicationsMinWidth(3), five = applicationsMinWidth(5);
    expect(one).toBeGreaterThan(APPLICATION_CHIP_MIN_PX);
    // at the minimum width, count + n chips at 64px + gaps + padding all fit: each extra chip costs exactly chip + gap
    expect(three - one).toBe(2 * (APPLICATION_CHIP_MIN_PX + 6));
    expect(five - three).toBe(2 * (APPLICATION_CHIP_MIN_PX + 6));
    expect(applicationsMinWidth(Number.NaN)).toBe(0);
  });
});
