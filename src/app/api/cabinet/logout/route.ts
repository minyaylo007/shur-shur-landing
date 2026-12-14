import { NextResponse } from "next/server";
import { MANAGER_COOKIE, SESSION_COOKIE, sessionCookieOptions } from "@/lib/cabinet/auth";

export const runtime = "nodejs";

/* «Вийти» for the cabinet and for the project manager's cabinet: both cookies go. */
export async function POST(request: Request) {
  const response = NextResponse.redirect(new URL("/login", request.url), 303);
  response.cookies.set(SESSION_COOKIE, "", { ...sessionCookieOptions, maxAge: 0 });
  response.cookies.set(MANAGER_COOKIE, "", { ...sessionCookieOptions, maxAge: 0 });
  return response;
}
