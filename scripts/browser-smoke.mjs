// Browser smoke test for the web build: signs in as each staff role, opens
// every tab and the new report screens, and opens the public pages. It only
// reads, so it can run against the dev stack (or any copy with the demo
// accounts and demo data) as often as needed.
//
//   pnpm --filter @workspace/scripts run browser-smoke
//
// BASE (default http://localhost:8081) is the web app. Uses the installed
// Google Chrome; set CHROME_PATH to use another Chromium. Sign-ins count
// toward the API's sign-in limit, so on a shared server run it sparingly.
// Also fails when a button, field or switch has no name a screen reader
// could announce. Exits 1 when any check fails; screenshots of failures go to OUT.
/* global document -- used inside page.evaluate, which runs in the browser */
import { chromium } from "playwright-core";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const BASE = process.env.BASE || "http://localhost:8081";
const OUT = process.env.OUT || join(tmpdir(), "browser-smoke");
mkdirSync(OUT, { recursive: true });

// Demo references from the seed (scripts/seed-demo.mjs), when it has run here.
const seedFile = new URL("../.dev-stack/demo-seed.json", import.meta.url);
const seeded = existsSync(seedFile) ? Object.values(JSON.parse(readFileSync(seedFile, "utf8")))[0] ?? {} : {};

const ROLES = [
  { agency: "Federal Road Safety Corps", badge: "FO-001", tabs: ["/", "/cases", "/map", "/alerts", "/profile"], extra: seeded["frsc-crash-kubwa"] },
  { agency: "Federal Road Safety Corps", badge: "SV-042", tabs: ["/cases"], extra: seeded["frsc-pothole-airport"] },
  { agency: "Nigeria Police Force", badge: "NPF-042", tabs: ["/", "/crime-reports", "/vehicle-check", "/map", "/stolen-alerts", "/profile"], extra: seeded["police-robbery-festac"] },
  { agency: "Security Platform Administration", badge: "ADMIN-001", tabs: ["/", "/incidents", "/map", "/profile", "/agencies", "/users", "/referrals", "/audit", "/erase-data"] },
];
const PUBLIC = ["/report-incident", "/emergency", "/track-report", "/report-theft", "/theft-alerts", "/report-officer", "/road-alerts", "/renewals", "/assistant", "/notifications", "/privacy"];

let failed = 0;
function check(ok, what, detail = "") {
  if (!ok) failed += 1;
  console.log(`${ok ? "PASS" : "FAIL"} ${what}${detail ? ` (${detail})` : ""}`);
  return ok;
}

const browser = await chromium.launch({ headless: true, ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : { channel: "chrome" }) });

async function newPage() {
  const page = await (await browser.newContext({ viewport: { width: 390, height: 860 } })).newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e.message).slice(0, 200)));
  page.on("dialog", (d) => d.dismiss().catch(() => {}));
  return { page, errors };
}
async function go(page, path) {
  await page.goto(BASE + path, { waitUntil: "networkidle" }).catch(() => {});
  await page.waitForTimeout(1500);
}
const here = (page) => new URL(page.url()).pathname;
const shot = (page, name) => page.screenshot({ path: join(OUT, `${name.replace(/[^\w-]+/g, "_")}.png`) }).catch(() => {});
// The error screen and the generic not-found page both mean the screen broke.
const broken = async (page) => /Something went wrong|This page could not be found/i.test(await page.locator("body").innerText());
// Controls a screen reader would announce with no name: a button, field or
// switch needs visible text, a placeholder or an accessibilityLabel.
const unnamed = (page) =>
  page.evaluate(() =>
    [...document.querySelectorAll('[role="button"], button, a[href], input, textarea, [role="switch"], [role="checkbox"]')]
      .filter((el) => {
        const box = el.getBoundingClientRect();
        if (!box.width || !box.height || el.getAttribute("aria-labelledby")) return false;
        return !(el.getAttribute("aria-label") || el.innerText || el.getAttribute("placeholder") || el.getAttribute("title") || "").trim();
      })
      .map((el) => `${el.tagName.toLowerCase()} at ${Math.round(el.getBoundingClientRect().x)},${Math.round(el.getBoundingClientRect().y)}`),
  );
async function opens(page, path, what) {
  const ok = here(page) === path && !(await broken(page));
  if (!check(ok, `${what} opens ${path}`, here(page))) return shot(page, `${what}${path}`);
  const nameless = await unnamed(page);
  if (!check(nameless.length === 0, `${what} ${path}: every control has a name`, nameless.join(", "))) await shot(page, `${what}${path}-names`);
}

async function signIn(page, agency, badge) {
  await go(page, "/");
  await page.getByText(agency, { exact: true }).first().click();
  await page.waitForTimeout(400);
  await page.getByText("Sign In", { exact: false }).last().click();
  await page.waitForTimeout(1200);
  await page.getByPlaceholder(/e\.g\./).first().fill(badge);
  await page.getByPlaceholder(/••••|Enter your PIN/).fill(badge === "FO-022" || badge === "FO-037" ? "5678" : "1234");
  await page.getByText("Sign In", { exact: true }).last().click();
  await page.waitForTimeout(3500);
}

for (const role of ROLES) {
  const { page, errors } = await newPage();
  await signIn(page, role.agency, role.badge);
  if (!check(!/\/login|\/mfa/.test(here(page)), `${role.badge} signs in`, here(page))) {
    await shot(page, `${role.badge}-signin`);
    continue;
  }
  for (const tab of role.tabs) {
    await go(page, tab);
    await opens(page, tab, role.badge);
  }
  if (role.extra) {
    await go(page, `/citizen-report/${role.extra}`);
    const text = await page.locator("body").innerText();
    const ok = text.includes(role.extra) && !(await broken(page));
    if (!check(ok, `${role.badge} opens citizen report ${role.extra}`)) await shot(page, `${role.badge}-report`);
  }
  check(errors.length === 0, `${role.badge}: no page errors`, errors.join(" | "));
  await page.context().close();
}

{
  const { page, errors } = await newPage();
  for (const path of PUBLIC) {
    await go(page, path);
    await opens(page, path, "public");
  }
  check(errors.length === 0, "public pages: no page errors", errors.join(" | "));
}

await browser.close();
console.log(failed ? `${failed} CHECK(S) FAILED, screenshots in ${OUT}` : "ALL BROWSER CHECKS PASSED");
process.exit(failed ? 1 : 0);
