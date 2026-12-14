import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { isManager, MANAGER_COOKIE } from "@/lib/cabinet/auth";
import { managerView } from "@/lib/money/chain";
import { readBook } from "@/lib/money/store";
import { ManagerView } from "./manager-view";

/* The project manager's cabinet: the team and the volumes, nothing else. Only
   `managerView` of the book reaches the page — the book itself never does. */

/** The moment of this request (the page is rendered per request, never cached). */
const nowSeconds = () => Math.floor(Date.now() / 1000);

export default async function ManagerCabinet() {
  const jar = await cookies();
  if (!(await isManager(jar.get(MANAGER_COOKIE)?.value))) redirect("/login");
  const { book } = await readBook();
  return <ManagerView initial={managerView(book, nowSeconds())} />;
}
