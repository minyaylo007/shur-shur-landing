import { completeManagerSetup, MANAGER_COOKIE, sessionCookieOptions } from "@/lib/cabinet/auth";
import { back, clientIp, field } from "@/lib/client/http";
import { rateLimit } from "@/lib/rate-limit";

export const runtime = "nodejs";

/* The manager's setup form posts here: the link token and her new password
   twice. On success the link is spent and she is signed in — into her own
   cabinet only (cookie shur_manager). The password is never logged or echoed. */

export async function POST(request: Request) {
  if (!rateLimit(`manager-setup:${clientIp(request)}`, { limit: 10 }).allowed) return back(request, "/cabinet/komanda/setup?e=limit");
  let token = "";
  let password = "";
  let repeat = "";
  try {
    const form = await request.formData();
    token = field(form, "t");
    password = field(form, "password");
    repeat = field(form, "repeat");
  } catch {
    return back(request, "/cabinet/komanda/setup?e=bad_link");
  }
  let outcome;
  try {
    outcome = await completeManagerSetup(token, password, repeat);
  } catch (error) {
    console.error(`[manager] setup store failed: ${error instanceof Error ? error.name : "unknown"}`);
    return back(request, "/cabinet/komanda/setup?e=down");
  }
  if (!outcome.ok) {
    console.info(`[manager] setup refused: ${outcome.error}`);
    // a wrong password shape keeps the link usable
    const keep = outcome.error === "bad_link" ? "" : `&t=${encodeURIComponent(token)}`;
    return back(request, `/cabinet/komanda/setup?e=${outcome.error}${keep}`);
  }
  console.info("[manager] password set, link spent");
  const response = back(request, "/cabinet/komanda");
  response.cookies.set(MANAGER_COOKIE, outcome.session, sessionCookieOptions);
  return response;
}
