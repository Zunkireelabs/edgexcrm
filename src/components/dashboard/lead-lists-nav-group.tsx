"use client";

import { usePathname, useSearchParams } from "next/navigation";
import type { LeadList } from "@/types/database";
import { useSettingsModal } from "@/contexts/settings-modal-context";
import { stageDotColor } from "@/components/dashboard/leads/table/stage-color";
import { NavExpandable } from "@/components/dashboard/nav-primitives";
import { shellIcon } from "@/components/dashboard/shell-icons";

interface LeadListsNavGroupProps {
  lists: Pick<LeadList, "id" | "name" | "slug" | "sort_order" | "color">[];
  onNavigate: () => void;
  isAdmin?: boolean;
  collapsed?: boolean;
  /** Display label for the parent row (education: "All leads"; others keep "All Leads"). */
  label?: string;
  /** Start open (education). */
  defaultExpanded?: boolean;
  /** Extra rows above the stages (education: New Leads). An active one counts as the selected child. */
  leadingLinks?: { key: string; href: string; label: string; active: boolean; dotColor?: string }[];
}

export function LeadListsNavGroup({ lists, onNavigate, isAdmin = false, collapsed = false, label = "All Leads", defaultExpanded, leadingLinks = [] }: LeadListsNavGroupProps) {
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const { openSettings } = useSettingsModal();
  const currentList = searchParams.get("list");

  const isOnLeads = pathname === "/leads";
  const hasActiveChild = (isOnLeads && currentList != null) || leadingLinks.some((l) => l.active);
  const parentActive = isOnLeads && currentList == null;

  return (
    <NavExpandable
      icon={shellIcon("Users")}
      label={label}
      href="/leads"
      collapsed={collapsed}
      onNavigate={onNavigate}
      parentActive={parentActive}
      hasActiveChild={hasActiveChild}
      defaultExpanded={defaultExpanded}
      links={[
        ...leadingLinks,
        ...lists.map((l) => ({
          key: l.id,
          href: `/leads?list=${l.slug}`,
          label: l.name,
          active: isOnLeads && currentList === l.slug,
          dotColor: stageDotColor(l),
        })),
      ]}
      action={isAdmin ? { label: "Manage stages", onClick: () => openSettings("lead-management") } : undefined}
    />
  );
}
