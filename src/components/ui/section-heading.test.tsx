// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { SectionHeading } from "./section-heading";

afterEach(cleanup);

describe("SectionHeading", () => {
  it("renders an h3 with the sentence-case classes and nothing uppercase", () => {
    render(<SectionHeading>Details</SectionHeading>);
    const h = screen.getByRole("heading", { level: 3, name: "Details" });
    for (const c of ["text-[14px]", "font-medium", "leading-5", "text-black/[.63]", "m-0"]) expect(h.className).toContain(c);
    expect(h.className).not.toMatch(/uppercase|tracking/);
  });

  it('as="h2" renders an h2', () => {
    render(<SectionHeading as="h2">Notes</SectionHeading>);
    expect(screen.getByRole("heading", { level: 2, name: "Notes" })).toBeTruthy();
  });

  it("with `right`, the heading sits in an h-9 row and the slot is pushed right", () => {
    render(<SectionHeading right={<button>Edit</button>}>Notes</SectionHeading>);
    const h = screen.getByRole("heading", { name: "Notes" });
    const row = h.parentElement as HTMLElement;
    expect(row.className).toContain("h-9");
    expect(row.className).toContain("flex");
    const slot = screen.getByRole("button", { name: "Edit" }).parentElement as HTMLElement;
    expect(slot.className).toContain("ml-auto");
    expect(row.contains(slot)).toBe(true);
  });

  it("className goes to the heading without `right`", () => {
    render(<SectionHeading className="mt-4">Details</SectionHeading>);
    expect(screen.getByRole("heading", { name: "Details" }).className).toContain("mt-4");
  });

  it("className goes to the row (not the heading) with `right`", () => {
    render(<SectionHeading className="mt-4" right={<span>x</span>}>Details</SectionHeading>);
    const h = screen.getByRole("heading", { name: "Details" });
    expect(h.className).not.toContain("mt-4");
    expect((h.parentElement as HTMLElement).className).toContain("mt-4");
  });
});
