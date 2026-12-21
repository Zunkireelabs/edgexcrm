"use client";

import { useState, useEffect, useMemo, useRef } from "react";
import { CircleNotchIcon } from "@/components/icons";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { toast } from "sonner";
import { TipTapEditor } from "./tiptap-editor";
import { useConnectedInboxes } from "../hooks/use-connected-inboxes";
import { useCompanySender } from "../hooks/use-company-sender";
import { COMPANY_SENDER_ID, NO_REPLY_SENDER_ID } from "@/lib/email/company-sender-id";
import { brandedFooterHtml, brandedHeaderHtml, brandedReplyHeaderHtml, brandedReplyTailHtml, renderBrandedMessage, renderBrandedReply } from "@/lib/email/template/branded-message";
import { AttachDocumentsPicker, AttachmentChips, attachmentSummary, deviceFileKey, type AttachableDocument } from "./attach-documents-picker";
import { ComposeEmailPreviewDialog } from "./compose-email-preview-dialog";
import { getFeatureAccess } from "@/industries/_loader";
import { FEATURES } from "@/industries/_registry";
import { useMediaQuery } from "@/industries/education-consultancy/features/email-templates/hooks/use-media-query";
import { TemplateMarketplace } from "@/industries/education-consultancy/features/email-templates/components/template-marketplace";
import { TemplateComposeBody } from "@/industries/education-consultancy/features/email-templates/components/template-compose-body";
import { useTemplateValues } from "@/industries/education-consultancy/features/email-templates/hooks/use-template-values";
import { initialTemplateState, renderInputOf, type TemplateState } from "@/industries/education-consultancy/features/email-templates/lib/state";
import { richTextKey, useChangeSnapshot, useDiscardGuard } from "@/components/ui/discard-guard";
import { fillInsByPart, fillPlaceholders, missingByPart, renderTemplateEmail, type TemplateBrand } from "@/industries/education-consultancy/features/email-templates/lib/render";
import { cn } from "@/lib/utils";
import { readyEmail, DESIGNS } from "@/industries/education-consultancy/features/email-templates/lib/templates";
import type { EmailThread, Email } from "../hooks/use-email-threads";

interface ComposeEmailDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  defaultTo?: string;
  defaultSubject?: string;
  leadId?: string;
  contactId?: string;
  leadFirstName?: string | null;
  leadLastName?: string | null;
  currentUserId?: string;
  /** The tenant's industry: the ready-made email gallery shows only where the email-templates feature is on (education). */
  industryId?: string | null;
  replyContext?: {
    thread: EmailThread;
    lastMessage: Email;
  };
  onSent: (result: { thread_id: string; email_id: string }, optimisticEmail: Email) => void;
}

function buildReplySubject(subject: string): string {
  if (/^re:/i.test(subject.trim())) return subject.trim();
  return `Re: ${subject}`;
}

function buildReferencesChain(rfc_references: string[], rfc_message_id: string | null): string[] {
  const chain = [...rfc_references];
  if (rfc_message_id && !chain.includes(rfc_message_id)) {
    chain.push(rfc_message_id);
  }
  return chain;
}

/**
 * Fills {{first_name}} / {{last_name}} the same way the server does when the email is sent, so the Preview matches. A name
 * that is not known here (undefined) leaves the tag as typed; a known-but-empty one (null) becomes "", like the server.
 */
export function fillLeadTokens(text: string, first?: string | null, last?: string | null): string {
  let out = text;
  if (first !== undefined) out = out.replace(/\{\{\s*first_name\s*\}\}/g, first ?? "");
  if (last !== undefined) out = out.replace(/\{\{\s*last_name\s*\}\}/g, last ?? "");
  return out;
}

/**
 * Which "From" a reply must use: the thread's own Gmail account, or — for a thread that was
 * started from the company address (no Gmail account, with an outbound message sent via
 * Resend) — the company sender. Anything else (e.g. a personal BCC-dropbox thread) has no
 * valid sender here and returns "", which keeps Send disabled exactly as before.
 */
export function replyFromAccountId(thread: EmailThread): string {
  if (thread.connected_email_account_id) return thread.connected_email_account_id;
  const startedFromCompany = thread.emails.some((e) => e.direction === "outbound" && e.provider === "resend");
  return startedFromCompany ? COMPANY_SENDER_ID : "";
}

/** The send request when files were picked from the computer: the usual JSON in a "payload" field, plus each file as "files". */
function buildSendForm(payload: Record<string, unknown>, files: File[]): FormData {
  const form = new FormData();
  form.append("payload", JSON.stringify(payload));
  for (const f of files) form.append("files", f, f.name);
  return form;
}

export function ComposeEmailDialog({
  open,
  onOpenChange,
  defaultTo,
  defaultSubject,
  leadId,
  contactId,
  leadFirstName,
  leadLastName,
  currentUserId = "",
  industryId,
  replyContext,
  onSent,
}: ComposeEmailDialogProps) {
  const { inboxes, loading: inboxesLoading } = useConnectedInboxes();
  const { companySender, loading: companyLoading } = useCompanySender();

  // Everything the user may send FROM: their own connected Gmail accounts first, then the
  // company address (when the tenant has a verified one) — so someone with no Gmail connected
  // can still send, and someone with Gmail keeps it as the default.
  // The no-reply address (when an admin set it up) comes last, so it is never the default, and only for a NEW email: a reply
  // always goes from the company address.
  const noReply = companySender?.no_reply ?? null;
  const senders = [
    ...inboxes.map((i) => ({ id: i.id, email: i.email, display_name: i.display_name })),
    ...(companySender
      ? [{ id: COMPANY_SENDER_ID, email: companySender.email, display_name: companySender.display_name }]
      : []),
    ...(noReply && !replyContext ? [{ id: NO_REPLY_SENDER_ID, email: noReply.email, display_name: noReply.display_name }] : []),
  ];

  const [fromAccountId, setFromAccountId] = useState("");
  const [to, setTo] = useState(defaultTo ?? "");
  const [showCcBcc, setShowCcBcc] = useState(false);
  const [cc, setCc] = useState("");
  const [bcc, setBcc] = useState("");
  const [subject, setSubject] = useState(defaultSubject ?? "");
  const [bodyHtml, setBodyHtml] = useState("");
  const [sending, setSending] = useState(false);
  const [previewOpen, setPreviewOpen] = useState(false);
  // Replies (education) get the light look by default; this switch sends the plain reply instead.
  const [plainReply, setPlainReply] = useState(false);

  const isReply = !!replyContext;

  // EDGEX-183 / EDGEX-202: files can be attached from EdgeX (the lead's saved documents: ids are sent, never bytes) and from the
  // computer (the files themselves go with this send only and are NOT saved in EdgeX). Both work for every sender, company included.
  const [attached, setAttached] = useState<AttachableDocument[]>([]);
  const [deviceFiles, setDeviceFiles] = useState<File[]>([]);
  const attachLeadId = (isReply ? replyContext.thread.lead_id ?? leadId : leadId) ?? undefined;
  const attachSummary = attachmentSummary([...attached.map((d) => ({ file_size: d.file_size })), ...deviceFiles.map((f) => ({ file_size: f.size }))]);
  const attachBlocked = attachSummary.tooMany || attachSummary.tooBig;

  // EDGEX-224: bumped whenever the fields are (re)filled, so what the pop-up opened with is the starting point for "changed".
  const [fillCount, setFillCount] = useState(0);

  // Sync fields when dialog opens (fresh compose) or replyContext changes
  useEffect(() => {
    if (open) {
      setFillCount((n) => n + 1);
      if (replyContext) {
        setFromAccountId(replyFromAccountId(replyContext.thread));
        setTo(replyContext.lastMessage.from_email);
        setSubject(buildReplySubject(replyContext.lastMessage.subject));
        setBodyHtml("");
        setAttached([]);
        setDeviceFiles([]);
        setPlainReply(false);
      } else {
        setTo(defaultTo ?? "");
        setSubject(defaultSubject ?? "");
        setBodyHtml("");
        setAttached([]);
        setDeviceFiles([]);
        setTpl(initialTemplateState());
        // Read the width at the moment the pop-up opens (not a render-time copy), so the initial state is always right.
        setMarketOpen(typeof window !== "undefined" && typeof window.matchMedia === "function" ? window.matchMedia("(min-width: 1400px)").matches : true);
        // The no-reply choice is never sticky: a new email starts from the usual default again.
        setFromAccountId((cur) => (cur === NO_REPLY_SENDER_ID ? "" : cur));
      }
    }
  }, [open, defaultTo, defaultSubject, replyContext]);

  // Pre-select the first sender (fresh compose only) — but only once BOTH lists have loaded. The two
  // requests race; choosing early would lock in the company address for someone whose Gmail simply
  // hadn't arrived yet, instead of defaulting to their own inbox.
  const firstSenderId = senders[0]?.id ?? "";
  const sendersLoaded = !inboxesLoading && !companyLoading;
  useEffect(() => {
    if (!isReply && sendersLoaded && firstSenderId && !fromAccountId) {
      setFromAccountId(firstSenderId);
    }
  }, [sendersLoaded, firstSenderId, fromAccountId, isReply]);

  // The chosen sender must actually be available (a company reply needs the company address to still exist).
  const hasSender = senders.some((s) => s.id === fromAccountId);
  // The branded layout applies only while the no-reply address is the chosen sender of a new email.
  const isNoReply = !isReply && fromAccountId === NO_REPLY_SENDER_ID && !!noReply;
  // Ready-made emails + designs: education only, a new email only, and the sender is the company address OR the no-reply address.
  // Gmail / personal accounts and replies stay plain, exactly as today.
  const isCompanyOwn = !isReply && fromAccountId === COMPANY_SENDER_ID && !!companySender;
  // The user's own connected Gmail, for a NEW email: the same ready emails and designs; the brand comes from the server.
  const gmailFrom = !isReply ? inboxes.find((i) => i.id === fromAccountId) ?? null : null;
  const templatesFeature = getFeatureAccess(industryId, FEATURES.EMAIL_TEMPLATES);
  const galleryOn = (isNoReply || isCompanyOwn || !!gmailFrom) && templatesFeature;
  // Replies (Gmail and company address, education only) get a light branded look instead: logo, the message, signature, thin footer.
  const replyLookAvailable = isReply && templatesFeature;
  const [tpl, setTpl] = useState<TemplateState>(initialTemplateState);
  // EDGEX-214: the owner may sign as another team member, only from the company / no-reply address (new email or company reply).
  // The server decides who may (it sends the options only to the owner); a personal Gmail never has it and resets the pick to "Me".
  const signAsSenderOk = isNoReply || isCompanyOwn || (isReply && fromAccountId === COMPANY_SENDER_ID);
  const [signAs, setSignAs] = useState("");
  useEffect(() => { if (!signAsSenderOk && signAs) setSignAs(""); }, [signAsSenderOk, signAs]);
  const tplData = useTemplateValues(isReply ? attachLeadId : leadId, galleryOn || replyLookAvailable, signAsSenderOk ? signAs : "");
  const signAsOptions = signAsSenderOk && (galleryOn || replyLookAvailable) ? tplData?.sign_as_options ?? null : null;
  const serverBrand = tplData?.brand ?? null;
  // Who the designed email is "from": its address, name, look and footer address.
  const tplSenderInfo = isNoReply && noReply
    ? { email: noReply.email, display_name: noReply.display_name, fromLabel: `${noReply.display_name} <${noReply.email}>`, brand: noReply.brand, mailing_address: noReply.mailing_address ?? null }
    : isCompanyOwn && companySender
      ? { email: companySender.email, display_name: companySender.display_name, fromLabel: `${companySender.display_name} <${companySender.email}>`, brand: companySender.brand ?? { name: companySender.display_name, logoUrl: null, color: null, accent: null, helpEmail: null }, mailing_address: companySender.mailing_address ?? null }
      : gmailFrom && serverBrand
        ? { email: gmailFrom.email, display_name: serverBrand.name, fromLabel: gmailFrom.display_name ? `${gmailFrom.display_name} <${gmailFrom.email}>` : gmailFrom.email, brand: serverBrand, mailing_address: tplData?.mailing_address ?? null }
        : null;
  // The Template marketplace: a floating panel next to the pop-up. Open by default; the Templates button and its X toggle it.
  // Only the INITIAL state depends on the width (>= 1400px: open, side by side; narrower: closed, so Send is never covered); resizing never auto-toggles it.
  const wide = useMediaQuery("(min-width: 1400px)");
  const [marketOpen, setMarketOpen] = useState(wide);
  const tplValues = useMemo<Record<string, string>>(() => {
    const v: Record<string, string> = { ...(tplData?.values ?? {}) };
    if (!v.first_name && leadFirstName) v.first_name = leadFirstName;
    if (!v.last_name && leadLastName) v.last_name = leadLastName;
    if (!v.company && tplSenderInfo?.display_name) v.company = tplSenderInfo.display_name;
    return v;
  }, [tplData, leadFirstName, leadLastName, tplSenderInfo?.display_name]);
  const tplBrand: TemplateBrand | null = tplSenderInfo
    ? {
        name: tplSenderInfo.brand.name, logoUrl: tplSenderInfo.brand.logoUrl, color: tplSenderInfo.brand.color, accent: tplSenderInfo.brand.accent,
        helpEmail: tplSenderInfo.brand.helpEmail, mailingAddress: tplSenderInfo.mailing_address,
        links: tplSenderInfo.brand.links ?? null, iconBase: tplSenderInfo.brand.iconBase ?? null,
        assetBase: typeof window !== "undefined" ? window.location.origin : null,
      }
    : null;
  // The signature is always the person who is sending, never the company.
  const tplSender = tplData?.sender?.name ?? null;
  // Where each missing {{token}} still sits (Subject, Heading, …), so the warning can say so.
  const tplMissingParts = useMemo(
    () => (galleryOn
      ? missingByPart({ subject, eyebrow: tpl.eyebrow, heading: tpl.heading, body: tpl.bodyHtml, cta: tpl.ctaLabel, signoff: tpl.signoff }, tplValues)
      : []),
    [galleryOn, subject, tpl, tplValues],
  );
  const tplMissing = useMemo(() => tplMissingParts.map((m) => m.name), [tplMissingParts]);
  const subjectMissing = useMemo(() => tplMissingParts.filter((m) => m.keys.includes("subject")).map((m) => m.name), [tplMissingParts]);
  const subjectRef = useRef<HTMLInputElement>(null);
  /** "Show": the subject box, or the matching part of the email (scrolled into view and focused). */
  const showPart = (key: string) => {
    if (key === "subject") { subjectRef.current?.focus(); subjectRef.current?.scrollIntoView?.({ block: "center" }); return; }
    const el = document.querySelector<HTMLElement>(`[data-edit="${key === "body" ? "body" : key}"]`);
    el?.scrollIntoView?.({ block: "center" });
    el?.focus();
  };
  const tplFillInParts = useMemo(
    () => (galleryOn ? fillInsByPart({ subject, eyebrow: tpl.eyebrow, heading: tpl.heading, body: tpl.bodyHtml, cta: tpl.ctaLabel, signoff: tpl.signoff }) : []),
    [galleryOn, subject, tpl],
  );
  const tplFillIns = useMemo(() => tplFillInParts.map((f) => f.name), [tplFillInParts]);
  // The light look is shown (and sent) only once the server's brand has arrived; until then / if that fails, the reply is plain.
  const brandedReplyOn = replyLookAvailable && !plainReply && !!serverBrand;
  const replySenderName = tplData?.sender?.name ?? null;
  // Memoised: React 19 resets innerHTML when the {__html} object changes identity, even for the same string.
  const replyHeaderMarkup = useMemo(() => (serverBrand ? { __html: brandedReplyHeaderHtml(serverBrand) } : undefined), [serverBrand]);
  const replyTailMarkup = useMemo(
    () => (serverBrand ? { __html: brandedReplyTailHtml({ brand: serverBrand, senderName: replySenderName, mailingAddress: tplData?.mailing_address ?? null }) } : undefined),
    [serverBrand, replySenderName, tplData?.mailing_address],
  );
  const canSend =
    hasSender &&
    fromAccountId &&
    to.trim() !== "" &&
    subject.trim() !== "" &&
    (!galleryOn || !!tplSenderInfo) &&
    (galleryOn ? tplMissing.length === 0 && tplFillIns.length === 0 && tpl.bodyHtml.trim() !== "" : bodyHtml.trim() !== "" && bodyHtml !== "<p></p>") &&
    !attachBlocked;

  const parseEmails = (s: string): string[] =>
    s
      .split(",")
      .map((e) => e.trim())
      .filter(Boolean);

  const handleSend = async () => {
    setSending(true);
    try {
      const replyReferences = replyContext
        ? buildReferencesChain(
            replyContext.lastMessage.rfc_references,
            replyContext.lastMessage.rfc_message_id,
          )
        : [];

      const payload: Record<string, unknown> = {
        from_account_id: fromAccountId,
        to: parseEmails(to),
        cc: parseEmails(cc),
        bcc: parseEmails(bcc),
        subject: subject.trim(),
        body_html: galleryOn ? tpl.bodyHtml : bodyHtml,
        ...(galleryOn
          ? { template: { email_id: tpl.emailId, design: tpl.design, eyebrow: tpl.eyebrow, heading: tpl.heading, body_html: tpl.bodyHtml, cta_label: tpl.ctaLabel, cta_url: tpl.ctaUrl, signoff: tpl.signoff } }
          : {}),
        // Replies (education): the light branded look unless "Plain reply" is on; the brand itself is resolved by the server.
        ...(replyLookAvailable ? { reply_style: brandedReplyOn ? "branded" : "plain" } : {}),
        ...(signAsOptions && signAs && (galleryOn || replyLookAvailable) ? { sign_as_user_id: signAs } : {}),
        lead_id: isReply ? (replyContext.thread.lead_id ?? leadId) : leadId,
        contact_id: isReply ? (replyContext.thread.contact_id ?? contactId) : contactId,
      };

      if (attached.length > 0) payload.attachment_document_ids = attached.map((d) => d.id);

      if (isReply) {
        payload.reply_context = {
          thread_id: replyContext.thread.id,
          in_reply_to: replyContext.lastMessage.rfc_message_id,
          references: replyReferences,
        };
      }

      // With files from the computer the request is multipart/form-data: the same JSON in a "payload" field plus the files. Without
      // any it is the plain JSON request it always was.
      const res = deviceFiles.length > 0
        ? await fetch("/api/v1/email/send", { method: "POST", body: buildSendForm(payload, deviceFiles) })
        : await fetch("/api/v1/email/send", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(payload),
          });

      const json = await res.json();

      if (!res.ok) {
        const msg = json?.error?.message ?? "Failed to send email";
        toast.error(msg);
        return; // keep modal open, form intact
      }

      const { thread_id, email_id } = json.data;

      // Build optimistic email in the Email shape (for use-email-threads)
      const selectedInbox = senders.find((i) => i.id === fromAccountId);
      const now = new Date().toISOString();
      const optimisticEmail: Email = {
        id: email_id,
        direction: "outbound",
        // 'resend' marks a company-sender message so an immediate Reply on it picks the company sender
        ...(fromAccountId === COMPANY_SENDER_ID || fromAccountId === NO_REPLY_SENDER_ID ? { provider: "resend" } : {}),
        from_email: selectedInbox?.email ?? "",
        from_name: selectedInbox?.display_name ?? null,
        to_emails: parseEmails(to),
        cc_emails: parseEmails(cc),
        subject: galleryOn ? fillPlaceholders(subject.trim(), tplValues) : subject.trim(),
        body_html: galleryOn ? fillPlaceholders(tpl.bodyHtml, tplValues, true) : bodyHtml,
        sent_at: now,
        received_at: null,
        read_at: null,
        sender_user_id: currentUserId,
        in_reply_to: isReply ? replyContext.lastMessage.rfc_message_id : null,
        rfc_references: replyReferences,
        rfc_message_id: null, // server-generated; not available optimistically
        gmail_message_id: "",  // not available optimistically
        ...(attached.length + deviceFiles.length > 0
          ? { attachments: [
              ...attached.map((d) => ({ filename: d.name, size: d.file_size, source: "edgex" as const })),
              ...deviceFiles.map((f) => ({ filename: f.name, size: f.size, source: "computer" as const })),
            ] }
          : {}),
      };

      toast.success(`Email sent to ${parseEmails(to).join(", ")}`);
      onSent({ thread_id, email_id }, optimisticEmail);
      onOpenChange(false);
      resetForm();
    } finally {
      setSending(false);
    }
  };

  // The finished email for the Preview, built only while it is open: the very same function the server uses when it sends.
  const previewHtml =
    previewOpen && galleryOn && tplBrand
      ? renderTemplateEmail(renderInputOf(tpl, { brand: tplBrand, facts: tplData?.facts ?? {}, values: tplValues, senderName: tplSender })).html
      : previewOpen && isNoReply && noReply
      ? renderBrandedMessage({
          bodyHtml: fillLeadTokens(bodyHtml, leadFirstName, leadLastName),
          brand: noReply.brand,
          title: fillLeadTokens(subject, leadFirstName, leadLastName),
        })
      : previewOpen && brandedReplyOn && serverBrand
      ? renderBrandedReply({
          bodyHtml: fillLeadTokens(bodyHtml, leadFirstName, leadLastName), brand: serverBrand, senderName: replySenderName,
          mailingAddress: tplData?.mailing_address ?? null, title: subject,
        }).html
      : "";

  const resetForm = () => {
    setTo(defaultTo ?? "");
    setCc("");
    setBcc("");
    setSubject(defaultSubject ?? "");
    setBodyHtml("");
    setShowCcBcc(false);
    setAttached([]);
    setDeviceFiles([]);
    setTpl(initialTemplateState());
    setPlainReply(false);
    setFillCount((n) => n + 1);
  };

  // EDGEX-224: "changed" = To / Cc / Bcc / Subject / message / attachments differ from how the pop-up opened. The template
  // (which ready email, its design and words) counts too; its internal counters (rev, edited) do not. Files compare by name.
  // The message and the template words compare by their VISIBLE text (+ pictures): the editors re-emit the same words in
  // different markup, which must not look like a change. A formatting-only edit (bold, no new words) is not a change.
  const draftNow = {
    to, cc, bcc, subject,
    body: richTextKey(bodyHtml),
    tpl: {
      emailId: tpl.emailId, design: tpl.design, ctaUrl: tpl.ctaUrl,
      eyebrow: richTextKey(tpl.eyebrow), heading: richTextKey(tpl.heading), bodyHtml: richTextKey(tpl.bodyHtml),
      ctaLabel: richTextKey(tpl.ctaLabel), signoff: richTextKey(tpl.signoff),
    },
    attachments: [...attached.map((d) => `doc:${d.id}`), ...deviceFiles.map((f) => `file:${f.name}`)],
  };
  const { isDirty: draftChanged } = useChangeSnapshot(draftNow, `${open}:${fillCount}`);
  const guard = useDiscardGuard({ isDirty: draftChanged && !sending, onClose: () => onOpenChange(false), onOpen: () => onOpenChange(true) });

  // Locked "From" display for reply mode
  const lockedInbox = isReply ? senders.find((i) => i.id === replyFromAccountId(replyContext.thread)) : null;
  const lockedFromLabel = lockedInbox
    ? (lockedInbox.display_name ? `${lockedInbox.display_name} <${lockedInbox.email}>` : lockedInbox.email)
    : "Loading…";

  return (
    <Dialog open={open} onOpenChange={guard.onOpenChange}>
      <DialogContent
        className={cn(
          "flex flex-col",
          galleryOn
            ? cn(
                "h-[calc(100dvh-48px)] max-w-none sm:max-w-none",
                // panel open and room for both: the pop-up sits left and the panel right, the pair centred; otherwise the pop-up is centred and wider
                marketOpen && wide ? "w-[min(880px,calc(100vw-48px-452px))] left-[calc(50%-226px)]" : "w-[min(1100px,calc(100vw-48px))]",
              )
            : brandedReplyOn
              // The light reply look: the same wide layout as the New email gallery; the logo, editor, signature and footer are ONE scrolling area.
              ? "h-[min(calc(100dvh-48px),820px)] w-[min(880px,calc(100vw-48px))] max-w-none sm:max-w-none"
              : "sm:max-w-[600px] max-h-[90vh]",
        )}
        data-testid={galleryOn ? "template-dialog" : undefined}
        // A reply opens with the cursor in the message (not selected in the To field).
        onOpenAutoFocus={replyLookAvailable ? (e) => e.preventDefault() : undefined}
        onEscapeKeyDown={(e) => { if (galleryOn && marketOpen) { e.preventDefault(); setMarketOpen(false); } }}
        aside={galleryOn && marketOpen && tplBrand && tplSenderInfo ? (
          <TemplateMarketplace
            state={tpl} setState={setTpl} setSubject={setSubject} brand={tplBrand} facts={tplData?.facts ?? {}} values={tplValues}
            senderName={tplSender} from={tplSenderInfo.fromLabel} replyTo={tplSenderInfo.brand.helpEmail} onClose={() => setMarketOpen(false)}
          />
        ) : undefined}
        asideClassName={wide ? "left-[calc(100%+12px)] top-0 h-full w-[440px]" : "bottom-1 right-1 top-1 w-[min(440px,calc(100%-8px))]"}
      >
        <DialogHeader>
          <DialogTitle>{isReply ? "Reply" : "New email"}</DialogTitle>
        </DialogHeader>

        <div className={cn("flex-1 py-2", galleryOn ? "flex min-h-0 flex-col gap-3 overflow-y-auto [&>*:not([data-testid=template-compose-body])]:shrink-0" : brandedReplyOn ? "flex min-h-0 flex-col gap-3 overflow-y-auto [&>*:not([data-testid=reply-message])]:shrink-0" : "space-y-3 overflow-y-auto")}>
          {/* From / To / Cc / Bcc / Subject. With the gallery: From and To side by side, the rest full width, to leave room for the email. */}
          <div className={galleryOn || brandedReplyOn ? "grid shrink-0 grid-cols-2 gap-x-3 gap-y-2 max-[640px]:grid-cols-1 [&>*:nth-child(n+3):not([data-half])]:col-span-2 max-[640px]:[&>*:nth-child(n+3):not([data-half])]:col-span-1" : "space-y-3"}>
          {/* From */}
          <div className="space-y-1.5">
            <Label className="text-xs text-muted-foreground">From</Label>
            {isReply ? (
              // Reply mode: locked to the thread's account
              <Select value={fromAccountId} disabled>
                <SelectTrigger>
                  <SelectValue placeholder={lockedFromLabel} />
                </SelectTrigger>
                <SelectContent>
                  {lockedInbox && (
                    <SelectItem value={lockedInbox.id}>{lockedFromLabel}</SelectItem>
                  )}
                </SelectContent>
              </Select>
            ) : !inboxesLoading && !companyLoading && senders.length === 0 ? (
              // Nothing to send from: say so (and how to fix it) instead of a dead, greyed-out box
              <p className="text-sm text-muted-foreground rounded-md border border-dashed px-3 py-2">
                No sending address yet. Connect your Gmail in Settings → Communications, or ask an admin to
                verify the company email address there.
              </p>
            ) : (
              // Fresh compose: full picker
              <Select
                value={fromAccountId || firstSenderId}
                onValueChange={setFromAccountId}
                disabled={senders.length <= 1}
              >
                <SelectTrigger>
                  <SelectValue placeholder="Select inbox…" />
                </SelectTrigger>
                <SelectContent>
                  {senders.map((inbox) => (
                    <SelectItem key={inbox.id} value={inbox.id}>
                      {inbox.display_name ? `${inbox.display_name} <${inbox.email}>` : inbox.email}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
          </div>

          {signAsOptions && signAsOptions.length > 0 && (
            <div className="space-y-1.5" data-testid="sign-as">
              <Label className="text-xs text-muted-foreground">Sign as</Label>
              <Select value={signAs || "me"} onValueChange={(v) => setSignAs(v === "me" ? "" : v)}>
                <SelectTrigger aria-label="Sign as"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="me">Me{currentUserId && signAsOptions.find((o) => o.user_id === currentUserId) ? ` (${signAsOptions.find((o) => o.user_id === currentUserId)!.name})` : ""}</SelectItem>
                  {signAsOptions.filter((o) => o.user_id !== currentUserId).map((o) => (
                    <SelectItem key={o.user_id} value={o.user_id}>{o.name}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <p className="text-xs text-muted-foreground">Only the name in the signature changes. The email still goes from the company address.</p>
            </div>
          )}

          {/* To */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <Label className="text-xs text-muted-foreground">To</Label>
              {!isReply && (
                <button
                  type="button"
                  className="text-xs text-muted-foreground hover:text-foreground"
                  onClick={() => setShowCcBcc((v) => !v)}
                >
                  Cc Bcc
                </button>
              )}
            </div>
            <Input
              placeholder="recipient@example.com"
              value={to}
              onChange={(e) => setTo(e.target.value)}
              readOnly={isReply}
              className={isReply ? "bg-muted/50 cursor-default" : ""}
            />
          </div>

          {/* Cc / Bcc (fresh compose only) */}
          {!isReply && showCcBcc && (
            <>
              <div className="space-y-1.5" data-half>
                <Label className="text-xs text-muted-foreground">Cc</Label>
                <Input
                  placeholder="cc@example.com"
                  value={cc}
                  onChange={(e) => setCc(e.target.value)}
                />
              </div>
              <div className="space-y-1.5" data-half>
                <Label className="text-xs text-muted-foreground">Bcc</Label>
                <Input
                  placeholder="bcc@example.com"
                  value={bcc}
                  onChange={(e) => setBcc(e.target.value)}
                />
              </div>
            </>
          )}

          {/* Subject */}
          <div className="space-y-1.5">
            <Label className="text-xs text-muted-foreground">Subject</Label>
            <Input
              ref={subjectRef}
              placeholder="Subject"
              value={subject}
              onChange={(e) => setSubject(e.target.value)}
              readOnly={isReply}
              className={cn(isReply && "bg-muted/50 cursor-default", galleryOn && subjectMissing.length > 0 && "border-amber-500 focus-visible:border-amber-500")}
              data-missing={galleryOn && subjectMissing.length > 0 ? "true" : undefined}
            />
            {galleryOn && subject.trim() !== "" && (
              <p className="text-xs text-muted-foreground" data-testid="student-sees">
                Student sees:{" "}
                <span className="text-foreground">
                  {subject.split(/(\{\{\s*\w+\s*\}\})/g).map((seg, i) => {
                    const m = /^\{\{\s*(\w+)\s*\}\}$/.exec(seg);
                    if (m && subjectMissing.includes(m[1])) {
                      return <span key={i} data-testid="subject-missing-chip" className="rounded border border-dashed border-amber-400 bg-amber-50 px-1 font-semibold text-amber-700">{m[1].replace(/_/g, " ")} missing</span>;
                    }
                    return <span key={i}>{fillPlaceholders(seg, tplValues)}</span>;
                  })}
                </span>
              </p>
            )}
          </div>

          </div>

          {/* Body */}
          {galleryOn && !(tplBrand && tplSenderInfo) ? (
            // Your own Gmail: the look (logo, colours, footer) comes from the server, so wait for it instead of flashing a plain editor.
            <p className="shrink-0 rounded-md border border-dashed px-3 py-6 text-center text-sm text-muted-foreground" data-testid="template-loading">Loading templates…</p>
          ) : galleryOn && tplBrand && tplSenderInfo ? (
            <TemplateComposeBody state={tpl} setState={setTpl} brand={tplBrand} facts={tplData?.facts ?? {}} values={tplValues} senderName={tplSender} />
          ) : (
          <div className={cn("space-y-1.5", brandedReplyOn && "flex min-h-[320px] flex-1 flex-col")} data-testid={brandedReplyOn ? "reply-message" : undefined}>
            <div className="flex items-center justify-between">
              <Label className="text-xs text-muted-foreground">Message</Label>
              {replyLookAvailable && (
                <label className="flex cursor-pointer items-center gap-2 text-xs text-muted-foreground">
                  <Switch checked={plainReply} onCheckedChange={setPlainReply} aria-label="Plain reply" data-testid="plain-reply-switch" />
                  Plain reply
                </label>
              )}
            </div>
            {/* With the no-reply address the message sits inside the company layout: a fixed logo + colour bar above it and a
                fixed footer below it, drawn from the same pieces the sent email is built from. The editor keeps the same place
                in the tree either way, so switching sender never resets what was typed. */}
            <div
              data-testid={isNoReply ? "no-reply-frame" : brandedReplyOn ? "reply-frame" : undefined}
              className={brandedReplyOn ? "min-h-0 flex-1 overflow-y-auto rounded-md border bg-white" : isNoReply ? "overflow-hidden rounded-md border bg-white" : undefined}
            >
              {isNoReply && noReply && (
                <div
                  data-testid="template-header"
                  aria-hidden
                  className="pointer-events-none select-none"
                  dangerouslySetInnerHTML={{ __html: brandedHeaderHtml(noReply.brand) }}
                />
              )}
              {brandedReplyOn && serverBrand && (
                <div
                  data-testid="reply-header"
                  aria-hidden
                  className="pointer-events-none select-none"
                  dangerouslySetInnerHTML={replyHeaderMarkup}
                />
              )}
              <div className={isNoReply ? "border-y border-dashed border-blue-400/70" : brandedReplyOn ? "border-y border-dashed border-blue-400/70" : undefined}>
                <TipTapEditor value={bodyHtml} onChange={setBodyHtml} minHeight={brandedReplyOn ? 160 : 200} autoFocus={replyLookAvailable} stickyToolbar={brandedReplyOn} />
              </div>
              {brandedReplyOn && serverBrand && (
                <div
                  data-testid="reply-footer"
                  aria-hidden
                  className="pointer-events-none select-none"
                  dangerouslySetInnerHTML={replyTailMarkup}
                />
              )}
              {isNoReply && noReply && (
                <div
                  data-testid="template-footer"
                  aria-hidden
                  className="pointer-events-none select-none"
                  dangerouslySetInnerHTML={{ __html: brandedFooterHtml(noReply.brand) }}
                />
              )}
            </div>
          </div>

          )}

          {tplFillInParts.length > 0 && (
            <div role="alert" data-testid="template-fill-ins" className="shrink-0 space-y-0.5 text-xs text-destructive">
              {tplFillInParts.map((f) => (
                <p key={f.name} data-testid={`fill-in-${f.name}`}>
                  Fill in: {f.name} (in {f.where.join(", ")}). Replace the highlighted words before sending.{" "}
                  {f.keys.map((k, n) => (
                    <button key={k} type="button" onClick={() => showPart(k)} className="mr-2 font-medium underline underline-offset-2" data-testid={`show-fill-${f.name}-${k}`}>
                      Show{f.keys.length > 1 ? ` ${f.where[n]}` : ""}
                    </button>
                  ))}
                </p>
              ))}
            </div>
          )}

          {tplMissing.length > 0 && (
            <p role="alert" data-testid="template-missing" className="shrink-0 text-xs text-destructive">
              {tplMissingParts.filter((m) => m.name === "counselor").map((m) => (
                <span key="counselor" data-testid="missing-counselor" className="block">
                  Assign a counsellor to this lead first, or delete {"{{counselor}}"} from: {m.where.join(", ")}.{" "}
                  {m.keys.map((k, i) => (
                    <button key={k} type="button" onClick={() => showPart(k)} className="mr-2 font-medium underline underline-offset-2" data-testid={`show-counselor-${k}`}>
                      Show{m.keys.length > 1 ? ` ${m.where[i]}` : ""}
                    </button>
                  ))}
                </span>
              ))}
              {tplMissingParts.filter((m) => m.name !== "counselor").map((m) => (
                <span key={m.name} data-testid={`missing-${m.name}`} className="block">
                  {`{{${m.name}}}`} is still in: {m.where.join(", ")}. Delete it there or type the real words.{" "}
                  {m.keys.map((k, i) => (
                    <button key={k} type="button" onClick={() => showPart(k)} className="mr-2 font-medium underline underline-offset-2" data-testid={`show-${m.name}-${k}`}>
                      Show{m.keys.length > 1 ? ` ${m.where[i]}` : ""}
                    </button>
                  ))}
                </span>
              ))}
            </p>
          )}

          {!brandedReplyOn && (
            <AttachDocumentsPicker
              leadId={attachLeadId} selected={attached} onChange={setAttached}
              deviceFiles={deviceFiles} onDeviceFilesChange={setDeviceFiles} disabled={sending}
            />
          )}
          <AttachmentChips
            items={attached} deviceFiles={deviceFiles}
            onRemove={(id) => setAttached((cur) => cur.filter((d) => d.id !== id))}
            onRemoveDevice={(key) => setDeviceFiles((cur) => cur.filter((f) => deviceFileKey(f) !== key))}
          />

          {isNoReply && !galleryOn && (
            <p className="text-xs text-muted-foreground">
              Sent with the company layout: the logo and footer are added for you. Use Preview to see the finished email.
            </p>
          )}

          {!isReply && !galleryOn && (
            <p className="text-xs text-muted-foreground">
              Use <code className="text-xs">{"{{first_name}}"}</code> and{" "}
              <code className="text-xs">{"{{last_name}}"}</code> to personalize
            </p>
          )}
        </div>

        <div className="flex items-center justify-end gap-2 pt-2 border-t">
          {galleryOn && (
            <div className="mr-auto flex min-w-0 items-center gap-3">
              <Button type="button" variant="outline" size="sm" aria-pressed={marketOpen} onClick={() => setMarketOpen((v) => !v)} data-testid="templates-toggle">
                Templates
              </Button>
              <span className="hidden truncate text-xs text-muted-foreground sm:inline" data-testid="template-using">
                Using <b className="text-foreground">{readyEmail(tpl.emailId).name}</b> · <b className="text-foreground">{DESIGNS.find((d) => d.id === tpl.design)?.name}</b> design
              </span>
            </div>
          )}
          {brandedReplyOn && (
            // Attach lives in the footer bar so the email area keeps its height.
            <div className="mr-auto">
              <AttachDocumentsPicker
                leadId={attachLeadId} selected={attached} onChange={setAttached}
                deviceFiles={deviceFiles} onDeviceFilesChange={setDeviceFiles} disabled={sending}
              />
            </div>
          )}
          {(isNoReply || galleryOn || brandedReplyOn) && (
            <Button variant="outline" onClick={() => setPreviewOpen(true)}>
              Preview
            </Button>
          )}
          <Button variant="outline" onClick={() => void guard.requestClose()}>
            Cancel
          </Button>
          <Button onClick={handleSend} disabled={!canSend || sending}>
            {sending && <CircleNotchIcon className="h-4 w-4 mr-2 animate-spin" />}
            Send
          </Button>
        </div>
      </DialogContent>

      {(galleryOn ? tplSenderInfo : isNoReply ? noReply : brandedReplyOn ? serverBrand : null) && (
        <ComposeEmailPreviewDialog
          open={previewOpen}
          onOpenChange={setPreviewOpen}
          subject={galleryOn ? fillPlaceholders(subject, tplValues) : fillLeadTokens(subject, leadFirstName, leadLastName)}
          from={galleryOn && tplSenderInfo ? tplSenderInfo.fromLabel : isNoReply ? `${noReply?.display_name} <${noReply?.email}>` : lockedFromLabel}
          replyTo={galleryOn && tplSenderInfo ? tplSenderInfo.brand.helpEmail : isNoReply ? (noReply?.brand.helpEmail ?? null) : (serverBrand?.helpEmail ?? null)}
          html={previewHtml}
        />
      )}
      {guard.dialog}
    </Dialog>
  );
}
