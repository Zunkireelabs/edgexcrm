"use client";

// The five steps of an import. The file is read here in the browser; only the chosen columns are sent.
import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { DownloadIcon, UploadIcon, WarningIcon, XIcon } from "@/components/icons";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { PageTitle } from "@/components/ui/page-title";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { canUndo, rowsAreGone } from "../lib/history";
import { HistoryList } from "./history-list";
import { guessColumns, hasNeededColumns } from "../lib/columns";
import { FIELD_LABELS, IMPORT_FIELDS, IMPORT_SOURCE, MAX_IMPORT_ROWS, type ImportField, type ImportValues } from "../lib/fields";
import type { FileTable } from "../lib/sheet";
import { readImportFile } from "../lib/read-file";
import type { ImportOptions } from "../server/options";
import { call, type CheckedImportRow, type ImportSummary } from "./api";
import { RowsTable, Step } from "./parts";

const CHUNK = 1000;
const NONE = "none";
// Home offers "Assign as suggested" up to this many (MAX_ASSIGN_IDS in home/server/load-manager.ts).
const ASSIGN_LIMIT = 500;
const TITLES = ["Upload your file", "Check your columns", "Choose where they go", "Check the people", "Import"];
const TABS = {
  new: ["New", "These people are not in EdgeX yet. They will be added."],
  have: ["Already in EdgeX", "Already a lead or a contact: same email, or same phone and name. We skip them, and nothing changes for them in EdgeX."],
  maybe: ["Maybe the same person", "Same phone, but a different name. It can be a brother or sister. Tick the ones you want to add."],
  twice: ["Twice in the file", "The same person is in your file more than once. We add the first row and skip the others."],
  bad: ["Mistakes", "These rows cannot be added. Fix them in your file and import it again. The other rows are not affected."],
} as const;
type Tab = keyof typeof TABS;
const EXAMPLE = [
  IMPORT_FIELDS.map((f) => FIELD_LABELS[f]).join(","),
  "Sample,Student One,student1@example.com,+977-9800000001,Birgunj,Nepal,Australia,Met at an event",
  "Sample,Student Two,student2@example.com,+977-9800000002,Kathmandu,Nepal,UK,",
].join("\r\n");

const n = (value: number) => value.toLocaleString("en-US");
const fullName = (v: Record<string, string>) => [v.first_name, v.last_name].filter(Boolean).join(" ") || "–";
const isBusy = (s?: ImportSummary["status"]) => s === "queued" || s === "running" || s === "undoing";

export function ImportPage({ kind, options, ownBranchId }: { kind: "lead" | "contact"; options: ImportOptions; ownBranchId?: string | null }) {
  const word = kind === "lead" ? "leads" : "contacts";
  const back = kind === "lead" ? "/leads" : "/contacts";

  const [step, setStep] = useState(1);
  const [file, setFile] = useState<{ name: string; table: FileTable } | null>(null);
  const [columns, setColumns] = useState<(ImportField | null)[]>([]);
  const [stage, setStage] = useState((options.stages.find((s) => s.intake) ?? options.stages[0])?.id ?? "");
  // Always a named branch, so what is shown is what is used: the admin's own, else the default one.
  const [branch, setBranch] = useState(
    (options.branches.find((b) => b.id === ownBranchId) ?? options.branches.find((b) => b.isDefault) ?? options.branches[0])?.id ?? NONE,
  );
  const [assignee, setAssignee] = useState(NONE);
  const [source, setSource] = useState<string>(IMPORT_SOURCE);
  const [imp, setImp] = useState<ImportSummary | null>(null);
  const [tab, setTab] = useState<Tab>("new");
  const [page, setPage] = useState(1);
  const [rows, setRows] = useState<{ data: CheckedImportRow[]; pages: number } | null>(null);
  const [ticked, setTicked] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [askUndo, setAskUndo] = useState(false);
  const checkedColumns = useRef("");
  // The message sits at the top; the person is often at a later step further down.
  const errorBox = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!error) return;
    errorBox.current?.scrollIntoView({ block: "nearest" });
    errorBox.current?.focus();
  }, [error]);

  const run = async (label: string, work: () => Promise<void>) => {
    setBusy(label);
    setError(null);
    try {
      await work();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong. Try again.");
    } finally {
      setBusy(null);
    }
  };

  const load = useCallback(async (id: string) => setImp(await call<ImportSummary>(`/${id}`)), []);

  // A reload (or coming back later) shows the same import: its id is in the address.
  useEffect(() => {
    const id = new URLSearchParams(window.location.search).get("id");
    if (!id) return;
    call<ImportSummary>(`/${id}`)
      .then((found) => {
        if (found.status === "draft" || found.status === "checking" || found.status === "ready") return;
        setImp(found);
        setStep(5);
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    if (!imp || !isBusy(imp.status)) return;
    const timer = setInterval(() => void load(imp.id).catch(() => {}), 2000);
    return () => clearInterval(timer);
  }, [imp, load]);

  const checkedId = step === 4 ? imp?.id : undefined;
  useEffect(() => {
    if (!checkedId) return;
    let stale = false;
    setRows(null);
    call<{ data: CheckedImportRow[]; meta: { totalPages: number } }>(`/${checkedId}/rows?result=${tab}&page=${page}`)
      .then((r) => !stale && setRows({ data: r.data, pages: r.meta.totalPages }))
      .catch((err: Error) => !stale && setError(err.message));
    return () => {
      stale = true;
    };
  }, [checkedId, tab, page]);

  const choose = (chosen: File | undefined) =>
    chosen &&
    run("Reading your file…", async () => {
      const table = await readImportFile(chosen);
      setFile({ name: chosen.name, table });
      setColumns(guessColumns(table.headers));
      checkedColumns.current = "";
      setStep(2);
    });

  // An earlier import: its last step, as after a reload. The file of this visit is put away.
  const open = (id: string) =>
    run("Opening…", async () => {
      await load(id);
      setFile(null);
      window.history.replaceState(null, "", `?id=${id}`);
      setStep(5);
    });

  const valuesOf = (cells: string[]) => {
    const values: ImportValues = {};
    columns.forEach((field, i) => {
      if (field && cells[i]) values[field] = values[field] ? `${values[field]}\n${cells[i]}` : cells[i];
    });
    return values;
  };

  const check = () =>
    run("Checking the people…", async () => {
      const key = JSON.stringify([file!.name, columns]);
      if (checkedColumns.current !== key || !imp) {
        const { id } = await call<{ id: string }>("", { kind, file_name: file!.name });
        for (let from = 0; from < file!.table.rows.length; from += CHUNK) {
          setBusy(`Sending your file… ${n(from)} of ${n(file!.table.rows.length)} rows`);
          await call(`/${id}/rows`, { rows: file!.table.rows.slice(from, from + CHUNK).map((r) => ({ row_number: r.rowNumber, values: valuesOf(r.cells) })) });
        }
        setBusy("Checking the people…");
        await call(`/${id}/check`, {});
        await load(id);
        checkedColumns.current = key;
        setTicked(new Set());
        setTab("new");
        setPage(1);
      }
      setStep(4);
    });

  const start = () =>
    run("Starting the import…", async () => {
      await call(`/${imp!.id}/start`, {
        list_id: kind === "lead" ? stage : null,
        branch_id: branch === NONE ? null : branch,
        assigned_to: assignee === NONE ? null : assignee,
        source,
        include: [...ticked],
      });
      window.history.replaceState(null, "", `?id=${imp!.id}`);
      await load(imp!.id);
      setStep(5);
    });

  const undo = async () => {
    await call(`/${imp!.id}/undo`, {});
    await load(imp!.id);
  };

  const state = (i: number) => (i < step ? "done" : i === step ? "now" : "later") as "done" | "now" | "later";
  const change = (i: number) =>
    step > i && step < 5 ? <Button look="v2" variant="secondary" size="sm" onClick={() => setStep(i)} disabled={!!busy}>Change</Button> : undefined;
  const saved = columns.filter(Boolean).length;
  const toAdd = (imp?.new_count ?? 0) + ticked.size;
  const branchName = options.branches.find((b) => b.id === branch)?.name;
  const assigneeName = options.members.find((m) => m.id === assignee)?.name;
  const where = [kind === "lead" ? options.stages.find((s) => s.id === stage)?.name : null, branchName, assigneeName ?? "not assigned"].filter(Boolean).join(", ");

  const pick = (label: string, value: string, onChange: (v: string) => void, items: [string, string][]) => (
    <label className="flex min-w-0 flex-col gap-1 text-[12.5px] font-medium text-ds-muted">
      {label}
      <Select value={value} onValueChange={onChange}>
        <SelectTrigger aria-label={label} className="w-full"><SelectValue /></SelectTrigger>
        <SelectContent>{items.map(([v, text]) => <SelectItem key={v} value={v}>{text}</SelectItem>)}</SelectContent>
      </Select>
    </label>
  );

  const progress = imp ? imp.added_count + imp.skipped_count + imp.failed_count : 0;
  const finished = imp?.status === "completed" || imp?.status === "failed";

  return (
    <div className="mx-auto flex w-full max-w-4xl flex-col gap-3">
      <div className="flex items-start gap-3">
        <PageTitle className="min-w-0 flex-1" description={`Add many ${word} at once from an Excel or CSV file.`}>
          Import {word} from a file
        </PageTitle>
        <Button look="v2" variant="secondary" size="icon" asChild>
          <Link href={back} aria-label="Close"><XIcon aria-hidden /></Link>
        </Button>
      </div>

      {error && (
        <div ref={errorBox} tabIndex={-1} role="alert" className="scroll-mt-4 flex items-start gap-2 rounded-xl bg-[#fdf6f5] px-3.5 py-2.5 text-[13px]">
          <WarningIcon aria-hidden className="mt-0.5 size-4 shrink-0 text-red-700" />
          <span className="min-w-0">{error}</span>
        </div>
      )}
      <p role="status" className={busy ? "m-0 text-[13px] text-ds-muted" : "sr-only"}>{busy}</p>

      <Step n={1} title={TITLES[0]} state={state(1)} action={change(1)} summary={file && `${file.name}, ${n(file.table.rows.length)} rows`}>
        <div className="flex flex-wrap items-center justify-between gap-2 text-[13px] text-ds-muted">
          <span>Excel or CSV, up to {n(MAX_IMPORT_ROWS)} rows.</span>
          <Button look="v2" variant="link" asChild>
            <a href={`data:text/csv;charset=utf-8,${encodeURIComponent(`\uFEFF${EXAMPLE}`)}`} download="edgex-import-example.csv">
              <DownloadIcon aria-hidden />Download example file (.csv)
            </a>
          </Button>
        </div>
        <label
          className="mt-2 flex cursor-pointer flex-col items-center gap-1.5 rounded-xl border border-dashed border-ds-border px-4 py-8 text-center focus-within:outline-2 focus-within:outline-ds-accent hover:bg-ds-hover"
          onDragOver={(e) => e.preventDefault()}
          onDrop={(e) => {
            e.preventDefault();
            void choose(e.dataTransfer.files[0]);
          }}
        >
          <UploadIcon aria-hidden className="size-5 text-ds-muted" />
          <b className="text-[13px] font-semibold">Choose your file, or drag and drop it here</b>
          <span className="text-[12px] text-ds-faint">.csv or .xlsx</span>
          <input type="file" accept=".csv,.xlsx" className="sr-only" disabled={!!busy} onChange={(e) => { void choose(e.target.files?.[0]); e.target.value = ""; }} />
        </label>
        {step === 1 && <HistoryList kind={kind} onOpen={(id) => void open(id)} />}
      </Step>

      <Step n={2} title={TITLES[1]} state={state(2)} action={change(2)} summary={file && `${saved} columns saved, ${columns.length - saved} left out`}>
        {file && (
          <>
            <p className="m-0 mb-2 text-[13px] text-ds-muted">
              EdgeX filled this in for you. Look at each line. If one is wrong, change it on the right.
              {file.table.moreSheets && " Your file has more than one sheet: only the first one is read."}
            </p>
            <RowsTable
              head={["In your file", "Example", "Save in EdgeX as"]}
              rows={file.table.headers.map((header, i) => ({
                key: `${i}`,
                cells: [
                  <b key="h" className="font-medium">{header}</b>,
                  file.table.rows.find((r) => r.cells[i])?.cells[i] ?? "–",
                  <Select key="s" value={columns[i] ?? NONE} onValueChange={(v) => setColumns(columns.map((c, j) => (j === i ? (v === NONE ? null : (v as ImportField)) : c)))}>
                    <SelectTrigger aria-label={`Save ${header} as`} className={columns[i] ? "w-44 max-sm:w-40" : "w-44 bg-ds-hover text-ds-faint max-sm:w-40"}><SelectValue /></SelectTrigger>
                    <SelectContent>
                      {IMPORT_FIELDS.map((f) => (
                        <SelectItem key={f} value={f} disabled={f !== "notes" && columns.some((c, j) => c === f && j !== i)}>{FIELD_LABELS[f]}</SelectItem>
                      ))}
                      <SelectItem value={NONE}>Leave it out</SelectItem>
                    </SelectContent>
                  </Select>,
                ],
              }))}
            />
            <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
              <span className="text-[13px] text-ds-muted">Each person needs a name, and a phone or an email.</span>
              <Button look="v2" variant="primary" disabled={!hasNeededColumns(columns)} onClick={() => setStep(3)}>Looks right, next</Button>
            </div>
          </>
        )}
      </Step>

      <Step n={3} title={TITLES[2]} state={state(3)} action={change(3)} summary={file && where}>
        <p className="m-0 mb-2 text-[13px] text-ds-muted">This is used for every new person in the file.</p>
        <div className="grid gap-3 sm:grid-cols-2">
          {kind === "lead" && pick("Stage", stage, setStage, options.stages.map((s) => [s.id, s.name]))}
          {options.branches.length > 0 && pick("Branch", branch, setBranch, options.branches.map((b) => [b.id, b.name]))}
          {pick("Counselor", assignee, setAssignee, [[NONE, "Not assigned"], ...options.members.map((m) => [m.id, m.name] as [string, string])])}
          {pick("Source", source, setSource, options.sources.map((s) => [s.value, s.label]))}
        </div>
        {kind === "lead" && assignee === NONE && (imp?.new_count ?? file?.table.rows.length ?? 0) > ASSIGN_LIMIT && (
          <p className="mb-0 mt-2 text-[13px] text-ds-muted">
            More than {ASSIGN_LIMIT} people with no counselor: they will wait in &quot;Assign new leads&quot; on Home.
          </p>
        )}
        <div className="mt-3 flex justify-end">
          <Button look="v2" variant="primary" disabled={!!busy || (kind === "lead" && !stage)} onClick={check}>Check the people</Button>
        </div>
      </Step>

      <Step n={4} title={TITLES[3]} state={state(4)} action={change(4)} summary={imp && `${n(toAdd)} will be added, ${n(imp.total_count - toAdd)} will not`}>
        {imp && (
          <>
            <SegmentedControl
              aria-label="Check results"
              variant="pills"
              value={tab}
              onValueChange={(v) => { setTab(v as Tab); setPage(1); }}
              items={(Object.keys(TABS) as Tab[]).map((k) => ({ value: k, label: TABS[k][0], count: imp[`${k}_count`] }))}
            />
            <p className="my-2 text-[13px] text-ds-muted">{TABS[tab][1]}</p>
            {!rows ? (
              <p className="m-0 text-[13px] text-ds-faint">Loading…</p>
            ) : rows.data.length === 0 ? (
              <p className="m-0 text-[13px] text-ds-faint">None.</p>
            ) : (
              <CheckTable tab={tab} rows={rows.data} ticked={ticked} onTick={setTicked} />
            )}
            {rows && rows.pages > 1 && (
              <div className="mt-2 flex items-center justify-end gap-2 text-[12.5px] text-ds-muted">
                <span>Page {page} of {n(rows.pages)}</span>
                <Button look="v2" variant="secondary" size="sm" disabled={page === 1} onClick={() => setPage(page - 1)}>Previous</Button>
                <Button look="v2" variant="secondary" size="sm" disabled={page >= rows.pages} onClick={() => setPage(page + 1)}>Next</Button>
              </div>
            )}
            <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
              <span className="text-[13px] text-ds-muted">Nothing is added yet. No emails, SMS or alerts go out.</span>
              <Button look="v2" variant="primary" disabled={!!busy || toAdd === 0} onClick={start}>Import {n(toAdd)} {word}</Button>
            </div>
          </>
        )}
      </Step>

      <Step n={5} title={imp?.status === "completed" ? "Import finished" : imp?.status === "undone" ? "Import undone" : TITLES[4]} state={imp?.status === "completed" || imp?.status === "undone" ? "done" : state(5)} open={step === 5}>
        {step === 5 && imp && (
          <>
            {isBusy(imp.status) && (
              <>
                <p className="m-0 text-[13px] font-semibold">
                  {imp.status === "undoing" ? `Undoing… ${n(imp.undone_count + imp.kept_count)} of ${n(imp.added_count)}` : `${n(imp.added_count)} ${word} added, ${n(progress)} of ${n(imp.total_count)} rows done`}
                </p>
                <div role="progressbar" aria-label="Import progress" aria-valuemin={0} aria-valuemax={imp.total_count} aria-valuenow={progress} className="my-2 h-1.5 overflow-hidden rounded-full bg-ds-hover">
                  <div
                    className="h-full rounded-full bg-ds-ink transition-[width]"
                    style={{ width: `${Math.round((100 * (imp.status === "undoing" ? (imp.undone_count + imp.kept_count) / Math.max(1, imp.added_count) : progress / Math.max(1, imp.total_count))))}%` }}
                  />
                </div>
                <p className="m-0 text-[13px] text-ds-muted">You can close this page. The {imp.status === "undoing" ? "undo" : "import"} continues.</p>
              </>
            )}
            {finished && (
              <>
                {imp.error && <p className="m-0 mb-2 text-[13px] text-red-700">{imp.error}</p>}
                <dl className="m-0 grid grid-cols-3 gap-2">
                  {([["Added", imp.added_count], ["Skipped", Math.max(0, imp.skipped_count - imp.bad_count)], ["Mistakes", imp.bad_count + imp.failed_count]] as const).map(([label, value]) => (
                    <div key={label} className="rounded-xl border border-ds-border px-3 py-2">
                      <dt className="text-[12px] text-ds-muted">{label}</dt>
                      <dd className="m-0 text-[20px] font-semibold tabular-nums">{n(value)}</dd>
                    </div>
                  ))}
                </dl>
                <div className="mt-3 flex flex-wrap gap-2">
                  <Button look="v2" variant="primary" asChild>
                    {/* The stage they went into; after a reload the choice is no longer known, so all leads. */}
                    <Link href={kind === "lead" && file ? `/leads?list=${options.stages.find((s) => s.id === stage)?.slug}` : back}>View the new {word}</Link>
                  </Button>
                  {!rowsAreGone(imp) && imp.skipped_count + imp.failed_count > 0 && (
                    <Button look="v2" variant="secondary" asChild>
                      <a href={`/api/v1/lead-imports/${imp.id}/not-added`}><DownloadIcon aria-hidden />Download the rows not added</a>
                    </Button>
                  )}
                  {canUndo(imp) && <Button look="v2" variant="secondary" onClick={() => setAskUndo(true)}>Undo import</Button>}
                </div>
                {canUndo(imp) && <p className="mb-0 mt-2 text-[13px] text-ds-muted">Undo removes the new {word}. The ones someone already worked on stay.</p>}
                {rowsAreGone(imp) && <p className="mb-0 mt-2 text-[13px] text-ds-muted">Undo is possible for 30 days.</p>}
              </>
            )}
            {imp.status === "undone" && (
              <>
                <p className="m-0 mb-3 text-[13px] text-ds-muted">
                  {n(imp.undone_count)} {imp.undone_count === 1 ? `${word.slice(0, -1)} was` : `${word} were`} removed.
                  {imp.kept_count === 1 && " 1 stays, because someone already worked on it."}
                  {imp.kept_count > 1 && ` ${n(imp.kept_count)} stay, because someone already worked on them.`}
                </p>
                <Button look="v2" variant="secondary" asChild><Link href={back}>Back to {kind === "lead" ? "Leads" : "Contacts"}</Link></Button>
              </>
            )}
          </>
        )}
      </Step>

      <ConfirmDialog
        open={askUndo}
        onOpenChange={setAskUndo}
        title={`Remove ${n(imp?.added_count ?? 0)} imported ${word}?`}
        description="They go to the recycle bin. The ones someone already worked on stay."
        confirmLabel="Undo import"
        showKeyHint={false}
        busyLabel="Starting…"
        onConfirm={async () => {
          try {
            await undo();
          } catch (err) {
            setError((err as Error).message);
            throw err;
          }
        }}
      />
    </div>
  );
}

function CheckTable({ tab, rows, ticked, onTick }: { tab: Tab; rows: CheckedImportRow[]; ticked: Set<string>; onTick: (next: Set<string>) => void }) {
  const person = (r: CheckedImportRow) =>
    r.person ? <Link className="underline underline-offset-2" href={`/leads/${r.person.id}`} target="_blank">{r.person.name || "–"}</Link> : "–";
  const where = (r: CheckedImportRow) => (r.person?.contact ? "Contact" : r.person?.stage ? `Lead, ${r.person.stage}` : "Lead");
  const name = (r: CheckedImportRow) => fullName(r.mapped);
  const contact = (r: CheckedImportRow) => r.mapped.email ?? r.mapped.phone ?? "–";

  const views: Record<Tab, { head: string[]; cells: (r: CheckedImportRow) => React.ReactNode[] }> = {
    new: { head: ["Name", "Phone", "Email"], cells: (r) => [name(r), r.mapped.phone ?? "–", r.mapped.email ?? "–"] },
    have: { head: ["Name in the file", "Person in EdgeX", "Assigned to", "Lead or contact"], cells: (r) => [`${name(r)} · ${contact(r)}`, person(r), r.person?.assigned_to ?? "Not assigned", where(r)] },
    maybe: {
      head: ["Add", "Name in the file", "Person in EdgeX", "Assigned to", "Lead or contact"],
      cells: (r) => [
        <Checkbox
          key="c"
          aria-label={`Add ${name(r)}`}
          checked={ticked.has(r.id)}
          onCheckedChange={(on) => {
            const next = new Set(ticked);
            if (on === true) next.add(r.id);
            else next.delete(r.id);
            onTick(next);
          }}
        />,
        `${name(r)} · ${contact(r)}`,
        person(r),
        r.person?.assigned_to ?? "Not assigned",
        where(r),
      ],
    },
    twice: { head: ["Row", "Name", "Email or phone", "Result"], cells: (r) => [n(r.row_number), name(r), contact(r), `Skipped, same as row ${n(r.twice_of_row ?? 0)}`] },
    bad: { head: ["Row", "Name", "Problem"], cells: (r) => [n(r.row_number), name(r), r.problem ?? "–"] },
  };
  const view = views[tab];
  return <RowsTable head={view.head} rows={rows.map((r) => ({ key: r.id, cells: view.cells(r) }))} />;
}
