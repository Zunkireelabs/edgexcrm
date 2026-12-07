"use client";

import type { ReactNode } from "react";

/** Attio-style empty state: icon, title, one line, one primary button. */
export function EmptyState({ icon, title, line, cta, onCta, action }: { icon: ReactNode; title: string; line?: string; cta?: string; onCta?: () => void; action?: ReactNode }) {
  return (
    <div data-look="v2" className="mt-3 flex flex-col items-center rounded-[12px] px-6 py-10 text-center shadow-[inset_0_0_0_1px_#eeeff1]">
      <span aria-hidden className="mb-3 inline-flex size-10 items-center justify-center rounded-full bg-[#f6f7f9] text-[#6b6f76] [&_svg]:size-5">{icon}</span>
      <h3 className="m-0 text-[14px] font-medium leading-5 text-[#101112]">{title}</h3>
      {line && <p className="m-0 mt-1 max-w-[320px] text-[13px] font-normal leading-[18px] text-black/50">{line}</p>}
      {action && <div className="mt-4">{action}</div>}
      {cta && onCta && (
        <button type="button" onClick={onCta} className="mt-4 inline-flex h-7 items-center rounded-[8px] bg-[#101112] px-3 text-[14px] font-medium leading-5 text-white outline-none hover:bg-[#2b2d2f] focus-visible:ring-2 focus-visible:ring-[#266df0]/50">{cta}</button>
      )}
    </div>
  );
}
