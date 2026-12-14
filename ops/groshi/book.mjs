#!/usr/bin/env node
// Копия записи «Гроші» (Blob) на ace-main и возврат её обратно — откат правок данных.
//
//   node ops/groshi/book.mjs save <файл>      снять текущую запись в файл (права 600)
//   node ops/groshi/book.mjs restore <файл>   записать файл обратно в Blob целиком
//
// Канал — подписанный /api/cabinet/groshi-seed (CABINET_HMAC_SECRET, ops/cabinet/lib.mjs).
// Печатает только счётчики: ни названий, ни сумм. Файлы — только в /opt/ihor/shur/private/.

import { readFileSync, writeFileSync } from "node:fs";
import { config, postSigned } from "../cabinet/lib.mjs";

const [cmd, file] = process.argv.slice(2);
if (!["save", "restore"].includes(cmd) || !file) {
  console.error("использование: book.mjs save|restore <файл>");
  process.exit(2);
}
const { secret, site } = config();
const url = `${site}/api/cabinet/groshi-seed`;
const count = (b) => `проектов ${b.projects.length}, людей в плане ${new Set(b.plan.map((r) => r.name)).size}, плательщиков ${Object.keys(b.payers).length}`;

if (cmd === "save") {
  const { status, answer } = await postSigned(url, secret, { read: true });
  if (status !== 200 || !answer?.book) {
    console.error(`отказ HTTP ${status}: ${answer?.error ?? "?"}`);
    process.exit(1);
  }
  writeFileSync(file, JSON.stringify(answer.book), { mode: 0o600 });
  console.log(`сохранено: ${count(answer.book)}`);
} else {
  const book = JSON.parse(readFileSync(file, "utf8"));
  const { status, answer } = await postSigned(url, secret, { restore: book });
  if (status !== 200) {
    console.error(`отказ HTTP ${status}: ${answer?.error ?? "?"}`);
    process.exit(1);
  }
  console.log(`возвращено: ${count(book)}`);
}
