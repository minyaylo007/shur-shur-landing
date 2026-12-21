import { randomBytes } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/*
 * The owner's Duet connector (MCP, read only) — RIGHTS and ENTRY: without the
 * key every method is 401, initialize and tools/list included; no or a short
 * MCP_SECRET opens nothing; with the key tools/list is exactly our six; the
 * answers carry no phone, no person's name, no bank description or
 * counterparty; the log has {tool, at, ok} and never the key or an argument.
 * Every name, number and phone here is made up.
 */

const { useMemoryStore } = await import("../src/lib/cabinet/store");
const { BOOK_KEY } = await import("../src/lib/money/store");
const { BANK_KEY } = await import("../src/lib/money/mono");
const { POMICHNYK_KEY } = await import("../src/lib/pomichnyk/state");
const { POST, GET } = await import("../src/app/api/mcp/[secret]/route");

const KEY = randomBytes(32).toString("base64url");
const FAKE_PHONE = "+380 67 000 11 22";
const FAKE_PERSON = "Вигадана Особа Тестова";
const FAKE_DESC = "Переказ від Вигаданої Особи";
const NOW = Date.now();
const SEC = Math.floor(NOW / 1000);

let store: ReturnType<typeof useMemoryStore>;
let logs: string[];

const call = (secret: string, body: unknown) =>
  POST(
    new Request(`https://shur-shur.com/api/mcp/${secret}`, { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream" }, body: JSON.stringify(body) }),
    { params: Promise.resolve({ secret }) },
  );
const rpc = (method: string, params?: unknown, id = 1) => ({ jsonrpc: "2.0", id, method, ...(params ? { params } : {}) });
const tool = async (name: string, args: Record<string, unknown> = {}) => {
  const res = await call(KEY, rpc("tools/call", { name, arguments: args }));
  expect(res.status).toBe(200);
  return (await res.json()) as { result: { content: { text: string }[]; structuredContent?: unknown; isError: boolean } };
};

beforeEach(() => {
  vi.stubEnv("MCP_SECRET", KEY);
  vi.stubEnv("MONO_PERSONAL_TOKEN", "fake-token-not-real");
  vi.stubEnv("LEDGER_URL", "");
  vi.stubEnv("LEDGER_HMAC_SECRET", "");
  // the bank is never asked: the cache below is fresh; a call out would be a bug
  vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("no network in tests"); }));
  logs = [];
  for (const level of ["info", "log", "warn", "error"] as const) vi.spyOn(console, level).mockImplementation((...a: unknown[]) => void logs.push(a.map(String).join(" ")));

  store = useMemoryStore();
  store.set(BOOK_KEY, {
    etag: "b1",
    text: JSON.stringify({
      version: 1,
      projects: [{ id: "pr1", name: "Проєкт Вигаданий", amount: 1_000_00, currency: "UAH" }],
      plan: [{ id: "p1", name: FAKE_PERSON, recipient: "", amount: 500_00, day: 5 }],
      rules: {},
      payers: { [FAKE_PERSON.toLowerCase()]: { name: FAKE_PERSON, projects: ["pr1"] } },
      entries: [{ id: "e1", date: new Date(NOW).toISOString().slice(0, 10), amount: 300_00, currency: "UAH", projects: ["pr1"], cash: true }],
    }),
  });
  store.set(BANK_KEY, {
    etag: "k1",
    text: JSON.stringify({
      accountsAt: NOW,
      accounts: [{ id: "acc-fop", type: "fop", iban: "UA000000000000000000000000001", currency: "UAH" }],
      asked: { "acc-fop": NOW },
      ops: [
        { id: "op1", account: "acc-fop", time: SEC - 60, description: `${FAKE_DESC} ${FAKE_PHONE}`, mcc: 4829, amount: 2_000_00, counterName: FAKE_PERSON },
        { id: "op2", account: "acc-fop", time: SEC - 120, description: `Оплата ${FAKE_PHONE}`, mcc: 5812, amount: -150_00, counterName: FAKE_PERSON },
      ],
    }),
  });
  store.set(POMICHNYK_KEY, {
    etag: "s1",
    text: JSON.stringify({ day: "", count: 0, records: [], requests: [{ n: 1, at: NOW, kind: "bug", text: `Не працює кнопка, дзвоніть ${FAKE_PHONE}`, state: "new" }] }),
  });
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("MCP connector — entry", () => {
  it("without the key: 401 on initialize and tools/list, nothing else said", async () => {
    for (const secret of ["", "x", randomBytes(32).toString("base64url"), KEY.slice(0, -1)]) {
      for (const body of [rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "1" } }), rpc("tools/list")]) {
        const res = await call(secret, body);
        expect(res.status).toBe(401);
        expect(JSON.stringify(await res.json())).not.toMatch(/money|leads|tools/);
      }
    }
    const get = await GET(new Request("https://shur-shur.com/api/mcp/nope"), { params: Promise.resolve({ secret: "nope" }) });
    expect(get.status).toBe(401);
  });

  it("no MCP_SECRET or a short one opens nothing — not even with that value", async () => {
    vi.stubEnv("MCP_SECRET", "");
    expect((await call("", rpc("tools/list"))).status).toBe(401);
    vi.stubEnv("MCP_SECRET", "short-secret");
    expect((await call("short-secret", rpc("tools/list"))).status).toBe(401);
  });

  it("with the key: initialize, then tools/list is exactly our six, read only", async () => {
    const init = await call(KEY, rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "1" } }));
    expect(init.status).toBe(200);
    const i = (await init.json()) as { result: { protocolVersion: string; capabilities: { tools: unknown } } };
    expect(i.result.protocolVersion).toBe("2025-06-18");
    expect(i.result.capabilities.tools).toBeTruthy();
    expect((await call(KEY, { jsonrpc: "2.0", method: "notifications/initialized" })).status).toBe(202);

    const list = (await (await call(KEY, rpc("tools/list"))).json()) as { result: { tools: { name: string; annotations: { readOnlyHint: boolean } }[] } };
    expect(list.result.tools.map((t) => t.name).sort()).toEqual(
      ["ads_summary", "assistant_requests", "leads_summary", "money_recent", "money_summary", "site_status"].sort(),
    );
    expect(list.result.tools.every((t) => t.annotations.readOnlyHint)).toBe(true);
  });
});

describe("MCP connector — answers without personal data", () => {
  it("money, recent rows and Sasha's requests: no phone, no person, no bank text", async () => {
    const answers = [await tool("money_summary"), await tool("money_recent", { limit: 20 }), await tool("assistant_requests")];
    for (const a of answers) {
      expect(a.result.isError).toBe(false);
      const all = JSON.stringify(a);
      expect(all).not.toContain("000 11 22");
      expect(all).not.toMatch(/0670001122|380670001122/);
      expect(all).not.toContain("Вигадана");
      expect(all).not.toContain("Вигаданої");
      expect(all).not.toContain("Переказ");
    }
    // the numbers are there: 2 000 bank + 300 cash in; the request is listed, masked
    expect(answers[0].result.structuredContent).toMatchObject({ came_in_uah: 2300 });
    expect(answers[1].result.content[0].text).toContain("Проєкт Вигаданий");
    expect(answers[2].result.content[0].text).toContain("[телефон]");
  });

  it("a source that is down answers «недоступно: …» and does not fail the call", async () => {
    for (const name of ["leads_summary", "ads_summary"]) {
      const a = await tool(name);
      expect(a.result.isError).toBe(true);
      expect(a.result.content[0].text).toMatch(/^недоступно: /);
    }
    const s = await tool("site_status");
    expect(s.result.content[0].text).toContain("недоступно");
  });

  it("the log: one {tool, at, ok} line per call, never the key or an argument", async () => {
    await call("wrong-key", rpc("tools/list"));
    await tool("money_recent", { limit: 3 });
    await tool("leads_summary", { days: 7 });
    const lines = logs.filter((l) => l.startsWith("[mcp] "));
    expect(lines.length).toBeGreaterThanOrEqual(3);
    for (const l of lines) expect(Object.keys(JSON.parse(l.slice(6))).sort()).toEqual(["at", "ok", "tool"]);
    const all = logs.join("\n");
    expect(all).not.toContain(KEY);
    expect(all).not.toContain("wrong-key");
    expect(all).not.toMatch(/"limit"|"days"/);
  });
});
