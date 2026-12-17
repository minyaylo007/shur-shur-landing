/**
 * The optional spare way for voice: an audio clip → text by OpenAI's
 * transcription API. OFF without OPENAI_API_KEY (the default: voice is the
 * browser's own recognition, or the keyboard's dictation). Raw HTTP — no SDK
 * for one call. Never logged: the audio, the text.
 */

export const TRANSCRIBE_MODEL = "gpt-4o-mini-transcribe";
export const MAX_AUDIO = 4 * 1024 * 1024;

export const transcribeOn = () => !!process.env.OPENAI_API_KEY;

export async function transcribe(audio: Blob, filename: string): Promise<string> {
  const key = process.env.OPENAI_API_KEY;
  if (!key) throw new Error("off");
  const form = new FormData();
  form.append("model", TRANSCRIBE_MODEL);
  form.append("file", audio, filename);
  const res = await fetch("https://api.openai.com/v1/audio/transcriptions", {
    method: "POST",
    headers: { Authorization: `Bearer ${key}` },
    body: form,
    signal: AbortSignal.timeout(30_000),
  });
  if (!res.ok) throw new Error(`transcribe ${res.status}`);
  const body = (await res.json()) as { text?: unknown };
  return typeof body.text === "string" ? body.text.trim().slice(0, 2000) : "";
}
