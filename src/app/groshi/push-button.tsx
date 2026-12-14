"use client";

import { useEffect, useState } from "react";
import { quiet } from "./ui";

/* «Увімкнути нагадування»: one tap → the phone's permission → a push
   subscription stored on the server. The permission is asked only from the tap
   (iPhone refuses otherwise). On an iPhone push exists only for the app opened
   from the home screen — said right here, where the button would be. */

type State = "loading" | "hidden" | "ios-install" | "off" | "on" | "denied";

const SW_SCOPE = "/cabinet/";

function keyBytes(base64url: string): Uint8Array<ArrayBuffer> {
  const raw = atob(base64url.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(base64url.length / 4) * 4, "="));
  const bytes = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
  return bytes;
}

const post = (body: object) => fetch("/api/cabinet/push", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

async function current(): Promise<PushSubscription | null> {
  const registration = await navigator.serviceWorker.getRegistration(SW_SCOPE);
  return (await registration?.pushManager.getSubscription()) ?? null;
}

export function PushButton() {
  const [state, setState] = useState<State>("loading");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");

  useEffect(() => {
    let alive = true;
    (async () => {
      const supported = "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
      if (!supported) {
        const ios = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.userAgent.includes("Macintosh") && navigator.maxTouchPoints > 1);
        const installed = window.matchMedia("(display-mode: standalone)").matches;
        return ios && !installed ? "ios-install" : "hidden";
      }
      if (Notification.permission === "denied") return "denied";
      return Notification.permission === "granted" && (await current()) ? "on" : "off";
    })()
      .catch(() => "hidden" as const)
      .then((next) => alive && setState(next));
    return () => {
      alive = false;
    };
  }, []);

  async function enable() {
    setBusy(true);
    setProblem("");
    try {
      // first thing in the tap: iPhone gives the question only to a direct press
      const permission = await Notification.requestPermission();
      if (permission !== "granted") return setState(permission === "denied" ? "denied" : "off");
      const registration = await navigator.serviceWorker.register("/sw.js", { scope: SW_SCOPE, updateViaCache: "none" });
      await navigator.serviceWorker.ready.catch(() => undefined);
      const answer = await (await fetch("/api/cabinet/push")).json();
      if (!answer.ok) throw new Error("no key");
      const subscription = await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(answer.key) });
      if (!(await post({ do: "subscribe", subscription: subscription.toJSON() })).ok) throw new Error("not stored");
      setState("on");
    } catch {
      setProblem("Не вдалося увімкнути. Спробуйте ще раз.");
    } finally {
      setBusy(false);
    }
  }

  async function disable() {
    setBusy(true);
    try {
      const subscription = await current();
      if (subscription) {
        await post({ do: "unsubscribe", endpoint: subscription.endpoint });
        await subscription.unsubscribe();
      }
      setState("off");
    } catch {
      setProblem("Не вдалося вимкнути. Спробуйте ще раз.");
    } finally {
      setBusy(false);
    }
  }

  if (state === "loading" || state === "hidden") return null;
  if (state === "ios-install")
    return (
      <p className="rounded-2xl border border-paper-200 bg-white px-4 py-3 text-sm text-ink-700">
        Щоб отримувати нагадування на iPhone: у Safari натисніть «Поділитися» → «На початковий екран», відкрийте застосунок з екрана і натисніть «Увімкнути нагадування».
      </p>
    );
  if (state === "denied")
    return <p className="px-1 text-sm text-ink-500">Нагадування заборонені в налаштуваннях телефона. Дозвольте сповіщення для цього застосунку — і кнопка з’явиться знову.</p>;
  if (state === "on")
    return (
      <p className="flex items-center justify-between gap-3 px-1 text-sm text-ink-500">
        <span>✓ Нагадування увімкнено · щодня об 11:00</span>
        <button type="button" onClick={disable} disabled={busy} className="min-h-11 shrink-0 underline decoration-dotted">
          Вимкнути
        </button>
      </p>
    );
  return (
    <div>
      <button type="button" onClick={enable} disabled={busy} className={`${quiet} w-full`}>
        🔔 Увімкнути нагадування
      </button>
      {problem ? (
        <p role="alert" className="mt-2 text-center text-sm text-cherry-juice">
          {problem}
        </p>
      ) : null}
    </div>
  );
}
