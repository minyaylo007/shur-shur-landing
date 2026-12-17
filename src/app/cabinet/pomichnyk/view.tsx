"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { primary, quiet } from "@/app/groshi/ui";

/* The screen: the feed (her words, the replies, what was written with
   «Скасувати», her site requests and their answers), one field and 🎤.
   Voice: the browser's own recognition (free, uk-UA / ru-RU); where it is not
   there (or fails — iOS home-screen apps often), the clip goes to the server
   only if transcription is switched on, else the hint to dictate with the
   keyboard's own 🎤. The conversation stays in this tab (sessionStorage);
   what was written and the requests come from the server. */

type Said = { kind: "said"; role: "user" | "assistant"; text: string; at: number };
type Written = { kind: "written"; id: string; label: string; undone: boolean; at: number };
type Asked = { kind: "asked"; n: number; text: string; state: "new" | "sent" | "done"; answer?: string; at: number };
type Item = Said | Written | Asked;

const TALK = "pomichnyk-talk";
const time = (at: number) => new Date(at).toLocaleTimeString("uk-UA", { hour: "2-digit", minute: "2-digit", timeZone: "Europe/Kyiv" });

interface Recognition {
  lang: string;
  interimResults: boolean;
  maxAlternatives: number;
  start(): void;
  stop(): void;
  onresult: ((e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
  onerror: ((e: { error: string }) => void) | null;
  onend: (() => void) | null;
}
type RecognitionCtor = new () => Recognition;
const recognitionCtor = (): RecognitionCtor | undefined => {
  if (typeof window === "undefined") return undefined;
  const w = window as unknown as { SpeechRecognition?: RecognitionCtor; webkitSpeechRecognition?: RecognitionCtor };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition;
};
const recorderType = () => {
  if (typeof MediaRecorder === "undefined") return undefined;
  return ["audio/webm;codecs=opus", "audio/webm", "audio/mp4"].find((t) => MediaRecorder.isTypeSupported(t));
};

export function PomichnykView({ connected, transcribe }: { connected: boolean; transcribe: boolean }) {
  const [talk, setTalk] = useState<Said[]>([]);
  const [written, setWritten] = useState<Written[]>([]);
  const [asked, setAsked] = useState<Asked[]>([]);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [listening, setListening] = useState(false);
  const [hint, setHint] = useState(false);
  const [lang, setLang] = useState<"uk-UA" | "ru-RU">("uk-UA");
  const [voice, setVoice] = useState<"browser" | "server" | "none">("none");
  const stopRef = useRef<() => void>(() => {});
  const endRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    try {
      const saved = JSON.parse(sessionStorage.getItem(TALK) ?? "[]");
      // restored once on mount: sessionStorage is not there on the server render
      // eslint-disable-next-line react-hooks/set-state-in-effect
      if (Array.isArray(saved)) setTalk(saved.slice(-40));
    } catch {
      /* a private window: the conversation starts empty */
    }
    setVoice(recognitionCtor() ? "browser" : transcribe && recorderType() ? "server" : "none");
  }, [transcribe]);

  const loadFeed = useCallback(async () => {
    try {
      const res = await fetch("/api/cabinet/assistant", { cache: "no-store" });
      const body = await res.json();
      if (!body.ok) return;
      setWritten(body.records.map((r: Omit<Written, "kind">) => ({ kind: "written", ...r })));
      setAsked(body.requests.map((r: Omit<Asked, "kind">) => ({ kind: "asked", ...r })));
    } catch {
      /* offline: the feed shows what this tab has */
    }
  }, []);
  useEffect(() => {
    // the feed from the server, once on mount (state is set after the fetch, not synchronously)
    // eslint-disable-next-line react-hooks/set-state-in-effect
    loadFeed();
  }, [loadFeed]);

  useEffect(() => {
    try {
      sessionStorage.setItem(TALK, JSON.stringify(talk.slice(-40)));
    } catch {
      /* not kept — fine */
    }
    endRef.current?.scrollIntoView({ block: "end" });
  }, [talk, written.length, asked.length]);

  const send = async (words: string) => {
    const said = words.trim();
    if (!said || busy) return;
    const mine: Said = { kind: "said", role: "user", text: said, at: Date.now() };
    const next = [...talk, mine];
    setTalk(next);
    setText("");
    setBusy(true);
    try {
      const res = await fetch("/api/cabinet/assistant", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ messages: next.slice(-10).map((t) => ({ role: t.role, text: t.text.slice(0, 2000) })) }),
      });
      const body = await res.json().catch(() => ({}));
      const reply = body.ok ? body.text : "Зараз не відповідаю. Спробуй за хвилину або внеси вручну в «Гроші».";
      setTalk((t) => [...t, { kind: "said", role: "assistant", text: reply, at: Date.now() }]);
      if (body.records?.length || body.requests?.length) await loadFeed();
    } catch {
      setTalk((t) => [...t, { kind: "said", role: "assistant", text: "Немає зв’язку. Спробуй ще раз.", at: Date.now() }]);
    } finally {
      setBusy(false);
    }
  };

  const undo = async (id: string) => {
    setBusy(true);
    try {
      const res = await fetch("/api/cabinet/assistant/undo", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ id }) });
      const body = await res.json().catch(() => ({}));
      if (!body.ok) {
        const why = body.error === "changed_since" ? "Не можу скасувати: це вже змінено на сторінці «Гроші». Зміни там." : "Не вийшло скасувати. Спробуй ще раз.";
        setTalk((t) => [...t, { kind: "said", role: "assistant", text: why, at: Date.now() }]);
      }
      await loadFeed();
    } finally {
      setBusy(false);
    }
  };

  const listenBrowser = () => {
    const Ctor = recognitionCtor();
    if (!Ctor) return setHint(true);
    const rec = new Ctor();
    rec.lang = lang;
    rec.interimResults = false;
    rec.maxAlternatives = 1;
    let heard = "";
    rec.onresult = (e) => {
      heard = Array.from(e.results).map((r) => r[0]?.transcript ?? "").join(" ").trim();
    };
    rec.onerror = (e) => {
      // not allowed / no service (iOS home-screen app): the keyboard's dictation instead
      if (e.error !== "no-speech" && e.error !== "aborted") setHint(true);
    };
    rec.onend = () => {
      setListening(false);
      if (heard) send(heard);
    };
    stopRef.current = () => rec.stop();
    try {
      rec.start();
      setListening(true);
    } catch {
      setHint(true);
    }
  };

  const listenServer = async () => {
    const type = recorderType();
    if (!type || !navigator.mediaDevices?.getUserMedia) return setHint(true);
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch {
      return setHint(true);
    }
    const rec = new MediaRecorder(stream, { mimeType: type });
    const parts: Blob[] = [];
    rec.ondataavailable = (e) => e.data.size && parts.push(e.data);
    rec.onstop = async () => {
      stream.getTracks().forEach((t) => t.stop());
      setListening(false);
      const clip = new Blob(parts, { type: type.split(";")[0] });
      setBusy(true);
      try {
        const res = await fetch("/api/cabinet/assistant/transcribe", { method: "POST", headers: { "content-type": clip.type }, body: clip });
        const body = await res.json().catch(() => ({}));
        setBusy(false);
        if (body.ok && body.text) send(body.text);
        else setHint(true);
      } catch {
        setBusy(false);
        setHint(true);
      }
    };
    stopRef.current = () => rec.state !== "inactive" && rec.stop();
    rec.start();
    setListening(true);
    setTimeout(() => stopRef.current(), 30_000);
  };

  const mic = () => {
    if (listening) return stopRef.current();
    setHint(false);
    if (voice === "browser") listenBrowser();
    else if (voice === "server") listenServer();
    else setHint(true);
  };

  const items: Item[] = [...talk, ...written, ...asked].sort((a, b) => a.at - b.at);

  return (
    <div className="flex min-h-[calc(100dvh-2rem)] flex-col">
      <header className="flex items-center justify-between gap-2 pb-3">
        <Link href="/cabinet/groshi" prefetch={false} className="text-sm text-cherry-deep">
          ‹ Гроші
        </Link>
        <h1 className="font-display text-xl">Помічник</h1>
        <button type="button" onClick={() => setLang(lang === "uk-UA" ? "ru-RU" : "uk-UA")} className="min-h-11 rounded-full px-3 text-xs text-ink-500" aria-label="Мова голосу">
          {lang === "uk-UA" ? "голос: укр" : "голос: рус"}
        </button>
      </header>

      {!connected ? <p className="rounded-full bg-paper-100 px-3 py-1 text-center text-xs text-ink-700">Помічник ще не підключений · гроші вносиш вручну</p> : null}

      <div className="flex-1 space-y-2 py-3" aria-live="polite">
        {items.length === 0 ? (
          <div className="rounded-2xl bg-cream-type p-4 text-sm text-ink-700">
            <p>Скажи або напиши, як подрузі:</p>
            <p className="mt-2 text-ink-500">«кава 120» · «салон заплатив 500» · «скільки пішло на рекламу» · «хто не заплатив» · «додай кнопку…»</p>
          </div>
        ) : null}
        {items.map((item) =>
          item.kind === "said" ? (
            <p key={`s${item.at}${item.role}`} className={`max-w-[85%] whitespace-pre-wrap rounded-2xl px-3 py-2 text-[15px] ${item.role === "user" ? "ml-auto bg-cherry-deep text-cream-type" : "bg-white text-ink-900 shadow-sm"}`}>
              {item.text}
            </p>
          ) : item.kind === "written" ? (
            <div key={`w${item.id}`} className="flex items-center justify-between gap-2 rounded-xl border border-paper-200 bg-cream-type px-3 py-2 text-sm">
              <span className={item.undone ? "text-ink-500 line-through" : ""}>
                ✓ {item.label} <span className="text-xs text-ink-500">{time(item.at)}</span>
              </span>
              {item.undone ? <span className="text-xs text-ink-500">скасовано</span> : (
                <button type="button" disabled={busy} onClick={() => undo(item.id)} className="min-h-11 shrink-0 rounded-full px-3 text-sm font-medium text-cherry-deep disabled:opacity-40">
                  Скасувати
                </button>
              )}
            </div>
          ) : (
            <div key={`a${item.n}`} className="rounded-xl border border-dashed border-paper-200 px-3 py-2 text-sm">
              <p>
                <b>Прохання №{item.n}</b> · {item.state === "done" ? "зроблено" : "прийнято, зроблю й напишу тут"}
              </p>
              <p className="mt-1 line-clamp-3 text-ink-500">{item.text}</p>
              {item.answer ? <p className="mt-1 text-ink-900">↳ {item.answer}</p> : null}
            </div>
          ),
        )}
        {busy ? <p className="text-sm text-ink-500">…</p> : null}
        <div ref={endRef} />
      </div>

      {hint ? (
        <p role="status" className="mb-2 rounded-xl bg-paper-100 px-3 py-2 text-sm text-ink-700">
          🎤 на клавіатурі: торкнись поля, а потім мікрофона на клавіатурі телефона — і просто скажи.
        </p>
      ) : null}

      <form
        className="sticky bottom-0 flex items-end gap-2 bg-[var(--color-paper-50,#faf7f0)] pb-[max(0.75rem,env(safe-area-inset-bottom))] pt-2"
        onSubmit={(e) => {
          e.preventDefault();
          send(text);
        }}
      >
        <button type="button" onClick={mic} aria-label={listening ? "Зупинити" : "Сказати голосом"} className={`${quiet} size-12 shrink-0 px-0 text-xl ${listening ? "animate-pulse border-cherry-deep" : ""}`}>
          {listening ? "■" : "🎤"}
        </button>
        <textarea
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              send(text);
            }
          }}
          rows={1}
          maxLength={2000}
          placeholder="кава 120"
          aria-label="Що записати або спитати"
          className="min-h-12 flex-1 resize-none rounded-2xl border border-paper-200 bg-white px-3 py-3 text-base"
        />
        <button type="submit" disabled={busy || !text.trim()} className={`${primary} min-h-12`}>
          ↑
        </button>
      </form>
    </div>
  );
}
