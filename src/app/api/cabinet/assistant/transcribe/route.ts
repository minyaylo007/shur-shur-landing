import { fail, json, ownerOnly } from "@/lib/pomichnyk/http";
import { MAX_AUDIO, transcribe, transcribeOn } from "@/lib/pomichnyk/transcribe";

export const runtime = "nodejs";
export const maxDuration = 40;

/* Voice → text, only where the browser cannot (and only with OPENAI_API_KEY;
   without it 404 «off» and the screen shows the keyboard-dictation hint).
   The body is the recorded clip itself (webm/opus, or mp4 on Safari). */

export async function POST(request: Request) {
  const denied = await ownerOnly(request);
  if (denied) return denied;
  if (!transcribeOn()) return fail("off", 404);
  const type = (request.headers.get("content-type") ?? "").split(";")[0].trim();
  if (!/^audio\/(webm|mp4|mpeg|ogg|wav|x-m4a|aac)$/.test(type)) return fail("bad_request", 400);
  const audio = await request.blob();
  if (!audio.size || audio.size > MAX_AUDIO) return fail("too_large", 413);
  try {
    const ext = type.includes("mp4") || type.includes("m4a") || type.includes("aac") ? "mp4" : type.split("/")[1];
    const text = await transcribe(new Blob([audio], { type }), `voice.${ext}`);
    console.info(`[pomichnyk] voice bytes=${audio.size} len=${text.length}`);
    return json({ ok: true, text });
  } catch (error) {
    console.error(`[pomichnyk] voice failed: ${error instanceof Error ? error.message.slice(0, 20) : "unknown"}`);
    return fail("voice_unavailable", 503);
  }
}
