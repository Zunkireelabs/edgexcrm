import { fireEvent, screen, waitFor, within } from "@testing-library/react"
import { expect, vi } from "vitest"

/** Test helpers (EDGEX-200): drive the EdgeX confirm pop-up that replaced window.confirm. */

export async function answerConfirm(answer: "confirm" | "cancel", label?: RegExp | string) {
  const dialog = await screen.findByRole("alertdialog")
  const btn =
    answer === "cancel"
      ? within(dialog).getByRole("button", { name: "Cancel" })
      : within(dialog).getByRole("button", {
          name: label ?? /^(Delete|Remove|Revoke|Discard|Replace|Suspend|Deactivate|Un-enroll|Cancel request)/,
        })
  fireEvent.click(btn)
  return dialog
}

/** One generous fake row so list components that read many columns do not crash. */
export function fakeRow(over: Record<string, unknown> = {}) {
  return {
    id: "row-1", name: "Alpha", label: "Alpha", title: "Alpha", slug: "alpha", description: "d", is_active: true,
    is_default: false, sort_order: 0, country: "UK", fee: null, color: "#000000", counts: {}, created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z", ...over,
  }
}

/** fetch stub: DELETE succeeds, any GET returns { data: rows } unless `routes` has a matching substring. */
export function makeFetch(rows: unknown[], routes: Record<string, unknown> = {}) {
  return vi.fn(async (url: string, init?: { method?: string }) => {
    const u = String(url)
    const hit = Object.keys(routes).find((k) => u.includes(k))
    const body = init?.method && init.method !== "GET" ? { data: {} } : hit ? routes[hit] : { data: rows }
    return { ok: true, status: 200, json: async () => body } as Response
  })
}

export const deleteCalls = (f: { mock: { calls: unknown[][] } }, method = "DELETE", urlPart = "") =>
  f.mock.calls.filter((c) => (c[1] as { method?: string } | undefined)?.method === method && String(c[0]).includes(urlPart))

/** Click the buttons of the row that contains `rowText`, last first, until the pop-up opens. */
export async function openConfirmFromRow(rowText: string | RegExp) {
  let el: HTMLElement | null = await screen.findByText(rowText)
  let best: HTMLElement | null = null
  for (let i = 0; el && i < 6; i++, el = el.parentElement) {
    const n = within(el).queryAllByRole("button").length
    if (n > 0) best = el
    if (n >= 3) break
  }
  if (!best) throw new Error("no row with buttons")
  const buttons = within(best).getAllByRole("button").reverse()
  for (const b of buttons) {
    if ((b as HTMLButtonElement).disabled) continue
    fireEvent.click(b)
    try {
      await screen.findByRole("alertdialog", {}, { timeout: 400 })
      return
    } catch {
      /* not the delete button */
    }
  }
  throw new Error("no button in the row opened a confirm pop-up")
}

/** The shared pair of checks: Cancel → no DELETE; Confirm → exactly one DELETE. */
export async function expectCancelThenConfirm(opts: {
  open: () => Promise<void>
  fetchMock: { mock: { calls: unknown[][] } }
  urlPart: string
  method?: string
}) {
  const m = opts.method ?? "DELETE"
  await opts.open()
  await answerConfirm("cancel")
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull())
  expect(deleteCalls(opts.fetchMock, m, opts.urlPart)).toHaveLength(0)
  await opts.open()
  await answerConfirm("confirm")
  await waitFor(() => expect(deleteCalls(opts.fetchMock, m, opts.urlPart)).toHaveLength(1))
}
