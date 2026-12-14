import { describe, expect, it } from "vitest";
import { apply, bookSchema, entryOps, BookError, type Action, type Book } from "@/lib/money/book";
import { managerMay, managerView, periodAt, periodsOf, remindOwed, teamMonth, today } from "@/lib/money/chain";
import type { Account, Operation } from "@/lib/money/ledger";

/* «Гроші», the chain «the client paid for a period → I pay the team». Everything
   here is invented: no real client, person or sum (the repository is public). */

const ACCOUNTS: Account[] = [
  { id: "fop", type: "fop", iban: "UA000000000000000000000000001" },
  { id: "white", type: "white", iban: "UA000000000000000000000000002" },
];
const at = (iso: string, hour = 12) => Date.UTC(Number(iso.slice(0, 4)), Number(iso.slice(5, 7)) - 1, Number(iso.slice(8, 10)), hour - 2) / 1000;
const income = (id: string, date: string, amount: number, payer: string): Operation => ({ id, account: "fop", time: at(date), description: "Оплата послуг", mcc: 0, amount, counterName: payer, counterIban: `UA-${payer}` });
const sent = (id: string, date: string, amount: number, to: string): Operation => ({ id, account: "white", time: at(date), description: to, mcc: 4829, amount: -amount, counterName: to });

const EMPTY: Book = bookSchema.parse({ version: 1, projects: [], plan: [], rules: {}, payers: {}, entries: [] });
let n = 0;
const run = (book: Book, ...actions: Action[]) => actions.reduce((b, a) => apply(b, a, () => `id${++n}`), book);

/** Two projects with different dates: «Кав'ярня» 1→1, «Салон» from the 15th, paid by the 20th. */
function twoProjects(): Book {
  return bookSchema.parse({
    ...EMPTY,
    projects: [
      { id: "cafe", name: "Кав'ярня Тест", amount: 1000000, currency: "UAH", since: "2027-01-01" },
      { id: "salon", name: "Салон Приклад", client: "Олена Вигадана", amount: 77700, currency: "USD", startDay: 15, payDay: 20, since: "2027-01-15" },
    ],
    payers: { "UA-CAFE": { name: "ТОВ Вигадка", projects: ["cafe"] } },
  });
}

describe("periods: every project has its own dates", () => {
  it("1→1 is the calendar month, due on its first day", () => {
    expect(periodAt({}, "2027-02-10")).toEqual({ from: "2027-02-01", to: "2027-02-28", due: "2027-02-01" });
  });
  it("from the 15th: «з 15-го по 14-те», and the pay day falls inside the period", () => {
    expect(periodAt({ startDay: 15, payDay: 20 }, "2027-03-02")).toEqual({ from: "2027-02-15", to: "2027-03-14", due: "2027-02-20" });
    // a pay day before the start day is next month's
    expect(periodAt({ startDay: 15, payDay: 5 }, "2027-02-15")).toEqual({ from: "2027-02-15", to: "2027-03-14", due: "2027-03-05" });
  });
  it("the 31st in a short month is its last day; December rolls into January", () => {
    expect(periodAt({ startDay: 31 }, "2027-02-28")).toEqual({ from: "2027-02-28", to: "2027-03-30", due: "2027-02-28" });
    expect(periodAt({ startDay: 20 }, "2027-01-03")).toEqual({ from: "2026-12-20", to: "2027-01-19", due: "2026-12-20" });
  });
  it("each period is its own row, from the project's first one to today's", () => {
    const book = twoProjects();
    const rows = periodsOf(book, [], ACCOUNTS, book.projects[1], "2027-03-20");
    expect(rows.map((r) => `${r.from}…${r.to}`)).toEqual(["2027-01-15…2027-02-14", "2027-02-15…2027-03-14", "2027-03-15…2027-04-14"]);
    expect(rows.every((r) => !r.paid)).toBe(true);
  });
  it("a paused month has no period, a project without a sum is owed nothing", () => {
    const book = bookSchema.parse({
      ...EMPTY,
      projects: [
        { id: "a", name: "Проєкт А", amount: 100000, currency: "UAH", since: "2027-01-01", pausedFrom: "2027-02", pausedUntil: "2027-03" },
        { id: "b", name: "Проєкт Б", amount: 0, currency: "UAH", since: "2027-01-01" },
      ],
    });
    expect(periodsOf(book, [], ACCOUNTS, book.projects[0], "2027-03-10").map((r) => r.from)).toEqual(["2027-01-01", "2027-03-01"]);
    expect(periodsOf(book, [], ACCOUNTS, book.projects[1], "2027-03-10")).toEqual([]);
  });
});

describe("a period is paid by itself, by cash in one tap, and the mark comes off", () => {
  it("a payment from the remembered payer closes the oldest unpaid period", () => {
    const book = twoProjects();
    const ops = [income("m1", "2027-01-03", 1000000, "CAFE")];
    const rows = periodsOf(book, ops, ACCOUNTS, book.projects[0], "2027-02-10");
    expect(rows.map((r) => !!r.paid)).toEqual([true, false]);
    expect(rows[1].late).toBe(9);
  });
  it("a payment a few days before the period starts is for that period", () => {
    const book = twoProjects();
    const ops = [income("m1", "2027-01-03", 1000000, "CAFE"), income("m2", "2027-01-29", 1000000, "CAFE")];
    const rows = periodsOf(book, ops, ACCOUNTS, book.projects[0], "2027-01-30");
    expect(rows.map((r) => [r.from, !!r.paid])).toEqual([["2027-01-01", true], ["2027-02-01", true]]);
  });
  it("«дала готівкою» closes exactly the period it was tapped on, and removing the entry reopens it", () => {
    let book = twoProjects();
    book = run(book, { type: "entry.add", entry: { date: "2027-03-01", amount: 50000, currency: "USD", projects: ["salon"], cash: true, period: "2027-02-15" } });
    const ops = () => entryOps(book);
    let rows = periodsOf(book, ops(), [...ACCOUNTS, { id: "manual-usd", type: "fop", iban: "", currency: "USD" }], book.projects[1], "2027-03-01");
    expect(rows.map((r) => [r.from, !!r.paid, r.paid?.cash])).toEqual([["2027-01-15", false, undefined], ["2027-02-15", true, true]]);
    book = run(book, { type: "entry.remove", id: rows[1].paid!.entry! });
    rows = periodsOf(book, ops(), ACCOUNTS, book.projects[1], "2027-03-01");
    expect(rows.every((r) => !r.paid)).toBe(true);
  });
  it("a wrong bank mark is taken off and put back", () => {
    let book = twoProjects();
    const ops = [income("m1", "2027-01-03", 1000000, "CAFE")];
    book = run(book, { type: "period.mark", project: "cafe", op: "m1", on: false });
    expect(periodsOf(book, ops, ACCOUNTS, book.projects[0], "2027-01-10")[0].paid).toBeUndefined();
    book = run(book, { type: "period.mark", project: "cafe", op: "m1", on: true });
    expect(periodsOf(book, ops, ACCOUNTS, book.projects[0], "2027-01-10")[0].paid?.op.id).toBe("m1");
  });
});

describe("a project with no pay day yet («дату оплати не вказано»)", () => {
  it("owes nothing and is never reminded until Sasha picks the day; then its periods start", () => {
    const book = run(twoProjects(), { type: "project.save", project: { id: "cafe", name: "Кав'ярня Тест", amount: 1000000, currency: "UAH", since: "2027-01-01", noDay: true } });
    const cafe = book.projects.find((p) => p.id === "cafe")!;
    expect(periodsOf(book, [], ACCOUNTS, cafe, "2027-03-10")).toEqual([]);
    expect(today(book, [], ACCOUNTS, at("2027-03-10")).owed.some((r) => r.project.id === "cafe")).toBe(false);
    const picked = run(book, { type: "project.save", project: { ...cafe, noDay: undefined, startDay: 5, payDay: 5 } });
    expect(picked.projects.find((p) => p.id === "cafe")!.noDay).toBeUndefined();
    expect(today(picked, [], ACCOUNTS, at("2027-03-10")).owed.some((r) => r.project.id === "cafe")).toBe(true);
  });
});

describe("overdue: who owes Sasha, and when she is reminded", () => {
  it("not due yet is not owed; due today is owed but not late; the next day it is late", () => {
    const book = twoProjects();
    const salon = (date: string) => today(book, [], ACCOUNTS, at(date)).owed.filter((r) => r.project.id === "salon");
    expect(salon("2027-01-19")).toEqual([]);
    expect(salon("2027-01-20").map((r) => r.late)).toEqual([0]);
    expect(salon("2027-01-21").map((r) => [r.from, r.to, r.late])).toEqual([["2027-01-15", "2027-02-14", 1]]);
  });
  it("the reminder goes the day after, then not more often than every third day, and stops when paid", () => {
    const book = twoProjects();
    const days = ["2027-01-20", "2027-01-21", "2027-01-22", "2027-01-23", "2027-01-24", "2027-01-25", "2027-01-27"];
    const reminded = days.filter((d) => today(book, [], ACCOUNTS, at(d)).owed.some((r) => r.project.id === "salon" && remindOwed(r)));
    expect(reminded).toEqual(["2027-01-21", "2027-01-24", "2027-01-27"]);
    const paid = run(book, { type: "entry.add", entry: { date: "2027-01-23", amount: 50000, currency: "USD", projects: ["salon"], cash: true, period: "2027-01-15" } });
    const accounts: Account[] = [...ACCOUNTS, { id: "manual-usd", type: "fop", iban: "", currency: "USD" }];
    expect(today(paid, entryOps(paid), accounts, at("2027-01-24")).owed.filter((r) => r.project.id === "salon")).toEqual([]);
  });
  it("the longest wait is first; tomorrow's are listed apart", () => {
    const book = twoProjects();
    const t = today(book, [], ACCOUNTS, at("2027-02-19"));
    expect(t.owed.map((r) => `${r.project.id} ${r.from}`)).toEqual(["cafe 2027-01-01", "salon 2027-01-15", "cafe 2027-02-01"]);
    expect(t.tomorrow.owed.map((r) => `${r.project.id} ${r.from}`)).toEqual(["salon 2027-02-15"]);
  });
});

/** One person on two projects (a fixed rate and «щомісяця інша»), paid on the 8th; another on the 10th. */
function team(): Book {
  return run(
    twoProjects(),
    { type: "team.save", person: { name: "Марта Приклад", recipient: "Марта П.", day: 8, rates: [{ project: "cafe", amount: 300000 }, { project: "salon", amount: 0, floating: true }] } },
    { type: "team.save", person: { name: "Ірина Зразок", recipient: "", day: 10, rates: [{ project: "cafe", amount: 200000 }] } },
  );
}
const rowsOf = (book: Book, name: string) => book.plan.filter((r) => r.name === name);

describe("the team: one payout per person, across her projects", () => {
  it("the sum for one person is the sum over her projects, with the breakdown", () => {
    let book = team();
    const [fixed, floating] = rowsOf(book, "Марта Приклад");
    book = run(book, { type: "volume.set", row: floating.id, month: "2027-02", amount: 450000, stories: 30 });
    const marta = teamMonth(book, [], ACCOUNTS, "2027-02").find((p) => p.name === "Марта Приклад")!;
    expect(marta.date).toBe("2027-02-08");
    expect(marta.total).toBe(750000);
    expect(marta.missing).toBe(0);
    expect(marta.parts).toEqual([
      { row: fixed.id, project: "cafe", floating: false, amount: 300000 },
      { row: floating.id, project: "salon", floating: true, amount: 450000, stories: 30 },
    ]);
  });
  it("a floating sum not typed in is «сума не внесена», asked two days ahead, and never counted as zero", () => {
    const book = team();
    const feb6 = today(book, [], ACCOUNTS, at("2027-02-06"));
    expect(feb6.missing.map((p) => [p.name, p.date, p.missing])).toEqual([["Марта Приклад", "2027-02-08", 1]]);
    expect(feb6.pay).toEqual([]);
    const feb8 = today(book, [], ACCOUNTS, at("2027-02-08")).pay;
    expect(feb8.map((p) => [p.name, p.total, p.missing])).toEqual([["Марта Приклад", 300000, 1]]);
    // a sum belongs to its month only
    const [, floating] = rowsOf(book, "Марта Приклад");
    const typed = run(book, { type: "volume.set", row: floating.id, month: "2027-01", amount: 100000 });
    expect(teamMonth(typed, [], ACCOUNTS, "2027-02")[0].missing).toBe(1);
  });
  it("paid by itself: one transfer of the whole sum from the white card, or one per project", () => {
    let book = team();
    const [, floating] = rowsOf(book, "Марта Приклад");
    book = run(book, { type: "volume.set", row: floating.id, month: "2027-02", amount: 450000 });
    const marta = (ops: Operation[]) => teamMonth(book, ops, ACCOUNTS, "2027-02").find((p) => p.name === "Марта Приклад")!;
    expect(marta([]).paid).toBe(false);
    expect(marta([sent("w1", "2027-02-09", 750000, "Марта П.")]).paid).toBe(true);
    expect(marta([sent("w1", "2027-02-07", 300000, "Марта П."), sent("w2", "2027-02-08", 450000, "Марта П.")]).paid).toBe(true);
    // half of it, another person, another month: not paid
    expect(marta([sent("w1", "2027-02-08", 300000, "Марта П.")]).paid).toBe(false);
    expect(marta([sent("w1", "2027-02-08", 750000, "Ірина Зразок")]).paid).toBe(false);
    expect(marta([sent("w1", "2027-01-08", 750000, "Марта П.")]).paid).toBe(false);
  });
  it("paid by a tap, the tap comes off, and the unpaid stay on «Сьогодні» for a week", () => {
    let book = team();
    const ids = rowsOf(book, "Ірина Зразок").map((r) => r.id);
    const names = (date: string) => today(book, [], ACCOUNTS, at(date)).pay.map((p) => p.name);
    expect(names("2027-02-10")).toEqual(["Марта Приклад", "Ірина Зразок"]);
    book = run(book, { type: "payout.mark", rows: ids, month: "2027-02", paid: true });
    expect(names("2027-02-10")).toEqual(["Марта Приклад"]);
    book = run(book, { type: "payout.mark", rows: ids, month: "2027-02", paid: false });
    expect(names("2027-02-12")).toEqual(["Марта Приклад", "Ірина Зразок"]);
    expect(names("2027-02-18")).toEqual([]);
    expect(book.monthly ?? {}).toEqual({});
  });
  it("editing a person keeps her rows and their typed-in sums; a removed row takes its sums along", () => {
    let book = team();
    const [fixed, floating] = rowsOf(book, "Марта Приклад");
    book = run(book, { type: "volume.set", row: floating.id, month: "2027-02", amount: 450000 });
    book = run(book, { type: "team.save", was: "Марта Приклад", person: { name: "Марта Нова", recipient: "Марта П.", day: 9, rates: [{ id: floating.id, project: "salon", amount: 0, floating: true }] } });
    expect(rowsOf(book, "Марта Приклад")).toEqual([]);
    expect(rowsOf(book, "Марта Нова").map((r) => [r.id, r.day])).toEqual([[floating.id, 9]]);
    expect(Object.keys(book.monthly ?? {})).toEqual([`${floating.id}:2027-02`]);
    expect(book.plan.some((r) => r.id === fixed.id)).toBe(false);
    book = run(book, { type: "team.remove", name: "Марта Нова" });
    expect(book.monthly).toEqual({});
    // a fixed rate needs a sum; a sum goes only into a floating row; a taken name is refused
    expect(() => run(book, { type: "team.save", person: { name: "Хтось", recipient: "", day: 1, rates: [{ amount: 0 }] } })).toThrow(BookError);
    expect(() => run(book, { type: "volume.set", row: rowsOf(book, "Ірина Зразок")[0].id, month: "2027-02", amount: 1 })).toThrow(BookError);
    expect(() => run(team(), { type: "team.save", was: "Марта Приклад", person: { name: "Ірина Зразок", recipient: "", day: 1, rates: [{ amount: 100 }] } })).toThrow(BookError);
  });
});

describe("the manager sees the team and the volumes — nothing else", () => {
  it("the view carries names, dates, project names and floating sums only", () => {
    let book = team();
    const [, floating] = rowsOf(book, "Марта Приклад");
    book = run(book, { type: "volume.set", row: floating.id, month: "2027-02", amount: 450000, stories: 30 });
    const view = managerView(book, at("2027-02-01"));
    expect(view.people.map((p) => [p.name, p.date])).toEqual([["Марта Приклад", "2027-02-08"], ["Ірина Зразок", "2027-02-10"]]);
    expect(view.people[0].rows).toEqual([
      { row: book.plan[0].id, project: "Кав'ярня Тест", floating: false },
      { row: floating.id, project: "Салон Приклад", floating: true, amount: 450000, stories: 30 },
    ]);
    const text = JSON.stringify(view);
    // fixed rates, client sums, the client's name, payers and bank names stay with Sasha
    for (const secret of ["300000", "200000", "1000000", "77700", "Олена Вигадана", "ТОВ Вигадка", "Марта П.", "UA-CAFE", "USD"]) expect(text).not.toContain(secret);
  });
  it("the manager may type only into a floating row, only for this month or the next", () => {
    const book = team();
    const [fixed, floating] = rowsOf(book, "Марта Приклад");
    const now = at("2027-02-01");
    expect(managerMay(book, floating.id, "2027-02", now)).toBe(true);
    expect(managerMay(book, floating.id, "2027-03", now)).toBe(true);
    expect(managerMay(book, floating.id, "2027-01", now)).toBe(false);
    expect(managerMay(book, floating.id, "2027-06", now)).toBe(false);
    expect(managerMay(book, fixed.id, "2027-02", now)).toBe(false);
    expect(managerMay(book, "nope", "2027-02", now)).toBe(false);
  });
});

describe("the old book still opens", () => {
  it("a record saved before this version parses, and has no periods before the chain's first day", () => {
    const old = bookSchema.parse({ version: 1, projects: [{ id: "p", name: "Старий проєкт", amount: 100000, currency: "UAH" }], plan: [{ id: "r", name: "Хтось", recipient: "", amount: 5000, day: 8 }], rules: {}, payers: {}, entries: [] });
    expect(periodsOf(old, [], ACCOUNTS, old.projects[0], "2026-12-14").map((r) => r.from)).toEqual(["2026-12-01"]);
    expect(teamMonth(old, [], ACCOUNTS, "2026-12").map((p) => [p.date, p.total])).toEqual([["2026-12-08", 5000]]);
  });
});
