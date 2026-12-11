"use client";

import { useCallback, useEffect, useState } from "react";
import dynamic from "next/dynamic";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { registerComposeHandler, canSendInApp, type ComposeRequest } from "../lib/compose-bus";

const ComposeEmailDialog = dynamic(() => import("./compose-email-dialog").then((m) => m.ComposeEmailDialog), { ssr: false });

/**
 * EDGEX-238: mounted once in the dashboard layout. Opens the EdgeX email pop-up (student pre-filled) for every Email button and
 * email address. Education tenants only for now; anywhere else, or when nothing can send in-app, the caller falls back to mailto:.
 */
export function EmailComposeHost({ industryId, currentUserId, enabled }: { industryId: string | null; currentUserId: string; enabled: boolean }) {
  const router = useRouter();
  const [req, setReq] = useState<ComposeRequest | null>(null);
  const [open, setOpen] = useState(false);
  const active = enabled && industryId === "education_consultancy";

  const handle = useCallback(async (r: ComposeRequest) => {
    if (!active) return false;
    if (!(await canSendInApp())) return false;
    setReq(r);
    setOpen(true);
    return true;
  }, [active]);

  useEffect(() => {
    registerComposeHandler(handle);
    return () => registerComposeHandler(null);
  }, [handle]);

  if (!active || !req) return null;
  return (
    <ComposeEmailDialog
      open={open}
      onOpenChange={setOpen}
      defaultTo={req.to}
      leadId={req.leadId}
      leadFirstName={req.firstName}
      leadLastName={req.lastName}
      currentUserId={currentUserId}
      industryId={industryId}
      onSent={() => { toast.success("Email sent"); router.refresh(); }}
    />
  );
}
