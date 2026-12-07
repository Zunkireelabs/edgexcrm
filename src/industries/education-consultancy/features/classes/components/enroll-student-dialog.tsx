"use client";

import { useState, useEffect } from "react";
import { toast } from "sonner";
import { CircleNotchIcon, MagnifyingGlassIcon } from "@/components/icons";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogKeyHint, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

interface LeadOption {
  id: string;
  first_name: string | null;
  last_name: string | null;
  email: string | null;
}

interface ClassOption {
  id: string;
  name: string;
  default_fee: number | null;
}

interface EnrollStudentDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  classes: ClassOption[];
  defaultClassId?: string;
  onSuccess: () => void;
}

export function EnrollStudentDialog({
  open,
  onOpenChange,
  classes,
  defaultClassId,
  onSuccess,
}: EnrollStudentDialogProps) {
  const [submitting, setSubmitting] = useState(false);
  const [leadSearch, setLeadSearch] = useState("");
  const [leadOptions, setLeadOptions] = useState<LeadOption[]>([]);
  const [leadSearching, setLeadSearching] = useState(false);
  const [selectedLead, setSelectedLead] = useState<LeadOption | null>(null);
  const [classId, setClassId] = useState(defaultClassId ?? classes[0]?.id ?? "");
  const [enrollmentType, setEnrollmentType] = useState<"demo" | "actual">("actual");
  const [feePaid, setFeePaid] = useState(false);
  const [feeAmount, setFeeAmount] = useState("");
  const [notes, setNotes] = useState("");

  // When classId changes, pre-fill from default_fee
  const selectedClass = classes.find((c) => c.id === classId);

  useEffect(() => {
    if (!open) {
      setLeadSearch("");
      setLeadOptions([]);
      setSelectedLead(null);
      setFeePaid(false);
      setFeeAmount("");
      setNotes("");
    }
    if (open) {
      setClassId(defaultClassId ?? classes[0]?.id ?? "");
      setEnrollmentType("actual");
    }
  }, [open, defaultClassId, classes]);

  // When fee paid is toggled on, pre-fill amount from class default_fee
  useEffect(() => {
    if (feePaid && feeAmount === "" && selectedClass?.default_fee != null) {
      setFeeAmount(String(selectedClass.default_fee));
    }
    if (!feePaid) setFeeAmount("");
  }, [feePaid, selectedClass, feeAmount]);

  // Debounced lead search
  useEffect(() => {
    if (!open || leadSearch.length < 2) { setLeadOptions([]); return; }
    const timer = setTimeout(async () => {
      setLeadSearching(true);
      try {
        const res = await fetch(`/api/v1/leads?search=${encodeURIComponent(leadSearch)}&pageSize=10`);
        if (!res.ok) return;
        const { data } = await res.json();
        setLeadOptions(data ?? []);
      } catch {
        // ignore
      } finally {
        setLeadSearching(false);
      }
    }, 300);
    return () => clearTimeout(timer);
  }, [open, leadSearch]);

  async function handleSubmit(e: React.FormEvent | React.KeyboardEvent) {
    e.preventDefault();
    if (!selectedLead) { toast.error("Select a student first"); return; }
    if (!classId) { toast.error("Select a class"); return; }

    setSubmitting(true);
    try {
      const body: Record<string, unknown> = {
        lead_id: selectedLead.id,
        class_id: classId,
        enrollment_type: enrollmentType,
        fee_paid: feePaid,
      };
      if (feePaid && feeAmount.trim()) body.fee_amount = Number(feeAmount);
      if (notes.trim()) body.notes = notes.trim();

      const res = await fetch("/api/v1/class-enrollments", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });

      if (!res.ok) {
        const { error } = await res.json();
        throw new Error(error?.message ?? "Couldn't enroll student. Try again.");
      }

      toast.success("Student enrolled");
      onOpenChange(false);
      onSuccess();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Couldn't enroll student. Try again.");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="md">
        <DialogHeader>
          <DialogTitle>Enroll student</DialogTitle>
          <DialogDescription>
            Add a student to a class. Student will be auto-moved to Qualified if they are Pre-qualified.
          </DialogDescription>
        </DialogHeader>

        <form
          id="enroll-student-form"
          onSubmit={handleSubmit}
          onKeyDown={(e) => { if ((e.metaKey || e.ctrlKey) && e.key === "Enter" && !submitting && selectedLead && classId) { e.preventDefault(); void handleSubmit(e); } }}
          className="space-y-3"
        >
          {/* Student search */}
          <div className="space-y-1.5">
            <Label>
              Student <span className="text-destructive">*</span>
            </Label>
            {selectedLead ? (
              <div className="flex items-center gap-2 p-2 border rounded-md bg-muted/30">
                <span className="flex-1 text-sm">
                  {[selectedLead.first_name, selectedLead.last_name].filter(Boolean).join(" ")}
                  {selectedLead.email && (
                    <span className="text-muted-foreground ml-1 text-xs">({selectedLead.email})</span>
                  )}
                </span>
                <button
                  type="button"
                  className="text-xs text-muted-foreground hover:text-foreground"
                  onClick={() => { setSelectedLead(null); setLeadSearch(""); }}
                >
                  Change
                </button>
              </div>
            ) : (
              <div className="relative">
                <MagnifyingGlassIcon className="absolute left-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-muted-foreground" />
                <Input
                  value={leadSearch}
                  onChange={(e) => setLeadSearch(e.target.value)}
                  placeholder="Search by name or email..."
                  className="pl-8!"
                />
                {leadSearch.length >= 2 && (
                  <div className="absolute z-10 w-full mt-1 bg-card border rounded-md shadow-lg max-h-48 overflow-y-auto">
                    {leadSearching && (
                      <div className="flex items-center justify-center py-4">
                        <CircleNotchIcon className="h-4 w-4 animate-spin text-muted-foreground" />
                      </div>
                    )}
                    {!leadSearching && leadOptions.length === 0 && (
                      <div className="px-3 py-2 text-sm text-muted-foreground">No students found</div>
                    )}
                    {!leadSearching && leadOptions.map((lead) => (
                      <button
                        key={lead.id}
                        type="button"
                        onClick={() => { setSelectedLead(lead); setLeadSearch(""); setLeadOptions([]); }}
                        className="w-full px-3 py-2 text-left text-sm hover:bg-muted transition-colors"
                      >
                        {[lead.first_name, lead.last_name].filter(Boolean).join(" ")}
                        {lead.email && (
                          <span className="text-muted-foreground ml-1 text-xs">({lead.email})</span>
                        )}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Class selection */}
          <div className="space-y-1.5">
            <Label>Class <span className="text-destructive">*</span></Label>
            <Select value={classId} onValueChange={setClassId}>
              <SelectTrigger>
                <SelectValue placeholder="Select class" />
              </SelectTrigger>
              <SelectContent>
                {classes.map((c) => (
                  <SelectItem key={c.id} value={c.id}>{c.name}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          {/* Demo vs actual */}
          <div className="space-y-1.5">
            <Label>Enrollment type</Label>
            <Select value={enrollmentType} onValueChange={(v) => setEnrollmentType(v as "demo" | "actual")}>
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="demo">Demo class (2-3 day trial)</SelectItem>
                <SelectItem value="actual">Actual class</SelectItem>
              </SelectContent>
            </Select>
          </div>

          {/* Fee */}
          <div className="space-y-1.5">
            <Label>Fee paid?</Label>
            <Select
              value={feePaid ? "paid" : "unpaid"}
              onValueChange={(v) => setFeePaid(v === "paid")}
            >
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="unpaid">Not paid</SelectItem>
                <SelectItem value="paid">Paid</SelectItem>
              </SelectContent>
            </Select>
          </div>

          {feePaid && (
            <div className="space-y-1.5">
              <Label>Amount</Label>
              <Input
                type="number"
                min="0"
                step="0.01"
                value={feeAmount}
                onChange={(e) => setFeeAmount(e.target.value)}
                placeholder="0.00"
              />
            </div>
          )}

          <div className="space-y-1.5">
            <Label>Notes</Label>
            <Input
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="Optional notes"
            />
          </div>
        </form>

        <DialogFooter>
          <Button variant="outline" type="button" onClick={() => onOpenChange(false)} disabled={submitting}>
            Cancel
          </Button>
          <Button type="submit" form="enroll-student-form" disabled={submitting || !selectedLead || !classId}>
            {submitting && <CircleNotchIcon className="h-4 w-4 animate-spin" />}
            Enroll student <DialogKeyHint>⌘↵</DialogKeyHint>
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
