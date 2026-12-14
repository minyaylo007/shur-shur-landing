import { NextResponse } from "next/server";
import { z } from "zod";
import { isManager, isSignedIn, MANAGER_COOKIE, SESSION_COOKIE } from "@/lib/cabinet/auth";
import { pushPublicKey, subscribe, subscriptionSchema, unsubscribe, type Role } from "@/lib/money/push";

export const runtime = "nodejs";

/* «Увімкнути нагадування»: a phone's push subscription, kept in the private
   Blob store. WHO the phone belongs to is decided here by the cookie — Sasha's
   or the manager's — never by the request body, so the manager cannot subscribe
   herself to Sasha's reminders. No session → 401. */

function cookie(request: Request, wanted: string): string | undefined {
  for (const part of (request.headers.get("cookie") ?? "").split(";")) {
    const [name, ...rest] = part.trim().split("=");
    if (name === wanted) return rest.join("=");
  }
  return undefined;
}

async function roleOf(request: Request): Promise<Role | null> {
  if (await isSignedIn(cookie(request, SESSION_COOKIE))) return "owner";
  if (await isManager(cookie(request, MANAGER_COOKIE))) return "manager";
  return null;
}

const answer = (body: object, status = 200) => NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });
const bodySchema = z.discriminatedUnion("do", [
  z.object({ do: z.literal("subscribe"), subscription: subscriptionSchema }),
  z.object({ do: z.literal("unsubscribe"), endpoint: z.string().max(1000) }),
]);

/** The public VAPID key a phone subscribes with. */
export async function GET(request: Request) {
  try {
    if (!(await roleOf(request))) return answer({ ok: false, error: "unauthorized" }, 401);
  } catch {
    return answer({ ok: false, error: "store_unavailable" }, 503);
  }
  const key = pushPublicKey();
  return key ? answer({ ok: true, key }) : answer({ ok: false, error: "not_configured" }, 503);
}

export async function POST(request: Request) {
  let role: Role | null;
  try {
    role = await roleOf(request);
  } catch {
    return answer({ ok: false, error: "store_unavailable" }, 503);
  }
  if (!role) return answer({ ok: false, error: "unauthorized" }, 401);
  if (!(request.headers.get("content-type") ?? "").startsWith("application/json")) return answer({ ok: false, error: "bad_request" }, 400);
  let parsed;
  try {
    parsed = bodySchema.safeParse(await request.json());
  } catch {
    return answer({ ok: false, error: "bad_request" }, 400);
  }
  if (!parsed.success) return answer({ ok: false, error: "invalid" }, 400);
  try {
    if (parsed.data.do === "subscribe") await subscribe(role, parsed.data.subscription);
    else await unsubscribe(role, parsed.data.endpoint);
    return answer({ ok: true });
  } catch (error) {
    console.error(`[push] ${parsed.data.do} failed: ${error instanceof Error ? error.name : "unknown"}`);
    return answer({ ok: false, error: "store_unavailable" }, 503);
  }
}
