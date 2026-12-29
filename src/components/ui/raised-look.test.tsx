import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { StatTile, StatTileRow } from "./stat-tile";
import { ListBox } from "./list-row";

const strip = (raised?: boolean) => renderToStaticMarkup(<StatTileRow raised={raised}><StatTile label="A" value={1} /></StatTileRow>);

describe("the raised look is off unless asked for", () => {
  it("tiles", () => {
    expect(strip()).not.toContain("data-raised");
    expect(strip()).toContain("gap-px overflow-hidden rounded-[12px] border");
    expect(strip(true)).toContain("data-raised");
    // What a tile gained for the raised look only applies inside a raised row.
    const added = strip().split(/[\s"]+/).filter((c) => /26px|statbox|rounded-none|shadow-none/.test(c));
    expect(added.length).toBeGreaterThan(0);
    for (const c of added) expect(c.startsWith("group-data-[raised]/stats:")).toBe(true);
  });

  it("list box", () => {
    expect(renderToStaticMarkup(<ListBox>x</ListBox>)).toContain("overflow-hidden rounded-xl border");
    expect(renderToStaticMarkup(<ListBox raised>x</ListBox>)).not.toContain("border");
  });
});
