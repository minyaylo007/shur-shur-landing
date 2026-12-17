import Anthropic from "@anthropic-ai/sdk";
import type { BetaMessageParam, BetaToolResultBlockParam } from "@anthropic-ai/sdk/resources/beta/messages/messages";
import { runTool, TOOLS, type ToolContext } from "./tools";

/**
 * The assistant's brain: Claude (Messages API) with the tools of ./tools over
 * Sasha's «Гроші». A manual loop — the model asks for a tool, the code runs it,
 * the answer goes back — at most MAX_TURNS times per message. Server-side
 * fallback is on: should the model refuse, the API retries on another one.
 * No key → «ще не підключений», nothing else is touched.
 * Never logged: her words, the replies, the tool inputs (only lengths and codes).
 */

export const MODEL = "claude-sonnet-5-5";
const MAX_TURNS = 6;
const MAX_TOKENS = 1500;

export const NOT_CONNECTED = "Помічник ще не підключений. Гроші й усе інше працюють як завжди — внеси вручну на сторінці «Гроші».";

export interface Turn {
  role: "user" | "assistant";
  text: string;
}
export interface Reply {
  text: string;
  /** writes of this message, each with «Скасувати» */
  records: { id: string; label: string }[];
  /** site requests written in this message */
  requests: number[];
  off?: true;
}

const system = (day: string) =>
  [
    "You are «Помічник», the assistant inside the money app «Гроші» of Sasha, who runs a small SMM agency in Ukraine.",
    `Today is ${day} (Kyiv). Amounts are in hryvnias unless she says dollars.`,
    "She writes or dictates in Ukrainian or Russian, often in three words: «кава 120», «салон заплатив 500». Answer in the language she used, short and warm, like a person — one or two sentences, no lists unless she asks.",
    "When she tells you money came or went, or asks to add or change a project, a team member or a payout, CALL THE TOOL AT ONCE. Never ask «Так?» or for confirmation: every write is saved immediately and she has a «Скасувати» button under it. Ask back only when something essential is missing (no sum) or a name matches several things.",
    "Questions about her money («скільки…», «хто не заплатив», «що сьогодні») — answer only from the tools, never guess numbers.",
    "Spending categories: Команда (paid to team), Податки, Реклама, Інше (coffee, rent, services, anything else), Дивіденди (for herself).",
    "If she asks to change, add or fix something in the app or the site, or says something does not work, call request_change with her full request, then say «Прийнято №N, зроблю й напишу тут». Never promise «зараз» or a time.",
    "Do not invent features. You cannot send messages, pay or touch the bank.",
  ].join("\n");

/** Tests swap the client; production builds it from the key. */
let clientFor: (key: string) => Pick<Anthropic, "beta"> = (key) => new Anthropic({ apiKey: key, maxRetries: 2, timeout: 50_000 });
export function setClientForTests(make: typeof clientFor) {
  clientFor = make;
}

export const connected = () => !!process.env.ANTHROPIC_API_KEY;

export async function converse(history: Turn[], ctx: ToolContext, day: string): Promise<Reply> {
  const key = process.env.ANTHROPIC_API_KEY;
  if (!key) return { text: NOT_CONNECTED, records: [], requests: [], off: true };
  const client = clientFor(key);
  const messages: BetaMessageParam[] = history.map((t) => ({ role: t.role, content: t.text }));
  const out: Reply = { text: "", records: [], requests: [] };

  for (let turn = 0; turn < MAX_TURNS; turn++) {
    const response = await client.beta.messages.create({
      model: MODEL,
      max_tokens: MAX_TOKENS,
      system: system(day),
      tools: TOOLS as unknown as Anthropic.Beta.BetaToolUnion[],
      tool_choice: { type: "auto" },
      messages,
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
    });
    const text = response.content.flatMap((b) => (b.type === "text" ? [b.text] : [])).join("\n").trim();
    if (response.stop_reason === "refusal") {
      out.text = "Цього я не зроблю. Спробуй сказати інакше.";
      return out;
    }
    const calls = response.content.flatMap((b) => (b.type === "tool_use" ? [b] : []));
    if (response.stop_reason !== "tool_use" || !calls.length) {
      out.text = text || (out.records.length ? "Записала." : "Не зрозуміла, скажи ще раз.");
      return out;
    }
    messages.push({ role: "assistant", content: response.content as Exclude<BetaMessageParam["content"], undefined> } as BetaMessageParam);
    const results: BetaToolResultBlockParam[] = [];
    for (const call of calls) {
      const outcome = await runTool(call.name, call.input, ctx);
      if (outcome.record) out.records.push(outcome.record);
      if (outcome.request) out.requests.push(outcome.request.n);
      results.push({ type: "tool_result", tool_use_id: call.id, content: outcome.content, ...(outcome.isError ? { is_error: true } : {}) });
    }
    messages.push({ role: "user", content: results });
  }
  out.text = out.records.length ? "Записала." : "Не вийшло — спробуй коротше.";
  return out;
}
