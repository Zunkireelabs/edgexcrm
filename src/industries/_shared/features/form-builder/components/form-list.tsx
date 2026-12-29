"use client";

// The Forms page (EDGEX-321): which forms people use, how to share one, and where the answers are.
import { useState } from "react";
import Link from "next/link";
import { toast } from "sonner";
import { DotsThreeIcon, FileTextIcon, MagnifyingGlassIcon, PlusIcon } from "@/components/icons";
import { Button } from "@/components/ui/button";
import { useConfirm } from "@/components/ui/confirm-dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { EmptyState } from "@/components/ui/empty-state";
import { Input } from "@/components/ui/input";
import { ListBox } from "@/components/ui/list-row";
import { Pill, ROUNDED_ROWS } from "@/components/ui/list-states";
import { PageTitle } from "@/components/ui/page-title";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { StatTile, StatTileRow } from "@/components/ui/stat-tile";
import type { FormConfig } from "@/types/database";

type Counts = Record<string, { total: number; last30d: number }>;
type Filter = "all" | "on" | "off";

interface FormListProps {
  forms: FormConfig[];
  tenantSlug: string;
  /** null = the counts could not be read. A form missing from it has never been filled in. */
  submissionCounts: Counts | null;
  /** The website keys panel; shown only when asked for. */
  keys?: React.ReactNode;
}

const n = (value: number) => value.toLocaleString("en-US");
const times = (value: number) => `${n(value)} ${value === 1 ? "time" : "times"}`;
const NONE = { total: 0, last30d: 0 };

/** Highest in the last 30 days; on a tie the higher total, then the name. */
function mostUsed(forms: FormConfig[], counts: Counts): FormConfig | null {
  const of = (f: FormConfig) => counts[f.id] ?? NONE;
  const [top] = [...forms].sort(
    (a, b) => of(b).last30d - of(a).last30d || of(b).total - of(a).total || a.name.localeCompare(b.name)
  );
  return top && of(top).last30d > 0 ? top : null;
}

function UsageLine({ form, count }: { form: FormConfig; count: { total: number; last30d: number } }) {
  const look = "text-[13px]";
  if (!form.is_active) {
    // "Switched off", not "nobody can fill it in": a page opened before can still send (/api/v1/leads does not check).
    return (
      <p className={`${look} text-muted-foreground`}>
        Switched off. {count.total > 0 ? `Filled in ${times(count.total)} before.` : "No answers yet."}
      </p>
    );
  }
  if (count.last30d > 0) {
    return (
      <p className={look}>
        Filled in <b>{times(count.last30d)}</b> in the last 30 days. {n(count.total)} in total.
      </p>
    );
  }
  if (count.total > 0) return <p className={`${look} text-[#8a5a00]`}>No answers in the last 30 days. {n(count.total)} in total.</p>;
  return <p className={`${look} text-muted-foreground`}>No answers yet.</p>;
}

export function FormList({ forms: initialForms, tenantSlug, submissionCounts, keys }: FormListProps) {
  const [forms, setForms] = useState(initialForms);
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<Filter>("all");
  const [busy, setBusy] = useState<string | null>(null);
  // once opened the panel stays mounted: hiding it must not lose a new key that is still on screen
  const [keysState, setKeysState] = useState<"unopened" | "open" | "hidden">("unopened");
  const { confirm, confirmDialog } = useConfirm();

  const needle = query.trim().toLowerCase();
  const matches: Record<Filter, (f: FormConfig) => boolean> = { all: () => true, on: (f) => f.is_active, off: (f) => !f.is_active };
  const shown = forms.filter((f) => matches[filter](f) && f.name.toLowerCase().includes(needle));
  const top = submissionCounts ? mostUsed(forms, submissionCounts) : null;
  const filled30 = submissionCounts ? forms.reduce((sum, f) => sum + (submissionCounts[f.id]?.last30d ?? 0), 0) : 0;

  async function run(form: FormConfig, path: string, init: RequestInit, failed: string, done: (res: Response) => Promise<void> | void) {
    setBusy(form.id);
    try {
      const res = await fetch(`/api/v1/form-configs/${form.id}${path}`, init);
      if (!res.ok) throw new Error();
      await done(res);
    } catch {
      toast.error(failed);
    } finally {
      setBusy(null);
    }
  }

  async function setActive(form: FormConfig, on: boolean) {
    if (
      !on &&
      !(await confirm({
        title: "Switch off this form?",
        description: "People who open its link can't fill it in until you switch it on again.",
        confirmLabel: "Switch off",
        tone: "default",
      }))
    )
      return;
    await run(
      form,
      "",
      { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ is_active: on }) },
      `Couldn't switch the form ${on ? "on" : "off"}. Try again.`,
      () => {
        setForms((prev) => prev.map((f) => (f.id === form.id ? { ...f, is_active: on } : f)));
        toast.success(on ? "Form switched on" : "Form switched off");
      }
    );
  }

  const copyForm = (form: FormConfig) =>
    run(form, "/duplicate", { method: "POST" }, "Couldn't make a copy. Try again.", async (res) => {
      const { data } = await res.json();
      setForms((prev) => [data, ...prev]);
      toast.success("Copy made. It is off until you switch it on.");
    });

  async function deleteForm(form: FormConfig) {
    const ok = await confirm({
      title: `Delete ${form.name}?`,
      description: "Links to this form stop working. This can't be undone.",
      confirmLabel: "Delete",
    });
    if (!ok) return;
    await run(form, "", { method: "DELETE" }, "Couldn't delete the form. Try again.", () => {
      setForms((prev) => prev.filter((f) => f.id !== form.id));
      toast.success("Form deleted");
    });
  }

  const address = (form: FormConfig) => `${window.location.origin}/form/${tenantSlug}/${form.slug}`;

  async function copyLink(form: FormConfig) {
    try {
      await navigator.clipboard.writeText(address(form));
      toast.success("Link copied");
    } catch {
      toast.error("Couldn't copy the link. Use Open the form and copy its address.");
    }
  }

  const row = (form: FormConfig) => {
    const color = (form.branding as { primary_color?: string } | null)?.primary_color || "#6366f1";
    return (
      <div key={form.id} data-testid="form-row" className="grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-3.5 gap-y-2.5 px-4 py-3.5 @min-[640px]/forms:flex">
        <span aria-hidden className="grid size-9 shrink-0 place-items-center rounded-[10px] text-sm font-semibold" style={{ background: `${color}1a`, color }}>
          {Array.from(form.name.trim())[0]?.toUpperCase() ?? <FileTextIcon className="size-4" />}
        </span>
        <div className="min-w-0 flex-1 [overflow-wrap:anywhere]">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="min-w-0 text-sm font-semibold">{form.name}</h3>
            <Pill tone={form.is_active ? "green" : "neutral"}>{form.is_active ? "On" : "Off"}</Pill>
          </div>
          {submissionCounts && <UsageLine form={form} count={submissionCounts[form.id] ?? NONE} />}
        </div>
        <div className="col-start-2 flex shrink-0 flex-wrap items-center gap-2">
          {form.is_active ? (
            <Button size="sm" variant="outline" aria-label={`Copy link of ${form.name}`} onClick={() => copyLink(form)}>Copy link</Button>
          ) : (
            <Button size="sm" variant="outline" aria-label={`Switch on ${form.name}`} disabled={busy === form.id} onClick={() => setActive(form, true)}>Switch on</Button>
          )}
          <Button size="sm" variant="outline" asChild>
            <Link href={`/forms/${form.id}?tab=submissions`} prefetch={false} aria-label={`See answers of ${form.name}`}>See answers</Link>
          </Button>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button size="icon" variant="ghost" className="h-8 w-8" aria-label={`More choices for ${form.name}`} disabled={busy === form.id}>
                <DotsThreeIcon className="h-4 w-4" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem asChild>
                <Link href={`/forms/${form.id}`} prefetch={false}>Edit</Link>
              </DropdownMenuItem>
              {form.is_active && (
                <>
                  <DropdownMenuItem onClick={() => window.open(address(form), "_blank")}>Open the form</DropdownMenuItem>
                  <DropdownMenuItem onClick={() => setActive(form, false)}>Switch off</DropdownMenuItem>
                </>
              )}
              <DropdownMenuItem onClick={() => copyForm(form)}>Make a copy</DropdownMenuItem>
              <DropdownMenuItem variant="destructive" onClick={() => deleteForm(form)}>Delete</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>
    );
  };

  const newForm = (
    <Button asChild variant="create" size="create">
      <Link href="/forms/new">
        <PlusIcon />
        New form
      </Link>
    </Button>
  );

  return (
    <div className="@container/forms flex flex-col gap-4">
      <PageTitle description="Share a form. Everyone who fills it in becomes a lead." actions={newForm}>
        Forms
      </PageTitle>

      {forms.length === 0 ? (
        <div data-look="v2" className="flex flex-col items-center rounded-[14px] px-6 py-10 text-center shadow-[inset_0_0_0_1px_#eeeff1]">
          <span aria-hidden className="mb-3 inline-flex size-10 items-center justify-center rounded-full bg-[#f6f7f9] text-[#6b6f76]">
            <FileTextIcon className="size-5" />
          </span>
          <h3 className="text-sm font-medium">No forms yet</h3>
          <ol className="mt-3 list-decimal pl-5 text-left text-[13px] text-muted-foreground">
            <li>Make a form</li>
            <li>Share its link</li>
            <li>New leads arrive in EdgeX</li>
          </ol>
          <Button asChild size="sm" className="mt-4">
            <Link href="/forms/new">New form</Link>
          </Button>
        </div>
      ) : (
        <>
          {submissionCounts && (
            <StatTileRow raised columns={2}>
              <StatTile label="Filled in, last 30 days" value={n(filled30)} note="All forms together" />
              <StatTile
                label="Most used form"
                value={
                  <span className="block text-[20px] leading-snug [overflow-wrap:anywhere] @max-[640px]/statbox:text-[14px]">
                    {top ? top.name : "None yet"}
                  </span>
                }
                note={top ? `Filled in ${times(submissionCounts[top.id].last30d)} in the last 30 days` : undefined}
              />
            </StatTileRow>
          )}

          {/* one line on a phone, sliding sideways */}
          <div className="flex items-center gap-2.5 overflow-x-auto pb-1">
            <div className="relative w-[180px] shrink-0 sm:w-[230px]">
              <MagnifyingGlassIcon aria-hidden className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
              <Input type="search" className="h-8 pl-8" maxLength={100} value={query} onChange={(e) => setQuery(e.target.value)} aria-label="Search by name" placeholder="Search by name" />
            </div>
            <div className="shrink-0">
              <SegmentedControl
                aria-label="Filter"
                value={filter}
                onValueChange={(v) => setFilter(v as Filter)}
                items={[
                  { value: "all", label: "All", count: forms.length },
                  { value: "on", label: "On", count: forms.filter(matches.on).length },
                  { value: "off", label: "Off", count: forms.filter(matches.off).length },
                ]}
              />
            </div>
          </div>

          {shown.length === 0 ? (
            <EmptyState
              icon={<MagnifyingGlassIcon />}
              title="No form found"
              cta="Clear search and filter"
              onCta={() => {
                setQuery("");
                setFilter("all");
              }}
            />
          ) : (
            <ListBox raised className={ROUNDED_ROWS}>{shown.map(row)}</ListBox>
          )}
        </>
      )}

      <section aria-label="More tools" className="mt-2 flex flex-col gap-2.5">
        <h2 className="text-sm font-semibold">More tools</h2>
        <ListBox raised className={ROUNDED_ROWS}>
          <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3.5">
            <div className="min-w-0">
              <h3 className="text-sm font-semibold">Links for ads and posts</h3>
              <p className="text-[13px] text-muted-foreground">See which ad or post each lead came from.</p>
            </div>
            <Button asChild size="sm" variant="outline">
              <Link href="/forms/utm-builder">Make a link</Link>
            </Button>
          </div>
          {keys && (
            <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3.5">
              <div className="min-w-0">
                <h3 className="text-sm font-semibold">Website keys</h3>
                <p className="text-[13px] text-muted-foreground">For your developer, to connect a form on your own website.</p>
              </div>
              <Button size="sm" variant="outline" aria-expanded={keysState === "open"} onClick={() => setKeysState(keysState === "open" ? "hidden" : "open")}>
                {keysState === "open" ? "Hide keys" : "Show keys"}
              </Button>
            </div>
          )}
        </ListBox>
        {keys && keysState !== "unopened" && <div hidden={keysState !== "open"}>{keys}</div>}
      </section>

      {confirmDialog}
    </div>
  );
}
