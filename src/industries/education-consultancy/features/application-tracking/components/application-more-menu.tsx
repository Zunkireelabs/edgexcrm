"use client";

import { toast } from "sonner";
import { DotsThreeIcon } from "@/components/icons";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";

/**
 * The ··· menu on the application page's student card (EDGEX-193): application items only. There is deliberately no
 * delete / merge here: deleting the application stays in the header's trash button, and the lead's own delete / merge
 * live on the lead page. Same trigger look as the lead page's menu.
 */
export function ApplicationMoreMenu({ applicationId }: { applicationId: string }) {
  const copy = async (text: string, ok: string) => {
    try { await navigator.clipboard.writeText(text); toast.success(ok); } catch { toast.error("Couldn't copy. Try again."); }
  };
  return (
    <DropdownMenu>
      <DropdownMenuTrigger aria-label="More actions" title="More actions" className="inline-flex size-7 shrink-0 items-center justify-center rounded-[8px] bg-white text-[#2b2d2f] shadow-[inset_0_0_0_1px_#e8e9eb] outline-none hover:bg-[#f6f7f9] hover:text-[#101112] focus-visible:ring-2 focus-visible:ring-[#266df0]/50 data-[state=open]:bg-[#f6f7f9]">
        <DotsThreeIcon className="size-[14px]" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-[220px] rounded-[12px]">
        <DropdownMenuItem className="rounded-[8px]" onSelect={() => void copy(`${window.location.origin}/applications/${applicationId}`, "Link copied")}>Copy link to this application</DropdownMenuItem>
        <DropdownMenuItem className="rounded-[8px]" onSelect={() => void copy(applicationId, "Application ID copied")}>Copy application ID</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
