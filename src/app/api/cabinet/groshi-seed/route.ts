import { NextResponse } from "next/server";
import { z } from "zod";
import { bookSchema, CURRENCIES, type Book } from "@/lib/money/book";
import { normalizeRecipient } from "@/lib/money/ledger";
import { readSignedBody, storeFailure } from "@/lib/cabinet/signed";
import { newId, readBook, updateBook } from "@/lib/money/store";

export const runtime = "nodejs";

/* ace-main → site: Sasha's projects from a private file
   (ops/groshi/seed-projects.mjs). Signed with CABINET_HMAC_SECRET. A project
   is matched by name: a second run updates sums and pauses, adds nothing
   twice, and never touches payers, the plan or typed-in payments. The answer
   carries counts only.

   `fill: true` (ops/groshi/seed-from-bank.mjs, 14.12.2026): what Sasha already
   set is never overwritten — an existing project only gets the fields it has
   none of (sum 0 counts as none), a payer key she sorted stays hers, a person
   already in the plan (same recipient) is skipped.
   Two more signed bodies, for the rollback copy on ace-main only:
   `{ read: true }` → the whole record; `{ restore: <record> }` → written back. */

const month = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/);
const day = z.number().int().min(1).max(31);
const seedSchema = z.object({
  fill: z.literal(true).optional(),
  projects: z
    .array(
      z.object({
        name: z.string().trim().min(1).max(80),
        amount: z.number().int().min(0).max(100_000_000_00),
        currency: z.enum(CURRENCIES),
        pausedFrom: month.optional(),
        pausedUntil: month.optional(),
        startDay: day.optional(),
        payDay: day.optional(),
        /** the bank did not show its day: «дату оплати не вказано» until Sasha picks one */
        noDay: z.literal(true).optional(),
      }),
    )
    .min(1)
    .max(200),
  /** who pays: a payer key (IBAN, ЄДРПОУ or the bank's name) → project names */
  payers: z.array(z.object({ key: z.string().min(1).max(300), name: z.string().max(300), projects: z.array(z.string().max(80)).min(1).max(20) })).max(200).optional(),
  /** the team: white-card transfers, one row per person */
  team: z.array(z.object({ name: z.string().trim().min(1).max(80), recipient: z.string().trim().min(1).max(120), amount: z.number().int().min(1).max(100_000_000_00), day })).max(100).optional(),
});

const readSchema = z.object({ read: z.literal(true) });
const restoreSchema = z.object({ restore: bookSchema });

function fillIn(book: Book, data: z.infer<typeof seedSchema>, counts: Record<string, number>): Book {
  const projects = [...book.projects];
  for (const p of data.projects) {
    const i = projects.findIndex((x) => x.name.toLowerCase() === p.name.toLowerCase());
    if (i < 0) {
      projects.push({ id: newId(), ...p });
      counts.added++;
      continue;
    }
    const was = projects[i];
    const next = { ...was };
    if (!was.amount) Object.assign(next, { amount: p.amount, currency: p.currency });
    if (!was.pausedFrom && !was.pausedUntil) Object.assign(next, { pausedFrom: p.pausedFrom, pausedUntil: p.pausedUntil });
    if (!was.startDay && !was.payDay && !was.noDay) Object.assign(next, p.noDay ? { noDay: true } : { startDay: p.startDay, payDay: p.payDay });
    projects[i] = Object.fromEntries(Object.entries(next).filter(([, v]) => v !== undefined)) as typeof was;
    if (JSON.stringify(projects[i]) !== JSON.stringify(was)) counts.updated++;
  }
  const idOf = (name: string) => projects.find((x) => x.name.toLowerCase() === name.toLowerCase())?.id;
  const payers = { ...book.payers };
  for (const p of data.payers ?? []) {
    const ids = p.projects.map(idOf).filter((x): x is string => !!x);
    if (payers[p.key] || !ids.length) continue;
    payers[p.key] = { name: p.name, projects: ids };
    counts.payers++;
  }
  const plan = [...book.plan];
  for (const t of data.team ?? []) {
    const key = normalizeRecipient(t.recipient);
    if (plan.some((r) => normalizeRecipient(r.recipient || r.name) === key || r.name.toLowerCase() === t.name.toLowerCase())) continue;
    plan.push({ id: newId(), ...t });
    counts.team++;
  }
  return { ...book, projects, payers, plan };
}

export async function POST(request: Request) {
  const signed = await readSignedBody(request, "groshi-seed");
  if (!signed.ok) return signed.response;

  if (readSchema.safeParse(signed.body).success) {
    try {
      const { book } = await readBook();
      return NextResponse.json({ ok: true, book });
    } catch (error) {
      return storeFailure("groshi-seed", error);
    }
  }
  const restore = restoreSchema.safeParse(signed.body);
  if (restore.success) {
    try {
      const book = await updateBook(() => restore.data.restore);
      console.info("[groshi] seed: record restored");
      return NextResponse.json({ ok: true, total: book.projects.length });
    } catch (error) {
      return storeFailure("groshi-seed", error);
    }
  }

  const parsed = seedSchema.safeParse(signed.body);
  if (!parsed.success) return NextResponse.json({ ok: false, error: "bad_projects" }, { status: 400 });

  const counts = { added: 0, updated: 0, payers: 0, team: 0 };
  try {
    const book = await updateBook((book) => {
      Object.assign(counts, { added: 0, updated: 0, payers: 0, team: 0 });
      if (parsed.data.fill) return fillIn(book, parsed.data, counts);
      const projects = [...book.projects];
      for (const p of parsed.data.projects) {
        const i = projects.findIndex((x) => x.name.toLowerCase() === p.name.toLowerCase());
        if (i >= 0) {
          // what Sasha set in the page (client, period and pay days) stays
          const kept = { ...projects[i] };
          delete kept.pausedFrom;
          delete kept.pausedUntil;
          projects[i] = { ...kept, ...p };
          counts.updated++;
        } else {
          projects.push({ id: newId(), ...p });
          counts.added++;
        }
      }
      return { ...book, projects };
    });
    console.info(`[groshi] seed: ${counts.added} added, ${counts.updated} updated, ${counts.payers} payers, ${counts.team} team`);
    const extra = parsed.data.fill ? { payers: counts.payers, team: counts.team } : {};
    return NextResponse.json({ ok: true, added: counts.added, updated: counts.updated, ...extra, total: book.projects.length });
  } catch (error) {
    return storeFailure("groshi-seed", error);
  }
}
