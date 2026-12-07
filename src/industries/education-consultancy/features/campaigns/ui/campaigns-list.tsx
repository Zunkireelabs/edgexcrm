"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { Card, CardContent } from "@/components/ui/card";
import { MegaphoneIcon, TrophyIcon } from "@/components/icons";
import { StatusDot, type StatusDotTone } from "@/components/ui/status-dot";
import { formatDate } from "@/lib/date";
import { EmptyState } from "@/components/ui/empty-state";
import { ListBox, ListRow } from "@/components/ui/list-row";

interface Campaign {
  id: string;
  name: string;
  slug: string;
  type: string;
  status: "draft" | "active" | "final";
  created_at: string;
  updated_at: string;
}

const STATUS_BADGE: Record<string, { label: string; tone: StatusDotTone }> = {
  active: { label: "Active", tone: "success" },
  final: { label: "Final", tone: "info" },
  draft: { label: "Draft", tone: "neutral" },
};

export function CampaignsList() {
  const [campaigns, setCampaigns] = useState<Campaign[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    fetch("/api/v1/campaigns")
      .then((r) => r.json())
      .then((json) => {
        if (json.error) throw new Error(json.error.message);
        setCampaigns(json.data ?? []);
      })
      .catch((e: Error) => setError(e.message))
      .finally(() => setLoading(false));
  }, []);

  if (loading) {
    return (
      <div className="flex items-center justify-center h-48 text-muted-foreground text-sm">
        Loading campaigns…
      </div>
    );
  }

  if (error) {
    return (
      <div className="flex items-center justify-center h-48 text-destructive text-sm">
        {error}
      </div>
    );
  }

  if (campaigns.length === 0) {
    return (
      <EmptyState icon={<MegaphoneIcon />} title="No campaigns yet." />
    );
  }

  return (
    <ListBox>
      {campaigns.map((c) => {
        const badge = STATUS_BADGE[c.status] ?? STATUS_BADGE.draft;
        return (
          <ListRow
            key={c.id}
            href={`/campaigns/${c.id}`}
            prefetch={false}
            icon={<TrophyIcon className="h-4 w-4" />}
            title={c.name}
            status={<StatusDot tone={badge.tone}>{badge.label}</StatusDot>}
            details={<><span className="capitalize">{c.type.replace(/_/g, " ")}</span> · Last updated {formatDate(c.updated_at)}</>}
          />
        );
      })}
    </ListBox>
  );
}
