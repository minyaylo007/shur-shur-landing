import { z } from "zod";
import { apply, BookError, everything, ledgerPlan, projectsMonth, type Action, type Book } from "@/lib/money/book";
import { teamMonth, today } from "@/lib/money/chain";
import { SPENDS, summarize, type Account, type Operation } from "@/lib/money/ledger";
import { newId, readBook, updateBook } from "@/lib/money/store";
import { addRecord, addRequest, kyivToday, readState, updateState, type AssistantRecord } from "./state";

/**
 * What the assistant may do, as tools over Sasha's ONE «Гроші» record
 * (lib/money/book `apply` — the same actions the page sends, so every rule of
 * the book holds here too). Each write is saved at once — no «Так?» (owner,
 * 17.12) — and leaves a record with the action that takes it back; the feed
 * shows «Скасувати» under it. Reads answer from the same book. The model never
 * gets ids to invent: it names things, the code finds them.
 */

export const SPEND_WORD: Record<(typeof SPENDS)[number], string> = {
  team: "Команда",
  taxes: "Податки",
  ads: "Реклама",
  other: "Інше",
  dividends: "Дивіденди, на себе",
};

const hryvnias = z.number().positive().max(100_000_000);
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const isoMonth = z.string().regex(/^\d{4}-\d{2}$/);
const label = z.string().trim().min(1).max(80);

const inputs = {
  add_spend: z.object({ amount: hryvnias, category: z.enum(SPENDS), date: isoDate.optional() }),
  add_income: z.object({
    amount: hryvnias,
    currency: z.enum(["UAH", "USD"]).default("UAH"),
    project: label.optional(),
    other: z.boolean().optional(),
    cash: z.boolean().optional(),
    date: isoDate.optional(),
  }),
  save_project: z.object({ name: label, amount: z.number().min(0).max(100_000_000), currency: z.enum(["UAH", "USD"]).default("UAH"), pay_day: z.number().int().min(1).max(31).optional(), client: label.optional() }),
  mark_payout: z.object({ person: label, month: isoMonth.optional(), paid: z.boolean().default(true) }),
  save_person: z.object({ name: label, amount: z.number().min(0).max(100_000_000), day: z.number().int().min(1).max(31), project: label.optional(), floating: z.boolean().optional() }),
  month_summary: z.object({ month: isoMonth.optional() }),
  projects_status: z.object({ month: isoMonth.optional() }),
  team_payouts: z.object({ month: isoMonth.optional() }),
  today_list: z.object({}),
  request_change: z.object({ kind: z.enum(["feature", "bug"]), text: z.string().trim().min(3).max(2000) }),
};
export type ToolName = keyof typeof inputs;

/** The tool list as the Messages API takes it. Descriptions in English; she talks to the model, not to these. */
export const TOOLS = [
  {
    name: "add_spend",
    description: "Record money that LEFT the business, in hryvnias (кава, оренда, реклама, податок, «на себе»). Saved immediately, Sasha can undo it.",
    input_schema: {
      type: "object",
      properties: {
        amount: { type: "number", description: "hryvnias, e.g. 120 or 1500.50" },
        category: { type: "string", enum: SPENDS, description: "team — paid to a team member; taxes; ads — advertising; other — everything else (coffee, rent, services); dividends — taken for herself" },
        date: { type: "string", description: "YYYY-MM-DD; omit for today" },
      },
      required: ["amount", "category"],
    },
  },
  {
    name: "add_income",
    description: "Record money that CAME IN (a client paid). Name the project as Sasha says it; an unknown name creates the project. other=true — income for no project. Saved immediately, undoable.",
    input_schema: {
      type: "object",
      properties: {
        amount: { type: "number" },
        currency: { type: "string", enum: ["UAH", "USD"] },
        project: { type: "string", description: "the project or client name as she said it" },
        other: { type: "boolean", description: "income not for any project" },
        cash: { type: "boolean", description: "paid in cash" },
        date: { type: "string", description: "YYYY-MM-DD; omit for today" },
      },
      required: ["amount"],
    },
  },
  {
    name: "save_project",
    description: "Add a client project, or change the monthly sum / pay day of an existing one (found by name).",
    input_schema: {
      type: "object",
      properties: {
        name: { type: "string" },
        amount: { type: "number", description: "monthly sum the client pays" },
        currency: { type: "string", enum: ["UAH", "USD"] },
        pay_day: { type: "integer", description: "day of month the client pays, if she said it" },
        client: { type: "string", description: "who pays, if different from the project name" },
      },
      required: ["name", "amount"],
    },
  },
  {
    name: "mark_payout",
    description: "Mark a team member's payout of a month as paid (or not paid with paid=false). The person is found by name.",
    input_schema: {
      type: "object",
      properties: { person: { type: "string" }, month: { type: "string", description: "YYYY-MM; omit for the current month" }, paid: { type: "boolean" } },
      required: ["person"],
    },
  },
  {
    name: "save_person",
    description: "Add a team member with one monthly rate, or change the single rate of an existing one. floating=true — the sum differs every month.",
    input_schema: {
      type: "object",
      properties: {
        name: { type: "string" },
        amount: { type: "number", description: "hryvnias per month; 0 with floating" },
        day: { type: "integer", description: "day of month she is paid" },
        project: { type: "string", description: "project this rate is for, if any" },
        floating: { type: "boolean" },
      },
      required: ["name", "amount", "day"],
    },
  },
  { name: "month_summary", description: "Came in / went out by category / left, for a month.", input_schema: { type: "object", properties: { month: { type: "string", description: "YYYY-MM; omit for the current month" } } } },
  { name: "projects_status", description: "Which projects paid this month and which did not.", input_schema: { type: "object", properties: { month: { type: "string" } } } },
  { name: "team_payouts", description: "Team payouts of a month: who, when, how much, paid or not.", input_schema: { type: "object", properties: { month: { type: "string" } } } },
  { name: "today_list", description: "What is due today and tomorrow: clients who owe, people to pay.", input_schema: { type: "object", properties: {} } },
  {
    name: "request_change",
    description: "Sasha asks to change, add or fix something in the site or this app (not money data). Writes a numbered request for the developer. Use it whenever she asks for a feature or reports something broken.",
    input_schema: {
      type: "object",
      properties: { kind: { type: "string", enum: ["feature", "bug"] }, text: { type: "string", description: "her request, in her words, complete" } },
      required: ["kind", "text"],
    },
  },
] as const;

export interface ToolContext {
  nowMs: number;
  bankOps: Operation[];
  bankAccounts: Account[];
}
export interface ToolOutcome {
  /** what goes back to the model */
  content: string;
  isError?: boolean;
  /** a write: shown in the feed with «Скасувати» */
  record?: Pick<AssistantRecord, "id" | "label">;
  /** a site request: shown as «прийнято» */
  request?: { n: number };
}

const minor = (hrn: number) => Math.round(hrn * 100);
const grn = (kop: number) => `${Math.round(kop / 100).toLocaleString("uk-UA")} грн`;
const cash = (kop: number, currency: "UAH" | "USD") => (currency === "USD" ? `$${Math.round(kop / 100).toLocaleString("uk-UA")}` : grn(kop));
const norm = (s: string) => s.toLocaleLowerCase("uk").replace(/[«»\u0022\u0027’ʼ]/g, "").replace(/\s+/g, " ").trim();

/** One thing by the name she said: exact, else the only one that starts with or contains it. */
export function findByName<T>(items: T[], said: string, nameOf: (t: T) => string[]): { found?: T; many?: string[] } {
  const want = norm(said);
  const names = (t: T) => nameOf(t).filter(Boolean).map(norm);
  const exact = items.filter((t) => names(t).includes(want));
  if (exact.length === 1) return { found: exact[0] };
  const near = items.filter((t) => names(t).some((n) => n.startsWith(want) || n.includes(want) || want.includes(n)));
  if (near.length === 1) return { found: near[0] };
  if (near.length > 1) return { many: near.map((t) => nameOf(t)[0]) };
  return {};
}

const people = (book: Book) => [...new Set(book.plan.map((r) => r.name))];

/** Apply one action to the book and keep what takes it back; `undoOf` sees the book before and after. */
async function write(action: Action, undoOf: (before: Book, after: Book) => Action[], labelText: string, nowMs: number): Promise<ToolOutcome> {
  let undo: Action[] = [];
  await updateBook((before) => {
    const after = apply(before, action, newId);
    undo = undoOf(before, after);
    return after;
  });
  const record = await addRecord(labelText, undo, nowMs);
  return { content: `saved: ${labelText}`, record: { id: record.id, label: record.label } };
}

const fail = (content: string): ToolOutcome => ({ content, isError: true });

export async function runTool(name: string, raw: unknown, ctx: ToolContext): Promise<ToolOutcome> {
  if (!(name in inputs)) return fail("unknown tool");
  const parsed = inputs[name as ToolName].safeParse(raw ?? {});
  if (!parsed.success) return fail(`bad input: ${parsed.error.issues.map((i) => i.path.join(".") || i.message).join(", ")}`);
  const day = kyivToday(ctx.nowMs);
  try {
    switch (name as ToolName) {
      case "add_spend": {
        const p = parsed.data as z.infer<typeof inputs.add_spend>;
        const entry = { date: p.date ?? day, amount: minor(p.amount), currency: "UAH" as const, projects: [], cash: false, spend: p.category };
        return await write({ type: "entry.add", entry }, (b, a) => newEntryUndo(b, a), `Витрата ${grn(entry.amount)} · ${SPEND_WORD[p.category]}`, ctx.nowMs);
      }
      case "add_income": {
        const p = parsed.data as z.infer<typeof inputs.add_income>;
        const { book } = await readBook();
        const entry = { date: p.date ?? day, amount: minor(p.amount), currency: p.currency, projects: [] as string[], cash: !!p.cash };
        let action: Action;
        let where: string;
        if (p.other || !p.project) {
          action = { type: "entry.add", entry, other: true };
          where = "Інше";
        } else {
          const { found, many } = findByName(book.projects, p.project, (x) => [x.name, x.client ?? ""]);
          if (many) return fail(`several projects match: ${many.join("; ")} — ask which one`);
          if (found) {
            action = { type: "entry.add", entry: { ...entry, projects: [found.id] } };
            where = found.name;
          } else {
            action = { type: "entry.add", entry, create: { name: p.project } };
            where = `${p.project} (новий проєкт)`;
          }
        }
        return await write(action, (b, a) => newEntryUndo(b, a), `Прихід ${cash(entry.amount, p.currency)} · ${where}${p.cash ? " · готівка" : ""}`, ctx.nowMs);
      }
      case "save_project": {
        const p = parsed.data as z.infer<typeof inputs.save_project>;
        const { book } = await readBook();
        const { found, many } = findByName(book.projects, p.name, (x) => [x.name, x.client ?? ""]);
        if (many) return fail(`several projects match: ${many.join("; ")} — ask which one`);
        if (found) {
          const project = { ...found, amount: minor(p.amount), currency: p.currency, ...(p.pay_day ? { payDay: p.pay_day, noDay: undefined } : {}), ...(p.client ? { client: p.client } : {}) };
          return await write({ type: "project.save", project }, () => [{ type: "project.save", project: found }], `Проєкт ${found.name}: ${cash(project.amount, p.currency)} на місяць`, ctx.nowMs);
        }
        const project = { name: p.name, amount: minor(p.amount), currency: p.currency, ...(p.pay_day ? { payDay: p.pay_day } : { noDay: true as const }), ...(p.client ? { client: p.client } : {}) };
        return await write(
          { type: "project.save", project },
          (b, a) => a.projects.filter((x) => !b.projects.some((y) => y.id === x.id)).map((x) => ({ type: "project.remove", id: x.id })),
          `Новий проєкт ${p.name}: ${cash(project.amount, p.currency)} на місяць`,
          ctx.nowMs,
        );
      }
      case "mark_payout": {
        const p = parsed.data as z.infer<typeof inputs.mark_payout>;
        const { book } = await readBook();
        const { found, many } = findByName(people(book), p.person, (x) => [x]);
        if (many) return fail(`several people match: ${many.join("; ")} — ask which one`);
        if (!found) return fail(`no such person in the team; the team is: ${people(book).join("; ") || "empty"}`);
        const rows = book.plan.filter((r) => r.name === found).map((r) => r.id);
        const month = p.month ?? day.slice(0, 7);
        const was = (b: Book) => rows.map((r) => ({ row: r, paid: !!b.monthly?.[`${r}:${month}`]?.paid }));
        return await write(
          { type: "payout.mark", rows, month, paid: p.paid },
          (b) => was(b).map(({ row, paid }) => ({ type: "payout.mark", rows: [row], month, paid })),
          `${found}: ${p.paid ? "виплачено" : "не виплачено"} за ${month}`,
          ctx.nowMs,
        );
      }
      case "save_person": {
        const p = parsed.data as z.infer<typeof inputs.save_person>;
        const { book } = await readBook();
        let project: string | undefined;
        if (p.project) {
          const hit = findByName(book.projects, p.project, (x) => [x.name, x.client ?? ""]);
          if (!hit.found) return fail(hit.many ? `several projects match: ${hit.many.join("; ")}` : "no such project");
          project = hit.found.id;
        }
        const { found, many } = findByName(people(book), p.name, (x) => [x]);
        if (many) return fail(`several people match: ${many.join("; ")} — ask which one`);
        const floating = !!p.floating || p.amount === 0;
        const rate = { amount: floating ? 0 : minor(p.amount), ...(project ? { project } : {}), ...(floating ? { floating: true } : {}) };
        if (found) {
          const rows = book.plan.filter((r) => r.name === found);
          if (rows.length !== 1) return fail("this person has several rates — Sasha should change them on the «Команда» tab");
          const old = rows[0];
          const person = { name: found, recipient: old.recipient, day: p.day, rates: [{ id: old.id, ...rate }] };
          const back = { name: found, recipient: old.recipient, day: old.day, rates: [{ id: old.id, amount: old.amount, ...(old.project ? { project: old.project } : {}), ...(old.floating ? { floating: true } : {}) }] };
          return await write({ type: "team.save", person }, () => [{ type: "team.save", person: back }], `${found}: ${floating ? "сума щомісяця інша" : grn(rate.amount)}, ${p.day}-го`, ctx.nowMs);
        }
        const person = { name: p.name, recipient: "", day: p.day, rates: [rate] };
        return await write({ type: "team.save", person }, () => [{ type: "team.remove", name: p.name }], `У команді: ${p.name}, ${floating ? "сума щомісяця інша" : grn(rate.amount)}, ${p.day}-го`, ctx.nowMs);
      }
      case "month_summary": {
        const p = parsed.data as z.infer<typeof inputs.month_summary>;
        const { book } = await readBook();
        const { ops, accounts } = everything(book, ctx.bankOps, ctx.bankAccounts);
        const m = summarize(ops, accounts, book.rules, p.month ?? day.slice(0, 7), ledgerPlan(book));
        return {
          content: JSON.stringify({
            month: m.month,
            came_in: grn(m.income),
            ...(m.incomeUsd ? { came_in_usd: cash(m.incomeUsd, "USD") } : {}),
            of_it_cash: grn(m.cash),
            went_out: grn(m.spent),
            by_category: Object.fromEntries(Object.entries(m.by).map(([k, v]) => [SPEND_WORD[k as keyof typeof SPEND_WORD], grn(v)])),
            team: m.team.map((t) => `${t.name}: ${grn(t.amount)}`),
            on_herself: grn(m.self + m.dividends),
            taxes_to_put_aside: grn(m.tax.setAside),
            left: grn(m.left),
            not_sorted: m.toSort.length,
          }),
        };
      }
      case "projects_status": {
        const p = parsed.data as z.infer<typeof inputs.projects_status>;
        const { book } = await readBook();
        const { ops, accounts } = everything(book, ctx.bankOps, ctx.bankAccounts);
        const pm = projectsMonth(book, ops, accounts, p.month ?? day.slice(0, 7));
        return {
          content: JSON.stringify({
            paid: `${pm.paid} of ${pm.total}`,
            projects: pm.rows.map((r) => ({
              name: r.project.name,
              monthly: cash(r.project.amount, r.project.currency),
              paused: r.paused || undefined,
              paid: r.payments.map((x) => `${cash(Math.abs(x.op.amount), r.project.currency)} ${new Date(x.op.time * 1000).toLocaleDateString("sv-SE", { timeZone: "Europe/Kyiv" })}`),
            })),
            other_income: pm.other.length,
          }),
        };
      }
      case "team_payouts": {
        const p = parsed.data as z.infer<typeof inputs.team_payouts>;
        const { book } = await readBook();
        const { ops, accounts } = everything(book, ctx.bankOps, ctx.bankAccounts);
        const list = teamMonth(book, ops, accounts, p.month ?? day.slice(0, 7));
        return { content: JSON.stringify(list.map((x) => ({ name: x.name, date: x.date, sum: grn(x.total), not_typed_in: x.missing || undefined, paid: x.paid }))) };
      }
      case "today_list": {
        const { book } = await readBook();
        const { ops, accounts } = everything(book, ctx.bankOps, ctx.bankAccounts);
        const t = today(book, ops, accounts, Math.floor(ctx.nowMs / 1000));
        const owed = (r: (typeof t.owed)[number]) => `${r.project.name}${r.late ? `, ${r.late} дн. запізнення` : ""}`;
        return {
          content: JSON.stringify({
            date: t.date,
            clients_owe: t.owed.map(owed),
            pay_people: t.pay.map((x) => `${x.name}: ${grn(x.total)} (${x.date})`),
            sums_to_type_in: t.missing.map((x) => `${x.name} (${x.date})`),
            tomorrow: { clients: t.tomorrow.owed.map(owed), people: t.tomorrow.pay.map((x) => x.name) },
          }),
        };
      }
      case "request_change": {
        const p = parsed.data as z.infer<typeof inputs.request_change>;
        const request = await addRequest(p.kind, p.text, ctx.nowMs);
        return { content: `request №${request.n} is written; the developer gets it. Tell her: «прийнято №${request.n}, зроблю й напишу тут». Do not promise a time.`, request: { n: request.n } };
      }
    }
  } catch (error) {
    if (error instanceof BookError) return fail(`the book refused it: ${error.message}`);
    throw error;
  }
  return fail("unknown tool");
}

/** A typed-in entry is taken back by removing it, and the project it created with it. */
function newEntryUndo(before: Book, after: Book): Action[] {
  const entry = after.entries.find((e) => !before.entries.some((x) => x.id === e.id));
  if (!entry) return [];
  const created = after.projects.find((p) => !before.projects.some((x) => x.id === p.id));
  return [{ type: "entry.remove", id: entry.id, ...(created ? { drop: created.id } : {}) }];
}

/** «Скасувати»: apply the stored way back. A book changed since in a way that refuses it says so. */
export async function undoRecord(id: string): Promise<"undone" | "already" | "unknown" | "refused"> {
  const { state } = await readState();
  const record = state.records.find((r) => r.id === id);
  if (!record) return "unknown";
  if (record.undone) return "already";
  try {
    await updateBook((book) => record.undo.reduce((b, action) => apply(b, action, newId), book));
  } catch (error) {
    if (error instanceof BookError) return "refused";
    throw error;
  }
  await updateState((s) => ({ state: { ...s, records: s.records.map((r) => (r.id === id ? { ...r, undone: true as const } : r)) }, value: null }));
  return "undone";
}

