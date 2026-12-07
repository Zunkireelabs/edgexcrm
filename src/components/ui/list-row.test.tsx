// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { ListBox, ListRow } from "./list-row";
afterEach(cleanup);

describe("ListRow", () => {
  it("shows the name, status, details and actions", () => {
    render(<ListBox><ListRow title="June blast" status={<i>Sent</i>} details="12 recipients" actions={<button>Edit</button>} /></ListBox>);
    for (const t of ["June blast", "Sent", "12 recipients"]) expect(screen.getByText(t)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Edit" })).toBeTruthy();
  });
  it("with href the text is a link and the actions are not inside it", () => {
    render(<ListRow href="/sms/1" title="A" actions={<button>···</button>} />);
    const a = screen.getByRole("link");
    expect(a.getAttribute("href")).toBe("/sms/1");
    expect(a.contains(screen.getByRole("button"))).toBe(false);
  });
});
