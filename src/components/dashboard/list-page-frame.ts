// EDGEX-227: ONE frame for the sister list pages (Leads `/leads`, Applications `/applications`): title row, tabs row
// with its underline, search / sort / filter row, then the table flush to the card edges (or the board, inset).
// Both pages use these constants, so their spacing can't drift apart. The values are Leads' own (the reference):
// Leads renders exactly the same classes it did before.
//
// Both pages run full-bleed inside the main card (the dashboard shell drops its p-4 for them), so these paddings are
// the only distance between the card edge and the content.

export const LIST_PAGE_FRAME = {
  /** Row 1: title + count on the left, page actions on the right. */
  titleRow: "flex min-h-[52px] items-center py-2 pl-4 pr-3",
  /** Row 2: the view tabs; its bottom border is the line under the tabs (the active tab's underline sits on it). */
  tabsRow: "flex h-10 items-center gap-0.5 border-b border-ds-border px-3",
  /** One tab, and the active tab's 2px underline drawn on the row's border. */
  tab: "relative flex h-10 shrink-0 items-center gap-1.5 whitespace-nowrap px-2.5 text-sm font-medium text-ds-muted transition-colors hover:text-ds-ink focus-visible:outline-none focus-visible:text-ds-ink",
  tabActive: "text-ds-ink after:absolute after:inset-x-2 after:-bottom-px after:h-0.5 after:rounded-full after:bg-ds-ink",
  tabCount: "rounded-full bg-ds-hover px-1.5 text-[11px] font-semibold leading-[18px] tabular-nums text-ds-muted",
  /** Row 3: search · sort · filters (no divider of its own: the table's top border is the line under it). */
  toolbarRow: "flex min-h-12 flex-wrap items-center gap-2 py-1.5 pl-4 pr-3",
  /** The body under the toolbar: the List table starts here, flush left and right, with no top gap. */
  body: "relative flex min-h-0 flex-1 flex-col overflow-hidden bg-ds-surface",
  /** Board view only: the gap between the toolbar and the board columns. */
  boardTop: "pt-3",
  /**
   * Board view only: the columns' left inset. The Leads board (components/pipeline/KanbanBoard) draws the same 12px
   * itself (`pl-3` on its column scroller); the Applications board takes it from here.
   */
  boardInsetX: "pl-3",
} as const;
