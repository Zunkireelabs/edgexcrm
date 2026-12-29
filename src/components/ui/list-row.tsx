import type { ReactNode } from "react";
import Link from "next/link";
import { cn } from "@/lib/utils";

/** The box that holds a list of rows (EDGEX-211 step 6b): rounded, hairline dividers. `raised` (EDGEX-321): a soft shadow instead of the border. */
export function ListBox({ children, raised, className }: { children: ReactNode; raised?: boolean; className?: string }) {
  // Raised does not clip, so a row can show a pop-up picture past the box.
  const look = raised ? "rounded-[14px] shadow-[0_0_0_1px_rgba(0,0,0,.06),0_1px_2px_rgba(16,17,18,.04),0_6px_16px_-10px_rgba(16,17,18,.12)]" : "overflow-hidden rounded-xl border";
  return <div data-look="v2" className={cn("divide-y bg-card", look, className)}>{children}</div>;
}

/**
 * One list row, the look of the Forms / Email campaigns lists: small icon, name + status, a grey details line, actions on the right.
 * With `href` the icon + text is the link (the row opens it); `actions` stay separate buttons.
 */
export function ListRow({ icon, title, status, details, actions, href, prefetch, onClick, iconClassName, className }: {
  icon?: ReactNode; title: ReactNode; status?: ReactNode; details?: ReactNode; actions?: ReactNode; href?: string; prefetch?: boolean; onClick?: () => void; iconClassName?: string; className?: string;
}) {
  const main = (
    <>
      {icon ? <div className={cn("flex h-8 w-8 shrink-0 items-center justify-center rounded-md bg-primary/10 text-primary", iconClassName)}>{icon}</div> : null}
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2">
          <h3 className="truncate text-sm font-medium">{title}</h3>
          {status}
        </div>
        {details ? <p className="truncate text-xs text-muted-foreground">{details}</p> : null}
      </div>
    </>
  );
  return (
    <div data-look="v2" onClick={onClick} className={cn("flex items-center gap-3 px-4 py-3 transition-colors hover:bg-muted/40", onClick && "cursor-pointer", className)}>
      {href ? <Link href={href} prefetch={prefetch} className="flex min-w-0 flex-1 items-center gap-3">{main}</Link> : <div className="flex min-w-0 flex-1 items-center gap-3">{main}</div>}
      {actions ? <div className="flex shrink-0 items-center gap-1">{actions}</div> : null}
    </div>
  );
}
