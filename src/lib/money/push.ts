import { sendNotification } from "web-push";
import { z } from "zod";
import { cabinetStore, StoreConflictError } from "@/lib/cabinet/store";
import type { Account, Operation } from "./ledger";
import type { Book, Currency } from "./book";
import { kyivDay, REMIND_EVERY_DAYS, today } from "./chain";

/**
 * Push reminders of «Гроші». Three of them, no settings:
 *   - to Sasha: a client has not paid — the day after the due date, then not
 *     more often than every third day, until the period is marked paid;
 *   - to Sasha: on a payout day, ONE push per person — the total and the
 *     breakdown by project;
 *   - to the manager: a floating sum is not typed in two days before a payout.
 * Sent once a day at 11:00 Europe/Kyiv; nothing between 23:00 and 11:00.
 *
 * Subscriptions and «what was sent when» live in ONE record of the private
 * Blob store. A push carries money, so the manager's text is built here from
 * a name and a date only — no sum can ride along. Server-only.
 */

export const PUSH_KEY = "cabinet/push.json";
export type Role = "owner" | "manager";

const MAX_PER_ROLE = 10;
const FORGET_AFTER_DAYS = 60;
/** the push services of the browsers: nothing else is ever called from here */
const PUSH_HOSTS = [".googleapis.com", ".push.apple.com", ".mozilla.com", ".notify.windows.com"];

const endpoint = z
  .string()
  .max(1000)
  .refine((value) => {
    try {
      const url = new URL(value);
      return url.protocol === "https:" && PUSH_HOSTS.some((host) => url.hostname.endsWith(host));
    } catch {
      return false;
    }
  });
export const subscriptionSchema = z.object({
  endpoint,
  keys: z.object({ p256dh: z.string().min(1).max(200), auth: z.string().min(1).max(100) }),
});
export type Subscription = z.infer<typeof subscriptionSchema>;

const stateSchema = z.object({
  subs: z.array(subscriptionSchema.extend({ role: z.enum(["owner", "manager"]) })),
  /** reminder key → the Kyiv day it was last sent */
  sent: z.record(z.string(), z.string()),
});
type State = z.infer<typeof stateSchema>;

async function update(change: (state: State) => State | null): Promise<State> {
  for (let attempt = 0; attempt < 3; attempt++) {
    const stored = await cabinetStore().read(PUSH_KEY);
    const state = stored ? stateSchema.parse(JSON.parse(stored.text)) : { subs: [], sent: {} };
    const next = change(state);
    if (!next) return state;
    try {
      await cabinetStore().write(PUSH_KEY, JSON.stringify(next), stored?.etag);
      return next;
    } catch (error) {
      if (!(error instanceof StoreConflictError)) throw error;
    }
  }
  throw new StoreConflictError();
}

export async function subscribe(role: Role, sub: Subscription): Promise<void> {
  await update((state) => {
    const others = state.subs.filter((s) => s.endpoint !== sub.endpoint);
    const mine = [...others.filter((s) => s.role === role), { ...sub, role }].slice(-MAX_PER_ROLE);
    return { ...state, subs: [...others.filter((s) => s.role !== role), ...mine] };
  });
}

/** Only one's own subscription can be taken off. */
export async function unsubscribe(role: Role, endpointUrl: string): Promise<void> {
  await update((state) => ({ ...state, subs: state.subs.filter((s) => !(s.role === role && s.endpoint === endpointUrl)) }));
}

/** The manager's entry is closed: her phones stop getting pushes. */
export async function dropRole(role: Role): Promise<void> {
  await update((state) => (state.subs.some((s) => s.role === role) ? { ...state, subs: state.subs.filter((s) => s.role !== role) } : null));
}

/* ---------- what to say ---------- */

export interface Reminder {
  role: Role;
  /** the same key is never sent twice a day; an unpaid period — not more often than every third day */
  key: string;
  title: string;
  body: string;
  url: string;
}

const sum = (amount: number, currency: Currency = "UAH") => {
  const whole = Math.round(amount / 100).toLocaleString("uk-UA").replace(/ | /g, " ");
  return currency === "USD" ? `$${whole}` : `${whole} грн`;
};
const short = (iso: string) => `${iso.slice(8)}.${iso.slice(5, 7)}`;
const daysBetween = (later: string, earlier: string) => Math.round((Date.parse(later) - Date.parse(earlier)) / 86_400_000);

export const kyivHour = (now: number) => Number(new Date(now * 1000).toLocaleString("en-GB", { timeZone: "Europe/Kyiv", hour: "2-digit", hour12: false }));
/** Quiet from 23:00 to 11:00 Kyiv. */
export const quiet = (now: number) => kyivHour(now) < 11 || kyivHour(now) >= 23;

/** Today's reminders, given what was sent before. Pure. */
export function plan(book: Book, ops: Operation[], accounts: Account[], now: number, sent: Record<string, string>): Reminder[] {
  const t = today(book, ops, accounts, now);
  const names = new Map(book.projects.map((p) => [p.id, p.name]));
  const out: Reminder[] = [];

  for (const row of t.owed) {
    if (row.late < 1) continue;
    const key = `owed:${row.project.id}:${row.from}`;
    if (sent[key] && daysBetween(t.date, sent[key]) < REMIND_EVERY_DAYS) continue;
    out.push({
      role: "owner",
      key,
      title: `Не оплачено: ${row.project.client || row.project.name}`,
      body: `${sum(row.project.amount, row.project.currency)} · з ${short(row.from)} по ${short(row.to)}`,
      url: "/cabinet/groshi",
    });
  }

  for (const p of t.pay) {
    if (p.date !== t.date) continue;
    const key = `pay:${p.name}:${p.date}`;
    if (sent[key]) continue;
    const parts = p.parts.map((x) => `${names.get(x.project ?? "") ?? "Без проєкту"} — ${x.amount === undefined ? "сума не внесена" : sum(x.amount)}`);
    out.push({
      role: "owner",
      key,
      title: `Сьогодні виплата: ${p.name}`,
      body: `Разом ${sum(p.total)}${p.missing ? " + ?" : ""}${parts.length > 1 || p.missing ? ` · ${parts.join(", ")}` : ""}`,
      url: "/cabinet/groshi",
    });
  }

  for (const p of [...t.pay.filter((x) => x.date === t.date && x.missing > 0), ...t.missing]) {
    const key = `volume:${p.name}:${p.date}`;
    if (sent[key]) continue;
    out.push({
      role: "manager",
      key,
      title: `Внесіть суму: ${p.name}`,
      body: `Виплата ${short(p.date)}, сума за місяць ще не внесена`,
      url: "/cabinet/komanda",
    });
  }
  return out;
}

/* ---------- sending ---------- */

export type Send = (sub: Subscription, payload: string) => Promise<"ok" | "gone" | "failed">;

export const pushPublicKey = () => process.env.VAPID_PUBLIC_KEY?.trim() || undefined;

/** The real sender; undefined when the site has no VAPID keys. */
export function vapidSender(): Send | undefined {
  const publicKey = pushPublicKey();
  const privateKey = process.env.VAPID_PRIVATE_KEY?.trim();
  if (!publicKey || !privateKey) return undefined;
  return async (sub, payload) => {
    try {
      await sendNotification(sub, payload, { TTL: 12 * 60 * 60, urgency: "normal", vapidDetails: { subject: "https://shur-shur.com", publicKey, privateKey } });
      return "ok";
    } catch (error) {
      const status = (error as { statusCode?: number }).statusCode;
      return status === 404 || status === 410 ? "gone" : "failed";
    }
  };
}

export interface RunResult {
  skipped?: "quiet" | "nobody";
  sent: number;
  failed: number;
  gone: number;
}

/**
 * One reminder run. A reminder is marked as sent only when it reached at least
 * one phone — a failed morning is tried again by the next cron, and a role with
 * no phone yet misses nothing it would want later.
 */
export async function runReminders(now: number, send: Send, load: () => Promise<{ book: Book; ops: Operation[]; accounts: Account[] }>): Promise<RunResult> {
  const result: RunResult = { sent: 0, failed: 0, gone: 0 };
  if (quiet(now)) return { ...result, skipped: "quiet" };
  const state = await update(() => null);
  if (!state.subs.length) return { ...result, skipped: "nobody" };

  const { book, ops, accounts } = await load();
  const date = kyivDay(now);
  const delivered: string[] = [];
  const dead = new Set<string>();
  for (const reminder of plan(book, ops, accounts, now, state.sent)) {
    const payload = JSON.stringify({ title: reminder.title, body: reminder.body, url: reminder.url, tag: reminder.key });
    let reached = false;
    for (const sub of state.subs.filter((s) => s.role === reminder.role && !dead.has(s.endpoint))) {
      const outcome = await send({ endpoint: sub.endpoint, keys: sub.keys }, payload);
      if (outcome === "ok") reached = true;
      else if (outcome === "gone") dead.add(sub.endpoint);
      result[outcome === "ok" ? "sent" : outcome]++;
    }
    if (reached) delivered.push(reminder.key);
  }

  if (delivered.length || dead.size) {
    await update((fresh) => {
      const sent = Object.fromEntries(Object.entries(fresh.sent).filter(([, day]) => daysBetween(date, day) < FORGET_AFTER_DAYS));
      for (const key of delivered) sent[key] = date;
      return { subs: fresh.subs.filter((s) => !dead.has(s.endpoint)), sent };
    });
  }
  return result;
}
