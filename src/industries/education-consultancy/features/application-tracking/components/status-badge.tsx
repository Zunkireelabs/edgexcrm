"use client";

interface StatusBadgeProps {
  slug: string;
  name: string;
  color?: string;
  terminalType?: "won" | "lost" | null;
}

export function StatusBadge({ name, color, terminalType }: StatusBadgeProps) {
  let className = "inline-flex h-5 items-center gap-1 whitespace-nowrap rounded-[6px] px-[7px] text-[11.5px] font-medium";
  if (terminalType === "won") {
    className += " bg-green-100 text-green-700";
  } else if (terminalType === "lost") {
    className += " bg-red-100 text-red-700";
  } else {
    className += " bg-muted text-foreground";
  }

  return (
    <span className={className}>
      {color && !terminalType && (
        <span className="h-1.5 w-1.5 rounded-full shrink-0" style={{ backgroundColor: color }} />
      )}
      {name}
    </span>
  );
}
