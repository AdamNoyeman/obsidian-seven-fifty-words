import path from "node:path";
import { chromium } from "playwright";
import { pathToFileURL } from "node:url";

const OUT = process.env.SHOTS || "/tmp/sfw-shots";
const url = pathToFileURL(path.resolve("harness/index.html")).href;
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || undefined, args: ["--no-sandbox"] });
let passed = 0; const failed = [];
const check = (name, cond, extra) => { if (cond) { passed++; } else { failed.push(name); console.log("  НЕ ПРОШЛО:", name, extra ?? ""); } };
const settle = (ms = 60) => new Promise((r) => setTimeout(r, ms));
const FILE = "750 слов/2026-11-18.md";
const words = (n, w = "слово") => Array(n).fill(w).join(" ");

async function fresh({ seed = {}, data = null, at = "2026-11-18T10:00:00+01:00", search = "", viewport = { width: 1280, height: 800 }, theme = "light", open = "write" } = {}) {
  const ctx = await browser.newContext({ timezoneId: "Europe/Amsterdam", viewport, locale: "ru-RU" });
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("console", (m) => { if (m.type() === "error" && !/не удалось сохранить/.test(m.text())) errors.push(m.text()); });
  await page.clock.install({ time: new Date(at) });
  await page.goto(url + search);
  await page.evaluate(([t, d]) => { document.body.className = "theme-" + t; window.__data = d; }, [theme, data]);
  await page.evaluate((s) => window.boot(s), seed);
  if (open) { await page.evaluate((m) => window.plugin.open(m), open); }
  await settle();
  page.errors = errors;
  return page;
}
const content = (page, p = FILE) => page.evaluate((p) => window.app.vault.content.get(p) ?? null, p);
const value = (page) => page.locator(".sfw-text").inputValue();
const type = async (page, text) => { await page.locator(".sfw-text").focus(); await page.keyboard.insertText(text); };
const save = async (page) => { await page.clock.runFor(700); await settle(); };

// A. Создание файла
{
  const p = await fresh();
  check("A: пустая страница не создаёт файл", (await content(p)) === null);
  await type(p, "   \n ");
  await save(p);
  check("A: пробелы не создают файл", (await content(p)) === null);
  await p.locator(".sfw-text").fill("");
  await type(p, "Первая фраза — кое-что важное.");
  await save(p);
  check("A: файл создан в отдельной папке", (await content(p)) === "Первая фраза — кое-что важное.", await content(p));
  check("A: счётчик", (await p.locator(".sfw-head-count").textContent()) === "4");
  check("A: без ошибок", p.errors.length === 0, p.errors);
  await p.context().close();
}
// B. Цель и серия
{
  const p = await fresh({ seed: { "750 слов/2026-11-17.md": words(750), "750 слов/2026-11-16.md": words(751) } });
  check("B: до цели серия вчерашняя", (await p.locator(".sfw-streak").textContent()) === "2 дня подряд");
  await type(p, words(749));
  await save(p);
  check("B: 749 слов не засчитаны", !(await p.locator(".sfw.is-done").count()));
  check("B: заметка пуста до цели", (await p.locator(".sfw-note").textContent()) === "");
  await type(p, " финал");
  await save(p);
  check("B: 750 слов засчитаны", await p.locator(".sfw.is-done").count() === 1);
  check("B: итог дня показан", (await p.locator(".sfw-note").textContent()).startsWith("День засчитан: 750"), await p.locator(".sfw-note").textContent());
  check("B: серия выросла", (await p.locator(".sfw-streak").textContent()) === "3 дня подряд");
  check("B: строка состояния", (await p.locator(".sfw-status").textContent()) === "750 из 750, серия 3", await p.locator(".sfw-status").textContent());
  const pr = await p.evaluate(() => getComputedStyle(document.querySelector(".sfw")).getPropertyValue("--sfw-progress").trim());
  check("B: линия заполнена", pr === "1", pr);
  await p.context().close();
}
// C. Повторное открытие
{
  const p = await fresh({ seed: { [FILE]: "уже написанный текст" } });
  check("C: текст загружен", (await value(p)) === "уже написанный текст");
  check("C: счёт загружен", (await p.locator(".sfw-head-count").textContent()) === "3");
  await type(p, " и продолжение");
  await save(p);
  check("C: дописано в конец", (await content(p)) === "уже написанный текст и продолжение", await content(p));
  await p.context().close();
}
// D. Изменение файла извне, на экране всё сохранено
{
  const p = await fresh({ seed: { [FILE]: "старый текст" } });
  await p.evaluate((f) => { const v = window.app.vault; return v.modify(v.getAbstractFileByPath(f), "новый текст извне"); }, FILE);
  await settle();
  check("D: экран обновился", (await value(p)) === "новый текст извне", await value(p));
  await type(p, " плюс");
  await save(p);
  check("D: правка не потеряна", (await content(p)).endsWith("плюс") && (await content(p)).startsWith("новый текст извне"), await content(p));
  await p.context().close();
}
// E. Конфликт: на экране есть несохранённый текст
{
  const p = await fresh({ seed: { [FILE]: "общее начало" } });
  await type(p, " моё продолжение");
  await p.evaluate((f) => { const v = window.app.vault; return v.modify(v.getAbstractFileByPath(f), "версия с телефона"); }, FILE);
  await settle();
  await save(p);
  check("E: текст с экрана сохранён", (await content(p)) === "общее начало моё продолжение", await content(p));
  const copies = await p.evaluate(() => [...window.app.vault.content.entries()].filter(([k]) => k.includes("копия")));
  check("E: другая версия сохранена копией", copies.length === 1 && copies[0][1] === "версия с телефона", copies);
  check("E: предупреждение показано", (await p.evaluate(() => (window.__notices ?? []).join())).includes("копия"));
  const words_ = await p.evaluate(() => Object.keys(window.plugin.wordsByDay()));
  check("E: копия не считается отдельным днём", words_.length === 1, words_);
  await p.context().close();
}
// F. Смена дня
{
  const p = await fresh({ at: "2026-11-18T23:50:00+01:00" });
  await type(p, "вечерний текст");
  await save(p);
  await p.clock.fastForward("20:00");
  await settle(); await p.clock.runFor(16000); await settle();
  check("F: после простоя открыт новый день", (await p.locator(".sfw-date").textContent()) === "четверг, 19 ноября", await p.locator(".sfw-date").textContent());
  check("F: новая страница пуста", (await value(p)) === "");
  check("F: вчерашний файл цел", (await content(p)) === "вечерний текст");
  await p.context().close();

  const q = await fresh({ at: "2026-11-18T23:59:50+01:00" });
  await type(q, "пишу до полуночи");
  await q.clock.runFor(15000); await settle();
  await type(q, " и после неё");
  await q.clock.runFor(15000); await settle();
  check("F: при активном письме страница не сменилась", (await q.locator(".sfw-date").textContent()) === "среда, 18 ноября");
  check("F: показано сообщение о новом дне", await q.locator(".sfw-newday").isVisible());
  await save(q);
  check("F: текст дописан в начатый день", (await content(q)) === "пишу до полуночи и после неё", await content(q));
  await q.locator(".sfw-newday button").click(); await settle();
  check("F: кнопка открывает новый день", (await q.locator(".sfw-date").textContent()) === "четверг, 19 ноября");
  await q.context().close();

  const r = await fresh({ at: "2026-11-19T02:30:00+01:00", data: { settings: { dayStartHour: 4 }, days: {} } });
  check("F: ночь относится к прошлому дню при начале в 04:00", (await r.locator(".sfw-date").textContent()) === "среда, 18 ноября");
  await r.context().close();
}
// G. Сбой записи
{
  const p = await fresh({ seed: { [FILE]: "начало" } });
  await p.evaluate(() => { window.app.vault.failWrites = 1; });
  await type(p, " важное");
  await save(p);
  check("G: ошибка видна", (await p.locator(".sfw-note.is-error").count()) === 1);
  check("G: текст остался на экране", (await value(p)) === "начало важное");
  await p.clock.runFor(5500); await settle();
  check("G: повторная попытка сохранила текст", (await content(p)) === "начало важное", await content(p));
  check("G: ошибка исчезла", (await p.locator(".sfw-note.is-error").count()) === 0);
  await p.context().close();
}
// H. Удаление файла
{
  const p = await fresh({ seed: { [FILE]: "удаляемый текст" } });
  await p.evaluate((f) => { const v = window.app.vault; return v.delete(v.getAbstractFileByPath(f)); }, FILE);
  await settle();
  check("H: экран очищен", (await value(p)) === "");
  await type(p, "заново");
  await save(p);
  check("H: файл создан заново", (await content(p)) === "заново");
  await p.context().close();
}
// I. Календарь
{
  const stat = { activeMs: 24 * 60000, pauses: 3, longestFlowMs: 12 * 60000, sessions: 1, baseWords: 0, goalActiveMs: 22 * 60000 };
  const p = await fresh({
    seed: { "750 слов/2026-11-16.md": words(816), "750 слов/2026-11-17.md": words(400), "750 слов/2026-10-31.md": words(900), [FILE]: words(120), "заметки/2026-11-15.md": words(900) },
    data: { settings: {}, days: { "2026-11-16": stat } },
  });
  await p.locator('[aria-label="Календарь и статистика"]').click(); await settle();
  check("I: календарь открыт", await p.locator(".sfw-calendar").isVisible());
  check("I: название месяца", (await p.locator(".sfw-month h2").textContent()) === "Ноябрь 2026");
  check("I: 30 дней", (await p.locator(".sfw-cell").count()) === 30);
  check("I: один день с целью", (await p.locator(".sfw-cell.is-goal").count()) === 1);
  check("I: файлы вне папки не считаются", !(await p.evaluate(() => "2026-11-15" in window.plugin.wordsByDay())));
  check("I: будущие дни отключены", (await p.locator(".sfw-cell.is-future").count()) === 12);
  await p.locator('.sfw-cell[aria-label^="16"]').click(); await settle();
  const day = await p.locator(".sfw-day .sfw-sentence").textContent();
  check("I: итог выбранного дня", day === "816 слов за 24 минуты, 34 слова в минуту, 3 паузы. Цель выполнена. Самый долгий отрезок без пауз: 12 минут.", day);
  await p.locator(".sfw-open", { hasText: "Открыть запись" }).click(); await settle();
  check("I: запись открывается", (await p.evaluate(() => window.__opened)) === "750 слов/2026-11-16.md");
  check("I: следующий месяц недоступен", await p.locator('[aria-label="Следующий месяц"]').isDisabled());
  await p.locator('[aria-label="Предыдущий месяц"]').click(); await settle();
  check("I: предыдущий месяц", (await p.locator(".sfw-month h2").textContent()) === "Октябрь 2026");
  check("I: итог октября", (await p.locator(".sfw-ledger .sfw-sentence").first().textContent()) === "Дней с выполненной целью: 1 из 31. Слов за месяц: 900.");
  await p.keyboard.press("Escape"); await settle();
  check("I: Esc возвращает к странице", await p.locator(".sfw-text").isVisible());
  await p.context().close();
}
// J. Боковые панели
{
  const p = await fresh();
  check("J: панели скрыты при открытии", await p.locator("#left").isHidden());
  await p.evaluate(() => window.app.workspace.leaves[0].detach()); await settle();
  check("J: панели вернулись после закрытия", await p.locator("#left").isVisible());
  await p.context().close();
}
// K. Быстрое закрытие и письмо во время сохранения
{
  const p = await fresh();
  await type(p, "успел написать");
  await p.evaluate(() => window.app.workspace.leaves[0].detach()); await settle();
  check("K: закрытие сразу после ввода сохраняет текст", (await content(p)) === "успел написать", await content(p));
  await p.context().close();

  const q = await fresh();
  for (let i = 0; i < 12; i++) { await type(q, `часть${i} `); await q.clock.runFor(i % 3 ? 200 : 600); }
  await save(q); await save(q);
  check("K: всё написанное дошло до файла", (await content(q)) === (await value(q)) && (await value(q)).includes("часть11"), await content(q));
  await q.context().close();
}
// L. Статистика письма
{
  const p = await fresh();
  await type(p, "раз"); await p.clock.fastForward(10000);
  await type(p, " два"); await p.clock.fastForward(10000);
  await type(p, " три"); await p.clock.fastForward(45000);
  await type(p, " четыре"); await p.clock.fastForward(5000);
  await type(p, " пять");
  const s = await p.evaluate(() => window.plugin.days["2026-11-18"]);
  check("L: одна пауза", s.pauses === 1, s);
  check("L: время письма без паузы", s.activeMs >= 25000 && s.activeMs < 28000, s);
  check("L: сессия одна", s.sessions === 1, s);
  await p.context().close();
}
// M. Настройки
{
  const p = await fresh();
  await p.evaluate(() => window.plugin.settingTab.display());
  const names = await p.evaluate(() => [...window.plugin.settingTab.containerEl.querySelectorAll(".setting-item-name")].map((n) => n.textContent));
  check("M: все настройки на месте", names.join("|") === "Папка для записей|Цель на день|Начало дня|Пауза, секунд|Скрывать боковые панели|Счётчик в строке состояния|Перенос в дневные заметки|Куда переносится запись|Переносить автоматически|Заголовок раздела|Добавлять итог дня", names);
  await p.evaluate(() => { window.plugin.settings.folder = "Письмо/Утро"; return window.plugin.settingsChanged({ folderChanged: true }); });
  await p.clock.runFor(1200); await settle();
  await type(p, "в новой папке");
  await save(p);
  check("M: вложенная папка создана", (await content(p, "Письмо/Утро/2026-11-18.md")) === "в новой папке");
  await p.evaluate(() => { window.plugin.settings.goal = 3; return window.plugin.settingsChanged(); }); await settle();
  check("M: новая цель применяется сразу", await p.locator(".sfw.is-done").count() === 1);
  await p.context().close();
}
// Снимки экрана
if (process.env.SHOTS) {
  const passage = `Сегодня с утра шёл мелкий дождь, и окно на кухне запотело так, что двор превратился в акварель. Я долго стоял с чашкой и думал, что писать, а потом понял: писать надо именно об этом, о том, как не знаешь, с чего начать.

Есть странное удовольствие в том, чтобы не перечитывать. Слово идёт за словом, мысль цепляется за мысль, и через какое-то время рука начинает знать больше, чем голова. Кое-что из этого потом окажется мусором, но мусор здесь никому не мешает.

Вчера я снова вспоминал дом у реки, скрипучую лестницу и запах яблок в кладовке. Почему память хранит именно запахи? Наверное, потому что их нельзя пересказать, а значит, нельзя и испортить пересказом.`;
  const filler = Array(14).fill(passage).join("\n\n");
  const stat = (w, m, pz) => ({ activeMs: m * 60000, pauses: pz, longestFlowMs: Math.round(m / 2) * 60000, sessions: 1, baseWords: 0, goalActiveMs: m * 56000 });
  const seed = {}; const days = {};
  const pattern = [812, 790, 934, 760, 0, 402, 768, 1105, 755, 780, 816, 840, 760, 771, 790, 802, 777];
  pattern.forEach((n, i) => { const d = `2026-11-${String(i + 1).padStart(2, "0")}`; if (n) { seed[`750 слов/${d}.md`] = words(n); days[d] = stat(n, Math.round(n / 31), (i * 7) % 5); } });
  for (let d = 12; d <= 31; d++) { if (d % 9) seed[`750 слов/2026-10-${d}.md`] = words(760 + d); }
  const shot = async (p, name) => { await settle(350); await p.screenshot({ path: `${OUT}/${name}.png` }); };

  const a = await fresh({ seed, data: { settings: {}, days } });
  await type(a, passage); await save(a); await a.mouse.move(600, 300); await a.clock.runFor(3000); await shot(a, "1-write-light");
  await a.locator(".sfw-text").fill(""); await type(a, filler.split(/\s+/).slice(0, 780).join(" ")); await a.clock.runFor(3000); await a.mouse.move(610, 310); await shot(a, "2-done-light");
  await a.locator('[aria-label="Календарь и статистика"]').click(); await a.locator('.sfw-cell[aria-label^="11"]').click(); await shot(a, "3-ledger-light");
  await a.context().close();

  const b = await fresh({ seed, data: { settings: {}, days }, theme: "dark" });
  await type(b, passage); await save(b); await b.clock.runFor(3000); await shot(b, "4-write-dark");
  await b.locator('[aria-label="Календарь и статистика"]').click(); await shot(b, "5-ledger-dark");
  await b.context().close();

  const m = await fresh({ seed, data: { settings: {}, days }, search: "?mobile=1", viewport: { width: 390, height: 780 } });
  await m.evaluate(() => { document.getElementById("ribbon").style.display = "none"; document.getElementById("left").style.display = "none"; document.getElementById("right").style.display = "none"; });
  await type(m, passage); await save(m); await m.clock.runFor(3000); await shot(m, "6-write-mobile");
  await m.locator('[aria-label="Календарь и статистика"]').click(); await shot(m, "7-ledger-mobile");
  await m.context().close();

  const e = await fresh({});
  await e.clock.runFor(3000); await shot(e, "8-empty");
  await e.context().close();
}
console.log(`\nПроверок пройдено: ${passed}, не пройдено: ${failed.length}`);
await browser.close();
process.exit(failed.length ? 1 : 0);
