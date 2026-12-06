"use client";

import { useState, useEffect, useCallback } from "react";
import { toast } from "sonner";
import { CircleNotchIcon, PlusIcon, XIcon } from "@/components/icons";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  Table, TableHeader, TableRow, TableHead, TableBody, TableCell,
} from "@/components/ui/table";
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter,
} from "@/components/ui/dialog";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import type { LeaveTypeOption, LeaveRequestRow } from "./types";
import { useConfirm } from "@/components/ui/confirm-dialog";
import { EmptyState } from "@/components/ui/empty-state";
import { CalendarBlankIcon } from "@/components/icons";

const STATUS_VARIANT: Record<string, "default" | "secondary" | "destructive" | "outline"> = {
  pending: "secondary",
  approved: "default",
  rejected: "destructive",
  cancelled: "outline",
};

export function MyLeavePanel() {
  const { confirm, confirmDialog } = useConfirm();
  const [balances, setBalances] = useState<LeaveTypeOption[]>([]);
  const [requests, setRequests] = useState<LeaveRequestRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [sheetOpen, setSheetOpen] = useState(false);

  const [leaveTypeId, setLeaveTypeId] = useState<string>("");
  const [startDate, setStartDate] = useState("");
  const [endDate, setEndDate] = useState("");
  const [startHalf, setStartHalf] = useState(false);
  const [endHalf, setEndHalf] = useState(false);
  const [reason, setReason] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [cancellingId, setCancellingId] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [balancesRes, requestsRes] = await Promise.all([
        fetch("/api/v1/leave/balances"),
        fetch("/api/v1/leave/requests?scope=mine"),
      ]);
      if (balancesRes.ok) {
        const d = await balancesRes.json();
        setBalances(d.data ?? []);
      }
      if (requestsRes.ok) {
        const d = await requestsRes.json();
        setRequests(d.data ?? []);
      }
    } catch {
      toast.error("Couldn't load leave data. Try again.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const selectedType = balances.find((b) => b.leave_type_id === leaveTypeId);

  function resetForm() {
    setLeaveTypeId("");
    setStartDate("");
    setEndDate("");
    setStartHalf(false);
    setEndHalf(false);
    setReason("");
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!leaveTypeId || !startDate || !endDate) return;
    setSubmitting(true);
    try {
      const res = await fetch("/api/v1/leave/requests", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          leave_type_id: leaveTypeId,
          start_date: startDate,
          end_date: endDate,
          start_half: startHalf,
          end_half: endHalf,
          reason: reason.trim() || undefined,
        }),
      });
      const d = await res.json();
      if (!res.ok) throw new Error(d.error?.message ?? "Couldn't submit leave request. Try again.");
      toast.success(`Leave requested — ${d.data.total_days} day${d.data.total_days === 1 ? "" : "s"}`);
      setSheetOpen(false);
      resetForm();
      load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Couldn't submit leave request. Try again.");
    } finally {
      setSubmitting(false);
    }
  }

  async function handleCancel(id: string) {
    if (!(await confirm({ title: "Cancel this leave request?", confirmLabel: "Cancel request" }))) return;
    setCancellingId(id);
    try {
      const res = await fetch(`/api/v1/leave/requests/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ approval_status: "cancelled" }),
      });
      const d = await res.json();
      if (!res.ok) throw new Error(d.error?.message ?? "Couldn't cancel request. Try again.");
      setRequests((prev) => prev.map((r) => (r.id === id ? { ...r, approval_status: "cancelled" } : r)));
      toast.success("Leave request canceled");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Couldn't cancel request. Try again.");
    } finally {
      setCancellingId(null);
    }
  }

  if (loading) {
    return (
      <div className="flex items-center justify-center min-h-48">
        <CircleNotchIcon className="h-6 w-6 animate-spin text-muted-foreground" />
      </div>
    );
  }

  return (
    <div className="space-y-5">
      <div className="flex items-center justify-end">
        <Button variant="create" size="create" onClick={() => setSheetOpen(true)}>
          <PlusIcon />
          Request leave
        </Button>
      </div>

      {/* Balance cards */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
        {balances.map((b) => (
          <Card key={b.leave_type_id}>
            <CardHeader className="pb-1">
              <CardTitle className="text-sm font-medium flex items-center gap-1.5">
                {b.color && (
                  <span className="h-2 w-2 rounded-full shrink-0" style={{ backgroundColor: b.color }} />
                )}
                {b.name}
              </CardTitle>
            </CardHeader>
            <CardContent>
              <p className="text-2xl font-bold tabular-nums">{b.balance}</p>
              <p className="text-xs text-muted-foreground">
                of {b.annual_allotment_days + b.adjustments} days left
              </p>
            </CardContent>
          </Card>
        ))}
      </div>

      {/* My requests */}
      <div>
        <h3 className="text-sm font-medium text-muted-foreground mb-2">My requests</h3>
        {requests.length === 0 ? (
          <EmptyState icon={<CalendarBlankIcon />} title="No leave requests yet." />
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Type</TableHead>
                <TableHead>Dates</TableHead>
                <TableHead>Days</TableHead>
                <TableHead>Status</TableHead>
                <TableHead className="w-16" />
              </TableRow>
            </TableHeader>
            <TableBody>
              {requests.map((r) => (
                <TableRow key={r.id}>
                  <TableCell>{r.leave_types?.name ?? "—"}</TableCell>
                  <TableCell className="text-sm">
                    {r.start_date}
                    {r.end_date !== r.start_date ? ` – ${r.end_date}` : ""}
                  </TableCell>
                  <TableCell className="tabular-nums">{r.total_days}</TableCell>
                  <TableCell>
                    <Badge variant={STATUS_VARIANT[r.approval_status] ?? "outline"} className="capitalize">
                      {r.approval_status}
                    </Badge>
                    {r.approval_status === "rejected" && r.rejection_reason && (
                      <p className="text-xs text-muted-foreground mt-0.5">{r.rejection_reason}</p>
                    )}
                  </TableCell>
                  <TableCell>
                    {r.approval_status === "pending" && (
                      <Button
                        variant="ghost"
                        size="icon"
                        className="h-7 w-7"
                        onClick={() => handleCancel(r.id)}
                        disabled={cancellingId === r.id}
                        title="Cancel"
                      >
                        <XIcon className="h-3.5 w-3.5 text-muted-foreground" />
                      </Button>
                    )}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </div>

      {/* Request leave dialog (EDGEX-203: was a side sheet) */}
      <Dialog open={sheetOpen} onOpenChange={setSheetOpen}>
        <DialogContent size="md">
          <DialogHeader>
            <DialogTitle>Request leave</DialogTitle>
          </DialogHeader>
          <form id="request-leave-form" onSubmit={handleSubmit} className="space-y-3">
            <div className="space-y-1.5">
              <Label>Leave type</Label>
              <Select value={leaveTypeId} onValueChange={setLeaveTypeId}>
                <SelectTrigger className="w-full">
                  <SelectValue placeholder="Select a leave type" />
                </SelectTrigger>
                <SelectContent>
                  {balances.map((b) => (
                    <SelectItem key={b.leave_type_id} value={b.leave_type_id}>
                      {b.name} ({b.balance} left)
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label htmlFor="start-date">Start date</Label>
                <Input
                  id="start-date"
                  type="date"
                  value={startDate}
                  onChange={(e) => setStartDate(e.target.value)}
                  required
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="end-date">End date</Label>
                <Input
                  id="end-date"
                  type="date"
                  value={endDate}
                  min={startDate}
                  onChange={(e) => setEndDate(e.target.value)}
                  required
                />
              </div>
            </div>

            {selectedType?.allow_half_day && (
              <div className="flex items-center gap-4">
                <label className="flex items-center gap-1.5 text-sm">
                  <Checkbox checked={startHalf} onCheckedChange={(v) => setStartHalf(!!v)} />
                  Start half-day
                </label>
                <label className="flex items-center gap-1.5 text-sm">
                  <Checkbox checked={endHalf} onCheckedChange={(v) => setEndHalf(!!v)} />
                  End half-day
                </label>
              </div>
            )}

            <div className="space-y-1.5">
              <Label htmlFor="reason">Reason (optional)</Label>
              <Textarea
                id="reason"
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                rows={3}
                maxLength={500}
              />
            </div>

          </form>
          <DialogFooter>
            <Button variant="outline" type="button" onClick={() => setSheetOpen(false)} disabled={submitting}>
              Cancel
            </Button>
            <Button type="submit" form="request-leave-form" disabled={submitting || !leaveTypeId || !startDate || !endDate}>
              {submitting && <CircleNotchIcon className="h-4 w-4 animate-spin" />}
              Submit request
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      {confirmDialog}
    </div>
  );
}
