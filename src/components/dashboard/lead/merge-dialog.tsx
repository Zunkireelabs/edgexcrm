"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import type { Lead } from "@/types/database";
import { formatDate } from "@/lib/date";

/** What a caller has to know about each lead; everything else is loaded here. */
export type MergeLead = Pick<Lead, "id" | "first_name" | "last_name" | "email" | "phone" | "created_at">;

interface MergeDialogProps {
  leadA: MergeLead;
  leadB: MergeLead;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onMerged?: () => void;
}

/** GET /api/v1/leads/merge/preview. `stage`, `applications` and `consent_signed` are absent where the industry has none. */
interface PreviewLead extends MergeLead {
  city: string | null;
  country: string | null;
  stage?: string | null;
  assignee: string | null;
  applications?: number;
  consent_signed?: boolean;
  result: { stage?: string | null; assignee: string | null };
}
interface Preview {
  suggested_id: string;
  leads: PreviewLead[];
}

// Rows of the side-by-side table. A row nobody has a value for in this industry is left out.
const DIFF_FIELDS: { key: keyof PreviewLead; label: string }[] = [
  { key: "stage", label: "Stage" },
  { key: "assignee", label: "Assignee" },
  { key: "applications", label: "Applications" },
  { key: "consent_signed", label: "Consent signed" },
  { key: "first_name", label: "First name" },
  { key: "last_name", label: "Last name" },
  { key: "email", label: "Email" },
  { key: "phone", label: "Phone" },
  { key: "city", label: "City" },
  { key: "country", label: "Country" },
];

function formatFieldValue(lead: PreviewLead, key: keyof PreviewLead): string {
  const val = lead[key];
  if (key === "consent_signed") return val ? "Yes" : "No";
  if (val === null || val === undefined || val === "") return "—";
  return String(val);
}

const nameOf = (lead: MergeLead) => `${lead.first_name ?? ""} ${lead.last_name ?? ""}`.trim();

export function MergeDialog({ leadA, leadB, open, onOpenChange, onMerged }: MergeDialogProps) {
  const [picked, setPicked] = useState<string | null>(null);
  const [loaded, setLoaded] = useState<{ pair: string; preview: Preview | null } | null>(null);
  const [merging, setMerging] = useState(false);
  const router = useRouter();
  const pair = `a=${leadA.id}&b=${leadB.id}`;

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    fetch(`/api/v1/leads/merge/preview?${pair}`)
      .then(async (res) => (res.ok ? ((await res.json()).data as Preview) : null))
      .catch(() => null)
      .then((preview) => { if (!cancelled) setLoaded({ pair, preview }); });
    return () => { cancelled = true; setLoaded(null); };
  }, [open, pair]);

  const current = loaded?.pair === pair ? loaded : null;
  const preview = current?.preview ?? null;
  const failed = current !== null && preview === null;
  const canonicalId = picked === leadA.id || picked === leadB.id ? picked : preview?.suggested_id ?? null;
  const absorbedId = canonicalId === leadA.id ? leadB.id : leadA.id;
  const result = preview?.leads.find((l) => l.id === canonicalId)?.result;

  async function handleMerge() {
    if (!preview || !canonicalId) return;
    setMerging(true);
    try {
      const res = await fetch("/api/v1/leads/merge", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ canonical_id: canonicalId, absorbed_id: absorbedId }),
      });
      const json = await res.json();
      if (!res.ok) {
        // A refused merge says why; anything else failed part way and was put back.
        toast.error(json?.error?.details?.merge?.[0] ?? "Merge failed. Nothing was lost. Please try again.");
        return;
      }
      toast.success("Leads merged successfully");
      onOpenChange(false);
      onMerged?.();
      router.refresh();
    } catch {
      // The connection dropped: the server may still finish the merge.
      toast.error("We couldn't confirm the merge. Refresh the page to check before trying again.");
    } finally {
      setMerging(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90dvh] max-w-2xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Merge duplicate leads</DialogTitle>
          <DialogDescription>
            Choose which record to keep. Everything from both moves to it: notes, tasks, documents,
            messages and history. The other record is hidden.
          </DialogDescription>
        </DialogHeader>

        {/* Canonical selector */}
        <div className="space-y-2">
          <p className="text-sm font-medium">Keep as the primary record:</p>
          <div className="grid grid-cols-2 gap-3">
            {[leadA, leadB].map((lead) => (
              <label
                key={lead.id}
                className={`flex items-start gap-3 rounded-lg border p-3 cursor-pointer transition-colors ${
                  canonicalId === lead.id
                    ? "border-primary bg-primary/5"
                    : "border-border hover:border-muted-foreground/40"
                }`}
              >
                <input
                  type="radio"
                  name="canonical"
                  value={lead.id}
                  checked={canonicalId === lead.id}
                  onChange={() => setPicked(lead.id)}
                  className="mt-0.5 accent-primary"
                />
                <div className="min-w-0">
                  <p className="text-sm font-medium truncate">{nameOf(lead) || "—"}</p>
                  <p className="text-xs text-muted-foreground truncate">{lead.email ?? "—"}</p>
                  <p className="text-xs text-muted-foreground">{formatDate(lead.created_at)}</p>
                </div>
              </label>
            ))}
          </div>
        </div>

        {!current && <p className="text-sm text-muted-foreground" role="status">Loading both leads…</p>}
        {failed && (
          <p className="text-sm text-destructive" role="alert">
            Couldn&apos;t load the two leads, so they can&apos;t be merged now. Close this window and try again.
          </p>
        )}

        {preview && (
          <>
            {/* Side-by-side field diff */}
            <div className="rounded-[0.75rem] border overflow-hidden">
              <div className="grid grid-cols-[100px_1fr_1fr] sm:grid-cols-[120px_1fr_1fr] bg-muted/50 border-b text-xs font-medium">
                <div className="px-3 py-2 text-muted-foreground">Field</div>
                {preview.leads.map((l) => (
                  <div key={l.id} className="px-3 py-2 border-l">
                    <span className={canonicalId === l.id ? "text-primary font-semibold" : "text-muted-foreground"}>
                      {canonicalId === l.id ? "✓ Keep" : "Hide"}
                    </span>
                  </div>
                ))}
              </div>
              {DIFF_FIELDS.filter((f) => preview.leads.some((l) => l[f.key] !== undefined)).map((field) => {
                const values = preview.leads.map((l) => formatFieldValue(l, field.key));
                const differs = values[0] !== values[1];
                return (
                  <div
                    key={field.key}
                    className={`grid grid-cols-[100px_1fr_1fr] sm:grid-cols-[120px_1fr_1fr] text-sm border-b last:border-b-0 ${
                      differs ? "bg-amber-50/50" : ""
                    }`}
                  >
                    <div className="px-3 py-2 text-muted-foreground text-xs font-medium">{field.label}</div>
                    {preview.leads.map((l, i) => (
                      <div key={l.id} className={`px-3 py-2 border-l truncate ${canonicalId === l.id && differs ? "font-medium" : ""}`}>
                        {values[i]}
                      </div>
                    ))}
                  </div>
                );
              })}
            </div>

            {result && (
              <p className="text-sm" data-testid="merge-result">
                Result: one lead{result.stage ? <> in <strong>{result.stage}</strong></> : null}, assigned to{" "}
                <strong>{result.assignee ?? "nobody"}</strong>, with everything from both leads.
              </p>
            )}
          </>
        )}

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={merging}>
            Cancel
          </Button>
          <Button onClick={handleMerge} disabled={merging || !preview}>
            {merging ? "Merging…" : "Merge leads"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
