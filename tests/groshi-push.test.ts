import { randomBytes } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { bookSchema, type Book } from "@/lib/money/book";
import type { Account, Operation } from "@/lib/money/ledger";

/*
 * Push reminders of «Гроші» — money and rights:
 *   - an unpaid period is reminded of the day after it was due, then not more
 *     often than every third day, and never once it is paid;
 *   - a payout day gives ONE push per person: the total and the breakdown;
 *   - a sum not typed in goes to the manager, and her push carries no money;
 *   - nothing is sent in quiet hours; a failed send is tried again; a dead
 *     subscription is forgotten;
 *   - whose phone it is, is decided by the cookie; the cron wants its secret.
 * Every name and sum here is made up.
 */

const { useMemoryStore, AUTH_KEY } = await import("../src/lib/cabinet/store");
const auth = await import("../src/lib/cabinet/auth");
const push = await import("../src/lib/money/push");
const { POST: SUBSCRIBE, GET: KEY } = await import("../src/app/api/cabinet/push/route");
const { GET: REMIND } = await import("../src/app/api/cabinet/remind/route");

const ACCOUNTS: Account[] = [
  { id: "fop", type: "fop", iban: "UA000000000000000000000000001" },
  { id: "white", type: "white", iban: "UA000000000000000000000000002" },
];
/** a Kyiv wall-clock moment in winter (UTC+2) */
const at = (iso: string, hour = 11) => Date.UTC(Number(iso.slice(0, 4)), Number(iso.slice(5, 7)) - 1, Number(iso.slice(8, 10)), hour - 2) / 1000;
const income = (id: string, date: string, amount: number): Operation => ({ id, account: "fop", time: at(date, 12), description: "Оплата послуг", mcc: 0, amount, counterName: "ТОВ Вигадка", counterIban: "UA-CAFE" });

const BOOK: Book = bookSchema.parse({
  version: 1,
  projects: [
    { id: "cafe", name: "Кав'ярня Тест", client: "ТОВ Вигадка", amount: 77_700_00, currency: "UAH", payDay: 5, since: "2027-01-01" },
    { id: "salon", name: "Салон Приклад", amount: 0, currency: "UAH", since: "2027-01-01" },
  ],
  plan: [
    { id: "r1", name: "Леся Вигадана", recipient: "Леся Вигадана", amount: 31_300_00, day: 8, project: "cafe" },
    { id: "r2", name: "Леся Вигадана", recipient: "Леся Вигадана", amount: 4_200_00, day: 8, project: "salon" },
    { id: "r3", name: "Зоя Прикладна", recipient: "Зоя Прикладна", amount: 0, day: 12, project: "cafe", floating: true },
  ],
  rules: {},
  payers: { "UA-CAFE": { name: "ТОВ Вигадка", projects: ["cafe"] } },
  entries: [],
});
const plan = (day: string, sent: Record<string, string> = {}, ops: Operation[] = []) => push.plan(BOOK, ops, ACCOUNTS, at(day), sent);
const ofRole = (role: string, list: ReturnType<typeof plan>) => list.filter((r) => r.role === role);

const OWNER_KEY = randomBytes(32).toString("hex");
const MANAGER_KEY = randomBytes(32).toString("hex");
const sub = (name: string) => ({ endpoint: `https://fcm.googleapis.com/fcm/send/${name}`, keys: { p256dh: "p".repeat(20), auth: "a".repeat(10) } });
let store: ReturnType<typeof useMemoryStore>;
const state = () => JSON.parse(store.get(push.PUSH_KEY)!.text);
const post = (body: unknown, cookie?: string) =>
  new Request("https://shur-shur.com/api/cabinet/push", { method: "POST", headers: { "content-type": "application/json", ...(cookie ? { cookie } : {}) }, body: JSON.stringify(body) });
const ownerCookie = () => `${auth.SESSION_COOKIE}=${auth.makeSession(OWNER_KEY)}`;
const managerCookie = () => `${auth.MANAGER_COOKIE}=${auth.makeSession(MANAGER_KEY)}`;
const load = async () => ({ book: BOOK, ops: [], accounts: ACCOUNTS });

beforeEach(() => {
  store = useMemoryStore();
  store.set(AUTH_KEY, {
    text: JSON.stringify({
      password: { salt: "", hash: "" },
      sessionKey: OWNER_KEY,
      setup: null,
      failures: { since: 0, count: 0 },
      manager: { password: { salt: "", hash: "" }, sessionKey: MANAGER_KEY, setup: null },
    }),
    etag: "a",
  });
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "info").mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe("who has not paid: the day after, then every third day, until paid", () => {
  it("nothing on the due day; the next day — the client, the sum and the period", () => {
    expect(ofRole("owner", plan("2027-01-05"))).toEqual([]);
    expect(ofRole("owner", plan("2027-01-06"))).toEqual([
      { role: "owner", key: "owed:cafe:2027-01-01", title: "Не оплачено: ТОВ Вигадка", body: "77 700 грн · з 01.01 по 31.01", url: "/cabinet/groshi" },
    ]);
  });
  it("silent for two days after a push, again on the third", () => {
    const sent = { "owed:cafe:2027-01-01": "2027-01-06" };
    expect(ofRole("owner", plan("2027-01-07", sent))).toEqual([]);
    expect(ofRole("owner", plan("2027-01-08", sent)).map((r) => r.key)).toEqual(["pay:Леся Вигадана:2027-01-08"]);
    expect(ofRole("owner", plan("2027-01-09", sent)).map((r) => r.key)).toEqual(["owed:cafe:2027-01-01"]);
  });
  it("paid — no more reminders", () => {
    expect(plan("2027-01-09", {}, [income("m1", "2027-01-07", 77_700_00)]).filter((r) => r.key.startsWith("owed:"))).toEqual([]);
  });
});

describe("whom Sasha pays today, and the sum nobody typed in", () => {
  it("one push per person on the payout day: the total and the breakdown by project", () => {
    const pay = plan("2027-01-08").filter((r) => r.key.startsWith("pay:"));
    expect(pay).toEqual([
      { role: "owner", key: "pay:Леся Вигадана:2027-01-08", title: "Сьогодні виплата: Леся Вигадана", body: "Разом 35 500 грн · Кав'ярня Тест — 31 300 грн, Салон Приклад — 4 200 грн", url: "/cabinet/groshi" },
    ]);
    expect(plan("2027-01-08", { "pay:Леся Вигадана:2027-01-08": "2027-01-08" }).filter((r) => r.key.startsWith("pay:"))).toEqual([]);
    expect(plan("2027-01-09").filter((r) => r.key.startsWith("pay:"))).toEqual([]);
  });
  it("two days before a payout the manager is asked for the sum — once, and without any money in the text", () => {
    expect(ofRole("manager", plan("2027-01-09"))).toEqual([]);
    const asked = ofRole("manager", plan("2027-01-10"));
    expect(asked).toEqual([{ role: "manager", key: "volume:Зоя Прикладна:2027-01-12", title: "Внесіть суму: Зоя Прикладна", body: "Виплата 12.01, сума за місяць ще не внесена", url: "/cabinet/komanda" }]);
    expect(ofRole("manager", plan("2027-01-11", { [asked[0].key]: "2027-01-10" }))).toEqual([]);
    for (const day of ["2027-01-06", "2027-01-08", "2027-01-10", "2027-01-12"]) {
      for (const r of ofRole("manager", plan(day))) expect(`${r.title} ${r.body}`).not.toMatch(/грн|\$|\d{3}/);
    }
  });
});

describe("a run: quiet hours, a failed send, a dead phone", () => {
  it("nothing before 11:00 and from 23:00 Kyiv; at 11:00 each role gets only its own", async () => {
    await push.subscribe("owner", sub("owner-phone"));
    await push.subscribe("manager", sub("manager-phone"));
    const send = vi.fn(async () => "ok" as const);
    expect((await push.runReminders(at("2027-01-10", 10), send, load)).skipped).toBe("quiet");
    expect((await push.runReminders(at("2027-01-10", 23), send, load)).skipped).toBe("quiet");
    expect(send).not.toHaveBeenCalled();

    expect(await push.runReminders(at("2027-01-10", 11), send, load)).toEqual({ sent: 2, failed: 0, gone: 0 });
    const calls = send.mock.calls as unknown as [{ endpoint: string }, string][];
    const to = (name: string) => calls.filter(([s]) => s.endpoint.endsWith(name)).map(([, payload]) => JSON.parse(payload).title);
    expect(to("owner-phone")).toEqual(["Не оплачено: ТОВ Вигадка"]);
    expect(to("manager-phone")).toEqual(["Внесіть суму: Зоя Прикладна"]);
    // the second cron of the same morning finds nothing left
    expect(await push.runReminders(at("2027-01-10", 12), send, load)).toEqual({ sent: 0, failed: 0, gone: 0 });
  });
  it("a failed send is not counted as sent; a dead subscription is forgotten", async () => {
    await push.subscribe("owner", sub("owner-phone"));
    expect(await push.runReminders(at("2027-01-06"), async () => "failed", load)).toEqual({ sent: 0, failed: 1, gone: 0 });
    expect(state().sent).toEqual({});
    expect(await push.runReminders(at("2027-01-06"), async () => "gone", load)).toEqual({ sent: 0, failed: 0, gone: 1 });
    expect(state().subs).toEqual([]);
  });
});

describe("whose phone it is, and who may start a run", () => {
  it("no session → 401, nothing stored; the role comes from the cookie, not from the body", async () => {
    vi.stubEnv("VAPID_PUBLIC_KEY", "test-public-key");
    expect((await SUBSCRIBE(post({ do: "subscribe", subscription: sub("x") }))).status).toBe(401);
    expect((await KEY(new Request("https://shur-shur.com/api/cabinet/push"))).status).toBe(401);
    expect(store.has(push.PUSH_KEY)).toBe(false);

    expect((await SUBSCRIBE(post({ do: "subscribe", role: "owner", subscription: sub("m") }, managerCookie()))).status).toBe(200);
    expect((await SUBSCRIBE(post({ do: "subscribe", subscription: sub("o") }, ownerCookie()))).status).toBe(200);
    expect(state().subs.map((s: { role: string; endpoint: string }) => `${s.role}:${s.endpoint.slice(-1)}`).sort()).toEqual(["manager:m", "owner:o"]);
    // the manager cannot take Sasha's phone off
    await SUBSCRIBE(post({ do: "unsubscribe", endpoint: sub("o").endpoint }, managerCookie()));
    expect(state().subs).toHaveLength(2);
    // only a browser's push service is ever stored as an address to call
    expect((await SUBSCRIBE(post({ do: "subscribe", subscription: { ...sub("x"), endpoint: "https://example.com/hook" } }, ownerCookie()))).status).toBe(400);
  });
  it("the cron route: no keys → 503, a wrong secret → 401", async () => {
    const call = (header?: string) => REMIND(new Request("https://shur-shur.com/api/cabinet/remind", { headers: header ? { authorization: header } : {} }));
    expect((await call("Bearer anything")).status).toBe(503);
    vi.stubEnv("CRON_SECRET", "cron-secret-for-test");
    vi.stubEnv("VAPID_PUBLIC_KEY", "test-public-key");
    vi.stubEnv("VAPID_PRIVATE_KEY", "test-private-key");
    expect((await call()).status).toBe(401);
    expect((await call("Bearer wrong")).status).toBe(401);
  });
});
