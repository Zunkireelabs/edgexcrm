"use client";

import type { Icon } from "@/components/icons";
import {
  UsersIcon,
  UserPlusIcon,
  PulseIcon,
  CheckCircleIcon,
  XCircleIcon,
  GraduationCapIcon,
  PhoneIcon,
  UserMinusIcon,
  GlobeIcon,
  PercentIcon,
} from "@/components/icons";
import type { PipelineStage } from "@/types/database";
import type { LeadAggregates, WeekBucketCounts } from "@/lib/leads/aggregates";
import { StatTile, StatTileRow } from "@/components/ui/stat-tile";

/** The small coloured week-on-week change shown top-right of a tile (same as the Pulse tiles). */
function TrendPct({ thisWeek, lastWeek }: { thisWeek: number; lastWeek: number }) {
  const up = thisWeek > lastWeek, down = thisWeek < lastWeek;
  const pct = lastWeek === 0 ? (thisWeek === 0 ? 0 : 100) : Math.round(((thisWeek - lastWeek) / lastWeek) * 100);
  return <span className={`text-[12px] font-medium ${up ? "text-emerald-600" : down ? "text-red-600" : "text-black/45"}`}>{`${pct >= 0 ? "+" : ""}${pct}%`}</span>;
}

// Legacy hardcoded stats (used when no stages are provided, e.g. education insights widget)
const LEGACY_STATS = [
  { key: "total", label: "Total leads", Icon: UsersIcon },
  { key: "new", label: "New", Icon: UserPlusIcon },
  { key: "contacted", label: "Contacted", Icon: PhoneIcon },
  { key: "enrolled", label: "Enrolled", Icon: GraduationCapIcon },
  { key: "rejected", label: "Rejected", Icon: XCircleIcon },
];

// Extra legacy-branch tiles that round out the grid to match the reference dashboard's
// tall-tile + 8-tile-grid layout — see docs discussion on the dashboard-ui-refresh branch.
const LEGACY_EXTRA_STATS = [
  { key: "unassigned", label: "Unassigned", Icon: UserMinusIcon },
  { key: "active-sources", label: "Active sources", Icon: GlobeIcon },
  { key: "team-members", label: "Team members", Icon: UsersIcon },
  { key: "conversion-rate", label: "Conversion rate", Icon: PercentIcon },
];

function emptyBucket(): WeekBucketCounts {
  return { all: 0, thisWeek: 0, lastWeek: 0 };
}

function sumBuckets(list: WeekBucketCounts[]): WeekBucketCounts {
  return list.reduce(
    (acc, b) => ({ all: acc.all + b.all, thisWeek: acc.thisWeek + b.thisWeek, lastWeek: acc.lastWeek + b.lastWeek }),
    emptyBucket(),
  );
}

export interface LegacyKpiTile {
  key: string;
  label: string;
  Icon: Icon;
  suffix: string;
  count: number;
  thisWeek: number;
  lastWeek: number;
}

/**
 * Same hardcoded-status tile set as StatsCards' legacy fallback branch below, factored
 * out so the Insights dashboard builder can offer these as individually selectable
 * "kpi-*" widgets (see widget-catalog.ts) instead of only the fixed 9-tile "stats" block.
 */
export function computeLegacyKpiStats(
  aggregates: LeadAggregates,
  teamMemberCount?: number,
  activeSourceCount?: number,
): Record<string, LegacyKpiTile> {
  const totalBucket = sumBuckets(Object.values(aggregates.status));
  const bucketFor = (statusKey: string) => aggregates.status[statusKey] ?? emptyBucket();

  const unassignedCount = aggregates.counselor["(unassigned)"] ?? 0;
  const conversionRate =
    totalBucket.all === 0 ? 0 : Math.round((bucketFor("enrolled").all / totalBucket.all) * 100);

  // No week-bucketed source data exists for unassigned/active-sources/team-members/
  // conversion-rate (RPC dimensions are point-in-time counts, not this-week/last-week
  // like `status`) — pin this-week === last-week so the trend badge renders a flat
  // "neutral" arrow instead of a fabricated up/down signal.
  const pointInTime: Record<string, number> = {
    unassigned: unassignedCount,
    "active-sources": activeSourceCount ?? 0,
    "team-members": teamMemberCount ?? 0,
    "conversion-rate": conversionRate,
  };

  const tiles: Record<string, LegacyKpiTile> = {};
  for (const { key, label, Icon } of [...LEGACY_STATS, ...LEGACY_EXTRA_STATS]) {
    const bucket = key in pointInTime
      ? { all: pointInTime[key], thisWeek: pointInTime[key], lastWeek: pointInTime[key] }
      : bucketFor(key === "total" ? "" : key);
    tiles[key] = {
      key,
      label,
      Icon,
      suffix: key === "conversion-rate" ? "%" : "",
      count: key === "total" ? totalBucket.all : bucket.all,
      thisWeek: key === "total" ? totalBucket.thisWeek : bucket.thisWeek,
      lastWeek: key === "total" ? totalBucket.lastWeek : bucket.lastWeek,
    };
  }
  return tiles;
}

/**
 * Reproduces matchesStage()'s dispatch (a lead counts toward a stage if its
 * stage_id matches, else — only when stage_id is null — if its status matches the
 * stage's slug) at the pre-aggregated level: `stage` is keyed by stage_id,
 * `stageFallbackStatus` is keyed by status but ONLY over rows with stage_id NULL,
 * so summing the two per stage can never double-count a lead.
 */
export function resolveStageBucketCounts(
  stage: Record<string, WeekBucketCounts>,
  stageFallbackStatus: Record<string, WeekBucketCounts>,
  pipelineStage: PipelineStage,
): WeekBucketCounts {
  const byId = stage[pipelineStage.id];
  const byFallback = stageFallbackStatus[pipelineStage.slug];
  return sumBuckets([byId ?? emptyBucket(), byFallback ?? emptyBucket()]);
}

interface StatsCardsProps {
  aggregates: LeadAggregates;
  stages?: PipelineStage[];
  onFilterClick?: (status: string | null) => void;
  activeFilter?: string | null;
  /** Legacy-branch-only extras (Insights "Stats cards" widget) — count of the tenant's team,
   * from the same `memberMap` the Leads-by-Counselor widget already receives. */
  teamMemberCount?: number;
  /** Legacy-branch-only extra — count of distinct lead sources, from the same `sourceCounts`
   * the Leads-by-Source widget already receives. */
  activeSourceCount?: number;
  /** True when the dashboard's top-right date filter is set to something other than
   * "All time" — see DateRangeFilter. Suppresses every card's trend badge/footer at
   * once (see StatCardProps.hideTrend for why). */
  hideTrend?: boolean;
}

interface KpiTileProps {
  /** Key from LEGACY_STATS/LEGACY_EXTRA_STATS — see widget-catalog.ts's "kpi-*" entries. */
  metricKey: string;
  aggregates: LeadAggregates;
  teamMemberCount?: number;
  activeSourceCount?: number;
  hideTrend?: boolean;
}

/** Single-metric tile for the Insights dashboard builder — lets a custom dashboard pick
 * just the KPIs relevant to the other widgets it has, instead of the fixed 9-tile "stats"
 * block. Reuses the same computation and StatCard as StatsCards' legacy branch. */
export function KpiTile({ metricKey, aggregates, teamMemberCount, activeSourceCount, hideTrend = false }: KpiTileProps) {
  const tiles = computeLegacyKpiStats(aggregates, teamMemberCount, activeSourceCount);
  const tile = tiles[metricKey];
  if (!tile) return null;

  return (
    <StatTile
      label={tile.label}
      value={<>{tile.count}{tile.suffix}</>}
      trailing={hideTrend ? undefined : <TrendPct thisWeek={tile.thisWeek} lastWeek={tile.lastWeek} />}
    />
  );
}

export function StatsCards({ aggregates, stages, onFilterClick, activeFilter, teamMemberCount, activeSourceCount, hideTrend = false }: StatsCardsProps) {
  const handleClick = (key: string) => {
    if (!onFilterClick) return;
    if (key === "total") {
      onFilterClick(null);
    } else {
      onFilterClick(activeFilter === key ? null : key);
    }
  };

  // Stage-driven cards when stages are available
  if (stages && stages.length > 0) {
    const sorted = [...stages].sort((a, b) => a.position - b.position);
    const defaultStage = sorted.find((s) => s.is_default) ?? sorted[0];
    const wonStages = sorted.filter((s) => s.is_terminal && s.terminal_type === "won");
    const lostStages = sorted.filter((s) => s.is_terminal && s.terminal_type === "lost");
    const inProgressStages = sorted.filter((s) => !s.is_terminal && s.id !== defaultStage?.id);

    const wonLabel = wonStages[0]?.name ?? "Won";
    const lostLabel = lostStages[0]?.name ?? "Lost";

    const stageBucket = (s: PipelineStage) =>
      resolveStageBucketCounts(aggregates.stage, aggregates.stageFallbackStatus, s);

    const totalBucket = sumBuckets(Object.values(aggregates.status));
    const newBucket = defaultStage ? stageBucket(defaultStage) : emptyBucket();
    const inProgressBucket = sumBuckets(inProgressStages.map(stageBucket));
    const wonBucket = sumBuckets(wonStages.map(stageBucket));
    const lostBucket = sumBuckets(lostStages.map(stageBucket));

    const cards = [
      { key: "total", label: "Total leads", bucket: totalBucket, Icon: UsersIcon },
      { key: "new", label: "New", bucket: newBucket, Icon: UserPlusIcon },
      { key: "in-progress", label: "In progress", bucket: inProgressBucket, Icon: PulseIcon },
      { key: "won", label: wonLabel, bucket: wonBucket, Icon: CheckCircleIcon },
      { key: "lost", label: lostLabel, bucket: lostBucket, Icon: XCircleIcon },
    ];

    return (
      <StatTileRow columns={5}>
        {cards.map(({ key, label, bucket }) => {
          const isActive = activeFilter === key || (key === "total" && activeFilter === null);
          return (
            <StatTile
              key={key}
              label={label}
              value={bucket.all}
              trailing={hideTrend ? undefined : <TrendPct thisWeek={bucket.thisWeek} lastWeek={bucket.lastWeek} />}
              onClick={onFilterClick ? () => handleClick(key) : undefined}
              className={isActive && onFilterClick ? "ring-2 ring-inset ring-primary" : undefined}
            />
          );
        })}
      </StatTileRow>
    );
  }

  // Legacy fallback (hardcoded statuses) — used by the Insights "Stats cards" widget
  const tiles = computeLegacyKpiStats(aggregates, teamMemberCount, activeSourceCount);
  return (
    <StatTileRow columns={3}>
      {[...LEGACY_STATS, ...LEGACY_EXTRA_STATS].map(({ key, label }) => {
        const t = tiles[key];
        const isActive = key === "total" ? activeFilter === null : activeFilter === key;
        return (
          <StatTile
            key={key}
            label={label}
            value={<>{t.count}{t.suffix}</>}
            trailing={hideTrend ? undefined : <TrendPct thisWeek={t.thisWeek} lastWeek={t.lastWeek} />}
            onClick={onFilterClick ? () => handleClick(key) : undefined}
            className={isActive && onFilterClick ? "ring-2 ring-inset ring-primary" : undefined}
          />
        );
      })}
    </StatTileRow>
  );
}
