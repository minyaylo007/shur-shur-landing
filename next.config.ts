import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  /* When this build was made: the Duet connector's site_status says it (lib/mcp). */
  env: { SHUR_BUILT_AT: new Date().toISOString() },
  turbopack: {
    root: __dirname,
  },
  /* v3 §10. The tiles ship as WebP already; this lets next/image ALSO emit
     AVIF, which is typically another 15–25% smaller at the same quality, and
     fall back to WebP for anything that cannot take it. Order matters — it is
     the content-negotiation preference order, best first. The `sizes` prop on
     every <Image> is what turns this into a real srcset rather than one large
     file scaled down in the browser (anti-CLS, §10). */
  images: {
    formats: ["image/avif", "image/webp"],
  },
  /* The private cabinet: never indexed, never cached by anyone on the way. */
  async headers() {
    const closed = [
      { key: "X-Robots-Tag", value: "noindex, nofollow, noarchive" },
      { key: "Cache-Control", value: "private, no-store" },
      { key: "Referrer-Policy", value: "no-referrer" },
    ];
    return [
      /* The one login for both. */
      { source: "/login", headers: closed },
      { source: "/api/login", headers: closed },
      { source: "/cabinet", headers: closed },
      { source: "/cabinet/:path*", headers: closed },
      { source: "/api/cabinet/:path*", headers: closed },
      /* Client cabinets (bot results, may hold personal data) and billing. */
      { source: "/client/:path*", headers: closed },
      { source: "/api/client/:path*", headers: closed },
      { source: "/api/billing/:path*", headers: closed },
      /* The owner's Duet connector (MCP, read only): the key is in the path. */
      { source: "/api/mcp/:path*", headers: closed },
      /* The push-only service worker: always fresh, never from a cache. */
      { source: "/sw.js", headers: [{ key: "Cache-Control", value: "no-cache, no-store, must-revalidate" }] },
    ];
  },
  async redirects() {
    return [
      {
        source: "/",
        destination: "/uk",
        permanent: true, // 308
      },
      /* «Гроші» was an open demo on made-up data (14.12.2026: no more). The
         home-screen icon Sasha already installed opens /groshi — it lands in
         the real page behind the cabinet login. */
      { source: "/groshi", destination: "/cabinet/groshi", permanent: true },
    ];
  },
};

export default nextConfig;
