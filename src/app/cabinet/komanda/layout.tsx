import type { Metadata } from "next";

/* The project manager's cabinet: the cabinet's root layout (no consent layer, no
   pixel, never indexed), narrowed to a phone column, in Ukrainian. */

export const metadata: Metadata = {
  title: "Команда",
  robots: { index: false, follow: false, nocache: true },
  referrer: "no-referrer",
  /* Installable from the home screen: on an iPhone push reminders exist only for such an app. */
  manifest: "/cabinet/komanda.webmanifest",
  appleWebApp: { capable: true, title: "Команда", statusBarStyle: "black-translucent" },
  other: { "apple-mobile-web-app-capable": "yes" },
  icons: {
    icon: [{ url: "/money/icon-192.png", sizes: "192x192", type: "image/png" }],
    apple: [{ url: "/money/apple-touch-icon.png", sizes: "180x180" }],
  },
};

export default function ManagerLayout({ children }: { children: React.ReactNode }) {
  return (
    <div lang="uk" className="-mx-4 -my-8 sm:-mx-6">
      <div className="mx-auto max-w-md px-4 pb-16 pt-[max(1rem,env(safe-area-inset-top))]">{children}</div>
    </div>
  );
}
