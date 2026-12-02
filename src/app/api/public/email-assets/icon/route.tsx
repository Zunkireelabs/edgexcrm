import { ImageResponse } from "next/og";
import { ASSET_CACHE_CONTROL, ICON_PATHS, parseIconParams } from "@/lib/email/assets/email-asset-params";

// Public, unauthenticated PNG of one line icon on a round background, for the ready-made emails (Gmail/Outlook do not show SVG, so
// the email carries this PNG instead). Whitelisted inputs only (see email-asset-params.ts); no tenant data; cached for a year.
export async function GET(request: Request) {
  const p = parseIconParams(new URL(request.url).searchParams);
  if (!p) return new Response("Bad request", { status: 400 });
  const px = p.size * 2; // 2x so it stays sharp on phones
  const glyph = Math.round(px * 0.5);
  return new ImageResponse(
    (
      <div style={{ width: px, height: px, display: "flex", alignItems: "center", justifyContent: "center", borderRadius: px / 2, background: p.bg }}>
        <svg width={glyph} height={glyph} viewBox="0 0 24 24" fill="none" stroke={p.fg} strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round">
          {ICON_PATHS[p.name].map((d) => <path key={d} d={d} />)}
        </svg>
      </div>
    ),
    { width: px, height: px, headers: { "Cache-Control": ASSET_CACHE_CONTROL } },
  );
}
