import { describe, it, expect } from "vitest";
import { MetaHttpReader, collect, freshness, EMPTY_OVER_LEDGER } from "../src/meta/insights.ts";
import { RETRY_DELAYS_MS } from "../src/meta/graph.ts";
import { memDb, NOW } from "./helpers.ts";

/* Сбор Meta при сбое самой Meta (14.12.2026): временная ошибка повторяется и
   останавливается; пустой ответ без ошибки не стирает уже собранные дни.
   Сеть поддельная, пауз настоящих нет. */

const ACCOUNT = { currency: "EUR", timezone_name: "Europe/Bucharest" };

function row(level: string, date: string, spend: string) {
  return {
    date_start: date,
    campaign_id: "111",
    campaign_name: "sv_fake",
    adset_id: level === "campaign" ? undefined : "222",
    adset_name: "sv_fake_set",
    ad_id: level === "ad" ? "333" : undefined,
    ad_name: "sv_fake_ad",
    spend,
    actions: [{ action_type: "lead", value: "2" }],
  };
}

type Reply = { status: number; body: unknown } | "network";
const DOWN: Reply = { status: 503, body: { error: { message: "Service temporarily unavailable", code: 2, is_transient: true } } };

/** Meta that answers normally, except that `fault` may override any call. */
function meta(opts: { fault?: (n: number, u: URL) => Reply | undefined; insights?: (level: string) => unknown[] } = {}) {
  const calls: { method: string; path: string }[] = [];
  const pauses: number[] = [];
  const fn = async (url: string, init?: RequestInit) => {
    const u = new URL(url);
    calls.push({ method: init?.method ?? "GET", path: u.pathname });
    const f = opts.fault?.(calls.length, u);
    if (f === "network") throw new TypeError("fetch failed: ECONNRESET");
    if (f) return new Response(JSON.stringify(f.body), { status: f.status });
    if (u.pathname.endsWith("/act_999")) return new Response(JSON.stringify(ACCOUNT));
    if (u.pathname.endsWith("/insights")) {
      const level = u.searchParams.get("level")!;
      // The first collect reads the whole account in chunks: answer only for the chunk that holds the day.
      const { since, until } = JSON.parse(u.searchParams.get("time_range")!) as { since: string; until: string };
      const data = (opts.insights ?? ((l) => [row(l, "2026-09-28", "10.50")]))(level) as { date_start: string }[];
      return new Response(JSON.stringify({ data: data.filter((r) => r.date_start >= since && r.date_start <= until) }));
    }
    return new Response(JSON.stringify({ data: [] }));
  };
  const reader = () =>
    new MetaHttpReader("tok", "999", fn as unknown as typeof fetch, {
      sleep: async (ms) => {
        pauses.push(ms);
      },
    });
  return { calls, pauses, reader };
}

const count = (db: ReturnType<typeof memDb>) => (db.prepare("SELECT COUNT(*) AS n FROM insights").get() as { n: number }).n;

describe("Meta read: retry on a transient failure", () => {
  const transient: [string, Reply][] = [
    ["HTTP 503 from Meta", DOWN],
    ["HTTP 500 without a body", { status: 500, body: {} }],
    ["network failure", "network"],
    ["code 1", { status: 400, body: { error: { message: "An unknown error occurred", code: 1 } } }],
    ["code 4 (app rate limit)", { status: 400, body: { error: { message: "Application request limit reached", code: 4 } } }],
    ["code 17 (user rate limit)", { status: 400, body: { error: { message: "User request limit reached", code: 17 } } }],
    ["is_transient flag", { status: 400, body: { error: { message: "Try again", code: 99, is_transient: true } } }],
  ];
  for (const [name, reply] of transient) {
    it(`${name}: two failures, then the collect succeeds`, async () => {
      const m = meta({ fault: (n) => (n <= 2 ? reply : undefined) });
      const db = memDb();
      const s = await collect(db, m.reader(), { now: NOW });
      expect(s).toMatchObject({ ok: true, rows: 3 });
      expect(m.pauses).toEqual([5_000, 20_000]);
      expect(m.calls.every((c) => c.method === "GET")).toBe(true);
    });
  }

  it("stops after three repeats: four requests, then a failed run", async () => {
    const m = meta({ fault: () => DOWN });
    const db = memDb();
    const s = await collect(db, m.reader(), { now: NOW });
    expect(s.ok).toBe(false);
    expect(s.error).toContain("temporarily unavailable");
    expect(m.pauses).toEqual([...RETRY_DELAYS_MS]);
    expect(m.pauses).toEqual([5_000, 20_000, 60_000]);
    expect(m.calls).toHaveLength(4);
    expect(freshness(db, "meta", NOW)).toMatchObject({ lastRunOk: false, lastOkAt: null });
  });

  it("a failure in the middle of the read (not the first call) is repeated too", async () => {
    const m = meta({ fault: (n) => (n === 3 ? DOWN : undefined) });
    const s = await collect(memDb(), m.reader(), { now: NOW });
    expect(s).toMatchObject({ ok: true, rows: 3 });
    expect(m.pauses).toEqual([5_000]);
  });

  it("a permanent error (bad token, code 190) is not repeated", async () => {
    const m = meta({ fault: () => ({ status: 400, body: { error: { message: "Invalid OAuth access token", code: 190 } } }) });
    const s = await collect(memDb(), m.reader(), { now: NOW });
    expect(s.ok).toBe(false);
    expect(m.pauses).toEqual([]);
    expect(m.calls).toHaveLength(1);
  });
});

describe("Meta collect: an empty answer never wipes the ledger", () => {
  it("0 rows on every level over a non-empty window: nothing deleted, run failed with the reason", async () => {
    const db = memDb();
    expect(await collect(db, meta().reader(), { now: NOW })).toMatchObject({ ok: true, rows: 3 });
    const before = db.prepare("SELECT * FROM insights ORDER BY level").all();
    const budgetsBefore = db.prepare("SELECT * FROM budgets").all();
    const later = new Date(NOW.getTime() + 24 * 3600_000);

    const s = await collect(db, meta({ insights: () => [] }).reader(), { now: later });
    expect(s.ok).toBe(false);
    expect(s.error).toContain(EMPTY_OVER_LEDGER);
    expect(db.prepare("SELECT * FROM insights ORDER BY level").all()).toEqual(before);
    expect(db.prepare("SELECT * FROM budgets").all()).toEqual(budgetsBefore);
    const run = db.prepare("SELECT ok, error FROM collector_runs ORDER BY id DESC LIMIT 1").get() as { ok: number; error: string };
    expect(run.ok).toBe(0);
    expect(run.error).toContain(EMPTY_OVER_LEDGER);
    // The last GOOD run is still the first one: the stale-data alert keeps counting from it.
    expect(freshness(db, "meta", later)).toMatchObject({ lastRunOk: false, lastOkAt: NOW.toISOString() });
  });

  it("an empty answer over an empty ledger is a normal run (new account, no delivery yet)", async () => {
    const db = memDb();
    expect(await collect(db, meta({ insights: () => [] }).reader(), { now: NOW })).toMatchObject({ ok: true, rows: 0 });
  });

  it("a normal collect still replaces the window: changed spend, vanished rows go", async () => {
    const db = memDb();
    await collect(db, meta().reader(), { now: NOW });
    const s = await collect(db, meta({ insights: (l) => (l === "campaign" ? [row(l, "2026-09-28", "12.00")] : []) }).reader(), { now: NOW });
    expect(s).toMatchObject({ ok: true, rows: 1 });
    expect(db.prepare("SELECT level, spend FROM insights").all()).toEqual([{ level: "campaign", spend: 12 }]);
    expect(count(db)).toBe(1);
  });
});
