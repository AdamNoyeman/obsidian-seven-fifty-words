// Сценарии переноса записи в дневную заметку.
import path from "node:path";
import { chromium } from "playwright";
import { pathToFileURL } from "node:url";

const OUT = process.env.SHOTS;
const url = pathToFileURL(path.resolve("harness/index.html")).href;
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || undefined, args: ["--no-sandbox"] });
let passed = 0; const failed = [];
const check = (name, cond, extra) => { if (cond) passed++; else { failed.push(name); console.log("  НЕ ПРОШЛО:", name, extra === undefined ? "" : JSON.stringify(extra)); } };
const settle = (ms = 80) => new Promise((r) => setTimeout(r, ms));
const TODAY = "750 слов/2026-11-28.md";
const words = (n, w = "слово") => Array(n).fill(w).join(" ");
const CORE = { folder: "Дневник", format: "YYYY-MM-DD", template: "Шаблоны/День" };
const TEMPLATE = "# {{title}}\n\n{{date:D MMMM YYYY}}, {{time}}\n\n## Задачи\n";

async function fresh({ seed = {}, data = null, daily = CORE, periodic, search = "", viewport = { width: 1280, height: 800 }, open = "write" } = {}) {
  const ctx = await browser.newContext({ timezoneId: "Europe/Amsterdam", viewport, locale: "ru-RU", hasTouch: !!search, isMobile: !!search });
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  await page.clock.install({ time: new Date("2026-11-28T10:00:00+01:00") });
  await page.goto(url + search);
  await page.evaluate((d) => { window.__data = d; window.__notices = []; }, data);
  await page.evaluate(([s, d, p]) => window.boot(s, d, p), [{ "Шаблоны/День.md": TEMPLATE, ...seed }, daily, periodic]);
  if (open) await page.evaluate((m) => window.plugin.open(m), open);
  await settle();
  page.errors = errors;
  return page;
}
const content = (p, f) => p.evaluate((f) => window.app.vault.content.get(f) ?? null, f);
const notices = (p) => p.evaluate(() => window.__notices.splice(0));
const command = (p, id) => p.evaluate(async (id) => { const c = window.plugin.commands.find((c) => c.id === id); await c.callback(); await new Promise((r) => setTimeout(r, 60)); }, id);
const type = async (p, text) => { await p.locator(".sfw-text").focus(); await p.keyboard.insertText(text); };
const save = async (p) => { await p.clock.runFor(700); await settle(); };
const blocks = (t) => (t.match(/^%%750-слов /gm) ?? []).length;

// 1. Новая дневная заметка по шаблону
{
  const stats = { activeMs: 24 * 60000, pauses: 3, longestFlowMs: 600000, sessions: 1, baseWords: 0, goalActiveMs: 1 };
  const p = await fresh({ seed: { "750 слов/2026-11-27.md": words(800) }, data: { settings: {}, days: { "2026-11-28": stats } } });
  await type(p, "Утро. " + words(780));
  await save(p);
  const before = await content(p, TODAY);
  const streakBefore = await p.evaluate(() => window.plugin.streak());
  await command(p, "transfer-today");
  const note = await content(p, "Дневник/2026-11-28.md");
  check("1: заметка создана в папке дневника", note !== null);
  check("1: шаблон применён", note?.startsWith("# 2026-11-28\n\n28 November 2026, 10:00\n\n## Задачи\n\n%%750-слов 2026-11-28 "), note?.slice(0, 120));
  check("1: заголовок и текст", note?.includes("\n## 750 слов\n\nУтро. слово слово"));
  check("1: итог дня", note?.includes("*781 слово за 24 минуты, 33 слова в минуту, 3 паузы. Цель выполнена.*\n%%/750-слов%%\n"), note?.slice(-140));
  check("1: запись осталась на месте", (await content(p, TODAY)) === before);
  check("1: серия не изменилась", JSON.stringify(await p.evaluate(() => window.plugin.streak())) === JSON.stringify(streakBefore));
  check("1: статистика осталась", (await p.evaluate(() => window.plugin.days["2026-11-28"].pauses)) === 3);
  check("1: дневная заметка не считается записью", (await p.evaluate(() => Object.keys(window.plugin.wordsByDay()).sort().join())) === "2026-11-27,2026-11-28");
  check("1: сообщение", (await notices(p)).join() === "Запись за 28 ноября перенесена в дневную заметку «2026-11-28».");

  // 2. Повторный перенос обновляет раздел
  await type(p, " Вечером дописал ещё.");
  await command(p, "transfer-today"); // без ожидания сохранения
  const note2 = await content(p, "Дневник/2026-11-28.md");
  check("2: раздел один", blocks(note2) === 1, blocks(note2));
  check("2: дописанное попало в заметку", note2.includes("Вечером дописал ещё."));
  check("2: шаблон на месте", note2.includes("## Задачи"));
  check("2: сообщение об обновлении", (await notices(p)).join() === "Запись за 28 ноября обновлена в дневной заметке «2026-11-28».");
  await command(p, "transfer-today");
  check("2: без изменений", (await notices(p)).join() === "В дневной заметке «2026-11-28» уже есть эта запись.");

  // 3. Ручные правки в дневной заметке
  await p.evaluate(() => { const v = window.app.vault; const f = v.getAbstractFileByPath("Дневник/2026-11-28.md"); return v.modify(f, v.content.get(f.path).replace("Вечером дописал ещё.", "Вечером дописал ещё. И поправил руками.")); });
  await type(p, " Ночью ещё строка.");
  const edited = await content(p, "Дневник/2026-11-28.md");
  const run = p.evaluate(() => window.plugin.commands.find((c) => c.id === "transfer-today").callback());
  await settle(150);
  check("3: спрашивает перед заменой", (await p.locator(".modal-title").textContent()) === "Заменить запись в дневной заметке?");
  check("3: объясняет, что пропадёт", (await p.locator(".modal-content p").textContent()).includes("правки пропадут"));
  await p.locator(".modal button", { hasText: "Отмена" }).click(); await run; await settle();
  check("3: отмена ничего не меняет", (await content(p, "Дневник/2026-11-28.md")) === edited);
  check("3: после отмены без сообщений", (await notices(p)).length === 0);
  const run2 = p.evaluate(() => window.plugin.commands.find((c) => c.id === "transfer-today").callback());
  await settle(150);
  await p.locator(".modal button", { hasText: "Заменить" }).click(); await run2; await settle();
  const replaced = await content(p, "Дневник/2026-11-28.md");
  check("3: замена после подтверждения", replaced.includes("Ночью ещё строка.") && !replaced.includes("руками") && blocks(replaced) === 1);
  check("3: окно закрыто", (await p.locator(".modal").count()) === 0);
  check("1-3: без ошибок", p.errors.length === 0, p.errors);
  await p.context().close();
}
// 4. Существующая заметка, без заголовка и итога
{
  const p = await fresh({ seed: { "Дневник/2026-11-28.md": "Своя заметка.\n- пункт\n", [TODAY]: "Текст дня." }, data: { settings: { transferHeading: "", transferStats: false }, days: {} } });
  await command(p, "transfer-today");
  const note = await content(p, "Дневник/2026-11-28.md");
  check("4: дописано в конец без заголовка и итога", /^Своя заметка\.\n- пункт\n\n%%750-слов 2026-11-28 \w+%%\nТекст дня\.\n%%\/750-слов%%\n$/.test(note), note);
  await p.context().close();
}
// 5. Настройки только в файле, вложенный формат
{
  const p = await fresh({ daily: {}, seed: { ".obsidian/daily-notes.json": JSON.stringify({ folder: "Журнал/", format: "YYYY/MM/YYYY-MM-DD" }), [TODAY]: "Текст." } });
  await command(p, "transfer-today");
  check("5: вложенные папки по формату", (await content(p, "Журнал/2026/11/2026-11-28.md"))?.includes("Текст.") === true);
  await p.context().close();
}
// 6. Та же папка, что у записей
{
  const p = await fresh({ daily: { folder: "750 слов", format: "YYYY-MM-DD" }, seed: { [TODAY]: "Текст." } });
  await command(p, "transfer-today");
  check("6: не портит запись", (await content(p, TODAY)) === "Текст.");
  check("6: объясняет причину", (await notices(p)).join().includes("один и тот же файл"));
  await p.context().close();
}
// 7. Календарь: перенос прошлого дня
{
  const stat = { activeMs: 20 * 60000, pauses: 0, longestFlowMs: 0, sessions: 1, baseWords: 0, goalActiveMs: 1 };
  const p = await fresh({ seed: { "750 слов/2026-11-27.md": words(800), "750 слов/Архив/2026-11-20.md": words(900) }, data: { settings: {}, days: { "2026-11-27": stat } } });
  check("9: вложенные папки не считаются записями", !(await p.evaluate(() => "2026-11-20" in window.plugin.wordsByDay())));
  await p.locator('[aria-label="Календарь и статистика"]').click(); await settle();
  check("7: для сегодня без записи кнопки нет", (await p.locator(".sfw-day-actions").count()) === 0);
  await p.locator('.sfw-cell[aria-label^="27"]').click(); await settle();
  check("7: кнопки дня", (await p.locator(".sfw-day-actions button").allTextContents()).join("|") === "Открыть запись|Перенести в дневную заметку");
  await p.locator(".sfw-day-actions button", { hasText: "Перенести" }).click(); await settle(200);
  const note = await content(p, "Дневник/2026-11-27.md");
  check("7: перенесён выбранный день", note?.includes("*800 слов за 20 минут, 40 слов в минуту, без пауз. Цель выполнена.*"), note?.slice(-120));
  check("7: появилась ссылка на заметку", (await p.locator(".sfw-day-actions button").allTextContents()).join("|") === "Открыть запись|Перенести в дневную заметку|Открыть дневную заметку");
  if (OUT) { await p.mouse.move(5, 5); await settle(300); await p.screenshot({ path: `${OUT}/ledger-transfer.png` }); }
  await p.locator(".sfw-day-actions button", { hasText: "Открыть дневную" }).click(); await settle();
  check("7: открывает дневную заметку", (await p.evaluate(() => window.__opened)) === "Дневник/2026-11-27.md");
  check("7: без ошибок", p.errors.length === 0, p.errors);
  await p.context().close();
}
// 8. Пустой день
{
  const p = await fresh();
  await command(p, "transfer-today");
  check("8: пустой день не создаёт заметку", (await content(p, "Дневник/2026-11-28.md")) === null);
  check("8: сообщение", (await notices(p)).join() === "За 28 ноября записи нет, переносить нечего.");
  await p.context().close();
}
// 10. Periodic Notes
{
  const p = await fresh({ periodic: { enabled: true, folder: "Periodic/Daily", format: "DD.MM.YYYY", template: "" }, seed: { [TODAY]: "Текст." } });
  await command(p, "transfer-today");
  check("10: учитывает Periodic Notes", (await content(p, "Periodic/Daily/28.11.2026.md")) !== null);
  await p.context().close();
}
// 12. Настройки
{
  const p = await fresh();
  await p.evaluate(() => window.plugin.settingTab.display()); await settle();
  const desc = await p.evaluate(() => [...window.plugin.settingTab.containerEl.querySelectorAll(".setting-item-description")].map((d) => d.textContent));
  check("12: видно, куда переносится", desc.some((d) => d.startsWith("папка «Дневник», имя по формату YYYY-MM-DD. Это задаётся в настройках плагина «Ежедневные заметки».")), desc);
  await p.evaluate(() => { const i = window.plugin.settingTab.containerEl.querySelectorAll("input[type=text]"); const h = [...i].find((x) => x.value === "750 слов" && x.placeholder === "Без заголовка"); h.value = "Утренние страницы"; h.dispatchEvent(new Event("input")); });
  await settle();
  check("12: заголовок сохраняется", (await p.evaluate(() => window.__data.settings.transferHeading)) === "Утренние страницы");
  await p.context().close();
}
// 13. Телефон
{
  const p = await fresh({ search: "?mobile=1", viewport: { width: 390, height: 844 }, seed: { "750 слов/2026-11-27.md": words(800) } });
  await p.evaluate(() => { for (const id of ["ribbon", "left", "right", "status"]) document.getElementById(id).style.display = "none"; document.body.classList.add("is-mobile"); });
  await p.locator('[aria-label="Календарь и статистика"]').tap(); await settle();
  await p.locator('.sfw-cell[aria-label^="27"]').tap(); await settle();
  await p.locator(".sfw-day-actions button", { hasText: "Перенести" }).tap(); await settle(200);
  check("13: перенос касанием", (await content(p, "Дневник/2026-11-27.md")) !== null);
  const sizes = await p.evaluate(() => [...document.querySelectorAll(".sfw-day-actions button")].map((b) => Math.round(b.getBoundingClientRect().height)));
  check("13: кнопки под палец", sizes.every((h) => h >= 44), sizes);
  const overflow = await p.evaluate(() => document.documentElement.scrollWidth > innerWidth);
  check("13: без горизонтальной прокрутки", !overflow);
  if (OUT) { await p.locator(".sfw-day").scrollIntoViewIfNeeded(); await settle(300); await p.screenshot({ path: `${OUT}/ledger-transfer-mobile.png` }); }
  await p.context().close();
}

// 14. Автоперенос
{
  const DAILY = "Дневник/2026-11-28.md";
  const note = (p) => content(p, DAILY);
  const writes = (p) => p.evaluate(() => window.app.vault.writes);

  // По умолчанию выключен
  const off = await fresh();
  await type(off, words(800)); await save(off); await off.clock.runFor(15000); await settle();
  check("14: по умолчанию выключен", (await note(off)) === null);
  await off.context().close();

  const p = await fresh({ data: { settings: { autoTransfer: true }, days: {} } });
  await type(p, words(749)); await save(p); await p.clock.runFor(15000); await settle();
  check("14: до цели ничего не переносится", (await note(p)) === null);
  await notices(p);
  await type(p, " финал"); await save(p);
  await p.clock.runFor(8000); await settle();
  check("14: ждёт паузы в письме", (await note(p)) === null);
  await p.clock.runFor(3000); await settle();
  const first = await note(p);
  check("14: после паузы запись перенесена", first?.includes("слово финал") === true && blocks(first) === 1);
  check("14: одно сообщение о переносе", (await notices(p)).join() === "Запись за 28 ноября перенесена в дневную заметку «2026-11-28».");

  // Пока человек пишет, заметка не переписывается
  const w0 = await writes(p);
  for (let i = 0; i < 6; i++) { await type(p, ` дальше${i}`); await p.clock.runFor(4000); await settle(20); }
  const midNote = await note(p);
  check("14: во время письма заметка не трогается", !midNote.includes("дальше0"));
  await p.clock.runFor(11000); await settle();
  const updated = await note(p);
  check("14: после паузы обновлена", updated.includes("дальше5") && blocks(updated) === 1);
  check("14: обновление без сообщений", (await notices(p)).length === 0);
  const fileWrites = (await writes(p)) - w0;
  check("14: дневная заметка записана один раз", fileWrites <= 8, fileWrites); // 6 сохранений записи + 1 заметка

  // Уход со страницы переносит сразу
  await type(p, " перед закрытием");
  await p.evaluate(() => window.app.workspace.leaves[0].detach()); await settle(150);
  check("14: при закрытии страницы перенос сразу", (await note(p)).includes("перед закрытием"));
  await p.context().close();

  // Сворачивание приложения
  const m = await fresh({ data: { settings: { autoTransfer: true }, days: {} } });
  await type(m, words(760)); await save(m); await notices(m);
  await m.evaluate(() => { Object.defineProperty(document, "visibilityState", { value: "hidden", configurable: true }); document.dispatchEvent(new Event("visibilitychange")); });
  await settle(150);
  check("14: при сворачивании перенос сразу", (await note(m))?.includes("слово") === true);
  await m.context().close();

  // Ручные правки в заметке
  const e = await fresh({ data: { settings: { autoTransfer: true }, days: {} } });
  await type(e, words(760)); await save(e); await e.clock.runFor(11000); await settle(); await notices(e);
  await e.evaluate((f) => { const v = window.app.vault; const file = v.getAbstractFileByPath(f); return v.modify(file, v.content.get(f).replace("слово слово", "Своя правка.")); }, DAILY);
  const editedNote = await note(e);
  await type(e, " новое"); await save(e); await e.clock.runFor(11000); await settle();
  check("14: правки не затёрты", (await note(e)) === editedNote);
  check("14: без вопросов во время письма", (await e.locator(".modal").count()) === 0);
  check("14: одно предупреждение", (await notices(e)).join().startsWith("Раздел «750 слов» в заметке «2026-11-28» правили вручную"));
  await type(e, " ещё"); await save(e); await e.clock.runFor(11000); await settle();
  check("14: предупреждение не повторяется", (await notices(e)).length === 0);
  const manual = e.evaluate(() => window.plugin.commands.find((c) => c.id === "transfer-today").callback());
  await settle(150);
  await e.locator(".modal button", { hasText: "Заменить" }).click(); await manual; await settle();
  check("14: ручной перенос заменяет после вопроса", (await note(e)).includes("новое ещё") && !(await note(e)).includes("Своя правка."));
  await notices(e);
  await type(e, " после замены"); await save(e); await e.clock.runFor(11000); await settle();
  check("14: после замены автоперенос снова работает", (await note(e)).includes("после замены"));
  check("14: и снова молча", (await notices(e)).length === 0);
  await e.context().close();

  // Ручной перенос, пока ждёт автоперенос
  const r = await fresh({ data: { settings: { autoTransfer: true }, days: {} } });
  await type(r, words(760)); await save(r); await notices(r);
  await command(r, "transfer-today");
  await r.clock.runFor(11000); await settle();
  check("14: одно сообщение, без «уже есть»", (await notices(r)).join() === "Запись за 28 ноября перенесена в дневную заметку «2026-11-28».");
  await r.context().close();

  // Включение и выключение в настройках
  const t = await fresh({ seed: { [TODAY]: words(800) } });
  await t.evaluate(() => window.plugin.settingTab.display()); await settle();
  const toggle = () => t.evaluate(() => { const item = [...window.plugin.settingTab.containerEl.querySelectorAll(".setting-item")].find((i) => i.textContent.includes("Переносить автоматически")); const c = item.querySelector("input[type=checkbox]"); c.checked = !c.checked; c.dispatchEvent(new Event("change")); });
  await toggle(); await settle(); await t.clock.runFor(11000); await settle();
  check("14: включение подхватывает выполненную сегодня цель", (await note(t))?.includes("слово") === true);
  check("14: настройка сохранена", (await t.evaluate(() => window.__data.settings.autoTransfer)) === true);
  await toggle(); await settle();
  await type(t, " после выключения"); await save(t); await t.clock.runFor(11000); await settle();
  check("14: после выключения не переносится", !(await note(t)).includes("после выключения"));
  check("14: автоперенос без ошибок", t.errors.length === 0, t.errors);
  await t.context().close();
}
console.log(`\nПроверок пройдено: ${passed}, не пройдено: ${failed.length}`);
await browser.close();
process.exit(failed.length ? 1 : 0);
