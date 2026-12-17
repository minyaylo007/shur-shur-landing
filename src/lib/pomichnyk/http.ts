import { NextResponse } from "next/server";
import { isSignedIn, SESSION_COOKIE } from "@/lib/cabinet/auth";

/* The assistant's routes: Sasha's own session only (the manager's cookie is
   another one and opens nothing here), JSON, never cached. */

export function sessionCookie(request: Request): string | undefined {
  for (const part of (request.headers.get("cookie") ?? "").split(";")) {
    const [name, ...rest] = part.trim().split("=");
    if (name === SESSION_COOKIE) return rest.join("=");
  }
  return undefined;
}

export const json = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });
export const fail = (error: string, status: number) => json({ ok: false, error }, status);

/** null — signed in as Sasha; otherwise the response to give. */
export async function ownerOnly(request: Request): Promise<NextResponse | null> {
  try {
    return (await isSignedIn(sessionCookie(request))) ? null : fail("unauthorized", 401);
  } catch {
    return fail("store_unavailable", 503);
  }
}
