import Link from "next/link";
import { managerLinkValid, MIN_PASSWORD } from "@/lib/cabinet/auth";

const MESSAGES: Record<string, string> = {
  weak_password: `Пароль — не коротший за ${MIN_PASSWORD} символів.`,
  mismatch: "Паролі не збіглися.",
  limit: "Забагато спроб. Зачекайте трохи.",
  down: "Кабінет тимчасово недоступний. Спробуйте пізніше.",
  bad_link: "Посилання вже використане або застаріло — попросіть нове.",
};

const input = "mt-1 block w-full rounded-xl border border-ink-500 bg-white px-3 py-3 text-ink-900";

export default async function ManagerSetup({ searchParams }: { searchParams: Promise<{ t?: string; e?: string }> }) {
  const { t, e } = await searchParams;
  let valid = false;
  try {
    valid = await managerLinkValid(t);
  } catch {
    valid = false;
  }
  if (!valid) {
    return (
      <div className="mt-16">
        <h1 className="font-display text-2xl">Посилання не діє</h1>
        <p className="mt-4 text-ink-700">Воно одноразове і живе 7 днів. Це вже використане або застаріло — попросіть нове.</p>
        <p className="mt-4">
          <Link href="/login" className="font-medium text-cherry-700 underline">
            Увійти з паролем
          </Link>
        </p>
      </div>
    );
  }
  return (
    <div className="mt-16">
      <h1 className="font-display text-2xl">Придумайте пароль</h1>
      <p className="mt-2 text-sm text-ink-700">
        Не коротший за {MIN_PASSWORD} символів. Далі вхід: логін <b>manager</b> і цей пароль.
      </p>
      <form method="post" action="/api/cabinet/manager-setup" className="mt-6 space-y-4">
        <input type="hidden" name="t" value={t} />
        <label className="block">
          <span className="text-sm text-ink-700">Новий пароль</span>
          <input type="password" name="password" required minLength={MIN_PASSWORD} autoComplete="new-password" className={input} />
        </label>
        <label className="block">
          <span className="text-sm text-ink-700">Ще раз</span>
          <input type="password" name="repeat" required minLength={MIN_PASSWORD} autoComplete="new-password" className={input} />
        </label>
        {e && MESSAGES[e] ? (
          <p role="alert" className="text-sm text-cherry-600">
            {MESSAGES[e]}
          </p>
        ) : null}
        <button type="submit" className="w-full rounded-xl bg-cherry-deep px-4 py-3 font-semibold text-cream-type">
          Зберегти й увійти
        </button>
      </form>
    </div>
  );
}
