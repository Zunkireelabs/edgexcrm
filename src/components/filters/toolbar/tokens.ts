// Shared class strings for the leads toolbar v2 (EDGEX-116). Measured from the approved
// mockup (temp_ss/leads-table-v2.html, Attio reference): 28px controls, 8px radius, hairline
// `inset 0 0 0 1px` borders, 10px-radius popovers, 32px menu rows. Colours come from the
// `ds-` tokens only (globals.css); the one literal is the popover shadow, which the spec gives
// verbatim and which has no token.

/** Bare 28px control (ghost until hovered). */
export const CTRL =
  "inline-flex h-7 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-ds-sm px-2 text-sm font-medium text-ds-ink transition-colors hover:bg-ds-hover focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ds-ghost disabled:pointer-events-none disabled:opacity-50";

/** Hairline-bordered control. */
export const CTRL_BORDERED = `${CTRL} shadow-[inset_0_0_0_1px_var(--ds-border)]`;

/** Muted ghost control (the "Sorted by" / "Filter" chips). */
export const CTRL_MUTED =
  "inline-flex h-7 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-ds-sm px-2 text-sm font-medium text-ds-muted transition-colors hover:bg-ds-hover hover:text-ds-ink focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ds-ghost";

/** Primary call-to-action: DS accent, not Attio blue (brief: "CTA/links use DS tokens"). */
export const CTRL_PRIMARY =
  "inline-flex h-7 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-ds-sm bg-ds-accent px-2.5 text-sm font-medium text-white transition-colors hover:brightness-95 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ds-ghost disabled:pointer-events-none disabled:opacity-50";

/** Popover surface (EDGEX-236, affectUI-style): 12px radius, soft layered shadow. */
export const POP =
  "w-auto rounded-[12px] border-0 bg-white p-1 text-sm text-ds-ink shadow-[0_0_0_.5px_rgba(0,0,0,.08),0_12px_32px_-8px_rgba(16,17,18,.18),0_2px_6px_rgba(16,17,18,.05)]";

/** 32px menu row: soft text, 8px radius, hover/active = faint fill + ink text. */
export const ITEM =
  "flex min-h-8 w-full cursor-pointer items-center gap-[9px] rounded-[8px] px-2.5 text-left text-[14px] text-black/[.63] outline-none transition-colors hover:bg-black/[.04] hover:text-ds-ink focus-visible:bg-black/[.04] focus-visible:text-ds-ink data-[active=true]:bg-black/[.04] data-[active=true]:text-ds-ink";

/** Selected row text. */
export const ITEM_ON = "font-medium text-ds-ink";

/** Row icon (16px, muted; turns ink with the row). */
export const ITEM_ICON = "size-4 shrink-0 text-black/[.56] group-hover:text-ds-ink";

/** Right-side meta (counts, shortcuts). /.56 passes AA contrast; do not lighten. */
export const META = "text-[12px] tabular-nums text-black/[.56]";

/** Group label inside a popover ("Most used", "All fields"). */
export const POP_LABEL = "px-2.5 pb-1 pt-1.5 text-[12px] font-medium text-black/[.56]";

/** Hairline divider between popover groups. */
export const POP_SEP = "mx-1.5 my-1 h-px bg-black/[.06]";

/** Search row pinned to the top of a popover. */
export const POP_SEARCH =
  "-mx-1 -mt-1 mb-1 flex h-9 items-center gap-2 rounded-t-[12px] border-b border-black/[.06] px-2.5 text-black/[.56]";

/** Hint bar pinned to the bottom of a popover (keyboard hints + a trailing action). */
export const POP_FOOT =
  "-mx-1 -mb-1 mt-1 flex h-8 items-center gap-3 rounded-b-[12px] border-t border-black/[.06] px-2.5 text-[12px] text-black/[.56]";

/** <kbd> inside POP_FOOT. */
export const KBD =
  "inline-flex h-4 min-w-4 items-center justify-center rounded-[4px] bg-black/[.06] px-1 text-[10.5px] font-medium text-black/[.63]";

/**
 * Filter-only 14px checkbox (EDGEX-236). The global ui/checkbox stays as is until a later phase.
 * Checked turns EdgeX blue with a white tick and no ring.
 */
export const FILTER_BOX =
  "flex size-[14px] shrink-0 items-center justify-center rounded-[4px] shadow-[inset_0_0_0_1px_rgba(0,0,0,.2),0_1px_1px_rgba(0,0,0,.04)]";
export const FILTER_BOX_ON = "bg-[#266df0] shadow-none";

/** Text-field look (EDGEX-236): thin ring, a darker ring on focus, no blue glow. */
export const FIELD_BOX =
  "h-8 w-full min-w-0 rounded-[8px] bg-white text-[14px] text-ds-ink outline-none shadow-[0_0_0_.5px_rgba(0,0,0,.14),0_1px_2px_rgba(0,0,0,.05)] placeholder:text-black/[.40] focus:shadow-[0_0_0_1px_rgba(0,0,0,.28)]";

/** Segmented switch (affectUI): track, option and active option. */
export const SEG_TRACK = "inline-flex items-center rounded-[8px] bg-black/[.04] p-0.5";
export const SEG_OPT =
  "inline-flex h-6 items-center gap-0.5 whitespace-nowrap rounded-[6px] px-2 text-[12px] font-medium text-black/[.61] outline-none transition-colors hover:text-black/[.75] focus-visible:ring-1 focus-visible:ring-black/[.28]";
export const SEG_OPT_ON =
  "bg-white text-ds-ink shadow-[0_0_0_.5px_rgba(0,0,0,.06),0_1px_1px_-1px_rgba(0,0,0,.1),0_1px_2px_rgba(0,0,0,.05)] hover:text-ds-ink";
