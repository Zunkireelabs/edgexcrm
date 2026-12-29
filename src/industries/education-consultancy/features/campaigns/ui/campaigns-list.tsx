"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { TrophyIcon } from "@/components/icons";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { ListBox } from "@/components/ui/list-row";
import { ListLoading, LoadFailed, Pill, ROUNDED_ROWS } from "@/components/ui/list-states";
import { formatDate } from "@/lib/date";
import { CONTEST_STATUS } from "../lib/status-words";

interface Campaign {
  id: string;
  name: string;
  slug: string;
  type: string;
  status: "draft" | "active" | "final";
  created_at: string;
  updated_at: string;
}

export function CampaignsList() {
  const [campaigns, setCampaigns] = useState<Campaign[]>([]);
  const [state, setState] = useState<"loading" | "failed" | "ready">("loading");

  const load = useCallback(async () => {
    try {
      const res = await fetch("/api/v1/campaigns");
      const json = await res.json();
      if (!res.ok || json.error) throw new Error();
      setCampaigns(json.data ?? []);
      setState("ready");
    } catch {
      setState("failed");
    }
  }, []);

  useEffect(() => void Promise.resolve().then(load), [load]);

  if (state === "loading") return <ListLoading />;
  if (state === "failed") {
    return (
      <LoadFailed
        onRetry={() => {
          setState("loading");
          load();
        }}
      />
    );
  }
  if (campaigns.length === 0) {
    return <EmptyState icon={<TrophyIcon />} title="No contests yet" line="When a contest is set up for you, its leaderboard shows here." />;
  }

  return (
    <ListBox raised className={ROUNDED_ROWS}>
      {campaigns.map((c) => {
        const status = CONTEST_STATUS[c.status] ?? CONTEST_STATUS.draft;
        return (
          <div key={c.id} data-testid="contest-row" className="flex items-center gap-3.5 px-4 py-3.5">
            <span aria-hidden className="grid size-9 shrink-0 place-items-center rounded-[10px] bg-[#f6f7f9] text-[#6b6f76]">
              <TrophyIcon className="size-4" />
            </span>
            <div className="min-w-0 flex-1 [overflow-wrap:anywhere]">
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="min-w-0 text-sm font-semibold">{c.name}</h3>
                <Pill tone={status.tone}>{status.label}</Pill>
              </div>
              <p className="text-[13px] text-muted-foreground">Last changed {formatDate(c.updated_at)}</p>
            </div>
            <Button asChild size="sm" variant="outline">
              <Link href={`/campaigns/${c.id}`} prefetch={false} aria-label={`Open ${c.name}`}>Open</Link>
            </Button>
          </div>
        );
      })}
    </ListBox>
  );
}
