import { randomBytes } from "node:crypto";
import { z } from "zod";
import { cabinetStore, StoreConflictError } from "@/lib/cabinet/store";
import { actionSchema, type Action } from "@/lib/money/book";

/**
 * The assistant's own private record (Blob, next to «Гроші», never public):
 *  - the day's request count — the daily ceiling in code (an Anthropic console
 *    limit is a soft alarm, not a hard cap);
 *  - what it wrote into «Гроші», each with the action that takes it back
 *    («Скасувати» sends only the id; the server applies the stored undo, never
 *    an action from the browser) — the journal Xero JAX and Ramp keep;
 *  - Sasha's requests for the site (feature or bug): number, text, state. The
 *    timer on ace-main takes the new ones (signed) to the conductor, the
 *    conductor marks them done the same way; the answer shows in her feed.
 * Server-only. Logs carry only counts and codes, never her words or sums.
 */

export const POMICHNYK_KEY = "cabinet/pomichnyk.json";
/** requests to Claude per Kyiv day; one message = one request, however many tool turns */
export const DAILY_LIMIT = Number(process.env.POMICHNYK_DAILY_LIMIT) || 60;
const KEEP_RECORDS = 300;
const KEEP_REQUESTS = 200;

const recordSchema = z.object({
  id: z.string(),
  at: z.number(),
  /** what the feed says under it, e.g. «Витрата 120 грн · Інше» */
  label: z.string().max(200),
  undo: z.array(actionSchema).max(5),
  undone: z.literal(true).optional(),
});
export type AssistantRecord = z.infer<typeof recordSchema>;

const requestSchema = z.object({
  n: z.number().int().min(1),
  at: z.number(),
  kind: z.enum(["feature", "bug"]),
  text: z.string().max(2000),
  /** new → sent (to the conductor) → done (with the conductor's answer) */
  state: z.enum(["new", "sent", "done"]),
  answer: z.string().max(1000).optional(),
});
export type SiteRequest = z.infer<typeof requestSchema>;

const stateSchema = z.object({
  day: z.string(),
  count: z.number().int().min(0),
  records: z.array(recordSchema),
  requests: z.array(requestSchema),
});
export type PomichnykState = z.infer<typeof stateSchema>;

const empty = (): PomichnykState => ({ day: "", count: 0, records: [], requests: [] });

export const kyivToday = (nowMs = Date.now()) => new Date(nowMs).toLocaleDateString("sv-SE", { timeZone: "Europe/Kyiv" });

export async function readState(): Promise<{ state: PomichnykState; etag: string | undefined }> {
  const stored = await cabinetStore().read(POMICHNYK_KEY);
  if (!stored) return { state: empty(), etag: undefined };
  const parsed = stateSchema.safeParse(JSON.parse(stored.text));
  // a broken record must not lock her out of the assistant: start clean, the book is elsewhere
  return { state: parsed.success ? parsed.data : empty(), etag: stored.etag };
}

/** Read → change → conditional write, again on a race. `change` may return a value alongside. */
export async function updateState<T>(change: (s: PomichnykState) => { state: PomichnykState; value: T }): Promise<T> {
  for (let attempt = 0; attempt < 4; attempt++) {
    const { state, etag } = await readState();
    const out = change(state);
    // Unchanged → no put. A put is an «advanced operation» (2 000 a month on Hobby); the
    // pickup timer writing an unchanged state every 5 min blocked the whole store (24.12.2026).
    if (out.state === state) return out.value;
    const next = { ...out.state, records: out.state.records.slice(-KEEP_RECORDS), requests: out.state.requests.slice(-KEEP_REQUESTS) };
    try {
      await cabinetStore().write(POMICHNYK_KEY, JSON.stringify(next), etag);
      return out.value;
    } catch (error) {
      if (!(error instanceof StoreConflictError)) throw error;
    }
  }
  throw new StoreConflictError();
}

/** One more request today, or false when the day's ceiling is reached. */
export const spendOne = (nowMs = Date.now()) =>
  updateState((s) => {
    const day = kyivToday(nowMs);
    const count = s.day === day ? s.count : 0;
    if (count >= DAILY_LIMIT) return { state: s, value: false };
    return { state: { ...s, day, count: count + 1 }, value: true };
  });

export const addRecord = (label: string, undo: Action[], nowMs = Date.now()) =>
  updateState((s) => {
    const record = { id: randomBytes(6).toString("base64url"), at: nowMs, label, undo };
    return { state: { ...s, records: [...s.records, record] }, value: record };
  });

/** Phone numbers out of a request before it leaves the site; sums, dates and short numbers stay. */
export function maskPhones(text: string): string {
  // a phone: optional +, then 10–13 digits possibly split by spaces, dashes, dots or brackets
  return text.replace(/\+?\(?\d[\d\s\-().]{8,18}\d/g, (m) => {
    const digits = m.replace(/\D/g, "");
    if (digits.length < 10 || digits.length > 13) return m;
    // a date like 17.12.2026 or 2026-12-17 is 8 digits — never here; «17.12.2026 15:00» has a colon
    if (/^\d{1,2}[.\-/]\d{1,2}[.\-/]\d{2,4}$/.test(m.trim())) return m;
    return "[телефон]";
  });
}

export const addRequest = (kind: SiteRequest["kind"], text: string, nowMs = Date.now()) =>
  updateState((s) => {
    const n = (s.requests.at(-1)?.n ?? 0) + 1;
    const request: SiteRequest = { n, at: nowMs, kind, text: maskPhones(text).slice(0, 2000), state: "new" };
    return { state: { ...s, requests: [...s.requests, request] }, value: request };
  });

/** For the timer on ace-main: the new requests, now marked «sent» (taken once). */
export const takeRequests = () =>
  updateState((s) => {
    const fresh = s.requests.filter((r) => r.state === "new");
    if (!fresh.length) return { state: s, value: fresh };
    return { state: { ...s, requests: s.requests.map((r) => (r.state === "new" ? { ...r, state: "sent" as const } : r)) }, value: fresh };
  });

/** The conductor's mark: «back» — not delivered, take again; «done» — with the answer she sees. */
export const markRequest = (n: number, to: "back" | "done", answer?: string) =>
  updateState((s) => {
    const known = s.requests.some((r) => r.n === n);
    const requests = s.requests.map((r) =>
      r.n !== n ? r : to === "back" ? { ...r, state: "new" as const } : { ...r, state: "done" as const, ...(answer ? { answer: maskPhones(answer).slice(0, 1000) } : {}) },
    );
    return { state: { ...s, requests }, value: known };
  });
