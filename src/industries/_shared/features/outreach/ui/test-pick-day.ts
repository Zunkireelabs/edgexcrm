import { fireEvent, screen } from "@testing-library/react";

/** Test helper: opens the date picker labelled "<label> — date" and clicks a day, paging forward to its month. */
export function pickDay(label: string, day: string) {
  fireEvent.click(screen.getByRole("button", { name: new RegExp(`^${label} — date`) }));
  for (let i = 0; i < 100 && !screen.queryByRole("button", { name: day }); i++) fireEvent.click(screen.getByRole("button", { name: "Next month" }));
  fireEvent.click(screen.getByRole("button", { name: day }));
}
