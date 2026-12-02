import { ImageResponse } from "next/og";
import { ASSET_CACHE_CONTROL, BANNER_SIZE, ICON_PATHS, parseBannerParams } from "@/lib/email/assets/email-asset-params";

// Public PNG banner for the "good news" emails: a navy gradient, ONE gold line icon in a thin double ring, thin gold lines left and
// right and a few faint arcs. No scenes, no cartoon art. Whitelisted inputs only; no tenant data; cached for a year.
export async function GET(request: Request) {
  const p = parseBannerParams(new URL(request.url).searchParams);
  if (!p) return new Response("Bad request", { status: 400 });
  const { width, height } = BANNER_SIZE;
  const ring = 176;
  return new ImageResponse(
    (
      <div style={{ width, height, display: "flex", alignItems: "center", justifyContent: "center", background: `linear-gradient(135deg, ${p.color} 0%, #060B45 100%)`, position: "relative" }}>
        <div style={{ position: "absolute", left: -120, top: -160, width: 420, height: 420, borderRadius: 210, border: `2px solid ${p.accent}`, opacity: 0.12 }} />
        <div style={{ position: "absolute", right: -140, bottom: -200, width: 520, height: 520, borderRadius: 260, border: `2px solid ${p.accent}`, opacity: 0.1 }} />
        <div style={{ width: 300, height: 2, background: p.accent, opacity: 0.7, marginRight: 40 }} />
        <div style={{ width: ring, height: ring, borderRadius: ring / 2, border: `2px solid ${p.accent}`, display: "flex", alignItems: "center", justifyContent: "center" }}>
          <div style={{ width: ring - 28, height: ring - 28, borderRadius: (ring - 28) / 2, border: `2px solid ${p.accent}`, display: "flex", alignItems: "center", justifyContent: "center" }}>
            <svg width={72} height={72} viewBox="0 0 24 24" fill="none" stroke={p.accent} strokeWidth={1.4} strokeLinecap="round" strokeLinejoin="round">
              {ICON_PATHS[p.icon].map((d) => <path key={d} d={d} />)}
            </svg>
          </div>
        </div>
        <div style={{ width: 300, height: 2, background: p.accent, opacity: 0.7, marginLeft: 40 }} />
      </div>
    ),
    { width, height, headers: { "Cache-Control": ASSET_CACHE_CONTROL } },
  );
}
