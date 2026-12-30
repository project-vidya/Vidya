import { chromium } from "playwright";
import { mkdirSync } from "node:fs";
mkdirSync("out", { recursive: true });
const b = await chromium.launch({ channel: "chrome" });
const at = "http://localhost:5173";
const wrong = [];
async function as(name, number, wide, steps, lang = "en") {
  const c = await b.newContext({ viewport: wide ? { width: 1280, height: 900 } : { width: 390, height: 844 }, locale: "en-IN", timezoneId: "Asia/Kolkata", reducedMotion: "reduce" });
  const p = await c.newPage();
  p.on("pageerror", (e) => wrong.push(`${name}: ${e.message}`));
  p.on("console", (m) => m.type() === "error" && wrong.push(`${name}: ${m.text()}`));
  p.on("response", (r) => r.status() >= 400 && wrong.push(`${name}: ${r.status()} ${r.url()}`));
  const asked = {}; p.on("request", (r) => { const u = new URL(r.url()).pathname; if (u.startsWith("/api")) asked[u] = (asked[u] ?? 0) + 1; });
  const shot = async (what) => { await p.waitForTimeout(3500); await p.screenshot({ path: `out/web-${name}-${what}.png`, fullPage: true }); console.log("AT", name, what, p.url()); };
  try {
    if (lang !== "en") await p.addInitScript((l) => { for (const k of ["language", "lang", "vidya.language"]) localStorage.setItem(k, l); }, lang);
    await p.goto(`${at}/admin`);
    await p.locator("input").nth(0).fill(number); await p.locator("input").nth(1).fill("Demo-School-1"); await p.keyboard.press("Enter");
    await p.waitForSelector("main", { timeout: 20000 });
    await steps(p, shot);
  } catch (e) { console.log("STOPPED", name, e.message); await p.screenshot({ path: `out/web-${name}-stopped.png` }).catch(() => {}); }
  console.log("ASKED", name, JSON.stringify(asked)); await c.close();
}
const open = (label) => async (p) => { await p.locator("a", { hasText: label }).first().click(); };
await as("admin", "100001", true, async (p, shot) => {
  await shot("home"); await p.locator('a[href*="/admin/class?"]').first().click(); await shot("class");
  const links = await p.locator("main a, main button").allInnerTexts(); console.log("LINKS", JSON.stringify(links));
  await p.goto(`${at}/admin/class?id=1`); await shot("class-1");
  await p.goto(`${at}/admin/class?id=999`); await shot("class-gone");
  await p.goto(`${at}/admin/notifications?section=1`); await shot("message");
});
await as("teacher", "100004", true, async (p, shot) => { await shot("home"); await p.goto(`${at}/admin/class?id=1`); await shot("class"); await p.locator('main a[href*="new=1"]').click(); await shot("new"); });
await as("principal", "100002", true, async (p, shot) => { await shot("home"); await p.goto(`${at}/admin/class?id=1`); await shot("class"); });
await as("accountant", "100003", true, async (p, shot) => { await shot("home"); await p.goto(`${at}/admin/class?id=1`); await shot("class"); });
await as("phone", "100001", false, async (p, shot) => { await shot("home"); await p.goto(`${at}/admin/class?id=1`); await shot("class"); });
await as("hindi", "100004", true, async (p, shot) => { await shot("home"); await p.goto(`${at}/admin/class?id=1`); await shot("class"); }, "hi");
console.log("WRONG", JSON.stringify(wrong, null, 1));
await b.close();
