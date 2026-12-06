"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { Card, CardContent } from "@/components/ui/card";
import { MegaphoneIcon, TrophyIcon } from "@/components/icons";
import { StatusDot, type StatusDotTone } from "@/components/ui/status-dot";
import { formatDate } from "@/lib/date";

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
      <div className="flex flex-col items-center justify-center h-48 gap-2 text-muted-foreground">
        <MegaphoneIcon className="h-8 w-8 opacity-40" />
        <p className="text-sm">No campaigns yet.</p>
      </div>
    );
  }

  return (
    <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
      {campaigns.map((c) => {
        const badge = STATUS_BADGE[c.status] ?? STATUS_BADGE.draft;
        return (
          <Link key={c.id} href={`/campaigns/${c.id}`} prefetch={false} className="block">
            <Card className="hover:shadow-md transition-shadow cursor-pointer h-full">
              <CardContent className="p-5 flex flex-col gap-3">
                <div className="flex items-start justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <TrophyIcon className="h-4 w-4 shrink-0 text-muted-foreground" />
                    <span className="font-medium text-sm leading-tight truncate">{c.name}</span>
                  </div>
                  <StatusDot tone={badge.tone}>{badge.label}</StatusDot>
                </div>
                <p className="text-xs text-muted-foreground capitalize">
                  {c.type.replace(/_/g, " ")}
                </p>
                <p className="text-xs text-muted-foreground mt-auto">
                  Last updated {formatDate(c.updated_at)}
                </p>
              </CardContent>
            </Card>
          </Link>
        );
      })}
    </div>
  );
}
