"use client";

import { useMemo, useState } from "react";
import { SquaresFourIcon } from "@/components/icons";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Sheet, SheetContent, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { ComposeEmailPreviewDialog } from "@/industries/_shared/features/email/components/compose-email-preview-dialog";
import { fillPlaceholders, renderTemplateEmail, type TemplateBrand, type TemplateFacts } from "../lib/render";
import { renderInputOf, stateFromReady, type TemplateState } from "../lib/state";
import { readyEmail, type DesignId, type ReadyEmail } from "../lib/templates";
import { TemplateGallery } from "./template-gallery";
import { TemplateLiveEmail } from "./template-live-email";

/**
 * The middle of the wide New email pop-up for a no-reply email: the live email (editable words) on the left, the gallery on the
 * right. Under 1024px the gallery collapses to a "Templates" button that opens it as a side sheet. Switching to another ready email
 * after editing asks "Replace your changes?"; switching the design keeps the words.
 */
export function TemplateComposeBody({
  state, setState, setSubject, brand, facts, values, counsellorName, from, replyTo,
}: {
  state: TemplateState;
  setState: (updater: (s: TemplateState) => TemplateState) => void;
  setSubject: (s: string) => void;
  brand: TemplateBrand;
  facts: TemplateFacts;
  values: Record<string, string | null | undefined>;
  counsellorName: string | null;
  from: string;
  replyTo: string | null;
}) {
  const [pendingEmail, setPendingEmail] = useState<ReadyEmail | null>(null);
  const [sheetOpen, setSheetOpen] = useState(false);
  const [previewState, setPreviewState] = useState<TemplateState | null>(null);

  const patch = (p: Partial<TemplateState>) => setState((s) => ({ ...s, ...p }));
  const apply = (e: ReadyEmail) => {
    setState((s) => stateFromReady(e, s.design, s.rev + 1));
    if (e.subject) setSubject(e.subject);
    setPendingEmail(null);
    setSheetOpen(false);
  };
  const useEmail = (e: ReadyEmail) => (state.edited && e.id !== state.emailId ? setPendingEmail(e) : apply(e));
  const useDesign = (d: DesignId) => { setState((s) => ({ ...s, design: d })); setSheetOpen(false); };

  const previewHtml = useMemo(
    () => (previewState ? renderTemplateEmail(renderInputOf(previewState, { brand, facts, values, counsellorName })).html : ""),
    [previewState, brand, facts, values, counsellorName],
  );

  const gallery = (
    <TemplateGallery
      state={state} brand={brand} facts={facts} values={values} counsellorName={counsellorName}
      onUseEmail={useEmail} onUseDesign={useDesign} onPreview={setPreviewState}
    />
  );

  return (
    <div className="flex min-h-0 flex-1 gap-3" data-testid="template-compose-body">
      <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-2">
        <div className="flex shrink-0 items-center justify-between gap-2 min-[1024px]:hidden">
          <Button type="button" variant="outline" size="sm" onClick={() => setSheetOpen(true)}>
            <SquaresFourIcon className="mr-1.5 h-4 w-4" />Templates
          </Button>
        </div>
        <TemplateLiveEmail state={state} onChange={patch} brand={brand} facts={facts} counsellorName={counsellorName} />
        {state.ctaLabel.trim() && (
          <div className="flex shrink-0 items-center gap-2">
            <label htmlFor="template-cta-url" className="shrink-0 text-xs text-muted-foreground">Button link</label>
            <Input
              id="template-cta-url" value={state.ctaUrl} placeholder="https://… (no link, no button)"
              onChange={(e) => patch({ ctaUrl: e.target.value, edited: true })} className="h-8"
            />
          </div>
        )}
      </div>

      <aside className="hidden w-[400px] shrink-0 flex-col rounded-md border max-[1279px]:w-[340px] min-[1024px]:flex">{gallery}</aside>

      <Sheet open={sheetOpen} onOpenChange={setSheetOpen}>
        <SheetContent className="flex w-full flex-col gap-0 p-0 sm:max-w-md">
          <SheetHeader className="border-b"><SheetTitle>Templates</SheetTitle></SheetHeader>
          {sheetOpen && gallery}
        </SheetContent>
      </Sheet>

      <AlertDialog open={!!pendingEmail} onOpenChange={(o) => { if (!o) setPendingEmail(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Replace your changes?</AlertDialogTitle>
            <AlertDialogDescription>
              You edited this email. Using &ldquo;{pendingEmail?.name}&rdquo; replaces the words with the ready-made ones. The design stays.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep my changes</AlertDialogCancel>
            <AlertDialogAction onClick={() => pendingEmail && apply(pendingEmail)}>Replace</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <ComposeEmailPreviewDialog
        open={!!previewState} onOpenChange={(o) => { if (!o) setPreviewState(null); }}
        subject={fillPlaceholders(previewState ? readyEmail(previewState.emailId).subject : "", values)}
        from={from} replyTo={replyTo} html={previewHtml}
      />
    </div>
  );
}
