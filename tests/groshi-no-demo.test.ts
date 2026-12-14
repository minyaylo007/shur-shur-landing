import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import nextConfig from "../next.config";
import { GET as OLD_MANIFEST } from "../src/app/groshi.webmanifest/route";

/*
 * «Гроші» shows no demo (owner, 14.12.2026): the made-up agency and dates on
 * /groshi confused Sasha into thinking they were hers. /groshi now leads to
 * the real page behind the login, the icon installed from the demo opens it
 * too, and the invented data is reachable from tests only.
 */

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? files(path) : [path];
  });
}

describe("/groshi — no demo on the live site", () => {
  it("/groshi is a permanent redirect to the cabinet page", async () => {
    const rules = (await nextConfig.redirects!()) as { source: string; destination: string; permanent?: boolean }[];
    const rule = rules.find((r) => r.source === "/groshi");
    expect(rule).toMatchObject({ destination: "/cabinet/groshi", permanent: true });
  });

  it("no page is served at /groshi (the redirect is not shadowed)", () => {
    expect(existsSync("src/app/groshi/page.tsx")).toBe(false);
    expect(existsSync("src/app/groshi/layout.tsx")).toBe(false);
  });

  it("nothing the site serves imports the demo data", () => {
    const importers = files("src").filter((f) => /\.(ts|tsx)$/.test(f) && /money\/demo["']/.test(readFileSync(f, "utf8")));
    expect(importers).toEqual([]);
  });

  it("the icon installed from the demo starts in the cabinet", async () => {
    const m = await (OLD_MANIFEST() as Response).json();
    expect(m.start_url).toBe("/cabinet/groshi");
    expect(m.start_url.startsWith(m.scope)).toBe(true);
  });
});
