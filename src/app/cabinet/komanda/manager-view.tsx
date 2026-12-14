"use client";

import { useState } from "react";
import type { ManagerRow, ManagerView as View } from "@/lib/money/chain";
import { PushButton } from "@/app/groshi/push-button";
import { card, dayWord, eyebrow, grn, input, primary, toMinor } from "@/app/groshi/ui";

/* The project manager's screen: people, their next payout day, the projects by
   name, and for «щомісяця інша» the sum and the stories count to type in.
   It knows only what the server's `managerView` gave it. */

function RowForm({ row, month, busy, save }: { row: ManagerRow; month: string; busy: boolean; save: (body: object) => Promise<boolean> }) {
  const [sum, setSum] = useState(row.amount ? String(row.amount / 100) : "");
  const [stories, setStories] = useState(row.stories !== undefined ? String(row.stories) : "");
  const [done, setDone] = useState(false);
  const amount = toMinor(sum);
  const count = Number(stories);
  const ok = amount > 0 && (stories === "" || (Number.isInteger(count) && count >= 0));
  return (
    <form
      className="mt-2 flex items-center gap-2"
      onSubmit={async (e) => {
        e.preventDefault();
        if (ok) setDone(await save({ row: row.row, month, amount, ...(stories === "" ? {} : { stories: count }) }));
      }}
    >
      <input
        inputMode="decimal"
        aria-label="Сума, грн"
        placeholder="Сума, грн"
        value={sum}
        onChange={(e) => {
          setSum(e.target.value);
          setDone(false);
        }}
        className={`${input} min-w-0 flex-1`}
      />
      <input
        inputMode="numeric"
        aria-label="Сторіс"
        placeholder="Сторіс"
        value={stories}
        onChange={(e) => {
          setStories(e.target.value);
          setDone(false);
        }}
        className="w-24 shrink-0 rounded-xl border border-paper-200 bg-white px-3 py-2"
      />
      <button type="submit" disabled={busy || !ok} className={`${primary} min-h-11 shrink-0`}>
        {done ? "✓" : "Внести"}
      </button>
    </form>
  );
}

export function ManagerView({ initial }: { initial: View }) {
  const [view, setView] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");

  async function save(body: object): Promise<boolean> {
    setBusy(true);
    setProblem("");
    try {
      const res = await fetch("/api/cabinet/komanda", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      if (res.status === 401) {
        window.location.assign("/login");
        return false;
      }
      const answer = await res.json();
      if (answer.ok) {
        setView(answer.view);
        return true;
      }
    } catch {
      /* no answer: the message below */
    } finally {
      setBusy(false);
    }
    setProblem("Не збереглося. Спробуйте ще раз.");
    return false;
  }

  return (
    <div className="space-y-4">
      <header>
        <h1 className="font-display text-2xl">Команда</h1>
        <p className="text-sm text-ink-500">Суми «щомісяця інша» і сторіс — до дня виплати</p>
      </header>
      <PushButton />
      {problem ? (
        <p role="alert" className="rounded-xl bg-cherry-juice px-3 py-2 text-center text-sm text-cream-type">
          {problem}
        </p>
      ) : null}
      {!view.people.length ? <p className={`${card} text-center text-ink-500`}>Команду ще не внесено.</p> : null}
      {view.people.map((p) => (
        <section key={`${p.name}:${p.date}`} className={card}>
          <div className="flex items-baseline justify-between gap-3">
            <h2 className="min-w-0 truncate text-lg font-medium">{p.name}</h2>
            <span className={`${eyebrow} shrink-0`}>виплата {dayWord(p.date)}</span>
          </div>
          <ul className="mt-2 divide-y divide-paper-100">
            {p.rows.map((r) => (
              <li key={r.row} className="py-2">
                <div className="flex items-baseline justify-between gap-3">
                  <span className="min-w-0 truncate">{r.project ?? "Без проєкту"}</span>
                  <span className={`shrink-0 text-sm ${r.floating && r.amount === undefined ? "text-cherry-juice" : "text-ink-500"}`}>
                    {r.floating ? (r.amount === undefined ? "сума не внесена" : grn(r.amount)) : "ставка постійна"}
                  </span>
                </div>
                {r.floating ? <RowForm key={`${r.row}:${p.month}`} row={r} month={p.month} busy={busy} save={save} /> : null}
              </li>
            ))}
          </ul>
        </section>
      ))}
      <form method="post" action="/api/cabinet/logout" className="pt-2 text-center">
        <button type="submit" className="min-h-11 px-3 text-sm text-ink-500 underline decoration-dotted">
          Вийти
        </button>
      </form>
    </div>
  );
}
