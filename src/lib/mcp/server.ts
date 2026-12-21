import { createHash, timingSafeEqual } from "node:crypto";
import { runTool, TOOLS } from "./tools";

/**
 * MCP for the owner's Duet, Streamable HTTP, STATELESS: every POST is one
 * JSON-RPC message (or a batch) answered with plain JSON — no session id, no
 * SSE stream (GET answers 405, as the transport allows).
 *
 * Entry: claude.ai custom connectors send only a URL (or OAuth). The cabinet's
 * login is Sasha's password, not the owner's, so the key is a random secret
 * (≥ 32 bytes) in the path: /api/mcp/<MCP_SECRET>. Compared in constant time
 * (both sides hashed first, so length leaks nothing either). No MCP_SECRET or a
 * short one → nobody gets in. Without the key: 401 to everything, even
 * initialize and tools/list.
 *
 * Log: one line per message — {tool, at, ok}. Never the path (the secret),
 * never arguments, never answers.
 */

export const PROTOCOL_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];
export const MIN_SECRET_LENGTH = 43; // 32 bytes in base64url

const digest = (s: string) => createHash("sha256").update(s).digest();

export function secretMatches(given: string | undefined): boolean {
  const expected = process.env.MCP_SECRET?.trim();
  if (!expected || expected.length < MIN_SECRET_LENGTH || !given) return false;
  return timingSafeEqual(digest(given), digest(expected));
}

const HEADERS = { "Cache-Control": "no-store", "X-Robots-Tag": "noindex, nofollow" };
const json = (body: unknown, status = 200) => Response.json(body, { status, headers: HEADERS });

function logLine(tool: string, ok: boolean) {
  console.info(`[mcp] ${JSON.stringify({ tool, at: new Date().toISOString(), ok })}`);
}

interface RpcRequest {
  jsonrpc: "2.0";
  id?: string | number | null;
  method: string;
  params?: Record<string, unknown>;
}

const rpcError = (id: RpcRequest["id"], code: number, message: string) => ({ jsonrpc: "2.0", id: id ?? null, error: { code, message } });

async function answer(msg: unknown): Promise<object | null> {
  if (!msg || typeof msg !== "object" || (msg as RpcRequest).jsonrpc !== "2.0" || typeof (msg as RpcRequest).method !== "string") {
    // A client's response (to a request we never send) needs no answer; junk gets -32600.
    const isResponse = !!msg && typeof msg === "object" && ("result" in msg || "error" in msg);
    return isResponse ? null : rpcError(null, -32600, "invalid request");
  }
  const m = msg as RpcRequest;
  const notification = m.id === undefined;
  if (notification) {
    logLine(m.method, true);
    return null;
  }
  switch (m.method) {
    case "initialize": {
      const asked = typeof m.params?.protocolVersion === "string" ? m.params.protocolVersion : "";
      logLine("initialize", true);
      return {
        jsonrpc: "2.0",
        id: m.id,
        result: {
          protocolVersion: PROTOCOL_VERSIONS.includes(asked) ? asked : PROTOCOL_VERSIONS[1],
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: "shur-shur", title: "🍒 SHUR-SHUR", version: "1.0.0" },
          instructions:
            "SHUR-SHUR — студия Саши. Только чтение: деньги («Гроші»), заявки с сайта, реклама Meta, состояние сайта, просьбы Саши из «Помічника». Отвечай владельцу по-русски, коротко.",
        },
      };
    }
    case "ping":
      logLine("ping", true);
      return { jsonrpc: "2.0", id: m.id, result: {} };
    case "tools/list":
      logLine("tools/list", true);
      return { jsonrpc: "2.0", id: m.id, result: { tools: TOOLS.map((t) => ({ ...t, annotations: { readOnlyHint: true, openWorldHint: false } })) } };
    case "tools/call": {
      const name = typeof m.params?.name === "string" ? m.params.name : "";
      let result;
      try {
        result = await runTool(name, m.params?.arguments);
      } catch (error) {
        // runTool never throws by design; this is the net under it.
        result = { text: `недоступно: внутренняя ошибка (${error instanceof Error ? error.name : "unknown"})`, ok: false };
      }
      logLine(TOOLS.some((t) => t.name === name) ? name : "unknown_tool", result.ok);
      return {
        jsonrpc: "2.0",
        id: m.id,
        result: {
          content: [{ type: "text", text: result.text }],
          ...(result.structured ? { structuredContent: result.structured } : {}),
          isError: !result.ok,
        },
      };
    }
    default:
      logLine("unknown_method", false);
      return rpcError(m.id, -32601, "method not found");
  }
}

export async function handleMcp(request: Request, secret: string | undefined): Promise<Response> {
  if (!secretMatches(secret)) {
    logLine("auth", false);
    return json({ error: "unauthorized" }, 401);
  }
  if (request.method !== "POST") return new Response(null, { status: 405, headers: { ...HEADERS, Allow: "POST" } });
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return json(rpcError(null, -32700, "parse error"), 400);
  }
  if (Array.isArray(body)) {
    if (body.length === 0 || body.length > 20) return json(rpcError(null, -32600, "invalid request"), 400);
    const out = (await Promise.all(body.map(answer))).filter((x) => x !== null);
    return out.length ? json(out) : new Response(null, { status: 202, headers: HEADERS });
  }
  const out = await answer(body);
  return out ? json(out) : new Response(null, { status: 202, headers: HEADERS });
}
