"use client";

import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { TrashIcon } from "@/components/icons";
import { smsGet, smsSend, SmsApiError } from "../lib/api-client";
import type { SmsSuppressionRow } from "../lib/types";
import { formatDate } from "@/lib/date";

const REASON_LABEL: Record<SmsSuppressionRow["reason"], string> = {
  opt_out: "Asked to stop",
  manual: "Added by your team",
  hard_bounce: "Number does not work",
  complaint: "Complained",
  invalid: "Not a valid number",
};

const REASON_BADGE: Record<SmsSuppressionRow["reason"], "default" | "secondary" | "outline" | "destructive"> = {
  opt_out: "secondary",
  manual: "outline",
  hard_bounce: "destructive",
  complaint: "destructive",
  invalid: "outline",
};

interface SuppressionListProps {
  canManage: boolean;
}

export function SuppressionList({ canManage }: SuppressionListProps) {
  const [rows, setRows] = useState<SmsSuppressionRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [phone, setPhone] = useState("");
  const [adding, setAdding] = useState(false);

  function load() {
    setLoading(true);
    smsGet<SmsSuppressionRow[]>("/api/v1/sms/suppressions")
      .then(({ data }) => setRows(data))
      .catch((e: SmsApiError) => setError(e.message))
      .finally(() => setLoading(false));
  }

  useEffect(load, []);

  async function handleAdd() {
    if (!phone.trim()) return;
    setAdding(true);
    try {
      await smsSend("/api/v1/sms/suppressions", "POST", { phone: phone.trim() });
      setPhone("");
      toast.success("Number added to Do not text.");
      load();
    } catch (e) {
      toast.error(e instanceof SmsApiError ? e.message : "Couldn't add the number. Try again.");
    } finally {
      setAdding(false);
    }
  }

  async function handleRemove(id: string) {
    try {
      await smsSend(`/api/v1/sms/suppressions?id=${id}`, "DELETE");
      setRows((r) => r.filter((row) => row.id !== id));
      toast.success("Number removed from Do not text.");
    } catch (e) {
      toast.error(e instanceof SmsApiError ? e.message : "Couldn't remove the number. Try again.");
    }
  }

  return (
    <div className="flex flex-col gap-4">
      {canManage && (
        <div className="flex items-center gap-2">
          <Input
            value={phone}
            onChange={(e) => setPhone(e.target.value)}
            placeholder="98XXXXXXXX"
            className="max-w-xs"
            onKeyDown={(e) => e.key === "Enter" && handleAdd()}
          />
          <Button onClick={handleAdd} disabled={adding || !phone.trim()}>
            Add number
          </Button>
        </div>
      )}

      {loading && <div className="py-8 text-center text-sm text-muted-foreground">Loading…</div>}
      {error && <div className="py-4 text-sm text-destructive">{error}</div>}

      {!loading && !error && (
        <>
          {rows.length === 0 ? (
            <p className="text-sm text-muted-foreground py-6 text-center">No numbers yet.</p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Phone</TableHead>
                  <TableHead>Reason</TableHead>
                  <TableHead>Note</TableHead>
                  <TableHead>Added</TableHead>
                  {canManage && <TableHead className="w-10" />}
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.map((row) => (
                  <TableRow key={row.id}>
                    <TableCell className="font-mono text-sm">{row.phone_e164}</TableCell>
                    <TableCell>
                      <Badge variant={REASON_BADGE[row.reason]} className="text-xs">
                        {REASON_LABEL[row.reason]}
                      </Badge>
                    </TableCell>
                    <TableCell className="text-xs text-muted-foreground">{row.note ?? "—"}</TableCell>
                    <TableCell className="text-xs text-muted-foreground">{formatDate(row.created_at)}</TableCell>
                    {canManage && (
                      <TableCell>
                        <Button variant="ghost" size="icon-sm" onClick={() => handleRemove(row.id)} aria-label="Remove number">
                          <TrashIcon className="h-3.5 w-3.5" />
                        </Button>
                      </TableCell>
                    )}
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </>
      )}
    </div>
  );
}
