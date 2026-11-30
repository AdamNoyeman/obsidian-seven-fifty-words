import path from "node:path";
import { chromium } from "playwright";
import { pathToFileURL } from "node:url";
const OUT = process.env.SHOTS; const url = pathToFileURL(path.resolve("harness/index.html")).href + "?mobile=1";
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || undefined, args: ["--no-sandbox"] });
const settle = (ms = 80) => new Promise((r) => setTimeout(r, ms));
const FILE = "750 слов/2026-11-18.md";
const text = "Сегодня с утра шёл мелкий дождь, и окно на кухне запотело так, что двор превратился в акварель. ".repeat(6);
const devices = [
  ["телефон 360×640", 360, 640], ["телефон 390×844", 390, 844], ["телефон с клавиатурой 390×420", 390, 420],
  ["телефон лёжа 844×390", 844, 390], ["iPad вертикально 768×1024", 768, 1024], ["iPad Air вертикально 820×1180", 820, 1180],
  ["iPad горизонтально 1180×820", 1180, 820], ["Android-планшет 800×1280", 800, 1280],
];
let bad = 0; const fail = (d, m) => { bad++; console.log(`  [${d}] ПРОБЛЕМА: ${m}`); };
for (const [name, width, height] of devices) {
  const ctx = await browser.newContext({ viewport: { width, height }, hasTouch: true, isMobile: true, deviceScaleFactor: 2, timezoneId: "Europe/Amsterdam", locale: "ru-RU" });
  const p = await ctx.newPage(); const errors = []; p.on("pageerror", (e) => errors.push(String(e)));
  await p.clock.install({ time: new Date("2026-11-18T10:00:00+01:00") });
  await p.goto(url);
  await p.evaluate(() => { document.body.classList.add("is-mobile"); for (const id of ["ribbon", "left", "right", "status"]) document.getElementById(id).style.display = "none"; document.body.style.gridTemplateRows = "1fr"; });
  await p.evaluate(() => window.boot({ "750 слов/2026-11-17.md": Array(800).fill("слово").join(" "), "750 слов/2026-11-16.md": Array(300).fill("слово").join(" ") }));
  await p.evaluate(() => window.plugin.open("write")); await settle();
  if (await p.locator('[aria-label^="Скрыть или показать"]').count()) fail(name, "кнопка боковых панелей видна на мобильном");
  await p.locator(".sfw-text").tap(); await p.keyboard.insertText(text); await p.clock.runFor(800); await settle();
  const saved = await p.evaluate((f) => window.app.vault.content.get(f), FILE);
  if (saved !== text) fail(name, "текст не сохранён");
  const layout = await p.evaluate(() => { const t = document.querySelector(".sfw-text").getBoundingClientRect(), m = document.querySelector(".sfw-head").getBoundingClientRect(), b = document.querySelector(".sfw-bar").getBoundingClientRect(); return { overflow: document.documentElement.scrollWidth > innerWidth, textW: t.width, textH: t.height, textRight: t.right, vw: innerWidth, headLeft: m.left, headRight: m.right, textLeft: t.left, barH: b.height }; });
  if (layout.overflow) fail(name, "горизонтальная прокрутка");
  if (layout.textRight > layout.vw) fail(name, "текст выходит за край");
  if (layout.headLeft < 0) fail(name, `счётчик обрезан слева (${layout.headLeft})`);
  if (layout.headRight > layout.textLeft) fail(name, "счётчик заходит на текст");
  if (layout.textH < 120) fail(name, `мало места для текста: ${Math.round(layout.textH)}px`);
  if (OUT) { await settle(350); await p.screenshot({ path: `${OUT}/${width}x${height}-write.png` }); }
  await p.locator('[aria-label="Календарь и статистика"]').tap(); await settle();
  if (!(await p.locator(".sfw-calendar").isVisible())) fail(name, "календарь не открылся");
  await p.locator('.sfw-cell[aria-label^="17"]').tap(); await settle();
  if (!(await p.locator(".sfw-day h3").textContent()).includes("17")) fail(name, "день не выбирается касанием");
  const small = await p.evaluate(() => [...document.querySelectorAll(".sfw button")].filter((b) => b.offsetParent).map((b) => { const r = b.getBoundingClientRect(); return { n: b.getAttribute("aria-label") || b.textContent, w: Math.round(r.width), h: Math.round(r.height) }; }).filter((b) => b.h < 32 || b.w < 32));
  if (small.length) console.log(`  [${name}] мелкие кнопки:`, JSON.stringify(small));
  await p.locator(".sfw-back").tap(); await settle();
  if (!(await p.locator(".sfw-text").isVisible())) fail(name, "возврат к странице не сработал");
  await p.evaluate(() => { Object.defineProperty(document, "visibilityState", { value: "hidden", configurable: true }); });
  await p.locator(".sfw-text").evaluate((el) => { el.setRangeText(" ещё", el.value.length, el.value.length, "end"); el.dispatchEvent(new Event("input", { bubbles: true })); });
  await p.evaluate(() => document.dispatchEvent(new Event("visibilitychange"))); await settle();
  if (!(await p.evaluate((f) => window.app.vault.content.get(f), FILE)).endsWith(" ещё")) fail(name, "при сворачивании приложения текст не сохранился");
  if (errors.length) fail(name, errors.join("; "));
  console.log(`${name}: текст ${Math.round(layout.textW)}×${Math.round(layout.textH)}`);
  await ctx.close();
}
console.log(bad ? `Проблем: ${bad}` : "Проблем не найдено");
await browser.close();
