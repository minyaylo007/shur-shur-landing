import { handleMcp } from "@/lib/mcp/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

/* The owner's Duet connector (lib/mcp): read-only MCP, the key is the last
   path segment. Wrong or no key — 401 to every method. */

type Ctx = { params: Promise<{ secret: string }> };

export async function POST(request: Request, ctx: Ctx) {
  return handleMcp(request, (await ctx.params).secret);
}

export async function GET(request: Request, ctx: Ctx) {
  return handleMcp(request, (await ctx.params).secret);
}

export async function DELETE(request: Request, ctx: Ctx) {
  return handleMcp(request, (await ctx.params).secret);
}
