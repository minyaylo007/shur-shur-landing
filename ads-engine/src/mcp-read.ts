import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import type { Db } from "./db.ts";
import { ANALYSIS_DIR, JUDGE_AFTER_SPEND, windowOf } from "./analysis.ts";
import { addDays } from "./time.ts";

/* Read-only counters for the owner's Duet connector (site: /api/mcp, src/lib/mcp).
   The site asks with a signed `{ mcp: "leads", days }` or `{ mcp: "ads" }` on the
   same POST /v1/leads (Caddy opens nothing else). The answer is counters and
   dates ONLY: every query below selects aggregates — no name, contact, message,
   handle or lead id can leave through here. */

export type McpQuery = { mcp: "leads"; days: number } | { mcp: "ads" };

export function parseMcpQuery(body: Record<string, unknown>): McpQuery | { error: string } {
  const extra = Object.keys(body).find((k) => k !== "mcp" && k !== "days");
  if (extra) return { error: extra.slice(0, 40) };
  if (body.mcp === "ads") return body.days === undefined ? { mcp: "ads" } : { error: "days" };
  if (body.mcp === "leads") {
    const d = body.days;
    if (typeof d !== "number" || !Number.isInteger(d) || d < 1 || d > 365) return { error: "days" };
    return { mcp: "leads", days: d };
  }
  return { error: "mcp" };
}

export function leadsSummary(db: Db, days: number, now: Date) {
  const today = now.toISOString().slice(0, 10);
  const since = addDays(today, -(days - 1));
  const clean = "is_spam = 0 AND is_duplicate = 0 AND substr(created_at, 1, 10) >= ?";
  const pairs = (sql: string) => Object.fromEntries((db.prepare(sql).all(since) as { k: string; n: number }[]).map((r) => [r.k, r.n]));
  const byStatus = pairs(`SELECT status AS k, COUNT(*) AS n FROM leads WHERE ${clean} GROUP BY status`);
  const byMarket = pairs(`SELECT market AS k, COUNT(*) AS n FROM leads WHERE ${clean} GROUP BY market`);
  const flags = db
    .prepare("SELECT SUM(is_spam) AS spam, SUM(is_duplicate) AS dup FROM leads WHERE substr(created_at, 1, 10) >= ?")
    .get(since) as { spam: number | null; dup: number | null };
  const byDay = db
    .prepare(`SELECT substr(created_at, 1, 10) AS date, COUNT(*) AS n FROM leads WHERE ${clean} GROUP BY 1 ORDER BY 1 DESC LIMIT 10`)
    .all(since) as { date: string; n: number }[];
  const last = db.prepare("SELECT MAX(created_at) AS at FROM leads WHERE is_spam = 0 AND is_duplicate = 0").get() as { at: string | null };
  const undelivered = db.prepare("SELECT COUNT(*) AS n FROM leads WHERE delivered_at IS NULL").get() as { n: number };
  return {
    since,
    until: today,
    leads: Object.values(byStatus).reduce((s, n) => s + n, 0),
    by_status: byStatus,
    by_market: byMarket,
    spam: flags.spam ?? 0,
    duplicates: flags.dup ?? 0,
    recent_days: byDay.map((d) => ({ date: d.date, leads: d.n })),
    last_lead_date: last.at ? last.at.slice(0, 10) : null,
    undelivered: undelivered.n,
  };
}

const r2 = (n: number) => Math.round(n * 100) / 100;

export function adsSummary(db: Db, metaMode: string, dataDir: string, now: Date) {
  const today = now.toISOString().slice(0, 10);
  const currencies = (db.prepare("SELECT DISTINCT currency FROM insights WHERE source = 'meta' AND mode = ?").all(metaMode) as { currency: string }[]).map(
    (r) => r.currency,
  );
  const window = (days: number) => {
    const w = windowOf(db, metaMode, addDays(today, -days), today, JUDGE_AFTER_SPEND);
    return {
      since: w.since,
      spend: r2(w.spend),
      clicks: w.clicks,
      conversations: w.conversations,
      cost_per_conversation: w.cost_per_conversation,
      site_leads: w.site_leads,
      clients: w.clients,
      campaigns: w.campaigns
        .filter((c) => c.spend > 0 || c.conversations > 0)
        .slice(0, 8)
        .map((c) => ({ campaign: c.campaign, status: c.status, spend: c.spend, conversations: c.conversations, site_leads: c.site_leads })),
    };
  };
  const dir = join(dataDir, ANALYSIS_DIR);
  const files = existsSync(dir) ? readdirSync(dir).filter((f) => /^\d{4}-\d{2}-\d{2}\.json$/.test(f)).sort() : [];
  return {
    test_data: metaMode !== "live",
    currency: currencies.length === 1 ? currencies[0] : currencies.length ? currencies.join(",") : null,
    last_analysis_date: files.length ? files[files.length - 1].slice(0, 10) : null,
    d1: window(1),
    d7: window(7),
    d30: window(30),
  };
}
