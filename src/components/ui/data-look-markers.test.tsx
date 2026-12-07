// @vitest-environment jsdom
// EDGEX-215: Pulse's stylesheet has an UNLAYERED reset that beats Tailwind utilities. The shared pieces must carry data-look="v2"
// on their root so the reset skips them (and everything inside them), or their padding/margins vanish on /pulse.
import fs from "node:fs"
import path from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import { cleanup, render } from "@testing-library/react"

import { DateRangePresets } from "./date-range-presets"
import { EmptyRow } from "./empty-row"
import { EmptyState } from "./empty-state"
import { FilterChips } from "./filter-chips"
import { ListBox, ListRow } from "./list-row"
import { PageTitle } from "./page-title"
import { SectionTabs } from "./section-tabs"
import { StatTile, StatTileRow } from "./stat-tile"
import { StatusDot } from "./status-dot"
import { ViewSwitch } from "./view-switch"

afterEach(cleanup)
const noop = () => {}

describe("shared pieces carry data-look=v2 on their root", () => {
  const cases: [string, React.ReactElement][] = [
    ["ViewSwitch", <ViewSwitch key="a" aria-label="x" value="a" onValueChange={noop} items={[{ value: "a", label: "A" }]} />],
    ["DateRangePresets", <DateRangePresets key="b" value="today" onValueChange={noop} options={[{ value: "today" }]} />],
    ["StatTileRow", <StatTileRow key="c"><StatTile label="L" value="1" /></StatTileRow>],
    ["StatTile (button)", <StatTile key="d" label="L" value="1" onClick={noop} />],
    ["StatTile (div)", <StatTile key="e" label="L" value="1" />],
    ["FilterChips", <FilterChips key="f" aria-label="x" value="a" onValueChange={noop} items={[{ value: "a", label: "A" }]} />],
    ["SectionTabs", <SectionTabs key="g" aria-label="x" value="a" onValueChange={noop} items={[{ value: "a", label: "A" }]} />],
    ["ListBox", <ListBox key="h">x</ListBox>],
    ["ListRow", <ListRow key="i" title="T" />],
    ["PageTitle", <PageTitle key="j">T</PageTitle>],
    ["EmptyState", <EmptyState key="k" icon={<i />} title="T" />],
    ["EmptyRow", <EmptyRow key="l" text="T" />],
    ["StatusDot", <StatusDot key="m">ok</StatusDot>],
  ]
  for (const [name, el] of cases) {
    it(name, () => {
      const { container } = render(el)
      expect(container.firstElementChild?.getAttribute("data-look"), name).toBe("v2")
    })
  }
})

describe("pulse.css reset", () => {
  it("every unlayered reset skips a v2 root AND everything inside it", () => {
    const css = fs.readFileSync(path.resolve(__dirname, "../../industries/education-consultancy/features/pulse/ui/pulse.css"), "utf8")
    expect(css).toContain('.pulse *:where(:not([data-look="v2"], [data-look="v2"] *)){margin:0;padding:0}')
    // no reset keeps the old "only the marked element itself" form
    expect(css).not.toMatch(/:where\(:not\(\[data-look="v2"\]\)\)/)
  })
})
