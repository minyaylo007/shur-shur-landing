import { describe, it, expect, afterEach } from "vitest";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { listen } from "../src/server.ts";
import { testApp, leadBody, signedHeaders } from "./helpers.ts";

/* Счётчики для коннектора Duet: подписанный { mcp } на /v1/leads отдаёт только
   агрегаты — ни имени, ни контакта, ни текста, ни lead_id; лишнее поле — отказ;
   без подписи — 401. Все данные выдуманы (helpers.leadBody). */

let server: Server | undefined;
afterEach(() => new Promise<void>((r) => (server ? server.close(() => r()) : r())));

async function start() {
  const app = testApp();
  server = await listen(app, 0);
  const { port } = server.address() as AddressInfo;
  const post = (body: unknown, signed = true) => {
    const raw = JSON.stringify(body);
    return fetch(`http://127.0.0.1:${port}/v1/leads`, { method: "POST", body: raw, headers: signed ? signedHeaders(raw) : { "content-type": "application/json" } });
  };
  return { app, post };
}

describe("mcp read counters", () => {
  it("leads: counts by status and day, nothing from the lead itself", async () => {
    const { post } = await start();
    const now = new Date().toISOString();
    const lead = leadBody({ created_at: now });
    expect((await post(lead)).status).toBe(200);
    expect((await post(leadBody({ created_at: now, contact: "+40 799 999 999", name: "Alt Testescu" }))).status).toBe(200);
    const res = await post({ mcp: "leads", days: 7 });
    expect(res.status).toBe(200);
    const raw = await res.text();
    const { data } = JSON.parse(raw);
    expect(data.leads).toBe(2);
    expect(data.by_status).toEqual({ new: 2 });
    expect(data.recent_days).toHaveLength(1);
    for (const v of [lead.name, lead.contact, lead.message, lead.lead_id, "Alt Testescu", "799 999"]) expect(raw).not.toContain(String(v));
  });

  it("ads: three windows, no lead fields", async () => {
    const { post } = await start();
    const res = await post({ mcp: "ads" });
    expect(res.status).toBe(200);
    const { data } = (await res.json()) as { data: Record<string, unknown> };
    expect(Object.keys(data).sort()).toEqual(["currency", "d1", "d30", "d7", "last_analysis_date", "test_data"]);
  });

  it("refuses unknown fields, bad days and unsigned asks", async () => {
    const { post } = await start();
    expect((await post({ mcp: "leads", days: 7, contact: "x" })).status).toBe(400);
    expect((await post({ mcp: "leads", days: 0 })).status).toBe(400);
    expect((await post({ mcp: "names" })).status).toBe(400);
    expect((await post({ mcp: "leads", days: 7 }, false)).status).toBe(401);
  });
});
