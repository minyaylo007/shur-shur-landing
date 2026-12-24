#!/usr/bin/env node
// Прохання Саші из «Помічника» → дирижёр shur. Без модели, без оболочки.
//
//   node pickup.mjs                  — забрать новые (подписанный take) и отдать каждую
//                                      в ~/bin/lead-say.sh shur '…'; не доставлено → back
//   node pickup.mjs done N 'ответ'   — дирижёр отметил: сделано; ответ видит Саша в ленте
//
// Ключ подписи — CABINET_HMAC_SECRET (ops/cabinet/lib.mjs: окружение или
// /opt/ihor/shur-ads/env). Текст прохання уходит только дирижёру: execFile, без
// оболочки (никакой подстановки); в журнал — только номера и количество.
// Ставит ops/pomichnyk/install.sh. Откат: systemctl --user disable --now ihor-shur-pomichnyk.timer

import { execFile } from "node:child_process";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { promisify } from "node:util";

// installed: lib.mjs lies next to it; in the repository: ops/cabinet/lib.mjs
const here = new URL(".", import.meta.url);
const { config, postSigned } = await import(existsSync(new URL("lib.mjs", here)) ? new URL("lib.mjs", here).href : new URL("../cabinet/lib.mjs", here).href);

const run = promisify(execFile);
const LEAD_SAY = process.env.LEAD_SAY || join(homedir(), "bin", "lead-say.sh");
const SELF = process.env.POMICHNYK_SELF || "/opt/ihor/shur/pomichnyk/pickup.mjs";

const { secret, site } = config();
const url = `${site}/api/cabinet/assistant-pickup`;

async function done(n, answer) {
  const { status, answer: body } = await postSigned(url, secret, { action: "done", n, answer });
  if (status !== 200 || !body?.ok) {
    console.error(`done №${n}: сайт ответил ${status}`);
    process.exit(1);
  }
  console.log(`№${n}: отмечено, Саша видит ответ в ленте`);
}

// The site's state between runs: one line when it changes, silence while it stays down —
// a store that is down for days must not put an error into the journal every run.
const STATE_FILE = process.env.POMICHNYK_STATE || join(homedir(), ".local", "state", "ihor-shur-pomichnyk.last");
const lastState = () => {
  try {
    return readFileSync(STATE_FILE, "utf8").trim();
  } catch {
    return "ok";
  }
};
const saveState = (s) => {
  try {
    mkdirSync(dirname(STATE_FILE), { recursive: true });
    writeFileSync(STATE_FILE, s + "\n");
  } catch {
    /* no state file → at worst a repeated line */
  }
};

async function pickup() {
  let status = 0;
  let answer = null;
  try {
    ({ status, answer } = await postSigned(url, secret, { action: "take" }));
  } catch (error) {
    status = error?.name ?? "fetch";
  }
  if (status !== 200 || !answer?.ok) {
    const now = `down ${status}${answer?.error ? " " + answer.error : ""}`;
    if (lastState() === now) return;
    saveState(now);
    console.error(`take: сайт не отвечает (${now.slice(5)}); дальше молчу, пока не изменится`);
    process.exit(1);
  }
  if (lastState() !== "ok") {
    saveState("ok");
    console.log("take: сайт снова отвечает");
  }
  const requests = Array.isArray(answer.requests) ? answer.requests : [];
  let sent = 0;
  for (const r of requests) {
    const what = r.kind === "bug" ? "не працює" : "хоче";
    const message =
      `прохання Саші №${r.n} (${what}): ${String(r.text).slice(0, 1800)}\n` +
      `Помічник уже сказав їй «прийнято, зроблю й напишу тут». Готово → node ${SELF} done ${r.n} 'що зроблено'`;
    try {
      await run(LEAD_SAY, ["shur", message], { timeout: 60_000 });
      sent++;
    } catch (error) {
      console.error(`№${r.n}: lead-say не принял (${error?.code ?? "?"}) — вернул в очередь`);
      await postSigned(url, secret, { action: "back", n: r.n });
    }
  }
  console.log(`прохання: новых ${requests.length}, отдано дирижёру ${sent}`);
}

const [cmd, n, ...rest] = process.argv.slice(2);
if (cmd === "done") {
  const num = Number(n);
  const text = rest.join(" ").trim();
  if (!Number.isInteger(num) || num < 1 || !text) {
    console.error("так: node pickup.mjs done N 'что сделано'");
    process.exit(2);
  }
  await done(num, text);
} else {
  await pickup();
}
