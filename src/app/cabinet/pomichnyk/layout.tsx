import type { Metadata } from "next";

/* «Помічник» inside the cabinet: the phone column of «Гроші», never indexed;
   part of the same home-screen app (the manifest's scope is /cabinet). */

export const metadata: Metadata = {
  title: "Помічник",
  robots: { index: false, follow: false, nocache: true },
  referrer: "no-referrer",
  manifest: "/cabinet/groshi.webmanifest",
  appleWebApp: { capable: true, title: "Гроші", statusBarStyle: "black-translucent" },
  other: { "apple-mobile-web-app-capable": "yes" },
};

export default function PomichnykLayout({ children }: { children: React.ReactNode }) {
  return (
    <div lang="uk" className="-mx-4 -my-8 sm:-mx-6">
      <div className="mx-auto max-w-md px-4 pb-4 pt-[max(1rem,env(safe-area-inset-top))]">{children}</div>
    </div>
  );
}
