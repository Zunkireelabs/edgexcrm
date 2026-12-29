"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { Thumb } from "@/industries/education-consultancy/features/email-templates/components/template-marketplace";
import { renderTemplateEmail, type TemplateBrand } from "@/industries/education-consultancy/features/email-templates/lib/render";
import { renderInputOf } from "@/industries/education-consultancy/features/email-templates/lib/state";
import { wordsFrom } from "../lib/design-words";
import type { BlastDesign } from "../lib/types";

/** A small picture of the email, drawn only once its row is near the screen; a mouse gets a bigger one on hover. */
export function CampaignPicture({ design, ownHtml, brand }: { design: BlastDesign | null; ownHtml: string; brand: TemplateBrand | null }) {
  const box = useRef<HTMLDivElement>(null);
  const [near, setNear] = useState(() => typeof IntersectionObserver === "undefined");
  const [big, setBig] = useState(false);
  useEffect(() => {
    const el = box.current;
    if (near || !el) return;
    const io = new IntersectionObserver((entries) => entries.some((e) => e.isIntersecting) && setNear(true), { rootMargin: "200px" });
    io.observe(el);
    return () => io.disconnect();
  }, [near]);
  // By value: a fresh copy of the same campaign (after a search) does not draw the email again.
  const designKey = design ? JSON.stringify(design) : "";
  const doc = useMemo(() => {
    if (!near) return "";
    if (!designKey) return ownHtml.trim();
    if (!brand) return "";
    const words = wordsFrom(JSON.parse(designKey) as BlastDesign);
    return renderTemplateEmail(renderInputOf(words, { brand, facts: {}, values: { first_name: "there", company: brand.name }, senderName: null })).html;
  }, [near, designKey, ownHtml, brand]);
  return (
    <div ref={box} aria-hidden data-testid="campaign-picture" onPointerEnter={(e) => e.pointerType === "mouse" && setBig(true)} className="group/pic relative h-[62px] w-[52px] shrink-0">
      <div className="h-full overflow-hidden rounded-[6px] bg-[#f6f7f9] ring-1 ring-black/10">{doc ? <Thumb html={doc} label="" height={62} /> : null}</div>
      {big && doc ? (
        <div className="pointer-events-none absolute left-[62px] top-[-60px] z-20 hidden w-[208px] overflow-hidden rounded-[14px] bg-white shadow-[0_0_0_.5px_rgba(0,0,0,.08),0_12px_32px_-8px_rgba(16,17,18,.18)] [@media(hover:hover)]:group-hover/pic:block">
          <Thumb html={doc} label="" height={248} />
        </div>
      ) : null}
    </div>
  );
}
