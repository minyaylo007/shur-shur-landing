import { z } from "zod";
import { fail, json, ownerOnly } from "@/lib/pomichnyk/http";
import { undoRecord } from "@/lib/pomichnyk/tools";

export const runtime = "nodejs";

/* «Скасувати» under a write of the assistant: only the record's id comes from
   the browser; the way back was stored on the server when it wrote. */

const bodySchema = z.object({ id: z.string().regex(/^[A-Za-z0-9_-]{4,40}$/) });

export async function POST(request: Request) {
  const denied = await ownerOnly(request);
  if (denied) return denied;
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return fail("bad_request", 400);
  }
  const parsed = bodySchema.safeParse(body);
  if (!parsed.success) return fail("invalid", 400);
  try {
    const result = await undoRecord(parsed.data.id);
    if (result === "unknown") return fail("unknown", 404);
    if (result === "refused") return fail("changed_since", 409);
    return json({ ok: true, result });
  } catch (error) {
    console.error(`[pomichnyk] undo failed: ${error instanceof Error ? error.name : "unknown"}`);
    return fail("store_unavailable", 503);
  }
}
