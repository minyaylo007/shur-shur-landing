import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { isSignedIn, SESSION_COOKIE } from "@/lib/cabinet/auth";
import { connected } from "@/lib/pomichnyk/brain";
import { transcribeOn } from "@/lib/pomichnyk/transcribe";
import { PomichnykView } from "./view";

/* Sasha's assistant: one field, 🎤 and the feed. Her session only — the
   manager's session goes to the login like any stranger. */

export default async function Pomichnyk() {
  const jar = await cookies();
  if (!(await isSignedIn(jar.get(SESSION_COOKIE)?.value))) redirect("/login");
  return <PomichnykView connected={connected()} transcribe={transcribeOn()} />;
}
