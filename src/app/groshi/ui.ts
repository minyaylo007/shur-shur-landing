import type { Currency } from "@/lib/money/book";

/* The small shared pieces of the «Гроші» screens: how money and dates are
   written, and the few class strings every card and form uses. */

export const MONTH = ["Січень", "Лютий", "Березень", "Квітень", "Травень", "Червень", "Липень", "Серпень", "Вересень", "Жовтень", "Листопад", "Грудень"];
export const MONTH_TO = ["січня", "лютого", "березня", "квітня", "травня", "червня", "липня", "серпня", "вересня", "жовтня", "листопада", "грудня"];

export const grn = (kop: number) => `${Math.round(kop / 100).toLocaleString("uk-UA")} грн`;
export const money = (minor: number, currency: Currency = "UAH") => (currency === "USD" ? `$${Math.round(minor / 100).toLocaleString("uk-UA")}` : grn(minor));
export const dayMonth = (iso: string) => `${iso.slice(8, 10)}.${iso.slice(5, 7)}`;
/** «14 грудня» */
export const dayWord = (iso: string) => `${Number(iso.slice(8, 10))} ${MONTH_TO[Number(iso.slice(5, 7)) - 1]}`;
export const kyivIso = (unix: number) => new Date(unix * 1000).toLocaleDateString("sv-SE", { timeZone: "Europe/Kyiv" });
/** «1 500,50» or «1500» → minor units; nothing sensible → NaN. */
export const toMinor = (text: string) => Math.round(Number(text.replace(/\s/g, "").replace(",", ".")) * 100);

export const card = "rounded-2xl border border-paper-200 bg-cream-type p-4 shadow-[0_1px_0_rgba(74,13,20,0.04),0_8px_24px_-16px_rgba(74,13,20,0.25)]";
export const eyebrow = "text-xs font-medium uppercase tracking-widest text-ink-500";
export const chip = (on: boolean) => `rounded-full border px-3 py-2 text-sm ${on ? "border-cherry-deep bg-cherry-deep text-cream-type" : "border-paper-200 hover:border-cherry-juice"}`;
export const input = "w-full rounded-xl border border-paper-200 bg-white px-3 py-2";
export const primary = "rounded-full bg-cherry-deep px-4 py-2 text-sm font-semibold text-cream-type disabled:opacity-40";
/** a quiet second button */
export const quiet = "min-h-11 rounded-full border border-paper-200 bg-white px-4 text-sm font-medium disabled:opacity-40";
