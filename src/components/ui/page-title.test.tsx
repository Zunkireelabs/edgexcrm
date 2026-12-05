// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { PageTitle } from "./page-title";
import { SectionHeading } from "./section-heading";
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

describe("SectionHeading", () => {
  it("renders an h3 with the sentence-case classes", () => {
    render(<SectionHeading>Details</SectionHeading>);
    const h = screen.getByRole("heading", { level: 3, name: "Details" });
    for (const c of ["text-[14px]", "font-medium", "leading-5", "text-black/[.63]", "m-0"]) expect(h.className).toContain(c);
    expect(h.className).not.toMatch(/uppercase|tracking/);
  });
  it("supports as=h2 and a right slot", () => {
    render(<SectionHeading as="h2" right={<button>Edit</button>}>Notes</SectionHeading>);
    expect(screen.getByRole("heading", { level: 2, name: "Notes" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Edit" })).toBeTruthy();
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
