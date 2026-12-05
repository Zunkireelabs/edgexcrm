// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { PageTitle } from "./page-title";
import { EmptyState } from "./empty-state";
afterEach(cleanup);

describe("PageTitle", () => {
  it("renders an 18px semibold h1 with description and actions", () => {
    render(<PageTitle description="All your leads" actions={<button>New</button>}>Leads</PageTitle>);
    const h1 = screen.getByRole("heading", { level: 1, name: "Leads" });
    for (const c of ["text-[18px]", "font-semibold", "leading-6", "tracking-[-.01em]", "text-[#101112]", "m-0"]) expect(h1.className).toContain(c);
    expect(screen.getByText("All your leads").className).toContain("text-[13px]");
    expect(screen.getByRole("button", { name: "New" })).toBeTruthy();
  });
});

describe("EmptyState", () => {
  it("renders title, line and a working button", () => {
    let clicked = 0;
    render(<EmptyState icon={<span />} title="No notes yet" line="Add one." cta="Add note" onCta={() => { clicked++; }} />);
    expect(screen.getByRole("heading", { name: "No notes yet" })).toBeTruthy();
    screen.getByRole("button", { name: "Add note" }).click();
    expect(clicked).toBe(1);
  });
});
