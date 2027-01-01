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
// could announce, or text or an icon is below the WCAG contrast minimum
// (public pages are checked in the light and dark themes). Exits 1 when any check fails; screenshots of failures go to OUT.
/* global document, getComputedStyle, NodeFilter -- used inside page.evaluate, which runs in the browser */
import { chromium } from "playwright-core";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const BASE = process.env.BASE || "http://localhost:8081";
const OUT = process.env.OUT || join(tmpdir(), "browser-smoke");
mkdirSync(OUT, { recursive: true });

// Demo references from the seed (scripts/seed-demo.mjs), when it has run here.
const seedFile = process.env.DEMO_SEED_STATE || new URL("../.dev-stack/demo-seed.json", import.meta.url);
const seeded = existsSync(seedFile) ? Object.values(JSON.parse(readFileSync(seedFile, "utf8")))[0] ?? {} : {};

const ROLES = [
  { agency: "Federal Road Safety Corps", badge: "FO-001", tabs: ["/", "/cases", "/map", "/alerts", "/profile"], extra: seeded["frsc-crash-kubwa"] },
  { agency: "Federal Road Safety Corps", badge: "SV-042", tabs: ["/cases", "/training", "/training-records"], extra: seeded["frsc-pothole-airport"] },
  { agency: "Nigeria Police Force", badge: "NPF-042", tabs: ["/", "/crime-reports", "/vehicle-check", "/map", "/stolen-alerts", "/profile"], extra: seeded["police-robbery-festac"] },
  { agency: "Security Platform Administration", badge: "ADMIN-001", tabs: ["/", "/incidents", "/map", "/profile", "/agencies", "/users", "/referrals", "/audit", "/erase-data", "/training-records"] },
];
const PUBLIC = ["/report-incident", "/emergency", "/track-report", "/report-theft", "/theft-alerts", "/report-officer", "/road-alerts", "/renewals", "/assistant", "/notifications", "/privacy", "/training"];

let failed = 0;
function check(ok, what, detail = "") {
  if (!ok) failed += 1;
  console.log(`${ok ? "PASS" : "FAIL"} ${what}${detail ? ` (${detail})` : ""}`);
  return ok;
}

const browser = await chromium.launch({ headless: true, ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : { channel: "chrome" }) });

async function newPage(colorScheme = "light") {
  const page = await (await browser.newContext({ viewport: { width: 390, height: 860 }, colorScheme })).newPage();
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
// Text below 4.5:1 (3:1 for large text and icons) against the colours
// behind it. Skips text over gradients or images and inside SVG logos,
// whose backgrounds the page cannot report.
const lowContrast = (page) =>
  page.evaluate(() => {
    const rgb = (c) => {
      const m = /rgba?\(([^)]+)\)/.exec(c);
      if (!m) return null;
      const v = m[1].split(",").map(Number);
      return { r: v[0], g: v[1], b: v[2], a: v.length > 3 ? v[3] : 1 };
    };
    const over = (top, under) => ({ r: top.r * top.a + under.r * (1 - top.a), g: top.g * top.a + under.g * (1 - top.a), b: top.b * top.a + under.b * (1 - top.a), a: 1 });
    const lum = ({ r, g, b }) => [r, g, b].map((x) => { x /= 255; return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4; }).reduce((sum, x, i) => sum + x * [0.2126, 0.7152, 0.0722][i], 0);
    const backdrop = (el) => {
      const layers = [];
      for (let e = el; e; e = e.parentElement) {
        const cs = getComputedStyle(e);
        if (cs.backgroundImage !== "none") return null;
        const c = rgb(cs.backgroundColor);
        if (c && c.a > 0) { layers.push(c); if (c.a >= 1) break; }
      }
      return layers.reduceRight((under, top) => over(top, under), { r: 255, g: 255, b: 255, a: 1 });
    };
    const found = [];
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    const seen = new Set();
    while (walker.nextNode()) {
      const el = walker.currentNode.parentElement;
      const text = walker.currentNode.textContent.trim();
      if (!text || seen.has(el) || el.closest("svg")) continue;
      seen.add(el);
      const box = el.getBoundingClientRect();
      const cs = getComputedStyle(el);
      if (!box.width || !box.height || cs.visibility === "hidden" || Number(cs.opacity) === 0) continue;
      const bg = backdrop(el);
      let fg = rgb(cs.color);
      if (!bg || !fg) continue;
      if (fg.a < 1) fg = over(fg, bg);
      const [hi, lo] = [lum(fg), lum(bg)].sort((x, y) => y - x);
      const ratio = (hi + 0.05) / (lo + 0.05);
      const size = parseFloat(cs.fontSize);
      const icon = /[\uE000-\uF8FF]/.test(text) || /feather/i.test(cs.fontFamily);
      const large = size >= 24 || (size >= 18.66 && Number(cs.fontWeight) >= 700);
      if (ratio < (icon || large ? 3 : 4.5)) found.push(`${icon ? "icon" : `"${text.slice(0, 24)}"`} ${ratio.toFixed(2)}:1`);
    }
    return found;
  });
async function opens(page, path, what) {
  const ok = here(page) === path && !(await broken(page));
  if (!check(ok, `${what} opens ${path}`, here(page))) return shot(page, `${what}${path}`);
  const nameless = await unnamed(page);
  if (!check(nameless.length === 0, `${what} ${path}: every control has a name`, nameless.join(", "))) await shot(page, `${what}${path}-names`);
  const faint = await lowContrast(page);
  if (!check(faint.length === 0, `${what} ${path}: text and icons are readable`, faint.slice(0, 5).join(", "))) await shot(page, `${what}${path}-contrast`);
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

for (const scheme of ["light", "dark"]) {
  const { page, errors } = await newPage(scheme);
  for (const path of PUBLIC) {
    await go(page, path);
    await opens(page, path, `public (${scheme})`);
  }
  check(errors.length === 0, `public pages (${scheme}): no page errors`, errors.join(" | "));
}

// Installable from the browser: the page links a manifest whose icons load.
{
  const { page } = await newPage();
  await go(page, "/");
  const href = await page.locator('link[rel="manifest"]').getAttribute("href").catch(() => null);
  let manifest = null;
  if (href) manifest = await page.request.get(new URL(href, BASE).href).then((r) => (r.ok() ? r.json() : null)).catch(() => null);
  const icons = manifest?.icons ?? [];
  const iconsLoad = icons.length > 0 && (await Promise.all(icons.map((icon) => page.request.get(new URL(icon.src, BASE).href).then((r) => r.ok())))).every(Boolean);
  check(Boolean(manifest?.name && manifest?.start_url && iconsLoad), "web app is installable (manifest and icons load)", href ?? "no manifest link");
  // A shared Track Report link opens with the report looked up.
  const shared = seeded["police-robbery-festac"];
  if (shared) {
    await go(page, `/track-report?ref=${shared}`);
    await page.waitForTimeout(1500);
    const text = await page.locator("body").innerText();
    const filled = await page.locator("input").evaluateAll((inputs, ref) => inputs.some((input) => input.value === ref), shared);
    const ok = filled && /Current status/.test(text) && !(await broken(page));
    if (!check(ok, `shared Track Report link looks up ${shared}`)) await shot(page, "track-report-link");
    // The history in plain words, without officers' names.
    const history = /History\s+Report received/.test(text) && !/ marked report /.test(text);
    if (!check(history, "Track Report shows the report's history")) await shot(page, "track-report-history");
  }
  // E-learning: the public course is listed, and the e-certificate check page answers.
  await go(page, "/training");
  const courses = await page.locator("body").innerText();
  if (!check(/Reporting Safely as a Citizen/.test(courses) && !(await broken(page)), "E-Learning lists the public course")) await shot(page, "training");
  await go(page, "/certificate/CERT-AAAAAAAAAA");
  await page.waitForTimeout(1000);
  const unknown = await page.locator("body").innerText();
  if (!check(/Certificate not found/.test(unknown), "an unknown e-certificate code is reported as not found")) await shot(page, "certificate");
  // User Guide on the home screen asks for the public guide and opens its PDF (as a download, in a new
  // tab). A server without guide files (GUIDES_DIR unset, as in CI) answers 404 and the app says so.
  await go(page, "/");
  const ctx = page.context();
  const linkResponse = ctx.waitForEvent("response", { predicate: (r) => r.url().includes("/guides/citizen/link"), timeout: 8000 }).catch(() => null);
  const pdfRequest = ctx.waitForEvent("request", { predicate: (r) => r.url().includes("/guides/citizen/pdf"), timeout: 8000 }).catch(() => null);
  await page.getByText("User Guide", { exact: true }).first().click().catch(() => {});
  const link = await linkResponse;
  const served = link?.status() === 200;
  const guideOk = served ? !!(await pdfRequest) : link?.status() === 404;
  if (!check(guideOk, `User Guide opens the public guide${served ? "" : " (none on this server)"}`)) await shot(page, "user-guide");
  const staffGuide = link ? await page.request.get(link.url().replace("/guides/citizen/link", "/guides/frsc/link")).then((r) => r.status()) : 0;
  check(staffGuide === 401, "a staff guide needs signing in");
  // A sighting of a stolen vehicle opens the incident form with the vehicle filled in.
  await go(page, "/report-incident?sighting=LND-904-AA&vehicle=Black%20Toyota%20Camry");
  const values = await page.locator("input,textarea").evaluateAll((inputs) => inputs.map((input) => input.value));
  const sighting = values.includes("LND-904-AA") && values.some((value) => value.includes("stolen vehicle LND-904-AA"));
  if (!check(sighting, "Report Sighting opens a filled-in incident form")) await shot(page, "report-sighting");
  await page.context().close();
}

await browser.close();
console.log(failed ? `${failed} CHECK(S) FAILED, screenshots in ${OUT}` : "ALL BROWSER CHECKS PASSED");
process.exit(failed ? 1 : 0);
