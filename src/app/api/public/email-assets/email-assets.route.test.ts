import { describe, it, expect } from "vitest";
import { GET as icon } from "./icon/route";
import { GET as banner } from "./banner/route";

const req = (q: string) => new Request(`https://app.example.com/api/public/email-assets/x?${q}`);

describe("public email image routes", () => {
  it("icon: image/png with a long cache, real PNG bytes", async () => {
    const res = await icon(req("name=plane&fg=0D1475&bg=FFF4CC&size=56"));
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/png");
    expect(res.headers.get("cache-control")).toContain("max-age=31536000");
    const buf = Buffer.from(await res.arrayBuffer());
    expect(buf.subarray(1, 4).toString()).toBe("PNG");
  }, 30000);
  it("banner: image/png", async () => {
    const res = await banner(req("icon=cap&color=0D1475&accent=F2C230"));
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/png");
  }, 30000);
  it("400 on bad input", async () => {
    expect((await icon(req("name=nope&fg=0D1475&bg=FFF4CC"))).status).toBe(400);
    expect((await banner(req("icon=cap&color=zz&accent=F2C230"))).status).toBe(400);
  });
});
