import { cn } from "@/lib/utils";

/** Empty section inside a page: one 32px row with a ring and muted text. Information only, no call to action (EDGEX-211 step 4c). */
export function EmptyRow({ text, className }: { text: string; className?: string }) {
  return (
    <div data-look="v2" className={cn("flex h-8 items-center gap-2 rounded-[8px] px-2 text-[13px] text-black/50 shadow-[inset_0_0_0_1px_#eeeff1]", className)}>
      <span className="min-w-0 flex-1 truncate">{text}</span>
    </div>
  );
}
