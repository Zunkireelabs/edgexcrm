/**
 * The Lead page's tab look (lead-detail/tab-bar.tsx), copied as class strings so the application page matches it
 * without importing (or changing) a lead-detail file: 28px box, padding 4 8, radius 8, active #fbfbfb + inset ring +
 * a 1px ink underline on the row's bottom border.
 */
export const TAB_GAP_PX = 4;
export const TAB_BASE = "relative flex h-7 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-[8px] px-2 py-1 text-[14px] font-medium leading-5 shadow-[inset_0_0_0_1px_transparent] outline-none transition-[box-shadow,background-color] duration-[140ms] focus-visible:ring-2 focus-visible:ring-[#266df0]/50 [&_svg]:size-4";
export const TAB_IDLE = "text-black/[.63] hover:text-[#101112] hover:shadow-[inset_0_0_0_1px_#eeeff1]";
export const TAB_ON = "bg-[#fbfbfb] text-[#101112] shadow-[inset_0_0_0_1px_#eeeff1] after:absolute after:inset-x-0 after:-bottom-[8px] after:h-px after:bg-[#101112]";
/** The row itself: 44px, bottom border, tabs start 8px from the top. Scrolls sideways when it overflows. */
export const TAB_ROW = "relative flex h-11 flex-none items-start gap-1 overflow-x-auto overflow-y-hidden border-b border-[#e8e9eb] px-3 pt-2 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden";
export const TAB_COUNT_CHIP = "rounded-[4px] bg-[#f6f7f9] px-[5px] text-[11px] font-medium leading-4 text-[#6b6f76]";
