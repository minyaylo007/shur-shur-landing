import type { Metadata } from "next";

/* The project manager's cabinet: the cabinet's root layout (no consent layer, no
   pixel, never indexed), narrowed to a phone column, in Ukrainian. */

export const metadata: Metadata = {
  title: "Команда",
  robots: { index: false, follow: false, nocache: true },
  referrer: "no-referrer",
};

export default function ManagerLayout({ children }: { children: React.ReactNode }) {
  return (
    <div lang="uk" className="-mx-4 -my-8 sm:-mx-6">
      <div className="mx-auto max-w-md px-4 pb-16 pt-[max(1rem,env(safe-area-inset-top))]">{children}</div>
    </div>
  );
}
