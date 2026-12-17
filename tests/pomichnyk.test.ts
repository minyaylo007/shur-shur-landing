import { randomBytes } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/*
 * «Помічник» — MONEY and RIGHTS: a write changes only her «Гроші» record and
 * is saved at once; «Скасувати» puts the record back exactly; the manager's
 * session (or none) opens nothing of it; without a key it says so and breaks
 * nothing; the daily ceiling holds; a site request is masked (phones out,
 * sums and dates kept) and handed out only with a signature; her words never
 * reach a log. Every name and sum here is made up.
 */

const redirectMock = vi.fn((url: string) => {
  throw new Error(`REDIRECT ${url}`);
});
const cookieJar = new Map<string, string>();
vi.mock("next/navigation", () => ({ redirect: (url: string) => redirectMock(url) }));
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: (name: string) => (cookieJar.has(name) ? { value: cookieJar.get(name) } : undefined) }),
}));

const { useMemoryStore, AUTH_KEY } = await import("../src/lib/cabinet/store");
const auth = await import("../src/lib/cabinet/auth");
const { BOOK_KEY } = await import("../src/lib/money/store");
const { signLedgerBody } = await import("../src/lib/ledger");
const { POMICHNYK_KEY, DAILY_LIMIT, maskPhones } = await import("../src/lib/pomichnyk/state");
const { runTool } = await import("../src/lib/pomichnyk/tools");
const brain = await import("../src/lib/pomichnyk/brain");
const ASSISTANT = await import("../src/app/api/cabinet/assistant/route");
const { POST: UNDO } = await import("../src/app/api/cabinet/assistant/undo/route");
const { POST: PICKUP } = await import("../src/app/api/cabinet/assistant-pickup/route");
const { default: Page } = await import("../src/app/cabinet/pomichnyk/page");

const OWNER_KEY = randomBytes(32).toString("hex");
const MANAGER_KEY = randomBytes(32).toString("hex");
const SECRET = randomBytes(16).toString("hex");
const BOOK = {
  version: 1,
  projects: [{ id: "salon", name: "Салон Вигаданий", amount: 12_345_00, currency: "UAH" }],
  plan: [{ id: "p1", name: "Оля Вигадана", recipient: "", amount: 4_321_00, day: 8 }],
  rules: {},
  payers: {},
  entries: [],
};
const ctx = { nowMs: Date.UTC(2026, 11, 17, 10), bankOps: [], bankAccounts: [] };
let store: ReturnType<typeof useMemoryStore>;

const book = () => JSON.parse(store.get(BOOK_KEY)!.text);
const post = (url: string, body: unknown, cookie?: string) =>
  new Request(`https://shur-shur.com${url}`, { method: "POST", headers: { "content-type": "application/json", ...(cookie ? { cookie } : {}) }, body: JSON.stringify(body) });
const ownerCookie = () => `${auth.SESSION_COOKIE}=${auth.makeSession(OWNER_KEY)}`;
const managerCookie = () => `${auth.MANAGER_COOKIE}=${auth.makeSession(MANAGER_KEY)}`;
const signed = (payload: unknown, secret = SECRET) => {
  const body = JSON.stringify(payload);
  const ts = String(Math.floor(Date.now() / 1000));
  return new Request("https://shur-shur.com/api/cabinet/assistant-pickup", {
    method: "POST",
    headers: { "content-type": "application/json", "x-shur-timestamp": ts, "x-shur-signature": signLedgerBody(secret, ts, body) },
    body,
  });
};
/** A made-up model: asks for the given tool calls once, then answers with text. */
function fakeModel(calls: { name: string; input: unknown }[], text = "Записала.") {
  let turn = 0;
  const create = vi.fn(async () => {
    turn++;
    if (turn === 1 && calls.length) {
      return { stop_reason: "tool_use", content: calls.map((c, i) => ({ type: "tool_use", id: `t${i}`, name: c.name, input: c.input })) };
    }
    return { stop_reason: "end_turn", content: [{ type: "text", text }] };
  });
  brain.setClientForTests(() => ({ beta: { messages: { create } } }) as never);
  return create;
}
let logs: string[];

beforeEach(() => {
  delete process.env.ANTHROPIC_API_KEY;
  delete process.env.OPENAI_API_KEY;
  delete process.env.MONO_PERSONAL_TOKEN;
  process.env.CABINET_HMAC_SECRET = SECRET;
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
  store.set(BOOK_KEY, { text: JSON.stringify(BOOK), etag: "b" });
  cookieJar.clear();
  logs = [];
  const keep = (...args: unknown[]) => void logs.push(args.map(String).join(" "));
  vi.spyOn(console, "error").mockImplementation(keep);
  vi.spyOn(console, "info").mockImplementation(keep);
  vi.spyOn(console, "log").mockImplementation(keep);
});

afterEach(() => {
  vi.restoreAllMocks();
  delete process.env.CABINET_HMAC_SECRET;
});

describe("a write changes only her record, at once; «Скасувати» puts it back", () => {
  it("spending: one entry in UAH, nothing else in the book moves; undo → the book as it was", async () => {
    const out = await runTool("add_spend", { amount: 120, category: "other" }, ctx);
    expect(out.isError).toBeUndefined();
    const after = book();
    expect(after.entries).toEqual([expect.objectContaining({ amount: 120_00, currency: "UAH", spend: "other", projects: [], date: "2026-12-17" })]);
    expect({ ...after, entries: [] }).toEqual(BOOK);
    expect([...store.keys()].sort()).toEqual([AUTH_KEY, BOOK_KEY, POMICHNYK_KEY].sort());

    expect(await (await UNDO(post("/api/cabinet/assistant/undo", { id: out.record!.id }, ownerCookie()))).json()).toEqual({ ok: true, result: "undone" });
    expect(book()).toEqual(BOOK);
    // a second tap does nothing more
    expect((await (await UNDO(post("/api/cabinet/assistant/undo", { id: out.record!.id }, ownerCookie()))).json()).result).toBe("already");
    expect(book()).toEqual(BOOK);
  });

  it("income for a new name creates the project with it; undo takes both away", async () => {
    const out = await runTool("add_income", { amount: 777, project: "Кав'ярня Вигадана" }, ctx);
    expect(book().projects).toHaveLength(2);
    expect(book().entries[0]).toMatchObject({ amount: 777_00, projects: [book().projects[1].id] });
    await UNDO(post("/api/cabinet/assistant/undo", { id: out.record!.id }, ownerCookie()));
    expect(book()).toEqual(BOOK);
  });

  it("income for a known project by part of its name; payout marked and unmarked back", async () => {
    await runTool("add_income", { amount: 100, project: "салон" }, ctx);
    expect(book().entries[0].projects).toEqual(["salon"]);
    const paid = await runTool("mark_payout", { person: "оля" }, ctx);
    expect(book().monthly).toEqual({ "p1:2026-12": { paid: true } });
    await UNDO(post("/api/cabinet/assistant/undo", { id: paid.record!.id }, ownerCookie()));
    expect(book().monthly).toEqual({});
  });

  it("a project's sum changed and back; a new person added and removed", async () => {
    const changed = await runTool("save_project", { name: "Салон Вигаданий", amount: 20_000 }, ctx);
    expect(book().projects[0].amount).toBe(20_000_00);
    await UNDO(post("/api/cabinet/assistant/undo", { id: changed.record!.id }, ownerCookie()));
    expect(book()).toEqual(BOOK);
    const added = await runTool("save_person", { name: "Ія Вигадана", amount: 1000, day: 5 }, ctx);
    expect(book().plan).toHaveLength(2);
    await UNDO(post("/api/cabinet/assistant/undo", { id: added.record!.id }, ownerCookie()));
    expect(book()).toEqual(BOOK);
  });

  it("a wrong input (negative sum) is refused and nothing is written", async () => {
    const out = await runTool("add_spend", { amount: -5, category: "other" }, ctx);
    expect(out.isError).toBe(true);
    expect(book()).toEqual(BOOK);
  });
});

describe("only Sasha: the manager and strangers get nothing", () => {
  it("no cookie or the manager's → 401 on every route and the login page; the book untouched", async () => {
    for (const cookie of [undefined, managerCookie()]) {
      const feed = await ASSISTANT.GET(new Request("https://shur-shur.com/api/cabinet/assistant", { headers: cookie ? { cookie } : {} }));
      expect(feed.status).toBe(401);
      expect(JSON.stringify(await feed.json())).not.toMatch(/Салон|12345|4321/);
      expect((await ASSISTANT.POST(post("/api/cabinet/assistant", { messages: [{ role: "user", text: "кава 120" }] }, cookie))).status).toBe(401);
      expect((await UNDO(post("/api/cabinet/assistant/undo", { id: "abcdef" }, cookie))).status).toBe(401);
    }
    cookieJar.set(auth.MANAGER_COOKIE, auth.makeSession(MANAGER_KEY));
    await expect(Page()).rejects.toThrow("REDIRECT /login");
    expect(book()).toEqual(BOOK);
  });
});

describe("no key: says so, breaks nothing", () => {
  it("«ще не підключений», no write, no model call, the page still opens", async () => {
    const create = fakeModel([{ name: "add_spend", input: { amount: 120, category: "other" } }]);
    const res = await ASSISTANT.POST(post("/api/cabinet/assistant", { messages: [{ role: "user", text: "кава 120" }] }, ownerCookie()));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true, off: true, text: brain.NOT_CONNECTED, records: [] });
    expect(create).not.toHaveBeenCalled();
    expect(book()).toEqual(BOOK);
    cookieJar.set(auth.SESSION_COOKIE, auth.makeSession(OWNER_KEY));
    expect(await Page()).toBeTruthy();
    const feed = await (await ASSISTANT.GET(new Request("https://shur-shur.com/api/cabinet/assistant", { headers: { cookie: ownerCookie() } }))).json();
    expect(feed).toMatchObject({ ok: true, connected: false, transcribe: false });
  });
});

describe("with a key: writes at once, the ceiling holds, her words stay out of logs", () => {
  it("one message → the tool runs, the record comes back with its id; the log has only lengths", async () => {
    process.env.ANTHROPIC_API_KEY = "test-key-not-real";
    fakeModel([{ name: "add_spend", input: { amount: 120, category: "other" } }]);
    const res = await ASSISTANT.POST(post("/api/cabinet/assistant", { messages: [{ role: "user", text: "кава 120" }] }, ownerCookie()));
    const body = await res.json();
    expect(body.records).toHaveLength(1);
    expect(book().entries).toHaveLength(1);
    expect(logs.join("\n")).not.toMatch(/кава|120|Інше|test-key/);
  });

  it("the day's ceiling: past it no model call and no write", async () => {
    process.env.ANTHROPIC_API_KEY = "test-key-not-real";
    store.set(POMICHNYK_KEY, { text: JSON.stringify({ day: new Date().toLocaleDateString("sv-SE", { timeZone: "Europe/Kyiv" }), count: DAILY_LIMIT, records: [], requests: [] }), etag: "c" });
    const create = fakeModel([{ name: "add_spend", input: { amount: 120, category: "other" } }]);
    const body = await (await ASSISTANT.POST(post("/api/cabinet/assistant", { messages: [{ role: "user", text: "кава 120" }] }, ownerCookie()))).json();
    expect(body.limit).toBe(true);
    expect(create).not.toHaveBeenCalled();
    expect(book()).toEqual(BOOK);
  });
});

describe("site requests: masked, numbered, handed out only signed", () => {
  it("phones out; sums, dates and short numbers kept", () => {
    expect(maskPhones("кава 120, 17.12.2026, 2026-12-17, 1 500 грн")).toBe("кава 120, 17.12.2026, 2026-12-17, 1 500 грн");
    expect(maskPhones("подзвони +380 67 123 45 67 або 0671234567")).toBe("подзвони [телефон] або [телефон]");
  });

  it("request → «new»; unsigned take refused; signed take once; done shows the answer", async () => {
    const out = await runTool("request_change", { kind: "feature", text: "додай кнопку, мій номер 0671234567" }, ctx);
    expect(out.request).toEqual({ n: 1 });
    expect((await PICKUP(signed({ action: "take" }, "another-secret"))).status).toBe(401);
    const taken = await (await PICKUP(signed({ action: "take" }))).json();
    expect(taken.requests).toEqual([{ n: 1, kind: "feature", text: "додай кнопку, мій номер [телефон]" }]);
    expect((await (await PICKUP(signed({ action: "take" }))).json()).requests).toEqual([]);
    expect((await PICKUP(signed({ action: "done", n: 1, answer: "Кнопка є." }))).status).toBe(200);
    const feed = await (await ASSISTANT.GET(new Request("https://shur-shur.com/api/cabinet/assistant", { headers: { cookie: ownerCookie() } }))).json();
    expect(feed.requests[0]).toMatchObject({ n: 1, state: "done", answer: "Кнопка є." });
    expect(logs.join("\n")).not.toMatch(/кнопк|067/i);
    expect(book()).toEqual(BOOK);
  });
});
