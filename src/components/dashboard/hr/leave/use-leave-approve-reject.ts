"use client";

import { useState } from "react";
import { toast } from "sonner";

export function useLeaveApproveReject(opts: {
  onSuccess?: (id: string, action: "approve" | "reject") => void;
} = {}) {
  const [processingIds, setProcessingIds] = useState<Set<string>>(new Set());

  async function approve(id: string): Promise<void> {
    setProcessingIds((prev) => new Set(prev).add(id));
    try {
      const res = await fetch(`/api/v1/leave/requests/${id}/approve`, { method: "POST" });
      if (!res.ok) {
        const { error: apiErr } = await res.json().catch(() => ({}));
        throw new Error(apiErr?.message ?? "Couldn't approve. Try again.");
      }
      toast.success("Leave request approved");
      opts.onSuccess?.(id, "approve");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Couldn't approve. Try again.");
    } finally {
      setProcessingIds((prev) => {
        const next = new Set(prev);
        next.delete(id);
        return next;
      });
    }
  }

  async function reject(id: string, reason: string): Promise<void> {
    setProcessingIds((prev) => new Set(prev).add(id));
    try {
      const res = await fetch(`/api/v1/leave/requests/${id}/reject`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ reason }),
      });
      if (!res.ok) {
        const { error: apiErr } = await res.json().catch(() => ({}));
        throw new Error(apiErr?.message ?? "Couldn't reject. Try again.");
      }
      toast.success("Leave request rejected");
      opts.onSuccess?.(id, "reject");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Couldn't reject. Try again.");
    } finally {
      setProcessingIds((prev) => {
        const next = new Set(prev);
        next.delete(id);
        return next;
      });
    }
  }

  return { approve, reject, processingIds };
}
