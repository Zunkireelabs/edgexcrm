// @vitest-environment jsdom
// EDGEX-211 step 1b: `hideTitle` leaves the title to the page; the default header is unchanged and the fold-out still works.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, cleanup } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() } }));

import { ConsentCard } from "./consent-card";

const NONE = { consent_enabled: true, status: "none", record: null, link: null, readiness: { ready: true, missing: [], groups: [] } };

function renderCard(hide?: boolean) {
  vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ data: NONE }) })));
  render(<ConsentCard leadId="l1" tenantId="t1" consentEnabled consentSigned={false} canManage canManageFee={false} showCollapsedStatus feeStatus={null} showProcessingFee hideTitle={hide} />);
}
beforeEach(() => vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} }));
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe("ConsentCard title", () => {
  it("default: the visible 'Pre Application' title, as before", async () => {
    renderCard();
    const t = await screen.findByText("Pre Application");
    expect(t.className).not.toContain("sr-only");
  });
  it("hideTitle: the title is not drawn (screen readers keep it), the status chip and toggle stay, and it still folds out", async () => {
    renderCard(true);
    const t = await screen.findByText("Pre Application");
    expect(t.className).toContain("sr-only");
    expect(screen.getByText("Required")).toBeInTheDocument();
    const toggle = screen.getByRole("button", { expanded: false });
    fireEvent.click(toggle);
    expect(await screen.findByTestId("pre-app-warning")).toBeInTheDocument();
  });
  it("EDGEX-269: the status chip stays visible while the card is open (no empty band above the red box)", async () => {
    renderCard(true);
    await screen.findByText("Pre Application");
    fireEvent.click(screen.getByRole("button", { expanded: false }));
    await screen.findByTestId("pre-app-warning");
    expect(screen.getByText("Required")).toBeInTheDocument();
  });
});
