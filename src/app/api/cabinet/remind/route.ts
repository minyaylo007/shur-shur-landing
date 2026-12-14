import { createHash, timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { loadBank } from "@/lib/money/mono";
import { runReminders, vapidSender } from "@/lib/money/push";
import { readBook } from "@/lib/money/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/* Vercel cron (vercel.json) → the day's push reminders of «Гроші». Vercel's
   cron speaks UTC and Kyiv changes its clock, so TWO crons call this — 08:00
   and 09:00 UTC; the one that lands before 11:00 Kyiv is turned away as quiet
   hours, and the one after a sent morning finds nothing left to send.
   Vercel sends «Authorization: Bearer $CRON_SECRET». Answers with counts only:
   no names, no sums, in the answer or in the log. */

const digest = (value: string) => createHash("sha256").update(value).digest();

export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET?.trim();
  const send = vapidSender();
  if (!secret || !send) return NextResponse.json({ ok: false, error: "not_configured" }, { status: 503 });
  const given = request.headers.get("authorization") ?? "";
  if (!timingSafeEqual(digest(given), digest(`Bearer ${secret}`))) return NextResponse.json({ ok: false, error: "unauthorized" }, { status: 401 });
  try {
    const result = await runReminders(Math.floor(Date.now() / 1000), send, async () => {
      const [{ book }, bank] = await Promise.all([readBook(), loadBank()]);
      return bank.status === "off" ? { book, ops: [], accounts: [] } : { book, ops: bank.ops, accounts: bank.accounts };
    });
    console.info(`[push] reminders: ${result.skipped ?? `sent=${result.sent} failed=${result.failed} gone=${result.gone}`}`);
    return NextResponse.json({ ok: true, ...result }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    console.error(`[push] reminders failed: ${error instanceof Error ? error.name : "unknown"}`);
    return NextResponse.json({ ok: false, error: "run_failed" }, { status: 503 });
  }
}
