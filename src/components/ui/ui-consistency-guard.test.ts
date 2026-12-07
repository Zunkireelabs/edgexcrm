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
// Login/register keep their big title (EDGEX-200): not part of the dashboard clean-up.
const EXCLUDED_PREFIX = ["src/app/(main)/(auth)/"]
// EDGEX-201: headings that may keep uppercase. One-line reason each.
const UPPERCASE_HEADING_ALLOWLIST: Record<string, string> = {
  "src/industries/_shared/features/outreach/ui/lead-subscriptions-tab.tsx": "old caption kept for non-education tenants (plain variant is sentence case)",
}
// EDGEX-200: raw page <h1> is only allowed where it is NOT a page title. One-line reason each.
const H1_ALLOWLIST: Record<string, string> = {
  "src/components/ui/page-title.tsx": "the PageTitle component itself",
  "src/components/ui/loading-percent.tsx": "full-screen loading label, not a page title",
  "src/components/design-system/showcase.tsx": "design-system demo page",
  "src/components/dashboard/home/greeting-header.tsx": "Home greeting hero, not a page title",
  "src/industries/education-consultancy/features/home/ui/home-page.tsx": "Home greeting hero (.eh-h1)",
  "src/industries/education-consultancy/features/home/ui/manager-home.tsx": "Home greeting hero (.eh-h1)",
  "src/components/dashboard/orca/ask-orca-content.tsx": "Ask Orca hero prompt, not a page title",
  "src/components/dashboard/lead-detail.tsx": "record name (old lead page)",
  "src/industries/_shared/features/check-in/detail-ui.tsx": "record name (check-in detail)",
  "src/industries/education-consultancy/features/application-tracking/pages/application-detail.tsx": "record name (already 18px)",
  "src/industries/education-consultancy/features/lead-detail/student-contact-header.tsx": "record name (already 18px)",
  "src/components/dashboard/knowledge-base-detail.tsx": "record name, editable title",
  "src/components/dashboard/tasks/task-detail.tsx": "task title inside a sheet",
  "src/industries/education-consultancy/features/processes/ui/draft-review.tsx": "title holds an inline Orca chip; layout kept",
  "src/app/(main)/(dashboard)/layout.tsx": "full-page 'No Organization Found' error, not a page title",
  "src/app/(main)/privacy/page.tsx": "public privacy page, outside the dashboard",
  "src/industries/education-consultancy/features/email-templates/lib/render.ts": "email HTML, not UI",
}

// EDGEX-206: DropdownMenu parts take their corners from the shared defaults (12px panel, 8px items). One-line reason each.
const MENU_RADIUS_ALLOWLIST: Record<string, string> = {}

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
  .filter((f) => !ALLOWLIST.includes(f) && !EXCLUDED_PREFIX.some((p) => f.startsWith(p)))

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

  it("4. no browser confirm() — use useConfirm()/ConfirmDialog (EDGEX-200)", () => {
    // `await confirm(` is the useConfirm() hook; a bare `confirm(` or `window.confirm(` is the browser box.
    const hits = files.filter((f) => /window\.confirm\(|(^|[^.\w])(?<!await )confirm\(/m.test(
      fs.readFileSync(path.join(ROOT, f), "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|\s)\/\/.*$/gm, ""),
    ))
    expect(hits, `Use useConfirm() instead of confirm(): ${hits.join(", ")}`).toEqual([])
  })

  it("5. page titles use <PageTitle>, not a raw <h1> (EDGEX-200)", () => {
    const hits = files.filter((f) => !(f in H1_ALLOWLIST) && /<h1[\s>]/.test(fs.readFileSync(path.join(ROOT, f), "utf8")))
    expect(hits, `Use <PageTitle> from @/components/ui/page-title (or add to H1_ALLOWLIST with a reason): ${hits.join(", ")}`).toEqual([])
  })

  it("6. section headings are sentence case, not UPPERCASE (EDGEX-201)", () => {
    // Only real headings (h2/h3/h4, CardTitle). Table headers, badges, kbd, menu/filter group labels and KPI captions are not headings.
    const hits = files.filter((f) => !(f in UPPERCASE_HEADING_ALLOWLIST) && /<(h[234]|CardTitle)\b[^>]*\buppercase\b/.test(fs.readFileSync(path.join(ROOT, f), "utf8")))
    expect(hits, `Use <SectionHeading> / the sentence-case heading classes, not uppercase: ${hits.join(", ")}`).toEqual([])
  })

  it("7. dropdown menus use the shared corners, no own rounded-* (EDGEX-206)", () => {
    const tag = /<DropdownMenu(Content|SubContent|Item|CheckboxItem|RadioItem|SubTrigger)\b((?:[^<>{}]|\{(?:[^{}]|\{[^{}]*\})*\})*)>/g
    const hits: string[] = []
    for (const f of files) {
      if (f in MENU_RADIUS_ALLOWLIST || f === "src/components/ui/dropdown-menu.tsx") continue
      const src = fs.readFileSync(path.join(ROOT, f), "utf8")
      if (!src.includes("<DropdownMenu")) continue
      for (const m of src.matchAll(tag)) if (/(?<![\w-])rounded(-|\b)/.test(m[2])) hits.push(`${f}:${src.slice(0, m.index).split("\n").length}`)
    }
    expect(hits, `DropdownMenu parts must not set their own rounded-* (shared default is 12px panel / 8px item): ${hits.join(", ")}`).toEqual([])
  })

  it("8. tags share one shape: legacy Badge and StatusBadge are not rounded-full (EDGEX-209)", () => {
    const badge = fs.readFileSync(path.join(ROOT, "src/components/ui/badge.tsx"), "utf8")
    const base = badge.match(/const badgeVariants = cva\(\s*"([^"]*)"/)?.[1] ?? ""
    expect(base, "badgeVariants base not found").not.toBe("")
    expect(base).not.toMatch(/rounded-full/)
    expect(base).toMatch(/rounded-\[6px\].*px-\[7px\].*text-\[11\.5px\]/)
    expect(base, "fixed height would clip bigger call-site text").not.toMatch(/(?<![\w-])h-\d/)
    const status = fs.readFileSync(path.join(ROOT, "src/industries/education-consultancy/features/application-tracking/components/status-badge.tsx"), "utf8")
    const line = status.match(/let className = "([^"]*)"/)?.[1] ?? ""
    expect(line, "StatusBadge class not found").not.toBe("")
    expect(line).not.toMatch(/rounded-full/)
    expect(line).toMatch(/rounded-\[6px\]/)
    expect(line, "fixed height would clip").not.toMatch(/(?<![\w-])h-\d/)
  })

  it("9. buttons, tabs and menu items are sentence case (EDGEX-211 step 2b)", () => {
    // Visible text that was Title Case and was fixed. Add a phrase here when you fix another one.
    const BANNED = [
      "New Form", "UTM Link Builder", "Enroll Student", "New Knowledge Base", "Save Settings", "Edit Form", "Last 7 Days", "Last 30 Days",
      "Check-In History", "Hide Preview", "Open Live", "Add Lead", "Add Application", "New Task", "Add Agent", "Add Role", "Add Layer", "Add Program", "Add College",
      "Create New Pipeline", "Create New Dashboard", "New Dashboard", "Create New Form", "Open Student Details", "Send Consent Link", "Log Call", "Log Meeting", "Compose Email",
    ].map((b) => new RegExp(`(?<![A-Za-z])${b.replace(/[-]/g, "\\$&")}(?![A-Za-z])`))
    // Data, not button text: the starter template's own name.
    const DATA = ["src/industries/_shared/features/form-builder/templates/index.ts"]
    const offenders: string[] = []
    for (const f of files) {
      if (DATA.includes(f)) continue
      fs.readFileSync(path.join(ROOT, f), "utf8").split("\n").forEach((line, i) => {
        if (/^\s*(\/\/|\*|\{\/\*|\/\*)/.test(line)) return
        const hit = BANNED.find((re) => re.test(line))
        if (hit) offenders.push(`${f}:${i + 1} ${hit.source}`)
      })
    }
    expect(offenders).toEqual([])
  })

  it("10. visible text is American: Organize / Organization, not Organise / Organisation (EDGEX-211 step 2d)", () => {
    // Text only: route paths, ids and code identifiers (leads-organise, LeadsOrganiseNavGroup) are lowercase / joined, so they never match.
    const offenders: string[] = []
    for (const f of files) {
      fs.readFileSync(path.join(ROOT, f), "utf8").split("\n").forEach((line, i) => {
        if (/^\s*(\/\/|\*|\{\/\*|\/\*)/.test(line)) return
        if (/\bOrganis(e|ed|ation|ations)\b/.test(line)) offenders.push(`${f}:${i + 1}`)
      })
    }
    expect(offenders).toEqual([])
  })

  it("11. the leftover CAPITAL labels stay sentence case (EDGEX-211 step 2e)", () => {
    // Tile captions (Dashboards, Classes), "Layer N", the form editor's "Required", Pulse captions and the table group-header row.
    const read = (f: string) => fs.readFileSync(path.join(ROOT, f), "utf8")
    const checks: Array<[string, RegExp]> = [
      ["src/components/dashboard/stats-cards.tsx", /uppercase/],
      ["src/industries/education-consultancy/features/classes/pages/classes-workspace.tsx", /uppercase/],
      ["src/industries/_shared/features/form-builder/components/field-row.tsx", /uppercase/],
      ["src/industries/education-consultancy/features/pulse/ui/pulse.css", /text-transform/],
      ["src/components/ui/table.tsx", /tone === "colgroup" &&\s*"[^"]*(uppercase|tracking)/],
      ["src/components/dashboard/org-structure/org-structure-editor.tsx", /uppercase[^>]*>\s*Layer \{/],
      ["src/components/dashboard/orca/structure-content.tsx", /uppercase[^>]*>\s*Layer \{/],
    ]
    const hits = checks.filter(([f, re]) => re.test(read(f))).map(([f]) => f)
    expect(hits, `No uppercase / wide tracking here: ${hits.join(", ")}`).toEqual([])
  })

  it("12. no CSS uppercase anywhere in scope, except table column headers, kbd/initials and real acronyms (EDGEX-211 step 2f)", () => {
    const ALLOW: Record<string, string> = {
      "src/components/dashboard/leads-organise/reconciliation-panel.tsx": "table column header row",
      "src/industries/_shared/features/sms/ui/character-counter.tsx": "GSM-7 / Unicode encoding tag (acronym)",
    }
    const hits: string[] = []
    for (const f of files) {
      if (f in ALLOW || f.endsWith(".css")) continue
      fs.readFileSync(path.join(ROOT, f), "utf8").split("\n").forEach((line, i) => {
        if (/^\s*(\/\/|\*|\{\/\*|\/\*)/.test(line)) return
        if (/(^|[\s"'`:])uppercase([\s"'`]|$)/.test(line)) hits.push(`${f}:${i + 1}`)
      })
    }
    expect(hits, `Use sentence case, not uppercase: ${hits.join(", ")}`).toEqual([])
  })

  it("13. visible text is American: color / behavior / canceled toasts (EDGEX-211 step 2f)", () => {
    const hits: string[] = []
    for (const f of files) {
      fs.readFileSync(path.join(ROOT, f), "utf8").split("\n").forEach((line, i) => {
        if (/^\s*(\/\/|\*|\{\/\*|\/\*)/.test(line)) return
        if (/["`>][^"`<>]*\b(colours?|Colours?|behaviour)\b/.test(line) || /toast\.\w+\(\s*["`][^"`]*\bcancelled\b/i.test(line)) hits.push(`${f}:${i + 1}`)
      })
    }
    expect(hits).toEqual([])
  })

  it("14. dates are shown through @/lib/date, not ad-hoc toLocale*String calls (EDGEX-211 step 3)", () => {
    // Number formatting (count.toLocaleString()) is not a date and is not flagged. Allow-list = reason the raw call must stay.
    const ALLOW: Record<string, string> = {
      "src/components/pipeline/KanbanBoard.tsx": "CSV export value",
      "src/components/dashboard/leads-table.tsx": "CSV export cell values",
      "src/components/dashboard/home/schedule-tab-content.tsx": "weekday on purpose (day header)",
      "src/components/dashboard/home/greeting-header.tsx": "long weekday + date greeting on purpose",
      "src/components/dashboard/lead/activities/activities-panel.tsx": "month + year group heading",
      "src/industries/education-consultancy/features/home/ui/do-next-row.tsx": "datetime-local input value",
      "src/industries/education-consultancy/features/home/lib/greeting.ts": "weekday greeting text on purpose",
      "src/industries/education-consultancy/features/home/lib/week-stats.ts": "leave sentence with weekday names",
      "src/industries/education-consultancy/features/home/lib/time.ts": "tenant-zone day keys / 24h hour maths",
      "src/industries/education-consultancy/features/classes/components/attendance-sessions.tsx": "weekday + full date column header on purpose",
      "src/industries/education-consultancy/features/pulse/ui/person-drawer.tsx": "weekday labels",
      "src/industries/education-consultancy/features/pulse/lib/quiet.ts": "weekday labels",
      "src/industries/education-consultancy/features/pulse/lib/window.ts": "tenant-zone day key",
      "src/industries/education-consultancy/features/application-tracking/components/stage-stepper-horizontal.tsx": "tooltip with the full date incl. year",
      "src/industries/education-consultancy/features/lead-detail/log-call-dialog.tsx": "24h time next to the time picker",
      "src/industries/_shared/features/insights/lib/date-window.ts": "tenant-zone day key (query value)",
      "src/industries/_shared/features/insights/lib/date-range-presets.ts": "tenant-zone day keys (query values)",
      "src/industries/_shared/features/check-in/detail-ui.tsx": "weekday + date on purpose",
      "src/industries/_shared/features/email/components/email-thread-card.tsx": "text written into a task description (stored)",
    }
    const DATE_CALL = /toLocale(Date|Time)String\(|toLocaleString\([^)]*\b(month|day|hour|weekday|year|timeZone)\b|toLocaleString\("(sv-SE|en-GB|en-CA)"/
    const hits: string[] = []
    for (const f of files) {
      if (f in ALLOW || f === "src/lib/date.ts" || f.startsWith("src/app/(main)/api/")) continue // API routes build stored / sent text: never changed here
      fs.readFileSync(path.join(ROOT, f), "utf8").split("\n").forEach((line, i) => {
        if (/^\s*(\/\/|\*|\{\/\*|\/\*)/.test(line)) return
        if (DATE_CALL.test(line)) hits.push(`${f}:${i + 1}`)
      })
    }
    expect(hits, `Use formatDate / formatDateTime / formatTime from @/lib/date: ${hits.join(", ")}`).toEqual([])
  })

  it("15. list pages sit at the shell's page edge: no own padding or centred column (EDGEX-211 step 4b)", () => {
    const pages = [
      "src/app/(main)/(dashboard)/sms/page.tsx",
      "src/app/(main)/(dashboard)/campaigns/page.tsx",
      "src/app/(main)/(dashboard)/email-campaigns/page.tsx",
      "src/components/dashboard/hr/leave/leave-workspace.tsx",
      "src/components/dashboard/hr/attendance/attendance-workspace.tsx",
    ]
    const hits = pages.filter((f) => /\bp-6\b|\bmx-auto\b/.test(fs.readFileSync(path.join(ROOT, f), "utf8")))
    expect(hits, `Use <PageContainer> and no own padding / mx-auto: ${hits.join(", ")}`).toEqual([])
  })

  it("16. chips and view switches use FilterChips / ViewSwitch, not hand-made black pill groups (EDGEX-211 step 5)", () => {
    const ALLOW: Record<string, string> = {
      "src/components/ui/filter-chips.tsx": "the shared piece",
      "src/components/ui/segmented-control.tsx": "legacy ds control (pills variant) wearing the same look",
    }
    const hits: string[] = []
    for (const f of files) {
      if (f in ALLOW) continue
      fs.readFileSync(path.join(ROOT, f), "utf8").split("\n").forEach((line, i) => {
        if (/rounded-full[^"`]*bg-primary text-primary-foreground|bg-primary text-primary-foreground[^"`]*rounded-full/.test(line) && /\bborder\b/.test(line)) hits.push(`${f}:${i + 1}`)
      })
    }
    expect(hits, `Use <FilterChips> (or add to the allow-list with a reason): ${hits.join(", ")}`).toEqual([])
  })

  it("17. number tiles use <StatTile>, not a hand-made big number (EDGEX-211 step 6a)", () => {
    const ALLOW: Record<string, string> = {
      "src/components/ui/stat-tile.tsx": "the shared piece",
      "src/components/dashboard/stats-cards.tsx": "old Leads StatCard grid (KpiTile now uses StatTile)",
      "src/components/dashboard/orca/": "Orca overview pages: own design, not part of this clean-up",
      "src/components/dashboard/org-structure/org-structure-hierarchy.tsx": "layer count badge inside a diagram",
      "src/components/dashboard/lead/ai-insights-tab.tsx": "score inside a gauge",
      "src/industries/_shared/features/outreach/ui/bulk-enroll-dialog.tsx": "preview figure inside a dialog",
      "src/industries/education-consultancy/features/team-performance/widgets/edu-coverage-meter.tsx": "meter value",
      "src/industries/education-consultancy/features/application-tracking/pages/application-detail.tsx": "progress percent in a ring",
    }
    const hits: string[] = []
    for (const f of files) {
      if (Object.keys(ALLOW).some((k) => f === k || (k.endsWith("/") && f.startsWith(k)))) continue
      fs.readFileSync(path.join(ROOT, f), "utf8").split("\n").forEach((line, i) => {
        if (/<(h1|h2|h3)\b/.test(line)) return
        if (/text-(2xl|3xl)[^"`]*font-(semibold|bold)|font-(semibold|bold)[^"`]*text-(2xl|3xl)/.test(line)) hits.push(`${f}:${i + 1}`)
      })
    }
    expect(hits, `Use <StatTile> from @/components/ui/stat-tile (or add to the allow-list with a reason): ${hits.join(", ")}`).toEqual([])
  })

  it("3. the shared UI pieces carry no uppercase, wide tracking or window.confirm (EDGEX-199)", () => {
    const pieces = ["confirm-dialog.tsx", "page-title.tsx", "section-heading.tsx", "empty-state.tsx"]
    for (const f of pieces) {
      const src = fs.readFileSync(path.join(ROOT, "src/components/ui", f), "utf8")
      expect(src, f).not.toMatch(/\buppercase\b|tracking-wide|tracking-wider|window\.confirm/m)
    }
  })
})
