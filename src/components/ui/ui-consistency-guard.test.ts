// EDGEX-198 (child of EDGEX-195): keeps two UI-consistency fixes from coming back.
//  1. No browser alert() — use toast (sonner) or a dialog.
//  2. Error toasts say "Couldn't <action>. Try again." — never "Failed to …" / "Could not …".
// Reads source files only (no DB). Scope = the folders the EDGEX-198 clean-up covered.
import fs from "node:fs"
import path from "node:path"
import { describe, expect, it } from "vitest"

const ROOT = path.resolve(__dirname, "../../..")
const SCOPE = [
  "src/components",
  "src/app/(main)",
  "src/industries/education-consultancy",
  "src/industries/_shared",
]
// Files allowed to keep an old pattern. Add one only with a reason.
const ALLOWLIST: string[] = []

function walk(dir: string, out: string[] = []): string[] {
  if (!fs.existsSync(dir)) return out
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, e.name)
    if (e.isDirectory()) walk(full, out)
    else if (/\.(ts|tsx)$/.test(e.name) && !/\.test\./.test(e.name)) out.push(full)
  }
  return out
}
const files = SCOPE.flatMap((d) => walk(path.join(ROOT, d)))
  .map((f) => path.relative(ROOT, f).split(path.sep).join("/"))
  .filter((f) => !ALLOWLIST.includes(f))

// Text of every toast.error( ... ) call, parentheses balanced, strings respected.
function toastErrorCalls(src: string): string[] {
  const calls: string[] = []
  const re = /toast\.error\(/g
  let m: RegExpExecArray | null
  while ((m = re.exec(src))) {
    let depth = 1
    let i = m.index + m[0].length
    let quote: string | null = null
    const start = i
    while (i < src.length && depth > 0) {
      const c = src[i]
      if (quote) {
        if (c === "\\") i++
        else if (c === quote) quote = null
      } else if (c === '"' || c === "'" || c === "`") quote = c
      else if (c === "(") depth++
      else if (c === ")") depth--
      i++
    }
    calls.push(src.slice(start, i))
  }
  return calls
}

describe("UI consistency guard (EDGEX-198)", () => {
  it("1. no browser alert() calls", () => {
    const hits = files.filter((f) => /(^|[^.\w])(window\.)?alert\(/.test(fs.readFileSync(path.join(ROOT, f), "utf8")))
    expect(hits, `Use toast.error / a dialog instead of alert(): ${hits.join(", ")}`).toEqual([])
  })

  it('2. error toasts never start with "Failed to" or "Could not"', () => {
    const hits: string[] = []
    for (const f of files) {
      for (const call of toastErrorCalls(fs.readFileSync(path.join(ROOT, f), "utf8"))) {
        if (/["'`](Failed to|Could not)\b/.test(call)) hits.push(f)
      }
    }
    expect(
      [...new Set(hits)],
      `Write error toasts as "Couldn't <action>. Try again.": ${[...new Set(hits)].join(", ")}`,
    ).toEqual([])
  })

  it("3. the shared UI pieces carry no uppercase, wide tracking or window.confirm (EDGEX-199)", () => {
    const pieces = ["confirm-dialog.tsx", "page-title.tsx", "section-heading.tsx", "empty-state.tsx"]
    for (const f of pieces) {
      const src = fs.readFileSync(path.join(ROOT, "src/components/ui", f), "utf8")
      expect(src, f).not.toMatch(/\buppercase\b|tracking-wide|tracking-wider|window\.confirm/m)
    }
  })
})
