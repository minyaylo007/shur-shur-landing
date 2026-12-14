"use client";

import { useState } from "react";
import type { Action, Book, Currency, Project } from "@/lib/money/book";
import { kyivDay, periodsOf, teamMonth, undated, today as todayOf, type PayoutPart, type PeriodRow, type PersonPayout } from "@/lib/money/chain";
import type { Account, Operation } from "@/lib/money/ledger";
import { card, chip, dayMonth, dayWord, eyebrow, grn, input, money, primary, quiet, toMinor } from "./ui";

/* The chain «the client paid me for a period → I pay the team», three tabs:
   «Сьогодні» (only what is to be done), «Проєкти» (each period a line),
   «Команда» (people, their rates, the manager's entry). All three read
   lib/money/chain and change the book with the same `run` as the money tab. */

export type ManagerEntry = "none" | "link" | "active";

interface Shared {
  book: Book;
  ops: Operation[];
  accounts: Account[];
  now: number;
  busy: boolean;
  run: (action: Action) => Promise<Book | null>;
}

const who = (p: Project) => p.client?.trim() || p.name;
const span = (r: { from: string; to: string }) => `з ${dayMonth(r.from)} по ${dayMonth(r.to)}`;
const days = (n: number) => `${n} ${n % 10 === 1 && n % 100 !== 11 ? "день" : n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 12 || n % 100 > 14) ? "дні" : "днів"}`;
const dayOk = (text: string) => /^\d{1,2}$/.test(text) && Number(text) >= 1 && Number(text) <= 31;
const title = "font-display text-2xl";
const link = "min-h-11 px-1 text-sm text-ink-500 underline decoration-dotted disabled:opacity-40";

/* ---------- «дала готівкою»: one tap, the sum can be corrected ---------- */

function Cash({ row, date, busy, run }: { row: PeriodRow; date: string; busy: boolean; run: Shared["run"] }) {
  const [open, setOpen] = useState(false);
  const [sum, setSum] = useState(String(row.project.amount / 100));
  const amount = toMinor(sum);
  if (!open) {
    return (
      <button type="button" disabled={busy} onClick={() => setOpen(true)} className={quiet}>
        Дала готівкою
      </button>
    );
  }
  return (
    <form
      className="flex w-full items-center gap-2"
      onSubmit={async (e) => {
        e.preventDefault();
        if (!(amount > 0)) return;
        const entry = { date, amount, currency: row.project.currency, projects: [row.project.id], cash: true, period: row.from };
        if (await run({ type: "entry.add", entry })) setOpen(false);
      }}
    >
      <input autoFocus inputMode="decimal" aria-label="Сума готівкою" value={sum} onChange={(e) => setSum(e.target.value)} className={input} />
      <span className="shrink-0 text-sm text-ink-500">{row.project.currency === "USD" ? "$" : "грн"}</span>
      <button type="submit" disabled={busy || !(amount > 0)} className={`${primary} min-h-11 shrink-0`}>
        Готово
      </button>
      <button type="button" aria-label="Закрити" onClick={() => setOpen(false)} className="size-11 shrink-0 text-xl text-ink-500">
        ×
      </button>
    </form>
  );
}

/** Take a wrong «оплачено» off: a typed-in entry is removed, a bank payment is taken off this project's periods. */
function unpay(row: PeriodRow, run: Shared["run"]) {
  if (!row.paid || !window.confirm("Зняти позначку «оплачено»?")) return;
  if (row.paid.entry) void run({ type: "entry.remove", id: row.paid.entry });
  else void run({ type: "period.mark", project: row.project.id, op: row.paid.op.id, on: false });
}

/* ---------- a floating sum: «щомісяця інша» ---------- */

function Volume({ part, month, busy, run }: { part: PayoutPart; month: string; busy: boolean; run: Shared["run"] }) {
  const [sum, setSum] = useState(part.amount ? String(part.amount / 100) : "");
  const [stories, setStories] = useState(part.stories !== undefined ? String(part.stories) : "");
  const amount = toMinor(sum);
  const count = Number(stories);
  const ok = amount > 0 && (stories === "" || (Number.isInteger(count) && count >= 0));
  return (
    <form
      className="mt-1 flex items-center gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        if (ok) void run({ type: "volume.set", row: part.row, month, amount, ...(stories === "" ? {} : { stories: count }) });
      }}
    >
      <input inputMode="decimal" aria-label="Сума, грн" placeholder="Сума, грн" value={sum} onChange={(e) => setSum(e.target.value)} className={`${input} min-w-0 flex-1`} />
      <input inputMode="numeric" aria-label="Сторіс" placeholder="Сторіс" value={stories} onChange={(e) => setStories(e.target.value)} className="w-24 shrink-0 rounded-xl border border-paper-200 bg-white px-3 py-2" />
      <button type="submit" disabled={busy || !ok} className={`${primary} min-h-11 shrink-0`}>
        Внести
      </button>
    </form>
  );
}

/* ---------- one person's payout ---------- */

function PayoutCard({ p, names, date, busy, run }: { p: PersonPayout; names: Map<string, string>; date: string; busy: boolean; run: Shared["run"] }) {
  const [editing, setEditing] = useState<string | null>(null);
  const rows = p.parts.map((x) => x.row);
  return (
    <li className={card}>
      <div className="flex items-baseline justify-between gap-3">
        <span className="min-w-0 truncate text-lg font-medium">{p.name}</span>
        <span className="shrink-0 text-lg tabular-nums">{p.missing && !p.total ? "?" : `${grn(p.total)}${p.missing ? " + ?" : ""}`}</span>
      </div>
      <p className={`text-sm ${!p.paid && p.date < date ? "text-cherry-juice" : "text-ink-500"}`}>{p.date === date ? "сьогодні" : dayWord(p.date)}</p>
      {p.parts.length > 1 || p.parts[0].floating ? (
        <ul className="mt-2 space-y-1 border-t border-paper-100 pt-2 text-sm">
          {p.parts.map((x) => (
            <li key={x.row}>
              <div className="flex items-baseline justify-between gap-3">
                <span className="min-w-0 truncate text-ink-700">{names.get(x.project ?? "") ?? "Без проєкту"}</span>
                {x.amount !== undefined ? (
                  <span className="shrink-0 tabular-nums">
                    {grn(x.amount)}
                    {x.stories !== undefined ? <span className="text-ink-500"> · {x.stories} сторіс</span> : null}
                    {x.floating && !p.paid ? (
                      <button type="button" onClick={() => setEditing(editing === x.row ? null : x.row)} className="ml-2 text-ink-500 underline decoration-dotted">
                        змінити
                      </button>
                    ) : null}
                  </span>
                ) : (
                  <span className="shrink-0 text-cherry-juice">сума не внесена</span>
                )}
              </div>
              {x.floating && !p.paid && (x.amount === undefined || editing === x.row) ? <Volume key={`${x.row}:${x.amount}`} part={x} month={p.month} busy={busy} run={run} /> : null}
            </li>
          ))}
        </ul>
      ) : null}
      <div className="mt-3 flex items-center justify-between gap-3">
        {p.paid ? (
          <>
            <span className="text-sm font-medium text-emerald-700">✓ Виплачено{p.marked ? "" : " · з білої картки"}</span>
            {p.marked ? (
              <button type="button" disabled={busy} onClick={() => run({ type: "payout.mark", rows, month: p.month, paid: false })} className={link}>
                Зняти
              </button>
            ) : null}
          </>
        ) : (
          <button type="button" disabled={busy || p.missing > 0 || !p.total} onClick={() => run({ type: "payout.mark", rows, month: p.month, paid: true })} className={`${primary} min-h-11 w-full`}>
            Виплачено
          </button>
        )}
      </div>
    </li>
  );
}

/* ---------- «Сьогодні» ---------- */

function OwedCard({ row, date, busy, run }: { row: PeriodRow; date: string; busy: boolean; run: Shared["run"] }) {
  return (
    <li className={card}>
      <div className="flex items-baseline justify-between gap-3">
        <span className="min-w-0 truncate text-lg font-medium">{who(row.project)}</span>
        <span className="shrink-0 text-lg tabular-nums">{money(row.project.amount, row.project.currency)}</span>
      </div>
      <p className="text-sm text-ink-500">
        {who(row.project) === row.project.name ? "" : `${row.project.name} · `}
        {span(row)}
      </p>
      <p className={`text-sm ${row.late ? "text-cherry-juice" : "text-ink-500"}`}>{row.late ? `прострочено ${days(row.late)}` : "оплата сьогодні"}</p>
      <div className="mt-3 flex">
        <Cash row={row} date={date} busy={busy} run={run} />
      </div>
    </li>
  );
}

export function TodayTab({ book, ops, accounts, now, busy, run }: Shared) {
  const t = todayOf(book, ops, accounts, now);
  const names = new Map(book.projects.map((p) => [p.id, p.name]));
  const nothing = !t.owed.length && !t.pay.length && !t.missing.length;
  const soon = t.tomorrow.owed.length + t.tomorrow.pay.length;
  return (
    <div className="space-y-5">
      <header>
        <h1 className={title}>Сьогодні</h1>
        <p className="text-sm text-ink-500">{dayWord(t.date)}</p>
      </header>

      {nothing ? (
        <div className={`${card} text-center`}>
          <p className="text-3xl" aria-hidden>
            🍒
          </p>
          <p className="mt-1 font-medium">{book.projects.length ? "На сьогодні все зроблено" : "Додай перший проєкт"}</p>
          <p className="text-sm text-ink-500">{book.projects.length ? "Ніхто не винен, нікому не час платити." : "У вкладці «Проєкти» — замовник, сума і день оплати."}</p>
        </div>
      ) : null}

      {t.owed.length ? (
        <section aria-label="Мені винні">
          <h2 className={eyebrow}>Мені винні</h2>
          <ul className="mt-2 space-y-3">
            {t.owed.map((r) => (
              <OwedCard key={`${r.project.id}:${r.from}`} row={r} date={t.date} busy={busy} run={run} />
            ))}
          </ul>
        </section>
      ) : null}

      {t.pay.length ? (
        <section aria-label="Я плачу">
          <h2 className={eyebrow}>Я плачу</h2>
          <ul className="mt-2 space-y-3">
            {t.pay.map((p) => (
              <PayoutCard key={`${p.name}:${p.date}`} p={p} names={names} date={t.date} busy={busy} run={run} />
            ))}
          </ul>
        </section>
      ) : null}

      {t.missing.length ? (
        <section aria-label="Сума не внесена">
          <h2 className={eyebrow}>Сума не внесена</h2>
          <ul className="mt-2 space-y-3">
            {t.missing.map((p) => (
              <PayoutCard key={`${p.name}:${p.date}`} p={p} names={names} date={t.date} busy={busy} run={run} />
            ))}
          </ul>
        </section>
      ) : null}

      {soon ? (
        <section aria-label="Завтра">
          <h2 className={eyebrow}>Завтра</h2>
          <ul className={`${card} mt-2 divide-y divide-paper-100 !py-1`}>
            {t.tomorrow.owed.map((r) => (
              <li key={`${r.project.id}:${r.from}`} className="flex justify-between gap-3 py-2">
                <span className="min-w-0 truncate">має заплатити {who(r.project)}</span>
                <span className="shrink-0 tabular-nums text-ink-500">{money(r.project.amount, r.project.currency)}</span>
              </li>
            ))}
            {t.tomorrow.pay.map((p) => (
              <li key={`${p.name}:${p.date}`} className="flex justify-between gap-3 py-2">
                <span className="min-w-0 truncate">виплата: {p.name}</span>
                <span className="shrink-0 tabular-nums text-ink-500">{p.missing ? "сума не внесена" : grn(p.total)}</span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  );
}

/* ---------- «Проєкти» ---------- */

interface ProjectForm {
  id?: string;
  name: string;
  client: string;
  sum: string;
  currency: Currency;
  startDay: string;
  payDay: string;
  pausedFrom: string;
  pausedUntil: string;
  since?: string;
}
const newProject = (since: string): ProjectForm => ({ name: "", client: "", sum: "", currency: "UAH", startDay: "1", payDay: "1", pausedFrom: "", pausedUntil: "", since });

/** «Дату оплати не вказано»: one choice and the project's periods start (the day it starts = the day it pays). */
function DayPicker({ project, busy, run }: { project: Project; busy: boolean; run: Shared["run"] }) {
  return (
    <label className="mt-2 flex items-center justify-between gap-3 text-sm">
      <span className="text-ink-500">Котрого числа платять?</span>
      <select
        value=""
        disabled={busy}
        aria-label="День оплати"
        onChange={(e) => {
          const day = Number(e.target.value);
          if (day) void run({ type: "project.save", project: { ...project, noDay: undefined, startDay: day, payDay: day } });
        }}
        className={`${input} w-28 text-base text-ink-900`}
      >
        <option value="">Обрати</option>
        {Array.from({ length: 31 }, (_, i) => (
          <option key={i + 1} value={i + 1}>
            {i + 1}-го
          </option>
        ))}
      </select>
    </label>
  );
}

function ProjectEditor({ initial, busy, run, onClose }: { initial: ProjectForm; busy: boolean; run: Shared["run"]; onClose: () => void }) {
  const [f, setF] = useState(initial);
  const amount = toMinor(f.sum);
  const ok = f.name.trim().length > 0 && amount >= 0 && !Number.isNaN(amount) && dayOk(f.startDay) && dayOk(f.payDay);
  const label = "block text-xs text-ink-500";
  return (
    <form
      className={`${card} space-y-3`}
      onSubmit={async (e) => {
        e.preventDefault();
        if (!ok) return;
        const saved = await run({
          type: "project.save",
          project: {
            ...(f.id ? { id: f.id } : {}),
            name: f.name.trim(),
            amount,
            currency: f.currency,
            startDay: Number(f.startDay),
            payDay: Number(f.payDay),
            ...(f.client.trim() ? { client: f.client.trim() } : {}),
            ...(f.pausedFrom ? { pausedFrom: f.pausedFrom } : {}),
            ...(f.pausedUntil ? { pausedUntil: f.pausedUntil } : {}),
            ...(f.since ? { since: f.since } : {}),
          },
        });
        if (saved) onClose();
      }}
    >
      <p className="font-medium">{f.id ? "Змінити проєкт" : "Новий проєкт"}</p>
      <label className={label}>
        Проєкт
        <input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} placeholder="Назва" className={`${input} mt-1 text-base text-ink-900`} />
      </label>
      <label className={label}>
        Замовник
        <input value={f.client} onChange={(e) => setF({ ...f, client: e.target.value })} placeholder="Хто платить" className={`${input} mt-1 text-base text-ink-900`} />
      </label>
      <div>
        <span className={label}>Сума за період</span>
        <div className="mt-1 flex gap-2">
          <input inputMode="decimal" aria-label="Сума за період" value={f.sum} onChange={(e) => setF({ ...f, sum: e.target.value })} placeholder="0" className={input} />
          {(["UAH", "USD"] as const).map((c) => (
            <button key={c} type="button" aria-pressed={f.currency === c} onClick={() => setF({ ...f, currency: c })} className={`${chip(f.currency === c)} min-h-11 shrink-0`}>
              {c === "UAH" ? "грн" : "$"}
            </button>
          ))}
        </div>
      </div>
      <div className="grid grid-cols-2 gap-2">
        <label className={label}>
          Період починається, число
          <input inputMode="numeric" value={f.startDay} onChange={(e) => setF({ ...f, startDay: e.target.value })} className={`${input} mt-1 text-base text-ink-900`} />
        </label>
        <label className={label}>
          День оплати, число
          <input inputMode="numeric" value={f.payDay} onChange={(e) => setF({ ...f, payDay: e.target.value })} className={`${input} mt-1 text-base text-ink-900`} />
        </label>
      </div>
      {f.id ? (
        <details>
          <summary className="cursor-pointer text-sm text-ink-500">Пауза</summary>
          <div className="mt-2 grid grid-cols-2 gap-2">
            <label className={label}>
              Пауза з місяця
              <input type="month" value={f.pausedFrom} onChange={(e) => setF({ ...f, pausedFrom: e.target.value })} className={`${input} mt-1`} />
            </label>
            <label className={label}>
              Знову платить з
              <input type="month" value={f.pausedUntil} onChange={(e) => setF({ ...f, pausedUntil: e.target.value })} className={`${input} mt-1`} />
            </label>
          </div>
        </details>
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
        <button type="submit" disabled={busy || !ok} className={`${primary} min-h-11`}>
          Зберегти
        </button>
        <button type="button" onClick={onClose} className={link}>
          Скасувати
        </button>
        {f.id ? (
          <button
            type="button"
            disabled={busy}
            onClick={async () => window.confirm("Видалити проєкт? Його приходи залишаться в «Прийшло».") && (await run({ type: "project.remove", id: f.id! })) && onClose()}
            className="ml-auto min-h-11 px-2 text-sm text-cherry-juice"
          >
            Видалити
          </button>
        ) : null}
      </div>
    </form>
  );
}

function PeriodLine({ row, date, busy, run }: { row: PeriodRow; date: string; busy: boolean; run: Shared["run"] }) {
  return (
    <li className="py-2">
      <div className="flex items-baseline justify-between gap-3">
        <span className="min-w-0">{span(row)}</span>
        <span className="shrink-0 tabular-nums">{money(row.project.amount, row.project.currency)}</span>
      </div>
      {row.paid ? (
        <div className="flex items-center justify-between gap-3 text-sm">
          <span className="text-emerald-700">
            ✓ оплачено {dayMonth(kyivDay(row.paid.op.time))}
            {row.paid.cash ? " · готівка" : ""}
          </span>
          <button type="button" disabled={busy} onClick={() => unpay(row, run)} className={link}>
            Зняти
          </button>
        </div>
      ) : (
        <div className="mt-1 flex flex-wrap items-center justify-between gap-2 text-sm">
          <span className={row.late ? "text-cherry-juice" : "text-ink-500"}>{row.late ? `не оплачено · ${days(row.late)}` : `оплата ${dayMonth(row.due)}`}</span>
          <Cash row={row} date={date} busy={busy} run={run} />
        </div>
      )}
    </li>
  );
}

export function ProjectsTab({ book, ops, accounts, now, busy, run }: Shared) {
  const date = kyivDay(now);
  /** the project being edited; "" — a new one */
  const [editing, setEditing] = useState<string | null>(null);
  const form = (p: Project): ProjectForm => ({
    id: p.id,
    name: p.name,
    client: p.client ?? "",
    sum: String(p.amount / 100),
    currency: p.currency,
    startDay: String(p.startDay ?? 1),
    payDay: String(p.payDay ?? p.startDay ?? 1),
    pausedFrom: p.pausedFrom ?? "",
    pausedUntil: p.pausedUntil ?? "",
    since: p.since,
  });
  return (
    <div className="space-y-3">
      <header className="flex items-center justify-between gap-3">
        <h1 className={title}>Проєкти</h1>
        {editing === null ? (
          <button type="button" onClick={() => setEditing("")} className={quiet}>
            ＋ Проєкт
          </button>
        ) : null}
      </header>
      {editing === "" ? <ProjectEditor initial={newProject(date)} busy={busy} run={run} onClose={() => setEditing(null)} /> : null}
      {!book.projects.length && editing === null ? <p className={`${card} text-center text-ink-500`}>Ще немає проєктів. Додай перший — далі періоди рахуються самі.</p> : null}
      {book.projects.map((p) => {
        if (editing === p.id) return <ProjectEditor key={p.id} initial={form(p)} busy={busy} run={run} onClose={() => setEditing(null)} />;
        const periods = periodsOf(book, ops, accounts, p, date).reverse().slice(0, 6);
        const noDay = p.amount > 0 && undated(p);
        const onPause = p.amount > 0 && !noDay && !periods.some((r) => r.from <= date && r.to >= date);
        return (
          <section key={p.id} className={card}>
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <h2 className="truncate text-lg font-medium">{p.name}</h2>
                <p className="text-sm text-ink-500">
                  {p.client ? `${p.client} · ` : ""}
                  {p.amount <= 0 ? "сума не вказана" : noDay ? "дату оплати не вказано" : `з ${p.startDay ?? 1}-го, оплата ${p.payDay ?? p.startDay ?? 1}-го`}
                  {onPause ? " · пауза" : ""}
                </p>
              </div>
              <button type="button" onClick={() => setEditing(p.id)} className={`${link} shrink-0`}>
                Змінити
              </button>
            </div>
            {noDay ? <DayPicker project={p} busy={busy} run={run} /> : null}
            {periods.length ? (
              <ul className="mt-2 divide-y divide-paper-100 border-t border-paper-100">
                {periods.map((r) => (
                  <PeriodLine key={r.from} row={r} date={date} busy={busy} run={run} />
                ))}
              </ul>
            ) : null}
          </section>
        );
      })}
    </div>
  );
}

/* ---------- «Команда» ---------- */

interface RateForm {
  id?: string;
  project: string;
  sum: string;
  floating: boolean;
  /** a row paid on another day than the person's: kept as it is */
  day?: number;
}
interface PersonForm {
  was?: string;
  name: string;
  recipient: string;
  day: string;
  rates: RateForm[];
}
const newRate = (): RateForm => ({ project: "", sum: "", floating: false });

function PersonEditor({ initial, projects, busy, run, onClose }: { initial: PersonForm; projects: Project[]; busy: boolean; run: Shared["run"]; onClose: () => void }) {
  const [f, setF] = useState(initial);
  const rate = (i: number, change: Partial<RateForm>) => setF({ ...f, rates: f.rates.map((r, k) => (k === i ? { ...r, ...change } : r)) });
  const ok = f.name.trim().length > 0 && dayOk(f.day) && f.rates.length > 0 && f.rates.every((r) => r.floating || toMinor(r.sum) > 0);
  const label = "block text-xs text-ink-500";
  return (
    <form
      className={`${card} space-y-3`}
      onSubmit={async (e) => {
        e.preventDefault();
        if (!ok) return;
        const saved = await run({
          type: "team.save",
          ...(f.was ? { was: f.was } : {}),
          person: {
            name: f.name.trim(),
            recipient: f.recipient.trim(),
            day: Number(f.day),
            rates: f.rates.map((r) => ({
              ...(r.id ? { id: r.id } : {}),
              ...(r.project ? { project: r.project } : {}),
              amount: r.floating ? 0 : toMinor(r.sum),
              ...(r.floating ? { floating: true } : {}),
              ...(r.day ? { day: r.day } : {}),
            })),
          },
        });
        if (saved) onClose();
      }}
    >
      <p className="font-medium">{f.was ? "Змінити" : "Нова людина"}</p>
      <label className={label}>
        Ім&apos;я
        <input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} className={`${input} mt-1 text-base text-ink-900`} />
      </label>
      <div className="grid grid-cols-[1fr_6rem] gap-2">
        <label className={label}>
          Як у виписці банку (якщо інакше)
          <input value={f.recipient} onChange={(e) => setF({ ...f, recipient: e.target.value })} className={`${input} mt-1 text-base text-ink-900`} />
        </label>
        <label className={label}>
          День виплати
          <input inputMode="numeric" value={f.day} onChange={(e) => setF({ ...f, day: e.target.value })} className={`${input} mt-1 text-base text-ink-900`} />
        </label>
      </div>
      <div className="space-y-3">
        <span className={label}>Проєкти і ставки</span>
        {f.rates.map((r, i) => (
          <div key={r.id ?? `new-${i}`} className="space-y-2 rounded-xl bg-white/70 p-2">
            <div className="flex gap-2">
              <select aria-label="Проєкт" value={r.project} onChange={(e) => rate(i, { project: e.target.value })} className={input}>
                <option value="">Без проєкту</option>
                {projects.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
              {f.rates.length > 1 ? (
                <button type="button" aria-label="Прибрати ставку" onClick={() => setF({ ...f, rates: f.rates.filter((_, k) => k !== i) })} className="size-11 shrink-0 text-xl text-ink-500">
                  ×
                </button>
              ) : null}
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button type="button" aria-pressed={!r.floating} onClick={() => rate(i, { floating: false })} className={chip(!r.floating)}>
                Постійна
              </button>
              <button type="button" aria-pressed={r.floating} onClick={() => rate(i, { floating: true })} className={chip(r.floating)}>
                Щомісяця інша
              </button>
              {r.day ? <span className="text-xs text-ink-500">{r.day}-го</span> : null}
            </div>
            {r.floating ? null : <input inputMode="decimal" aria-label="Ставка, грн" placeholder="Ставка, грн" value={r.sum} onChange={(e) => rate(i, { sum: e.target.value })} className={input} />}
          </div>
        ))}
        <button type="button" onClick={() => setF({ ...f, rates: [...f.rates, newRate()] })} className={link}>
          ＋ ще проєкт
        </button>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <button type="submit" disabled={busy || !ok} className={`${primary} min-h-11`}>
          Зберегти
        </button>
        <button type="button" onClick={onClose} className={link}>
          Скасувати
        </button>
        {f.was ? (
          <button
            type="button"
            disabled={busy}
            onClick={async () => window.confirm("Прибрати людину з команди?") && (await run({ type: "team.remove", name: f.was! })) && onClose()}
            className="ml-auto min-h-11 px-2 text-sm text-cherry-juice"
          >
            Прибрати
          </button>
        ) : null}
      </div>
    </form>
  );
}

/** The project manager's entry: Sasha makes a one-time link and hands it over herself. */
function ManagerCard({ initial }: { initial: ManagerEntry }) {
  const [status, setStatus] = useState(initial);
  const [url, setUrl] = useState("");
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");
  async function call(what: "issue" | "revoke") {
    setBusy(true);
    setNote("");
    try {
      const res = await fetch("/api/cabinet/manager-link", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ do: what }) });
      if (res.status === 401) return window.location.assign("/login");
      const answer = await res.json();
      if (!answer.ok) throw new Error("refused");
      setStatus(answer.status);
      setUrl(answer.path ? `${window.location.origin}${answer.path}` : "");
    } catch {
      setNote("Не вийшло. Спробуй ще раз.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className={card} aria-label="Менеджер проєктів">
      <h2 className="text-lg font-medium">Менеджер проєктів</h2>
      <p className="text-sm text-ink-500">
        {status === "active"
          ? "Має вхід. Бачить тільки команду і вносить суми «щомісяця інша» та сторіс."
          : status === "link"
            ? "Посилання видано, пароль ще не придумано."
            : "Вносить суми «щомісяця інша» і сторіс. Приходів, залишку і сум замовників не бачить."}
      </p>
      {url ? (
        <div className="mt-3 rounded-xl bg-white/70 p-3">
          <p className="break-all text-sm">{url}</p>
          <p className="mt-2 text-xs text-ink-500">Надішли менеджеру. Одноразове, діє 7 днів; після нього вхід: логін manager і свій пароль.</p>
          <button
            type="button"
            onClick={async () => {
              try {
                await navigator.clipboard.writeText(url);
                setNote("Скопійовано");
              } catch {
                setNote("Виділи посилання і скопіюй");
              }
            }}
            className={`${primary} mt-2 min-h-11`}
          >
            Скопіювати
          </button>
        </div>
      ) : null}
      {note ? (
        <p role="status" className="mt-2 text-sm text-ink-700">
          {note}
        </p>
      ) : null}
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <button
          type="button"
          disabled={busy}
          onClick={() => (status === "none" || window.confirm("Нове посилання скасує старий пароль менеджера. Продовжити?")) && call("issue")}
          className={quiet}
        >
          {status === "none" ? "Дати вхід" : "Нове посилання"}
        </button>
        {status !== "none" ? (
          <button type="button" disabled={busy} onClick={() => window.confirm("Забрати вхід у менеджера?") && call("revoke")} className={link}>
            Забрати вхід
          </button>
        ) : null}
      </div>
    </section>
  );
}

export function TeamTab({ book, ops, accounts, now, busy, run, manager }: Shared & { manager?: ManagerEntry }) {
  const date = kyivDay(now);
  /** the person being edited (her name); "" — a new one */
  const [editing, setEditing] = useState<string | null>(null);
  const names = new Map(book.projects.map((p) => [p.id, p.name]));
  const people = [...new Set(book.plan.map((r) => r.name))];
  const month = teamMonth(book, ops, accounts, date.slice(0, 7));
  const form = (person: string): PersonForm => {
    const rows = book.plan.filter((r) => r.name === person);
    return {
      was: person,
      name: person,
      recipient: rows[0].recipient === person ? "" : rows[0].recipient,
      day: String(rows[0].day),
      rates: rows.map((r) => ({ id: r.id, project: r.project ?? "", sum: r.floating ? "" : String(r.amount / 100), floating: !!r.floating, ...(r.day === rows[0].day ? {} : { day: r.day }) })),
    };
  };
  return (
    <div className="space-y-3">
      <header className="flex items-center justify-between gap-3">
        <h1 className={title}>Команда</h1>
        {editing === null ? (
          <button type="button" onClick={() => setEditing("")} className={quiet}>
            ＋ Людина
          </button>
        ) : null}
      </header>
      {editing === "" ? <PersonEditor initial={{ name: "", recipient: "", day: "", rates: [newRate()] }} projects={book.projects} busy={busy} run={run} onClose={() => setEditing(null)} /> : null}
      {!people.length && editing === null ? <p className={`${card} text-center text-ink-500`}>Ще нікого. Додай людину, її проєкти і день виплати.</p> : null}
      {people.map((person) => {
        if (editing === person) return <PersonEditor key={person} initial={form(person)} projects={book.projects} busy={busy} run={run} onClose={() => setEditing(null)} />;
        const mine = month.filter((p) => p.name === person);
        return (
          <section key={person} aria-label={person}>
            <div className="flex items-center justify-between gap-3 px-1">
              <h2 className={eyebrow}>{[...new Set(mine.map((p) => `${Number(p.date.slice(8))}-го`))].join(" і ")}</h2>
              <button type="button" onClick={() => setEditing(person)} className={link}>
                Змінити
              </button>
            </div>
            <ul className="space-y-3">
              {mine.map((p) => (
                <PayoutCard key={p.date} p={p} names={names} date={date} busy={busy} run={run} />
              ))}
            </ul>
          </section>
        );
      })}
      {manager ? <ManagerCard initial={manager} /> : null}
    </div>
  );
}
