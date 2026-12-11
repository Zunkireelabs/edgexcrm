// @vitest-environment jsdom
//
// EDGEX-253: sections slide instead of unmounting. A closed NavGroup keeps its items mounted but `inert` (out of tab
// order and screen readers) with aria-expanded=false; opening it clears `inert`.
import { describe, it, expect, afterEach } from "vitest";
import { render, cleanup, screen } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { NavGroup } from "./nav-primitives";

afterEach(cleanup);

function group(open: boolean) {
  return (
    <NavGroup label="Grow" open={open} onToggle={() => {}}>
      <a href="/outreach">Outreach</a>
    </NavGroup>
  );
}

describe("NavGroup (EDGEX-253)", () => {
  it("closed: header aria-expanded=false, items mounted inside an inert wrapper", () => {
    render(group(false));
    expect(screen.getByRole("button", { name: "Grow" })).toHaveAttribute("aria-expanded", "false");
    const link = screen.getByText("Outreach");
    expect(link.closest("[inert]")).not.toBeNull();
  });

  it("open: aria-expanded=true and nothing inert", () => {
    render(group(true));
    expect(screen.getByRole("button", { name: "Grow" })).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByText("Outreach").closest("[inert]")).toBeNull();
  });

  it("the slide is switched off for reduce-motion users", () => {
    render(group(false));
    expect(screen.getByText("Outreach").closest("[inert]")).toHaveClass("motion-reduce:transition-none");
  });
});
