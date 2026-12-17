import { NextResponse } from "next/server";
import { z } from "zod";
import { readSignedBody, storeFailure } from "@/lib/cabinet/signed";
import { markRequest, takeRequests } from "@/lib/pomichnyk/state";

export const runtime = "nodejs";

/* ace-main → site, signed with CABINET_HMAC_SECRET (as ops-pickup): Sasha's
   requests for the site, from «Помічник» to the project's conductor.
   {"action":"take"}                     → the new ones (each handed out once);
   {"action":"back","n":N}               → not delivered: hand out again;
   {"action":"done","n":N,"answer":"…"}  → the conductor's answer, shown in her feed.
   The log says how many, never what. */

const bodySchema = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("take") }),
  z.strictObject({ action: z.literal("back"), n: z.number().int().min(1) }),
  z.strictObject({ action: z.literal("done"), n: z.number().int().min(1), answer: z.string().trim().min(1).max(1000) }),
]);

export async function POST(request: Request) {
  const signed = await readSignedBody(request, "assistant-pickup");
  if (!signed.ok) return signed.response;
  const parsed = bodySchema.safeParse(signed.body);
  if (!parsed.success) return NextResponse.json({ ok: false, error: "invalid_request" }, { status: 400 });
  try {
    if (parsed.data.action === "take") {
      const requests = await takeRequests();
      console.info(`[pomichnyk] pickup: ${requests.length} request(s)`);
      return NextResponse.json({ ok: true, requests: requests.map((r) => ({ n: r.n, kind: r.kind, text: r.text })) });
    }
    const known = await markRequest(parsed.data.n, parsed.data.action, parsed.data.action === "done" ? parsed.data.answer : undefined);
    console.info(`[pomichnyk] request ${parsed.data.action}: ${known ? "ok" : "unknown"}`);
    return NextResponse.json({ ok: known }, { status: known ? 200 : 404 });
  } catch (error) {
    return storeFailure("assistant-pickup", error);
  }
}
