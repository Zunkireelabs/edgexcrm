"use client";

import type { ReactNode } from "react";
import { CheckSquareIcon, EnvelopeSimpleIcon, NotePencilIcon, PhoneIcon, WhatsappLogoIcon } from "@/components/icons";
import { formatPhoneForTel, formatPhoneForWhatsApp } from "@/lib/phone-utils";
import { initialsOf } from "../record-preview/parts";
import { BigAvatar, CopyIconButton, IconButton } from "./ui";

export interface StudentContactHeaderProps {
  name: string;
  /** Small grey chip before the "created" line (the lead's display id). */
  displayId?: string | null;
  /** The grey line next to the chip, e.g. "Added Nov 5 · Facebook". */
  created?: string | null;
  phone?: string | null;
  email?: string | null;
  onEmail: () => void;
  onNote: () => void;
  onTask: () => void;
  /** The ··· menu: each page brings its own (the lead page has delete / merge, the application page does not). */
  more: ReactNode;
  /** Show the keyboard-shortcut letters in the tooltips: only the lead page binds E / N / T. Default true. */
  shortcutHints?: boolean;
  /** Wrapper classes (padding, and the phone ordering the lead page needs). */
  className?: string;
}

/**
 * The student's contact block: avatar + name, the contact lines with copy buttons, and the action row
 * (Email · Call · WhatsApp · Note · Task · ···). Pulled out of the lead page's left column (EDGEX-193) so the
 * application page shows the very same card; the lead page's markup and behaviour are unchanged.
 */
export function StudentContactHeader({
  name, displayId, created, phone, email, onEmail, onNote, onTask, more, shortcutHints = true, className,
}: StudentContactHeaderProps) {
  const noPhone = "No phone number";
  return (
    <div className={className}>
      <div className="flex items-center gap-2.5">
        <BigAvatar initials={initialsOf(name)} />
        <h1 className="m-0 min-w-0 truncate text-[18px] font-semibold leading-6 tracking-[-.01em]">{name}</h1>
      </div>
      <div className="mt-2.5 flex flex-col gap-0.5 text-[13px] text-[#2b2d2f]">
        {(displayId || created) && (
          <div className="flex h-6 items-center gap-2">
            {displayId && <span className="rounded-[6px] bg-[#f6f7f9] px-1.5 text-[12px] font-medium leading-[18px] text-[#6b6f76]">{displayId}</span>}
            {created && <span className="truncate text-[12px] text-black/50">{created}</span>}
          </div>
        )}
        {phone && (
          <div className="flex h-6 items-center gap-2">
            <PhoneIcon className="size-[14px] shrink-0 text-[#9a9ea5]" aria-hidden />
            <span className="min-w-0 truncate tabular-nums">{phone}</span>
            <CopyIconButton value={phone} label="Copy phone" />
          </div>
        )}
        {email && (
          <div className="flex h-6 items-center gap-2">
            <EnvelopeSimpleIcon className="size-[14px] shrink-0 text-[#9a9ea5]" aria-hidden />
            <span className="min-w-0 truncate">{email}</span>
            <CopyIconButton value={email} label="Copy email" />
          </div>
        )}
      </div>
      <div className="mt-3 flex gap-1.5">
        {email ? (
          <button type="button" onClick={onEmail} className="inline-flex h-7 items-center gap-1.5 whitespace-nowrap rounded-[8px] bg-white px-2 text-[14px] font-medium text-[#101112] shadow-[inset_0_0_0_1px_#e8e9eb] outline-none hover:bg-[#f6f7f9] focus-visible:ring-2 focus-visible:ring-[#266df0]/50 max-[430px]:w-7 max-[430px]:justify-center max-[430px]:px-0" aria-label="Email" title={shortcutHints ? "Email (E)" : "Email"}>
            <EnvelopeSimpleIcon className="size-[14px]" /><span className="max-[430px]:hidden">Email</span>
          </button>
        ) : (
          <button type="button" disabled title="No email address" aria-label="Email" className="inline-flex h-7 items-center gap-1.5 rounded-[8px] bg-white px-2 text-[14px] font-medium opacity-40 shadow-[inset_0_0_0_1px_#e8e9eb] max-[430px]:w-7 max-[430px]:justify-center max-[430px]:px-0">
            <EnvelopeSimpleIcon className="size-[14px]" /><span className="max-[430px]:hidden">Email</span>
          </button>
        )}
        <IconButton bordered label={phone ? "Call" : noPhone} href={phone ? `tel:${formatPhoneForTel(phone)}` : undefined} disabled={!phone}><PhoneIcon /></IconButton>
        <IconButton bordered label={phone ? "WhatsApp" : noPhone} disabled={!phone} onClick={() => window.open(`https://wa.me/${formatPhoneForWhatsApp(phone as string)}`, "_blank")}><WhatsappLogoIcon /></IconButton>
        <IconButton bordered label={shortcutHints ? "Add note (N)" : "Add note"} onClick={onNote}><NotePencilIcon /></IconButton>
        <IconButton bordered label={shortcutHints ? "Add task (T)" : "Add task"} onClick={onTask}><CheckSquareIcon /></IconButton>
        {more}
      </div>
    </div>
  );
}
