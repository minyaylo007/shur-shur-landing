import { monthlyKey, paused, projectsOf, entryIdOf, unmarkKey, type Book, type Currency, type Project } from "./book";
import { classify, normalizeRecipient, PLAN_SLACK_DAYS, recipientKey, type Account, type Operation } from "./ledger";

/**
 * «Гроші»: the chain «the client paid me for a period → I pay the team».
 * Pure functions over the book and the statement, like the ledger.
 *
 *  - A project has paid PERIODS: each starts on the project's day of the month
 *    («з 15-го по 14-те»), and the client pays on the first «pay day» inside it.
 *  - A period is paid when an incoming payment is put on the project (the
 *    remembered payer, or typed in: «дала готівкою»). Payments close periods
 *    oldest first. Sums are not reconciled (the page's simplicity rule).
 *  - The team is the payout plan, read per PERSON: her rows (one per project,
 *    a fixed sum or «щомісяця інша») due on her day make one payout.
 *  - `today` is the first screen: who owes Sasha, whom she pays, what is not
 *    typed in yet. The reminders (push) read the same answer.
 *  - `managerView` is ALL the project manager's cabinet may know: people,
 *    project names and the floating sums. No client sums, no income, no taxes.
 */

/** Periods are counted from the one this day falls into, unless the project says its own (`since`). */
export const CHAIN_FROM = "2026-12-01";
/** A payment this many days before a period starts is already for that period. */
export const EARLY_DAYS = 5;
/** An unpaid payout stays on «Сьогодні» this many days after its date. */
export const PAYOUT_LOOKBACK_DAYS = 7;
/** A floating sum is asked for this many days before the payout. */
export const VOLUME_AHEAD_DAYS = 2;
/** The reminder about an unpaid period: the day after it was due, then every this many days. */
export const REMIND_EVERY_DAYS = 3;

/* ---------- calendar dates as day counts (no hours, no DST) ---------- */

const dayNumber = (iso: string) => Date.UTC(Number(iso.slice(0, 4)), Number(iso.slice(5, 7)) - 1, Number(iso.slice(8, 10))) / 86_400_000;
const isoOf = (n: number) => new Date(n * 86_400_000).toISOString().slice(0, 10);
const lastDay = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate();
/** Day `day` of a month counted from year 0 (`ym` = y*12 + m-1); the 31st in a short month is its last day. */
function dateIn(ym: number, day: number): number {
  const y = Math.floor(ym / 12);
  const m = (ym % 12) + 1;
  return Date.UTC(y, m - 1, Math.min(day, lastDay(y, m))) / 86_400_000;
}
const ymOf = (iso: string) => Number(iso.slice(0, 4)) * 12 + Number(iso.slice(5, 7)) - 1;
/** Kyiv calendar date of a moment (unix seconds). */
export const kyivDay = (time: number) => new Date(time * 1000).toLocaleDateString("sv-SE", { timeZone: "Europe/Kyiv" });
export const addDays = (iso: string, days: number) => isoOf(dayNumber(iso) + days);

/* ---------- a project's periods ---------- */

export interface Period {
  /** first day, ISO */
  from: string;
  /** last day, ISO */
  to: string;
  /** the day the client is to pay, ISO */
  due: string;
}

/** A project whose day Sasha has not chosen yet (added from her words, the bank did not show it). */
export const undated = (p: Pick<Project, "noDay">) => !!p.noDay;

/** The period of a project that `date` falls into. */
export function periodAt(project: Pick<Project, "startDay" | "payDay">, date: string): Period {
  const startDay = project.startDay ?? 1;
  const payDay = project.payDay ?? startDay;
  const day = dayNumber(date);
  let ym = ymOf(date);
  if (dateIn(ym, startDay) > day) ym--;
  const from = dateIn(ym, startDay);
  const due = dateIn(ym, payDay) >= from ? dateIn(ym, payDay) : dateIn(ym + 1, payDay);
  return { from: isoOf(from), to: isoOf(dateIn(ym + 1, startDay) - 1), due: isoOf(due) };
}

export interface PeriodRow extends Period {
  project: Project;
  /** the payment that closed it */
  paid?: { op: Operation; cash: boolean; /** typed in by hand: the entry to remove */ entry?: string };
  /** whole days past the due date while unpaid; 0 — not due yet or due today */
  late: number;
}

/** The incoming payments put on a project and not taken off it, oldest first. */
function paymentsOf(book: Book, ops: Operation[], accounts: Account[], project: string): Operation[] {
  const of = projectsOf(book);
  const off = new Set(book.unmarked ?? []);
  return ops
    .filter((o) => classify(o, accounts, {}) === "income" && of(o).includes(project) && !off.has(unmarkKey(o.id, project)))
    .sort((a, b) => a.time - b.time);
}

/**
 * Every period of a project from its first one to the one `today` is in (and the
 * next, once a payment for it may already come), oldest first. A paused month has no
 * period; a project with no sum is owed nothing.
 */
export function periodsOf(book: Book, ops: Operation[], accounts: Account[], project: Project, today: string): PeriodRow[] {
  // no pay day yet («дату оплати не вказано»): nothing is due, no «прострочено», no reminder
  if (project.amount <= 0 || undated(project)) return [];
  const rows: PeriodRow[] = [];
  const end = dayNumber(today) + EARLY_DAYS;
  let p = periodAt(project, project.since ?? CHAIN_FROM);
  for (let i = 0; i < 60 && dayNumber(p.from) <= end; i++) {
    if (!paused(project, p.from.slice(0, 7))) rows.push({ ...p, project, late: 0 });
    p = periodAt(project, addDays(p.to, 1));
  }
  const entries = new Map(book.entries.map((e) => [e.id, e]));
  const rest: Operation[] = [];
  for (const op of paymentsOf(book, ops, accounts, project.id)) {
    const entry = entries.get(entryIdOf(op) ?? "");
    const named = entry?.period ? rows.find((r) => r.from === entry.period && !r.paid) : undefined;
    if (named) named.paid = { op, cash: !!entry?.cash, entry: entry?.id };
    else rest.push(op);
  }
  for (const op of rest) {
    const day = dayNumber(kyivDay(op.time));
    const row = rows.find((r) => !r.paid && dayNumber(r.from) - EARLY_DAYS <= day);
    const entry = entryIdOf(op);
    if (row) row.paid = { op, cash: op.manual === "cash", ...(entry ? { entry } : {}) };
  }
  const now = dayNumber(today);
  // the period after today's is listed only when it is already paid
  return rows.filter((r) => r.paid || dayNumber(r.from) <= now).map((r) => ({ ...r, late: r.paid ? 0 : Math.max(0, now - dayNumber(r.due)) }));
}

/* ---------- the team: the payout plan, per person ---------- */

export interface PayoutPart {
  row: string;
  /** project id, when the row names one */
  project?: string;
  floating: boolean;
  /** kopecks; undefined — a floating sum nobody has typed in yet */
  amount?: number;
  stories?: number;
}
export interface PersonPayout {
  name: string;
  /** the payout's date, ISO, and its month (the key of what is typed in for it) */
  date: string;
  month: string;
  parts: PayoutPart[];
  /** the sum of what is known */
  total: number;
  /** floating sums not typed in yet */
  missing: number;
  paid: boolean;
  /** «виплачено» was set by hand (so it can be taken off) */
  marked: boolean;
}

const personKey = (row: { name: string; recipient: string }) => normalizeRecipient(row.recipient || row.name);

/** Everyone's payouts in one month («YYYY-MM»), by date: one per person and payout day. */
export function teamMonth(book: Book, ops: Operation[], accounts: Account[], month: string): PersonPayout[] {
  const groups = new Map<string, typeof book.plan>();
  for (const row of book.plan) {
    const key = `${row.name}\n${row.day}`;
    groups.set(key, [...(groups.get(key) ?? []), row]);
  }
  const white = new Set(accounts.filter((a) => a.type === "white").map((a) => a.id));
  return [...groups.values()]
    .map((rows) => {
      const date = isoOf(dateIn(ymOf(`${month}-01`), rows[0].day));
      const parts = rows.map((r): PayoutPart => {
        const typed = book.monthly?.[monthlyKey(r.id, month)];
        return {
          row: r.id,
          ...(r.project ? { project: r.project } : {}),
          floating: !!r.floating,
          ...(r.floating ? (typed?.amount !== undefined ? { amount: typed.amount } : {}) : { amount: r.amount }),
          ...(typed?.stories !== undefined ? { stories: typed.stories } : {}),
        };
      });
      const total = parts.reduce((s, p) => s + (p.amount ?? 0), 0);
      const missing = parts.filter((p) => p.amount === undefined).length;
      const marked = rows.every((r) => book.monthly?.[monthlyKey(r.id, month)]?.paid);
      // a transfer from the white card to this person near the date: the whole sum at once, or every part
      const key = personKey(rows[0]);
      const near = ops.filter((o) => o.amount < 0 && white.has(o.account) && recipientKey(o) === key && Math.abs(dayNumber(kyivDay(o.time)) - dayNumber(date)) <= PLAN_SLACK_DAYS);
      const sent = (sum: number | undefined) => sum !== undefined && sum > 0 && near.some((o) => -o.amount === sum);
      const byBank = !missing && (sent(total) || parts.every((p) => sent(p.amount)));
      return { name: rows[0].name, date, month, parts, total, missing, paid: marked || byBank, marked };
    })
    .sort((a, b) => a.date.localeCompare(b.date) || a.name.localeCompare(b.name, "uk"));
}

/** Payouts with a date from `from` to `to` (ISO, both included), across the months in between. */
export function payoutsBetween(book: Book, ops: Operation[], accounts: Account[], from: string, to: string): PersonPayout[] {
  const out: PersonPayout[] = [];
  for (let ym = ymOf(from); ym <= ymOf(to); ym++) {
    const month = `${Math.floor(ym / 12)}-${String((ym % 12) + 1).padStart(2, "0")}`;
    out.push(...teamMonth(book, ops, accounts, month).filter((p) => p.date >= from && p.date <= to));
  }
  return out;
}

/* ---------- «Сьогодні» ---------- */

export interface Today {
  date: string;
  /** clients who were to pay by today and have not, the longest wait first */
  owed: PeriodRow[];
  /** people to pay today (and the unpaid of the last days) */
  pay: PersonPayout[];
  /** payouts in the next days whose floating sum is not typed in */
  missing: PersonPayout[];
  /** due tomorrow: clients and people */
  tomorrow: { owed: PeriodRow[]; pay: PersonPayout[] };
}

export function today(book: Book, ops: Operation[], accounts: Account[], now: number): Today {
  const date = kyivDay(now);
  const tomorrow = addDays(date, 1);
  const periods = book.projects.flatMap((p) => periodsOf(book, ops, accounts, p, tomorrow)).filter((r) => !r.paid);
  const unpaid = payoutsBetween(book, ops, accounts, addDays(date, -PAYOUT_LOOKBACK_DAYS), addDays(date, VOLUME_AHEAD_DAYS)).filter((p) => !p.paid);
  return {
    date,
    owed: periods.filter((r) => r.due <= date).map((r) => ({ ...r, late: Math.max(0, dayNumber(date) - dayNumber(r.due)) })).sort((a, b) => b.late - a.late),
    pay: unpaid.filter((p) => p.date <= date),
    missing: unpaid.filter((p) => p.date > date && p.missing > 0),
    tomorrow: { owed: periods.filter((r) => r.due === tomorrow).map((r) => ({ ...r, late: 0 })), pay: unpaid.filter((p) => p.date === tomorrow) },
  };
}

/** Is this unpaid period to be reminded about today: the day after it was due, then every third day. */
export const remindOwed = (row: PeriodRow) => row.late >= 1 && (row.late - 1) % REMIND_EVERY_DAYS === 0;

/* ---------- the manager's cabinet ---------- */

export interface ManagerRow {
  row: string;
  /** the project's NAME (never its sum) */
  project?: string;
  floating: boolean;
  /** only of a floating row: what is typed in for this payout */
  amount?: number;
  stories?: number;
}
export interface ManagerView {
  people: { name: string; date: string; month: string; rows: ManagerRow[] }[];
}

/** The payout month a floating sum may be typed in for right now: this month's and the next one's. */
export function openMonths(now: number): string[] {
  const ym = ymOf(kyivDay(now));
  return [ym, ym + 1].map((n) => `${Math.floor(n / 12)}-${String((n % 12) + 1).padStart(2, "0")}`);
}

/**
 * What the project manager's cabinet gets, built field by field — nothing of the
 * book is passed through: each person's next payout, the names of her projects, and
 * for a floating row the sum and stories typed in. Fixed rates, client sums, payers,
 * payments and the plan's bank names stay with Sasha.
 */
export function managerView(book: Book, now: number): ManagerView {
  const date = kyivDay(now);
  const names = new Map(book.projects.map((p) => [p.id, p.name]));
  const seen = new Set<string>();
  const people: ManagerView["people"] = [];
  // the nearest payout of each person and day: today's or later
  for (const p of payoutsBetween(book, [], [], date, addDays(date, 62))) {
    const key = `${p.name}\n${p.parts.map((x) => x.row).join(",")}`;
    if (seen.has(key)) continue;
    seen.add(key);
    people.push({
      name: p.name,
      date: p.date,
      month: p.month,
      rows: p.parts.map((x) => ({
        row: x.row,
        ...(x.project && names.has(x.project) ? { project: names.get(x.project) } : {}),
        floating: x.floating,
        ...(x.floating && x.amount !== undefined ? { amount: x.amount } : {}),
        ...(x.floating && x.stories !== undefined ? { stories: x.stories } : {}),
      })),
    });
  }
  return { people };
}

/** May the manager type a sum into this row for this month: a floating row, an open month. */
export function managerMay(book: Book, row: string, month: string, now: number): boolean {
  return !!book.plan.find((r) => r.id === row)?.floating && openMonths(now).includes(month);
}

export type { Currency };
