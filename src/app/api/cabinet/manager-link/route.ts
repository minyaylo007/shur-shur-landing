import { NextResponse } from "next/server";
import { z } from "zod";
import { isSignedIn, issueManagerLink, revokeManager, SESSION_COOKIE } from "@/lib/cabinet/auth";

import { dropRole } from "@/lib/money/push";

export const runtime = "nodejs";

/* Sasha gives (or takes back) the project manager's entry — from «Команда», with
   her own session only. «issue» answers with a one-time link to hand over: the
   token is in this one answer and nowhere else (the site keeps its hash), it is
   never logged. A new link ends the manager's old password and sessions. */

function cookieValue(request: Request): string | undefined {
  for (const part of (request.headers.get("cookie") ?? "").split(";")) {
    const [name, ...rest] = part.trim().split("=");
    if (name === SESSION_COOKIE) return rest.join("=");
  }
  return undefined;
}

const answer = (body: object, status = 200) => NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });
const bodySchema = z.object({ do: z.enum(["issue", "revoke"]) });

export async function POST(request: Request) {
  try {
    if (!(await isSignedIn(cookieValue(request)))) return answer({ ok: false, error: "unauthorized" }, 401);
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
  if (!parsed.success) return answer({ ok: false, error: "bad_request" }, 400);

  try {
    if (parsed.data.do === "revoke") {
      await revokeManager();
      // her phones stop getting reminders together with her entry
      await dropRole("manager").catch(() => undefined);
      console.info("[manager] entry taken back");
      return answer({ ok: true, status: "none" });
    }
    const token = await issueManagerLink();
    console.info("[manager] setup link issued");
    return answer({ ok: true, status: "link", path: `/cabinet/komanda/setup?t=${token}` });
  } catch (error) {
    console.error(`[manager] link failed: ${error instanceof Error ? error.name : "unknown"}`);
    return answer({ ok: false, error: "store_unavailable" }, 503);
  }
}
