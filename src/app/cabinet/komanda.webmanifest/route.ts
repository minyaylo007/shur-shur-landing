/* The project manager's cabinet as a home-screen app (an iPhone gives push only
   to such an app). Scope is the whole cabinet, as for «Гроші». Nothing personal. */

export const dynamic = "force-static";

const manifest = {
  name: "Команда",
  short_name: "Команда",
  description: "Команда і суми за місяць.",
  lang: "uk",
  id: "/cabinet/komanda",
  start_url: "/cabinet/komanda",
  scope: "/cabinet",
  display: "standalone",
  orientation: "portrait",
  background_color: "#faf7f0",
  theme_color: "#4a0d14",
  icons: [
    { src: "/money/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
    { src: "/money/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
    { src: "/money/icon-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
  ],
};

export function GET() {
  return new Response(JSON.stringify(manifest), { headers: { "Content-Type": "application/manifest+json; charset=utf-8" } });
}
