import { NextResponse } from "next/server";
import { z } from "zod";
import { isManager, MANAGER_COOKIE } from "@/lib/cabinet/auth";
import { StoreConflictError } from "@/lib/cabinet/store";
import { BookError } from "@/lib/money/book";
import { managerMay, managerView } from "@/lib/money/chain";
import { act, readBook } from "@/lib/money/store";

export const runtime = "nodejs";

/* The project manager's one API. Her cookie only (Sasha's does not open it, and
   hers opens nothing else). She may do ONE thing: type the sum and the stories
   count of a floating row for this month's or the next month's payout. The
   answer is lib/money/chain `managerView` — built field by field, so no income,
   balance, tax, client sum or fixed rate can ride along. Sums never reach a log. */

function cookieValue(request: Request): string | undefined {
  for (const part of (request.headers.get("cookie") ?? "").split(";")) {
    const [name, ...rest] = part.trim().split("=");
    if (name === MANAGER_COOKIE) return rest.join("=");
  }
  return undefined;
}

const answer = (body: object, status = 200) => NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });
const bodySchema = z.object({
  row: z.string().min(1).max(40),
  month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/),
  amount: z.number().int().min(1).max(100_000_000_00).optional(),
  stories: z.number().int().min(0).max(10_000).optional(),
});

export async function POST(request: Request) {
  try {
    if (!(await isManager(cookieValue(request)))) return answer({ ok: false, error: "unauthorized" }, 401);
  } catch {
    return answer({ ok: false, error: "store_unavailable" }, 503);
  }
  if (!(request.headers.get("content-type") ?? "").startsWith("application/json")) return answer({ ok: false, error: "bad_request" }, 400);
  let parsed;
  try {
    parsed = bodySchema.safeParse(await request.json());
  } catch {
    return answer({ ok: false, error: "bad_request" }, 400);
  }
  if (!parsed.success) return answer({ ok: false, error: "invalid" }, 400);

  const now = Math.floor(Date.now() / 1000);
  try {
    const { book } = await readBook();
    if (!managerMay(book, parsed.data.row, parsed.data.month, now)) return answer({ ok: false, error: "forbidden" }, 403);
    const next = await act({ type: "volume.set", ...parsed.data });
    return answer({ ok: true, view: managerView(next, now) });
  } catch (error) {
    if (error instanceof BookError) return answer({ ok: false, error: error.message }, 400);
    console.error(`[manager] volume failed: ${error instanceof Error ? error.name : "unknown"}`);
    if (error instanceof StoreConflictError) return answer({ ok: false, error: "conflict" }, 409);
    return answer({ ok: false, error: "store_unavailable" }, 503);
  }
}
