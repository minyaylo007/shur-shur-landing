import { z } from "zod";
import { converse, connected } from "@/lib/pomichnyk/brain";
import { fail, json, ownerOnly } from "@/lib/pomichnyk/http";
import { DAILY_LIMIT, kyivToday, readState, spendOne } from "@/lib/pomichnyk/state";
import { transcribeOn } from "@/lib/pomichnyk/transcribe";
import { loadBank } from "@/lib/money/mono";

export const runtime = "nodejs";
export const maxDuration = 60;

/* «Помічник»: GET — the feed's saved part (what it wrote, with «Скасувати»;
   her site requests and their answers) and whether it is connected; POST —
   one message (with the last turns for context) → the reply. Sasha only.
   Logs: lengths and codes, never her words or sums. */

const bodySchema = z.object({
  messages: z
    .array(z.object({ role: z.enum(["user", "assistant"]), text: z.string().trim().min(1).max(2000) }))
    .min(1)
    .max(12)
    .refine((m) => m[m.length - 1].role === "user"),
});

export async function GET(request: Request) {
  const denied = await ownerOnly(request);
  if (denied) return denied;
  try {
    const { state } = await readState();
    return json({
      ok: true,
      connected: connected(),
      transcribe: transcribeOn(),
      left: Math.max(0, DAILY_LIMIT - (state.day === kyivToday() ? state.count : 0)),
      records: state.records.slice(-30).map((r) => ({ id: r.id, at: r.at, label: r.label, undone: !!r.undone })),
      requests: state.requests.slice(-20).map((r) => ({ n: r.n, at: r.at, text: r.text, state: r.state, answer: r.answer })),
    });
  } catch (error) {
    console.error(`[pomichnyk] feed failed: ${error instanceof Error ? error.name : "unknown"}`);
    return fail("store_unavailable", 503);
  }
}

export async function POST(request: Request) {
  const denied = await ownerOnly(request);
  if (denied) return denied;
  if (!(request.headers.get("content-type") ?? "").startsWith("application/json")) return fail("bad_request", 400);
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return fail("bad_request", 400);
  }
  const parsed = bodySchema.safeParse(body);
  if (!parsed.success) return fail("invalid", 400);
  const length = parsed.data.messages.at(-1)!.text.length;

  if (!connected()) {
    const reply = await converse(parsed.data.messages, { nowMs: Date.now(), bankOps: [], bankAccounts: [] }, kyivToday());
    return json({ ok: true, ...reply });
  }
  try {
    if (!(await spendOne())) {
      return json({ ok: true, text: `На сьогодні все: ${DAILY_LIMIT} запитів за день. Завтра знову, а поки — вручну на сторінці «Гроші».`, records: [], requests: [], limit: true });
    }
    const bank = await loadBank();
    const ctx = { nowMs: Date.now(), bankOps: bank.status === "off" ? [] : bank.ops, bankAccounts: bank.status === "off" ? [] : bank.accounts };
    const reply = await converse(parsed.data.messages, ctx, kyivToday());
    console.info(`[pomichnyk] message len=${length} writes=${reply.records.length} requests=${reply.requests.length}`);
    return json({ ok: true, ...reply });
  } catch (error) {
    const status = typeof (error as { status?: unknown })?.status === "number" ? (error as { status: number }).status : 0;
    console.error(`[pomichnyk] message len=${length} failed: ${error instanceof Error ? error.name : "unknown"}${status ? ` ${status}` : ""}`);
    return fail("assistant_unavailable", 503);
  }
}
