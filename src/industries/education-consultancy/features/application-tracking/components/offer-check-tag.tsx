"use client";

import { WarningIcon } from "@/components/icons";
import { checkOfferTitle, type OfferType } from "../lib/offer-tag";

interface OfferCheckTagProps {
  offerType: OfferType;
  stageName: string;
  className?: string;
}

/**
 * EDGEX-230: "Check offer" — the offer type contradicts the column. Same tag shape as the stage badge
 * (EDGEX-209: 6px radius, 11.5px medium) in the amber warning tone the card tags already use.
 */
export function OfferCheckTag({ offerType, stageName, className = "" }: OfferCheckTagProps) {
  return (
    <span
      data-testid="offer-check-tag"
      title={checkOfferTitle(offerType, stageName)}
      className={`inline-flex h-5 items-center gap-1 whitespace-nowrap rounded-[6px] bg-[#fdf3e3] px-[7px] text-[11.5px] leading-4 font-medium text-[#a15c07] ${className}`}
    >
      <WarningIcon className="size-3 shrink-0" aria-hidden />
      Check offer
    </span>
  );
}
