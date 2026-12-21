import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

/* The suite ran configless until app modules joined it: `src/app/sitemap.ts`
   imports through the `@/*` alias from tsconfig, which vitest does not read.

   Two runs, one suite (owner's speed review, 22.09.2026). A test is CRITICAL
   when its failure changes something for the visitor, for the lead or for the
   deploy: the lead reaches Telegram, the four locales are alive, the contact
   channels are real, the edge serves the build we pushed. Everything else
   guards appearance — it still runs, but on merge and in CI, not on every
   small fix. The split lives here and nowhere else, so sessions run one
   command instead of inventing a file list. */
const alias = { "@": fileURLToPath(new URL("./src", import.meta.url)) };

export const critical = [
  "tests/telegram.test.ts", //          заявка доходит в Telegram
  "tests/validation.test.ts", //        что принимаем и что отсекаем
  "tests/lead-failures.test.ts", //     отказ маршрута виден человеку
  "tests/rate-limit.test.ts", //        канал не забить
  "tests/i18n-locales.test.ts", //      четыре локали живы
  "tests/conversion.test.ts", //        единственный настоящий телефон и готовность каналов
  "tests/build-fingerprint.test.ts", // выкат и откат можно ИЗМЕРИТЬ
  "tests/lead-attribution.test.ts", //  заявка доходит при любом учёте; HMAC; рынок; пиксель без согласия молчит; PII не в URL/логах
  "tests/consent-zone.test.ts", //      баннер в ЕС и по умолчанию; вне ЕС пиксель сразу; отказ главнее зоны
  "tests/thanks-lead.test.ts", //      принятая заявка → /thanks; Lead ровно один с eventID; Contact; URL без данных
  "tests/lead-ledger-first.test.ts", // журнал первым: Telegram упал → 200 и ретрай; оба упали → 502; повторная доставка
  "tests/cabinet-access.test.ts", //   кабинет: без cookie закрыт; подпись; ПД в снимке нет; ссылка setup одноразовая
  "tests/ad-direct.test.ts", //        из рекламы Meta — Direct первой кнопкой; остальным герой прежний; флаг без ПД, не в URL
  "tests/client-billing.test.ts", //   деньги и право: подпись вебхука monobank, повтор, результаты открыты без оплаты, .csv только своему, чужой кабинет, ключ бота, ПД не в логах, вход по логину, бесплатные дни: «Оплата з», кнопка, оплата наперёд с freeUntil
  "tests/one-login.test.ts", //       один вход /login: admin → кабинет, клиент → только свой, неверный → отказ, «admin» клиенту не выдать
  "tests/mono-settings.test.ts", //    токен monobank из кабинета: неверный не сохраняется, в ответах/логах/HTML его нет, без входа закрыто, env главнее
  "tests/groshi-access.test.ts", //    «Гроші» в кабинете: без cookie закрыта страница и API; наполнение — только с подписью
  "tests/groshi-save.test.ts", //   «Гроші»: запись сохраняется с первого раза (слабый etag Blob, 26.11), отказ = 400 с причиной, несохранённое остаётся в браузере
  "tests/money.test.ts", //         «Гроші»: перевод себе не расход, розовая = «Собі», получатель запоминается, план выплат, налоги
  "tests/money-chain.test.ts", //   «Гроші», цепочка (деньги): периоды с разными датами, просрочка и повтор раз в три дня, сумма человеку по нескольким проектам, менеджеру чужое не отдаётся
  "tests/groshi-manager.test.ts", // кабинет менеджера (право): без своей cookie закрыт; cookie менеджера не открывает «Гроші»; в ответе нет приходов и сумм заказчиков; вносит только плавающую сумму
  "tests/groshi-push.test.ts", //    пуш «Гроші» (деньги и право): просрочка на следующий день и не чаще раза в три дня, один пуш на человека в день выплаты, менеджеру без сумм, тихие часы, чей телефон — по cookie
  "tests/groshi-no-demo.test.ts", //  «Гроші» (право): /groshi не отдаёт выдуманные данные — постоянный редирект в кабинет, иконка открывает кабинет, демо только в тестах
  "tests/pomichnyk.test.ts", //       «Помічник» (деньги и право): запись меняет только её «Гроші», «Скасувати» возвращает как было, менеджеру и без cookie — 401, без ключа «ще не підключений» и ничего не ломается, дневной потолок, прохання с маской телефонов и только по подписи, её слов нет в логах
  "tests/client-sheet.test.ts", //     таблица бота клиента: имя, username, telegram id не в Blob/странице/.csv/логах; повтор не дублирует; таблица лежит → страница жива
  "tests/funnel-counter.test.ts", //   счётчик воронки идёт без согласия → право: ни IP, ни UA, ни query, ни чужих полей; журнал упал → 204
  "tests/mcp.test.ts", //              коннектор Duet (право и вход): без ключа 401 даже на initialize и tools/list; список ровно наш; в ответах нет телефонов, имён, текстов банка; журнал {tool, at, ok}
  "ads-engine/test/mcp-read.test.ts", // журнал заявок → коннектор: только счётчики, лишнее поле — отказ, без подписи — 401
  "ads-engine/test/meta-retry.test.ts", // сбор Meta — учёт расхода (деньги): временный сбой повторяется и останавливается; пустой ответ не стирает учёт
];

export default defineConfig({
  resolve: { alias },
  test: {
    projects: [
      { resolve: { alias }, test: { name: "critical", include: critical } },
      {
        resolve: { alias },
        test: { name: "looks", include: ["tests/**/*.test.ts"], exclude: critical },
      },
      /* The lead ledger and ads analytics service (ads-engine/, runs on
         ace-main, not on Vercel). Its tests touch no site code, so they ride
         with the full run only: `npm test` stays the site's fast lane. */
      { test: { name: "ads", include: ["ads-engine/test/**/*.test.ts"], exclude: critical } },
    ],
  },
});
