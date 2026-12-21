import { z } from "zod";
import { buildSha } from "@/lib/build";
import { cabinetStore, SNAPSHOT_KEY } from "@/lib/cabinet/store";
import { askLedger } from "@/lib/ledger";
import { everything, ledgerPlan, projectsOf } from "@/lib/money/book";
import { classify, summarize, type Category } from "@/lib/money/ledger";
import { loadBank } from "@/lib/money/mono";
import { readBook } from "@/lib/money/store";
import { maskPhones, readState } from "@/lib/pomichnyk/state";

/**
 * The owner's Duet connector, first wave: READ ONLY (fleet standard
 * P-2026-12-21-01). Six tools answer the weekly questions — money, leads, ads,
 * the site, Sasha's requests. Answers are short Russian summaries plus the same
 * numbers as `structured`. No names of people, no phones, no bank descriptions,
 * no counterparties, no lead fields: money rows carry date, sum, category and
 * HER project names; leads and ads are counters from the ledger. A source that
 * is down answers «недоступно: <причина>», never throws.
 */

export interface ToolResult {
  text: string;
  structured?: Record<string, unknown>;
  ok: boolean;
}

const month = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/);

const inputs = {
  money_summary: z.strictObject({ period: month.optional() }),
  money_recent: z.strictObject({ limit: z.number().int().min(1).max(20).optional() }),
  leads_summary: z.strictObject({ days: z.number().int().min(1).max(365).optional() }),
  ads_summary: z.strictObject({}),
  site_status: z.strictObject({}),
  assistant_requests: z.strictObject({ limit: z.number().int().min(1).max(20).optional() }),
};
export type ToolName = keyof typeof inputs;

export const TOOLS: { name: ToolName; title: string; description: string; inputSchema: Record<string, unknown> }[] = [
  {
    name: "money_summary",
    title: "Гроші: итог месяца",
    description: "«Гроші» Саши за месяц: пришло, ушло (по категориям), отложить на налоги, осталось, сколько операций не разобрано. Суммы в гривнах.",
    inputSchema: { type: "object", properties: { period: { type: "string", description: "месяц YYYY-MM; без него — текущий (Киев)" } }, additionalProperties: false },
  },
  {
    name: "money_recent",
    title: "Гроші: последние записи",
    description: "Последние движения денег: дата, сумма, категория, проект. Без получателей и комментариев.",
    inputSchema: { type: "object", properties: { limit: { type: "integer", minimum: 1, maximum: 20, description: "сколько записей, по умолчанию 10" } }, additionalProperties: false },
  },
  {
    name: "leads_summary",
    title: "Заявки с сайта",
    description: "Заявки с сайта за N дней: сколько, по статусам и рынкам, по последним дням, дата последней, сколько не доставлено в Telegram. Без имён, телефонов и текстов.",
    inputSchema: { type: "object", properties: { days: { type: "integer", minimum: 1, maximum: 365, description: "за сколько дней, по умолчанию 30" } }, additionalProperties: false },
  },
  {
    name: "ads_summary",
    title: "Реклама Meta",
    description: "Реклама за 1, 7 и 30 дней: расход, клики, переписки, цена переписки, заявки с сайта, клиенты; главные кампании за 7 дней; дата последнего ежедневного разбора.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "site_status",
    title: "Состояние сайта",
    description: "Что выкачено на shur-shur.com (коммит, когда собрано), доступен ли журнал заявок и сколько заявок ждёт доставки, когда кабинет последний раз получил статистику.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "assistant_requests",
    title: "Просьбы Саши из «Помічника»",
    description: "Просьбы Саши по сайту из «Помічника»: номер, вид (доработка/ошибка), статус, дата, первые 80 знаков (телефоны скрыты).",
    inputSchema: { type: "object", properties: { limit: { type: "integer", minimum: 1, maximum: 20, description: "сколько последних, по умолчанию 10" } }, additionalProperties: false },
  },
];

export const TOOL_NAMES = TOOLS.map((t) => t.name);

const kyivDate = (ms: number) => new Date(ms).toLocaleDateString("sv-SE", { timeZone: "Europe/Kyiv" });
const uah = (kop: number) => `${Math.round(kop / 100).toLocaleString("ru-RU")} грн`;
const hr = (kop: number) => Math.round(kop / 100);
const down = (reason: string): ToolResult => ({ text: `недоступно: ${reason}`, ok: false });

const CATEGORY: Record<Category, string> = {
  income: "приход",
  self: "на свою карту",
  team: "команда",
  taxes: "налоги",
  ads: "реклама",
  other: "другое",
  dividends: "на себя",
  sort: "не разобрано",
  skip: "не учитывается",
};

async function money() {
  const { book } = await readBook();
  const bank = await loadBank().catch(() => ({ status: "off" as const }));
  const bankState = bank.status === "off" ? "банк не подключён — только внесённое вручную" : bank.status === "stale" ? "банк: последняя сохранённая выписка" : "банк: свежая выписка";
  const { ops, accounts } = everything(book, bank.status === "off" ? [] : bank.ops, bank.status === "off" ? [] : bank.accounts);
  return { book, ops, accounts, bankState };
}

async function moneySummary(p: z.infer<typeof inputs.money_summary>): Promise<ToolResult> {
  const period = p.period ?? kyivDate(Date.now()).slice(0, 7);
  let m: ReturnType<typeof summarize>;
  let bankState: string;
  try {
    const x = await money();
    m = summarize(x.ops, x.accounts, x.book.rules, period, ledgerPlan(x.book));
    bankState = x.bankState;
  } catch (error) {
    return down(`«Гроші» не прочитались (${error instanceof Error ? error.name : "unknown"})`);
  }
  const structured = {
    period,
    came_in_uah: hr(m.income),
    came_in_usd: hr(m.incomeUsd),
    went_out_uah: hr(m.spent),
    by_category_uah: { team: hr(m.by.team), taxes: hr(m.by.taxes), ads: hr(m.by.ads), other: hr(m.by.other), unsorted: hr(m.spent - m.by.team - m.by.taxes - m.by.ads - m.by.other) },
    on_herself_uah: hr(m.self + m.dividends),
    taxes_to_put_aside_uah: hr(m.tax.setAside),
    left_uah: hr(m.left),
    not_sorted: m.toSort.length,
  };
  const text = [
    `«Гроші» за ${period} (${bankState}).`,
    `Пришло: ${uah(m.income)}${m.incomeUsd ? ` и $${hr(m.incomeUsd)}` : ""}.`,
    `Ушло: ${uah(m.spent)} — команда ${uah(m.by.team)}, налоги ${uah(m.by.taxes)}, реклама ${uah(m.by.ads)}, другое ${uah(m.by.other)}${m.toSort.length ? `, не разобрано ${m.toSort.length} опер.` : ""}.`,
    `Отложить на налоги: ${uah(m.tax.setAside)}. Осталось: ${uah(m.left)}. Саша взяла себе: ${uah(m.self + m.dividends)}.`,
  ].join("\n");
  return { text, structured, ok: true };
}

async function moneyRecent(p: z.infer<typeof inputs.money_recent>): Promise<ToolResult> {
  const limit = p.limit ?? 10;
  let rows: { date: string; amount_uah: number; currency: string; category: string; projects: string[] }[];
  try {
    const { book, ops, accounts } = await money();
    const plan = ledgerPlan(book);
    const projects = projectsOf(book);
    const names = new Map(book.projects.map((x) => [x.id, x.name]));
    rows = ops
      .map((op) => ({ op, c: classify(op, accounts, book.rules, plan) }))
      .filter((x) => x.c !== "skip")
      .sort((a, b) => b.op.time - a.op.time)
      .slice(0, limit)
      .map(({ op, c }) => ({
        date: kyivDate(op.time * 1000),
        amount_uah: hr(op.amount),
        currency: accounts.find((a) => a.id === op.account)?.currency ?? "UAH",
        category: CATEGORY[c],
        // her project names (ids → names); never the payer, the description or the counterparty
        projects: c === "income" ? projects(op).map((id) => names.get(id) ?? "").filter(Boolean) : [],
      }));
  } catch (error) {
    return down(`«Гроші» не прочитались (${error instanceof Error ? error.name : "unknown"})`);
  }
  if (!rows.length) return { text: "В «Гроші» пока нет записей.", structured: { rows: [] }, ok: true };
  const text = rows
    .map((r) => `${r.date} · ${r.amount_uah > 0 ? "+" : ""}${r.amount_uah.toLocaleString("ru-RU")} ${r.currency === "USD" ? "$" : "грн"} · ${r.category}${r.projects.length ? ` · ${r.projects.join(", ")}` : ""}`)
    .join("\n");
  return { text, structured: { rows }, ok: true };
}

interface LeadsData {
  since: string;
  until: string;
  leads: number;
  by_status: Record<string, number>;
  by_market: Record<string, number>;
  spam: number;
  duplicates: number;
  recent_days: { date: string; leads: number }[];
  last_lead_date: string | null;
  undelivered: number;
}

const STATUS: Record<string, string> = { new: "новые", contacted: "на связи", qualified: "квалиф.", proposal: "предложение", won: "сделка", lost: "отказ" };
const pairs = (o: Record<string, number>, words: Record<string, string> = {}) =>
  Object.entries(o)
    .map(([k, n]) => `${words[k] ?? k} ${n}`)
    .join(", ") || "—";

async function leadsSummary(p: z.infer<typeof inputs.leads_summary>): Promise<ToolResult> {
  const days = p.days ?? 30;
  const answer = await askLedger({ mcp: "leads", days });
  if (!answer.ok) return down(answer.reason);
  const d = answer.data as LeadsData;
  const structured = {
    since: d.since,
    until: d.until,
    leads: d.leads,
    by_status: d.by_status,
    by_market: d.by_market,
    spam: d.spam,
    duplicates: d.duplicates,
    recent_days: d.recent_days,
    last_lead_date: d.last_lead_date,
    undelivered: d.undelivered,
  };
  const text = [
    `Заявки с сайта ${d.since} — ${d.until}: ${d.leads} (без спама ${d.spam} и дублей ${d.duplicates}).`,
    `По статусам: ${pairs(d.by_status, STATUS)}. По рынкам: ${pairs(d.by_market)}.`,
    `По дням: ${d.recent_days.map((x) => `${x.date} — ${x.leads}`).join("; ") || "—"}.`,
    `Последняя заявка: ${d.last_lead_date ?? "ещё не было"}. Не доставлено в Telegram: ${d.undelivered}.`,
  ].join("\n");
  return { text, structured, ok: true };
}

interface AdsWindow {
  since: string;
  spend: number;
  clicks: number;
  conversations: number;
  cost_per_conversation: number | null;
  site_leads: number;
  clients: number;
  campaigns: { campaign: string; status: string | null; spend: number; conversations: number; site_leads: number }[];
}
interface AdsData {
  test_data: boolean;
  currency: string | null;
  last_analysis_date: string | null;
  d1: AdsWindow;
  d7: AdsWindow;
  d30: AdsWindow;
}

const PHONE_OR_EMAIL = /\+\s*\d(?:[\s().-]*\d){7,}|\d{10,}|[^\s@]+@[^\s@]+\.[a-z]{2,}/gi;

async function adsSummary(): Promise<ToolResult> {
  const answer = await askLedger({ mcp: "ads" });
  if (!answer.ok) return down(answer.reason);
  const d = answer.data as AdsData;
  const cur = d.currency ?? "";
  const line = (label: string, w: AdsWindow) =>
    `${label}: расход ${w.spend} ${cur}, клики ${w.clicks}, переписки ${w.conversations}${w.cost_per_conversation !== null ? ` (по ${w.cost_per_conversation} ${cur})` : ""}, заявки с сайта ${w.site_leads}, клиенты ${w.clients}.`;
  const camps = d.d7.campaigns.map((c) => ({ ...c, campaign: c.campaign.replace(PHONE_OR_EMAIL, "[скрыто]") }));
  const text = [
    d.test_data ? "⚠️ Meta не подключена — цифры учебные, не настоящие." : null,
    line("Вчера–сегодня", d.d1),
    line("7 дней", d.d7),
    line("30 дней", d.d30),
    camps.length ? `Кампании за 7 дней: ${camps.map((c) => `${c.campaign} — ${c.spend} ${cur}, переписок ${c.conversations}`).join("; ")}.` : "За 7 дней кампании ничего не тратили.",
    `Последний ежедневный разбор: ${d.last_analysis_date ?? "ещё не было"}.`,
  ]
    .filter(Boolean)
    .join("\n");
  const window = (w: AdsWindow) => ({ since: w.since, spend: w.spend, clicks: w.clicks, conversations: w.conversations, cost_per_conversation: w.cost_per_conversation, site_leads: w.site_leads, clients: w.clients });
  return {
    text,
    structured: { test_data: d.test_data, currency: d.currency, last_analysis_date: d.last_analysis_date, d1: window(d.d1), d7: window(d.d7), d30: window(d.d30), campaigns_7d: camps },
    ok: true,
  };
}

async function siteStatus(): Promise<ToolResult> {
  const builtAt = process.env.SHUR_BUILT_AT || null;
  const [ledger, snapshot] = await Promise.all([
    askLedger({ mcp: "leads", days: 1 }),
    cabinetStore()
      .read(SNAPSHOT_KEY)
      .then((s) => (s ? ((JSON.parse(s.text) as { generated_at?: string }).generated_at ?? null) : null))
      .catch(() => "error" as const),
  ]);
  const undelivered = ledger.ok ? (ledger.data as LeadsData).undelivered : null;
  const structured = {
    build_sha: buildSha || null,
    built_at: builtAt,
    environment: process.env.VERCEL_ENV ?? null,
    ledger_ok: ledger.ok,
    undelivered_leads: undelivered,
    cabinet_stats_at: snapshot === "error" ? null : snapshot,
  };
  const text = [
    `Сайт отвечает. Выкачен коммит ${buildSha ? buildSha.slice(0, 7) : "не помечен"}${builtAt ? `, собран ${builtAt.slice(0, 16).replace("T", " ")} UTC` : ""}.`,
    ledger.ok ? `Журнал заявок доступен, ждут доставки в Telegram: ${undelivered}.` : `Журнал заявок: недоступно: ${ledger.reason}.`,
    snapshot === "error" ? "Статистика кабинета: недоступно: хранилище не ответило." : `Статистика кабинета обновлена: ${snapshot ? snapshot.slice(0, 16).replace("T", " ") : "ещё не приходила"}.`,
  ].join("\n");
  return { text, structured, ok: true };
}

const REQUEST_STATE: Record<string, string> = { new: "новая", sent: "передана дирижёру", done: "сделано" };

async function assistantRequests(p: z.infer<typeof inputs.assistant_requests>): Promise<ToolResult> {
  let requests: Awaited<ReturnType<typeof readState>>["state"]["requests"];
  try {
    requests = (await readState()).state.requests;
  } catch (error) {
    return down(`«Помічник» не прочитался (${error instanceof Error ? error.name : "unknown"})`);
  }
  const rows = requests
    .slice(-(p.limit ?? 10))
    .reverse()
    .map((r) => ({ n: r.n, kind: r.kind === "bug" ? "ошибка" : "доработка", state: REQUEST_STATE[r.state] ?? r.state, date: kyivDate(r.at), text: maskPhones(r.text).replace(/\s+/g, " ").slice(0, 80) }));
  if (!rows.length) return { text: "Просьб из «Помічника» пока нет.", structured: { requests: [] }, ok: true };
  return { text: rows.map((r) => `№${r.n} · ${r.date} · ${r.kind} · ${r.state} · ${r.text}`).join("\n"), structured: { requests: rows }, ok: true };
}

export async function runTool(name: string, args: unknown): Promise<ToolResult> {
  if (!(name in inputs)) return { text: `нет такого инструмента: ${name.slice(0, 40)}`, ok: false };
  const parsed = inputs[name as ToolName].safeParse(args ?? {});
  if (!parsed.success) return { text: `неверные аргументы: ${parsed.error.issues.map((i) => i.path.join(".") || "(корень)").join(", ")}`, ok: false };
  switch (name as ToolName) {
    case "money_summary":
      return moneySummary(parsed.data as z.infer<typeof inputs.money_summary>);
    case "money_recent":
      return moneyRecent(parsed.data as z.infer<typeof inputs.money_recent>);
    case "leads_summary":
      return leadsSummary(parsed.data as z.infer<typeof inputs.leads_summary>);
    case "ads_summary":
      return adsSummary();
    case "site_status":
      return siteStatus();
    case "assistant_requests":
      return assistantRequests(parsed.data as z.infer<typeof inputs.assistant_requests>);
  }
}

