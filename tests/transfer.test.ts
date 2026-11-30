import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { newDayStats } from "../src/core.ts";
import { buildBody, fillTemplate, fingerprint, transferStatsLine, upsertBlock } from "../src/transfer.ts";

const DATE = "2026-11-28";

function blockOf(text: string): string {
  const start = text.indexOf("%%750-слов");
  const end = text.indexOf("%%/750-слов%%") + "%%/750-слов%%".length;
  return text.slice(start, end);
}

describe("buildBody", () => {
  it("заголовок, текст и итог", () => {
    assert.equal(
      buildBody("Текст дня.\n\n", "750 слов", "800 слов."),
      "## 750 слов\n\nТекст дня.\n\n*800 слов.*",
    );
  });
  it("без заголовка и итога", () => {
    assert.equal(buildBody("Текст", "  ", null), "Текст");
  });
});

describe("upsertBlock", () => {
  const body = buildBody("Первая версия.", "750 слов", null);

  it("добавляет раздел в пустую заметку", () => {
    const result = upsertBlock("", DATE, body);
    assert.equal(result.status, "added");
    assert.equal(
      result.text,
      `%%750-слов ${DATE} ${fingerprint(body)}%%\n## 750 слов\n\nПервая версия.\n%%/750-слов%%\n`,
    );
  });

  it("добавляет в конец, не трогая остальное", () => {
    const note = "---\ntags: [дневник]\n---\n# 28 ноября\n\nПлан на день.\n\n\n";
    const result = upsertBlock(note, DATE, body);
    assert.equal(result.status, "added");
    assert.ok(result.text.startsWith("---\ntags: [дневник]\n---\n# 28 ноября\n\nПлан на день.\n\n%%750-слов"));
  });

  it("заменяет прежний раздел на месте", () => {
    const first = upsertBlock("До.\n", DATE, body).text + "\nПосле.\n";
    const second = buildBody("Вторая версия, длиннее.", "750 слов", null);
    const result = upsertBlock(first, DATE, second);
    assert.equal(result.status, "replaced");
    assert.ok(result.text.startsWith("До.\n\n%%750-слов"));
    assert.ok(result.text.endsWith("%%/750-слов%%\n\nПосле.\n"));
    assert.ok(result.text.includes("Вторая версия, длиннее."));
    assert.ok(!result.text.includes("Первая версия."));
    assert.equal((result.text.match(/%%750-слов /g) ?? []).length, 1);
  });

  it("ничего не меняет, если текст тот же", () => {
    const note = upsertBlock("", DATE, body).text;
    assert.deepEqual(upsertBlock(note, DATE, body), { status: "unchanged", text: note });
  });

  it("замечает ручные правки и без подтверждения их не трогает", () => {
    const note = upsertBlock("", DATE, body).text.replace("Первая версия.", "Первая версия, поправленная руками.");
    const next = buildBody("Новая версия.", "750 слов", null);
    assert.deepEqual(upsertBlock(note, DATE, next), { status: "edited", text: note });
    const forced = upsertBlock(note, DATE, next, true);
    assert.equal(forced.status, "replaced");
    assert.ok(forced.text.includes("Новая версия.") && !forced.text.includes("руками"));
  });

  it("после замены с подтверждением раздел снова считается нетронутым", () => {
    const note = upsertBlock("", DATE, body).text.replace("Первая", "Правленая");
    const forced = upsertBlock(note, DATE, buildBody("Вторая.", "750 слов", null), true).text;
    assert.equal(upsertBlock(forced, DATE, buildBody("Третья.", "750 слов", null)).status, "replaced");
  });

  it("разделы разных дней не мешают друг другу", () => {
    const note = upsertBlock(upsertBlock("", "2026-11-27", body).text, DATE, body).text;
    const result = upsertBlock(note, DATE, buildBody("Другое.", "750 слов", null));
    assert.equal(result.status, "replaced");
    assert.equal(blockOf(result.text).includes("2026-11-27"), true);
    assert.ok(result.text.includes("Первая версия.") && result.text.includes("Другое."));
  });

  it("если удалили конечную отметку, добавляет новый раздел, ничего не стирая", () => {
    const broken = upsertBlock("", DATE, body).text.replace("%%/750-слов%%\n", "");
    const result = upsertBlock(broken, DATE, buildBody("Новое.", "750 слов", null));
    assert.equal(result.status, "added");
    assert.ok(result.text.includes("Первая версия.") && result.text.includes("Новое."));
    const again = upsertBlock(result.text, DATE, buildBody("Ещё новее.", "750 слов", null));
    assert.equal(again.status, "replaced");
    assert.ok(again.text.includes("Первая версия.") && !again.text.includes("Новое."));
  });

  it("сохраняет переводы строк Windows", () => {
    const note = "Заметка.\r\nВторая строка.\r\n";
    const added = upsertBlock(note, DATE, body);
    assert.ok(!/[^\r]\n/.test(added.text), JSON.stringify(added.text));
    assert.equal(upsertBlock(added.text, DATE, body).status, "unchanged");
    assert.equal(upsertBlock(added.text, DATE, buildBody("Иначе.", "", null)).status, "replaced");
  });

  it("не путает отметку внутри строки с настоящей", () => {
    const note = "Пишу про %%750-слов 2026-11-28 abc%% в тексте.\n";
    assert.equal(upsertBlock(note, DATE, body).status, "added");
  });
});

describe("transferStatsLine", () => {
  it("с выполненной целью", () => {
    const stats = { ...newDayStats(0), activeMs: 24 * 60_000, pauses: 3, sessions: 1 };
    assert.equal(
      transferStatsLine(816, 750, stats),
      "816 слов за 24 минуты, 34 слова в минуту, 3 паузы. Цель выполнена.",
    );
  });
  it("без статистики и до цели", () => {
    assert.equal(transferStatsLine(300, 750, undefined), "300 слов. Цель: 750 слов.");
  });
});

describe("fillTemplate", () => {
  const date = (format?: string) => (format ? `D[${format}]` : "2026-11-28");
  const time = (format?: string) => (format ? `T[${format}]` : "09:15");
  it("подставляет поля как «Ежедневные заметки»", () => {
    assert.equal(
      fillTemplate("# {{title}}\n{{date}} {{time}}\n{{date:dddd, D MMMM}} {{ time : HH }} {{DATE}}", "2026-11-28", date, time),
      "# 2026-11-28\n2026-11-28 09:15\nD[dddd, D MMMM] T[HH] 2026-11-28",
    );
  });
  it("не трогает чужие поля", () => {
    assert.equal(fillTemplate("<% tp.date.now() %> {{query}}", "x", date, time), "<% tp.date.now() %> {{query}}");
  });
});
