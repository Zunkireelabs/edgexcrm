"use client";

// Outreach -> People: who is in which message plan, searched and filtered, 20 at a time.
import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { toast } from "sonner";
import { DotsThreeIcon, MagnifyingGlassIcon } from "@/components/icons";
import { Button } from "@/components/ui/button";
import { useConfirm } from "@/components/ui/confirm-dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { EmptyState } from "@/components/ui/empty-state";
import { Input } from "@/components/ui/input";
import { ListBox } from "@/components/ui/list-row";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { ListLoading, LoadFailed, OutreachEmpty, OUTREACH_BOX, Pill } from "./outreach-parts";
import type { OutreachChannel } from "../lib/channel";
import type { PeopleView } from "../lib/people";

interface Enrollment {
  id: string;
  lead_id: string;
  assigned_to: string | null;
  status: "active" | "paused" | "completed" | "unenrolled";
  stop_reason?: "replied" | "sequence_paused" | "suppressed" | "stage_left" | null;
  current_step_order: number;
  email_sequences: { name: string; email_sequence_steps?: { count: number }[] } | null;
  leads: { first_name: string | null; last_name: string | null } | null;
}

const VIEWS: { value: PeopleView; label: string }[] = [
  { value: "all", label: "All" },
  { value: "active", label: "Getting messages" },
  { value: "replied", label: "Replied" },
  { value: "paused", label: "Paused" },
  { value: "finished", label: "Finished" },
];

const PAGE_SIZE = 20;
const SEARCH_WAIT_MS = 300;

interface EnrollmentsTableProps {
  isAdmin: boolean;
  currentUserId?: string;
  channel?: OutreachChannel;
  view: PeopleView;
  onViewChange: (view: PeopleView) => void;
  counts?: Record<PeopleView, number>;
  onChanged?: () => void;
  onNewPlan?: () => void;
}

function status(person: Enrollment): { text: string; tone: "neutral" | "blue" | "green" | "red" } {
  if (person.stop_reason === "replied") return { text: "Replied", tone: "green" };
  if (person.stop_reason === "suppressed") return { text: "Do not contact", tone: "red" };
  if (person.status === "active") return { text: "Getting messages", tone: "blue" };
  return { text: { paused: "Paused", completed: "Finished", unenrolled: "Removed" }[person.status], tone: "neutral" };
}

/** "done", not "sent": a skipped message counts too. Never more than the plan still has. */
function progress(person: Enrollment): string {
  const total = person.email_sequences?.email_sequence_steps?.[0]?.count ?? 0;
  const done = Math.min(total, person.status === "completed" ? total : Math.max(0, person.current_step_order - 1));
  if (total === 0) return "";
  return done === 0 ? "not started" : `${done} of ${total} messages done`;
}

export function EnrollmentsTable({ isAdmin, currentUserId, channel = "email", view, onViewChange, counts, onChanged, onNewPlan }: EnrollmentsTableProps) {
  const [query, setQuery] = useState("");
  const [search, setSearch] = useState("");
  const [loaded, setLoaded] = useState<{ key: string; items: Enrollment[]; total: number; atEnd: boolean; failed: boolean } | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const { confirm, confirmDialog } = useConfirm();
  const latest = useRef(0);
  const key = `${view} ${search}`;

  useEffect(() => {
    const timer = setTimeout(() => setSearch(query.trim()), SEARCH_WAIT_MS);
    return () => clearTimeout(timer);
  }, [query]);

  const load = useCallback(
    /** `onScreen` (Show more only): the rows already listed. */
    async (onScreen?: Enrollment[]) => {
      const mine = ++latest.current;
      const seen = new Set((onScreen ?? []).map((p) => p.id));
      let page = onScreen ? Math.floor(onScreen.length / PAGE_SIZE) + 1 : 1;
      const params = new URLSearchParams({ channel, view });
      if (search) params.set("q", search);
      try {
        const fetchPage = async () => {
          params.set("page", String(page));
          const res = await fetch(`/api/v1/outreach/enrollments?${params}`);
          if (!res.ok) throw new Error();
          return (await res.json()) as { data: Enrollment[]; meta?: { total: number } };
        };
        let json = await fetchPage();
        // people added meanwhile push rows down, so a page can be all repeats: go on until one brings somebody new
        while (onScreen && mine === latest.current && json.data.every((p) => seen.has(p.id)) && page * PAGE_SIZE < (json.meta?.total ?? 0)) {
          page += 1;
          json = await fetchPage();
        }
        if (mine !== latest.current) return;
        const total = json.meta?.total ?? json.data.length;
        const items = [...(onScreen ?? []), ...json.data.filter((p) => !seen.has(p.id))];
        setLoaded({ key: `${view} ${search}`, items, total, atEnd: page * PAGE_SIZE >= total, failed: false });
      } catch {
        if (mine !== latest.current) return;
        if (onScreen) toast.error("Couldn't load more. Try again.");
        else setLoaded({ key: `${view} ${search}`, items: [], total: 0, atEnd: true, failed: true });
      }
      setLoadingMore(false);
    },
    [channel, view, search],
  );

  useEffect(() => void Promise.resolve().then(() => load()), [load]);

  const loading = loaded?.key !== key;
  const items = loaded?.items ?? [];

  const run = async (person: Enrollment, action: "pause" | "resume" | "unenroll") => {
    setBusyId(person.id);
    try {
      const res = await fetch(`/api/v1/outreach/enrollments/${person.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action }),
      });
      if (!res.ok) {
        const json = await res.json().catch(() => null);
        toast.error(json?.error?.message ?? "That didn't work. Try again.");
        return;
      }
      toast.success(action === "pause" ? "Paused" : action === "resume" ? "Resumed" : "Removed");
      await load();
      onChanged?.();
    } finally {
      setBusyId(null);
    }
  };

  const resume = async (person: Enrollment) => {
    if (person.stop_reason === "replied" && !(await confirm({ title: "They replied. Start the messages again?", description: "The next message in this plan will be sent to them.", confirmLabel: "Start again", tone: "default" }))) return;
    await run(person, "resume");
  };

  const remove = async (person: Enrollment, name: string) => {
    if (!(await confirm({ title: `Remove ${name}?`, description: "No more messages from this plan will be sent to them.", confirmLabel: "Remove" }))) return;
    await run(person, "unenroll");
  };

  const row = (person: Enrollment) => {
    const name = [person.leads?.first_name, person.leads?.last_name].filter(Boolean).join(" ") || "Unknown lead";
    const state = status(person);
    const manage = (isAdmin || person.assigned_to === currentUserId) && (person.status === "active" || person.status === "paused");
    return (
      <div key={person.id} data-testid="person-row" className="flex flex-wrap items-center gap-x-3.5 gap-y-2 px-4 py-3.5">
        <div className="min-w-0 flex-1 basis-[240px] text-[13px] [overflow-wrap:anywhere]">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="min-w-0 text-sm font-semibold">{name}</h3>
            <Pill tone={state.tone}>{state.text}</Pill>
          </div>
          <p className="text-muted-foreground">
            {[person.email_sequences?.name ?? "Message plan", progress(person)].filter(Boolean).join(", ")}
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <Button size="sm" variant="outline" asChild>
            <Link href={`/leads/${person.lead_id}`} aria-label={`Open lead ${name}`}>Open lead</Link>
          </Button>
          {manage ? (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button size="icon" variant="ghost" className="h-8 w-8" disabled={busyId === person.id} aria-label={`More choices for ${name}`}>
                  <DotsThreeIcon className="h-4 w-4" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                {person.status === "active" ? (
                  <DropdownMenuItem onClick={() => run(person, "pause")}>Pause</DropdownMenuItem>
                ) : (
                  <DropdownMenuItem onClick={() => resume(person)}>Resume</DropdownMenuItem>
                )}
                <DropdownMenuItem variant="destructive" onClick={() => remove(person, name)}>Remove</DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          ) : (
            <span aria-hidden className="w-8" />
          )}
        </div>
      </div>
    );
  };

  const nobodyAtAll = !loading && !loaded?.failed && items.length === 0 && !search && (counts ? counts.all === 0 : view === "all");

  return (
    <div className="flex flex-col gap-3 pt-2">
      {nobodyAtAll ? (
        <OutreachEmpty title="Nobody is getting messages yet" onNew={onNewPlan} />
      ) : (
        <>
          {/* one line on a phone, sliding sideways */}
          <div className="flex items-center gap-2.5 overflow-x-auto pb-1">
            <div className="relative w-[180px] shrink-0 sm:w-[230px]">
              <MagnifyingGlassIcon aria-hidden className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
              <Input type="search" className="h-8 pl-8" maxLength={100} value={query} onChange={(e) => setQuery(e.target.value)} aria-label="Search by name" placeholder="Search by name" />
            </div>
            <div className="shrink-0">
              <SegmentedControl
                aria-label="Filter"
                value={view}
                onValueChange={(v) => onViewChange(v as PeopleView)}
                items={VIEWS.map((v) => ({ ...v, count: counts?.[v.value] }))}
              />
            </div>
          </div>

          {loading && items.length === 0 ? (
            <ListLoading />
          ) : loaded?.failed && !loading ? (
            <LoadFailed onRetry={() => load()} />
          ) : items.length === 0 ? (
            <EmptyState
              icon={<MagnifyingGlassIcon />}
              title="Nobody found"
              cta="Clear search and filter"
              onCta={() => {
                setQuery("");
                setSearch("");
                onViewChange("all");
              }}
            />
          ) : (
            <div aria-busy={loading} className={loading ? "opacity-60 transition-opacity" : undefined}>
              <ListBox raised className={OUTREACH_BOX}>{items.map(row)}</ListBox>
            </div>
          )}

          {loaded && loaded.total > PAGE_SIZE && items.length > 0 && (
            <div className="flex items-center justify-center gap-3 pt-1 text-[13px] text-muted-foreground">
              Showing {items.length} of {loaded.total}
              {!loaded.atEnd && (
                <Button
                  variant="outline"
                  size="sm"
                  disabled={loadingMore || loading}
                  onClick={() => {
                    setLoadingMore(true);
                    load(items);
                  }}
                >
                  Show more
                </Button>
              )}
            </div>
          )}
        </>
      )}
      {confirmDialog}
    </div>
  );
}
