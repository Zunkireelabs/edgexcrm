import type { ScopedClient } from "@/lib/supabase/scoped";
import { offerKindOfStage, type OfferType } from "@/industries/education-consultancy/features/application-tracking/lib/offer-tag";

/**
 * EDGEX-230: a new application created straight into an offer stage gets that offer type, unless the request
 * sent one itself (callers check `body.offer_type === undefined` first). Any other stage -> null (no default).
 * Reads one stage row through the tenant-scoped client.
 */
export async function offerTypeForNewApplication(db: ScopedClient, stageId: string): Promise<OfferType | null> {
  const { data } = await db.from("application_stages").select("slug, name").eq("id", stageId).maybeSingle();
  return offerKindOfStage(data as { slug: string | null; name: string } | null);
}
