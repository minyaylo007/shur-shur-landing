import { createServer, type IncomingMessage, type ServerResponse, type Server } from "node:http";
import type { App } from "./app.ts";
import { HOST } from "./config.ts";
import { verify } from "./hmac.ts";
import { parseLead, ingestLead } from "./leads.ts";
import { markDelivered } from "./delivery.ts";
import { parseFunnel, countFunnel } from "./site-funnel.ts";
import { isStopped } from "./safety.ts";
import { freshness } from "./meta/insights.ts";
import { log } from "./log.ts";
import { parseMcpQuery, leadsSummary, adsSummary } from "./mcp-read.ts";

/* HTTP surface: POST /v1/leads (contract v1), POST /v1/leads/<id>/delivered
   (v1.1: the site's «Telegram has it», same HMAC) and GET /healthz. Nothing
   else. A signed `{ funnel }` body on /v1/leads is a site counter, not a lead;
   a signed `{ mcp }` body is the owner's connector asking for counters (mcp-read.ts). The body is read raw (≤ 32 KiB) because the signature covers raw bytes. */

const MAX_BODY = 32 * 1024;
const DELIVERED_PATH = /^\/v1\/leads\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\/delivered$/i;

function send(res: ServerResponse, status: number, body: unknown) {
  const text = JSON.stringify(body);
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  res.end(text);
}

function readBody(req: IncomingMessage): Promise<Buffer | null> {
  return new Promise((resolve, reject) => {
    const parts: Buffer[] = [];
    let size = 0;
    req.on("data", (c: Buffer) => {
      size += c.length;
      if (size > MAX_BODY) {
        // Stop buffering but keep draining, so the client still reads our 413.
        req.removeAllListeners("data");
        req.resume();
        resolve(null);
        return;
      }
      parts.push(c);
    });
    req.on("end", () => resolve(Buffer.concat(parts)));
    req.on("error", reject);
  });
}

function header(req: IncomingMessage, name: string): string | undefined {
  const v = req.headers[name];
  return Array.isArray(v) ? v[0] : v;
}

export function handler(app: App, nowSeconds: () => number = () => Math.floor(Date.now() / 1000)) {
  return async (req: IncomingMessage, res: ServerResponse) => {
    try {
      const path = (req.url ?? "/").split("?")[0];
      if (req.method === "GET" && path === "/healthz") {
        const f = freshness(app.db, "meta");
        return send(res, 200, {
          ok: true,
          modes: app.modes,
          rules_mode: app.engine().mode,
          stopped: isStopped(app.config.dataDir).stopped,
          meta_data_age_hours: f.ageHours === null ? null : Math.round(f.ageHours * 10) / 10,
          undelivered_leads: (
            app.db
              .prepare("SELECT COUNT(*) AS n FROM leads WHERE delivered_at IS NULL")
              .get() as { n: number }
          ).n,
        });
      }
      const mark = DELIVERED_PATH.exec(path);
      if (path !== "/v1/leads" && !mark) return send(res, 404, { ok: false, error: "not_found" });
      if (req.method !== "POST") return send(res, 405, { ok: false, error: "method_not_allowed" });
      if (!app.config.hmacSecret) {
        log("lead.rejected", { reason: "not_configured", missing: "LEDGER_HMAC_SECRET" });
        return send(res, 503, { ok: false, error: "not_configured" });
      }
      if (Number(header(req, "content-length") ?? 0) > MAX_BODY) {
        res.setHeader("connection", "close");
        return send(res, 413, { ok: false, error: "too_large" });
      }
      const raw = await readBody(req);
      if (raw === null) {
        res.setHeader("connection", "close");
        return send(res, 413, { ok: false, error: "too_large" });
      }

      const v = verify(app.config.hmacSecret, header(req, "x-shur-timestamp"), header(req, "x-shur-signature"), raw, nowSeconds());
      if (!v.ok) {
        log("lead.rejected", { reason: v.error });
        return send(res, 401, { ok: false, error: v.error });
      }
      let body: unknown;
      try {
        body = JSON.parse(raw.toString("utf8"));
      } catch {
        log("lead.rejected", { reason: "invalid_json" });
        return send(res, 400, { ok: false, error: "invalid_json" });
      }
      if (mark) {
        // v1.1: the signed body must name the same lead as the path.
        const leadId = mark[1].toLowerCase();
        const named = (body as { lead_id?: unknown } | null)?.lead_id;
        if (typeof named !== "string" || named.toLowerCase() !== leadId) {
          return send(res, 400, { ok: false, error: "invalid_input", field: "lead_id" });
        }
        const r = markDelivered(app.db, leadId, "site");
        log("lead.delivered_mark", { lead_id: leadId, result: r });
        if (r === "unknown") return send(res, 404, { ok: false, error: "unknown_lead" });
        return send(res, 200, { ok: true, lead_id: leadId, already: r === "already" });
      }
      if (body !== null && typeof body === "object" && "funnel" in body) {
        // Site funnel counter (site-funnel.ts): same path and signature as a lead,
        // Caddy opens nothing else. Only the counter's own fields are allowed.
        const extra = Object.keys(body).find((k) => k !== "funnel");
        const f = extra ? { ok: false as const, field: extra } : parseFunnel((body as { funnel: unknown }).funnel);
        if (!f.ok) {
          log("funnel.rejected", { field: f.field.slice(0, 40) });
          return send(res, 400, { ok: false, error: "invalid_input", field: f.field.slice(0, 40) });
        }
        countFunnel(app.db, f.event, new Date(nowSeconds() * 1000));
        return send(res, 200, { ok: true });
      }
      if (body !== null && typeof body === "object" && "mcp" in body) {
        // Read-only counters for the owner's Duet connector: aggregates only, no lead fields.
        const q = parseMcpQuery(body as Record<string, unknown>);
        if ("error" in q) {
          log("mcp.rejected", { field: q.error });
          return send(res, 400, { ok: false, error: "invalid_input", field: q.error });
        }
        const now = new Date(nowSeconds() * 1000);
        const data = q.mcp === "leads" ? leadsSummary(app.db, q.days, now) : adsSummary(app.db, app.modes.meta, app.config.dataDir, now);
        log("mcp.read", { query: q.mcp });
        return send(res, 200, { ok: true, data });
      }
      const parsed = parseLead(body);
      if (!parsed.ok) {
        log("lead.rejected", { reason: "invalid_input", field: parsed.field });
        return send(res, 400, { ok: false, error: "invalid_input", field: parsed.field });
      }
      const { result, created } = ingestLead(app.db, parsed.lead);
      log(created ? "lead.accepted" : "lead.replay", {
        lead_id: result.lead_id,
        market: result.market,
        kind: parsed.lead.kind,
        duplicate: result.duplicate,
        spam: result.spam,
        consent_ads: parsed.lead.consent.ads,
      });
      if (created) {
        // Best effort, after the answer: the ops chat must never slow the site down.
        setImmediate(() => {
          app.bot
            .notifyNewLead(parsed.lead, result)
            .catch((e) => log("bot.notify_failed", { lead_id: result.lead_id, error: String(e).slice(0, 200) }));
        });
      }
      return send(res, 200, result);
    } catch (error) {
      log("http.error", { error: error instanceof Error ? error.message.slice(0, 200) : "unknown" });
      if (!res.headersSent) send(res, 500, { ok: false, error: "internal" });
    }
  };
}

export function listen(app: App, port = app.config.port): Promise<Server> {
  const server = createServer(handler(app));
  server.requestTimeout = 10_000;
  server.headersTimeout = 5_000;
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, HOST, () => resolve(server));
  });
}
