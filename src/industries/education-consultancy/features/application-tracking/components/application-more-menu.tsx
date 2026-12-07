"use client";

import { toast } from "sonner";
import { DotsThreeIcon } from "@/components/icons";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";

/**
 * The ··· menu on the application page's student card (EDGEX-193): application items only. Deleting the application lives in
 * the header's ··· (`ApplicationDeleteMenu`, EDGEX-211), the lead's own delete / merge live on the lead page. Same trigger look
 * as the lead page's menu.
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
      <DropdownMenuContent align="end" className="min-w-[220px]">
        <DropdownMenuItem onSelect={() => void copy(`${window.location.origin}/applications/${applicationId}`, "Link copied")}>Copy link to this application</DropdownMenuItem>
        <DropdownMenuItem onSelect={() => void copy(applicationId, "Application ID copied")}>Copy application ID</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/**
 * The header's ··· (EDGEX-211), same place and look as the lead page's header ···: it holds "Delete application" (danger colour).
 * The caller only renders it when the user may delete, so the button never opens an empty menu.
 */
export function ApplicationDeleteMenu({ onDelete }: { onDelete: () => void }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger aria-label="More actions" title="More actions" className="inline-flex size-7 shrink-0 items-center justify-center rounded-[8px] text-[#6b6f76] outline-none hover:bg-[#f6f7f9] hover:text-[#101112] focus-visible:ring-2 focus-visible:ring-[#266df0]/50 data-[state=open]:bg-[#f6f7f9]">
        <DotsThreeIcon className="size-[14px]" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-[220px]">
        <DropdownMenuItem className="text-[#c4321f] focus:text-[#c4321f]" onSelect={onDelete}>Delete application</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
