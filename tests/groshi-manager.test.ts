import { randomBytes } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/*
 * The project manager's cabinet (/cabinet/komanda) — RIGHTS only: her session
 * opens the team and the floating sums and nothing of Sasha's; Sasha's session
 * does not open hers; the answer carries no client sum, income or fixed rate;
 * she may type only into a floating row of an open month; her entry is a
 * one-time link. Every name and sum here is made up.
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
const { monthlyKey } = await import("../src/lib/money/book");
const { managerView } = await import("../src/lib/money/chain");
const { POST: GROSHI } = await import("../src/app/api/cabinet/groshi/route");
const { POST: KOMANDA } = await import("../src/app/api/cabinet/komanda/route");
const { POST: LINK } = await import("../src/app/api/cabinet/manager-link/route");
const { default: CabinetMoney } = await import("../src/app/cabinet/groshi/page");
const { default: ManagerCabinet } = await import("../src/app/cabinet/komanda/page");

const OWNER_KEY = randomBytes(32).toString("hex");
const MANAGER_KEY = randomBytes(32).toString("hex");
const BOOK = {
  version: 1,
  projects: [{ id: "salon", name: "Салон Ромашка", client: "ФОП Вигаданий", amount: 77_700_00, currency: "UAH" }],
  plan: [
    { id: "fixed", name: "Леся Вигадана", recipient: "Леся Вигадана", amount: 31_300_00, day: 8, project: "salon" },
    { id: "float", name: "Леся Вигадана", recipient: "Леся Вигадана", amount: 0, day: 8, floating: true },
  ],
  rules: {},
  payers: {},
  entries: [{ id: "e1", date: "2026-12-02", amount: 66_600_00, currency: "UAH", projects: ["salon"], cash: true }],
};
/** the month of the person's next payout: the one the manager is shown and types into */
const MONTH = managerView(BOOK as Parameters<typeof managerView>[0], Math.floor(Date.now() / 1000)).people[0].month;
/** what must never reach the manager: the client's sum, the income, the fixed rate, the client's name */
const SECRETS = ["77700", "66600", "31300", "ФОП Вигаданий"];
let store: ReturnType<typeof useMemoryStore>;

const post = (url: string, body: unknown, cookie?: string) =>
  new Request(`https://shur-shur.com${url}`, { method: "POST", headers: { "content-type": "application/json", ...(cookie ? { cookie } : {}) }, body: JSON.stringify(body) });
const ownerCookie = () => `${auth.SESSION_COOKIE}=${auth.makeSession(OWNER_KEY)}`;
const managerCookie = () => `${auth.MANAGER_COOKIE}=${auth.makeSession(MANAGER_KEY)}`;
const saved = () => JSON.parse(store.get(BOOK_KEY)!.text);

beforeEach(() => {
  delete process.env.MONO_PERSONAL_TOKEN;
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
  redirectMock.mockClear();
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "info").mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("the manager's session opens only her cabinet", () => {
  it("no cookie → the login page; Sasha's cookie in the manager's place does not open it either", async () => {
    await expect(ManagerCabinet()).rejects.toThrow("REDIRECT /login");
    cookieJar.set(auth.MANAGER_COOKIE, auth.makeSession(OWNER_KEY));
    await expect(ManagerCabinet()).rejects.toThrow("REDIRECT /login");
    expect((await KOMANDA(post("/api/cabinet/komanda", { row: "float", month: MONTH, amount: 1_00 }))).status).toBe(401);
    expect((await KOMANDA(post("/api/cabinet/komanda", { row: "float", month: MONTH, amount: 1_00 }, ownerCookie()))).status).toBe(401);
    expect(saved()).toEqual(BOOK);
  });

  it("her cookie opens neither «Гроші» nor its API nor the link endpoint — under her own name or Sasha's", async () => {
    const session = auth.makeSession(MANAGER_KEY);
    cookieJar.set(auth.MANAGER_COOKIE, session);
    await expect(CabinetMoney()).rejects.toThrow("REDIRECT /login");
    cookieJar.set(auth.SESSION_COOKIE, session);
    await expect(CabinetMoney()).rejects.toThrow("REDIRECT /login");
    const action = { type: "project.remove", id: "salon" };
    for (const cookie of [managerCookie(), `${auth.SESSION_COOKIE}=${session}`]) {
      const res = await GROSHI(post("/api/cabinet/groshi", action, cookie));
      expect(res.status).toBe(401);
      expect(await res.text()).not.toContain("Ромашка");
      expect((await LINK(post("/api/cabinet/manager-link", { do: "issue" }, cookie))).status).toBe(401);
    }
    expect(saved()).toEqual(BOOK);
  });
});

describe("what the manager gets and may change", () => {
  it("the page and the API answer without client sums, incomes or fixed rates", async () => {
    cookieJar.set(auth.MANAGER_COOKIE, auth.makeSession(MANAGER_KEY));
    const page = JSON.stringify(await ManagerCabinet());
    const res = await KOMANDA(post("/api/cabinet/komanda", { row: "float", month: MONTH, amount: 4_200_00, stories: 12 }, managerCookie()));
    expect(res.status).toBe(200);
    const text = await res.text();
    for (const answer of [page, text]) {
      expect(answer).toContain("Леся Вигадана");
      for (const secret of SECRETS) expect(answer).not.toContain(secret);
    }
    expect(JSON.parse(text).view.people[0].rows).toEqual([
      { row: "fixed", project: "Салон Ромашка", floating: false },
      { row: "float", floating: true, amount: 4_200_00, stories: 12 },
    ]);
    expect(saved().monthly[monthlyKey("float", MONTH)]).toEqual({ amount: 4_200_00, stories: 12 });
  });

  it("a fixed row, an unknown row, a closed month and any other action are refused, nothing stored", async () => {
    const cookie = managerCookie();
    expect((await KOMANDA(post("/api/cabinet/komanda", { row: "fixed", month: MONTH, amount: 1_00 }, cookie))).status).toBe(403);
    expect((await KOMANDA(post("/api/cabinet/komanda", { row: "nope", month: MONTH, amount: 1_00 }, cookie))).status).toBe(403);
    expect((await KOMANDA(post("/api/cabinet/komanda", { row: "float", month: "2025-01", amount: 1_00 }, cookie))).status).toBe(403);
    expect((await KOMANDA(post("/api/cabinet/komanda", { type: "project.remove", id: "salon" }, cookie))).status).toBe(400);
    expect(saved()).toEqual(BOOK);
  });
});

describe("the manager's entry is Sasha's to give", () => {
  it("the link is one-time, ends the old sessions, and Sasha's own password change keeps the manager", async () => {
    const old = auth.makeSession(MANAGER_KEY);
    const res = await LINK(post("/api/cabinet/manager-link", { do: "issue" }, ownerCookie()));
    const { path } = await res.json();
    const token = new URL(`https://shur-shur.com${path}`).searchParams.get("t")!;
    expect(store.get(AUTH_KEY)!.text).not.toContain(token);
    expect(await auth.isManager(old)).toBe(false);
    expect(await auth.managerStatus()).toBe("link");

    expect((await auth.completeManagerSetup("wrong-token", "manager-pass-1", "manager-pass-1")).ok).toBe(false);
    const done = await auth.completeManagerSetup(token, "manager-pass-1", "manager-pass-1");
    expect(done.ok).toBe(true);
    expect((await auth.completeManagerSetup(token, "manager-pass-2", "manager-pass-2")).ok).toBe(false);
    const session = done.ok ? done.session : "";
    expect(await auth.isManager(session)).toBe(true);
    expect(await auth.isSignedIn(session)).toBe(false);

    await auth.setPasswordByOwner("owner-pass-1");
    expect(await auth.isManager(session)).toBe(true);
    expect((await auth.managerLogin("manager-pass-1")).ok).toBe(true);
    expect((await auth.login("manager-pass-1")).ok).toBe(false);

    await auth.revokeManager();
    expect(await auth.isManager(session)).toBe(false);
    expect(await auth.managerStatus()).toBe("none");
  });
});
