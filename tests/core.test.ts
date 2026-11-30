import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  ActivityTracker,
  addDays,
  computeStreak,
  computeTotals,
  counted,
  countWords,
  dayKey,
  daySentences,
  dayWpm,
  daysInMonth,
  DAY_FORMS,
  formatDayLong,
  formatDuration,
  formatNumber,
  goalSentence,
  isDayKey,
  logicalDayKey,
  monthCells,
  monthSummary,
  newDayStats,
  plural,
  streakSentences,
  WORD_FORMS,
  workSentence,
} from "../src/core.ts";

describe("countWords", () => {
  const cases: [string, number][] = [
    ["", 0],
    ["   \n\t ", 0],
    ["Съешь же ещё этих мягких французских булок", 7],
    ["Слово — другое", 2],
    ["кое-что и что-то", 3],
    ["Ну… да! А?", 3],
    ["«кавычки» (скобки) [ещё]", 3],
    ["в 2026 году 750 слов", 5],
    ["don't stop it’s fine", 4],
    ["România și limba română", 4],
    ["ударе́ние и ёж", 3],
    ["пере­нос", 1],
    ["— – - ... !!!", 0],
    ["---\ntitle: тест заголовка\n---\nтри слова тут", 3],
    ["строка\nвторая\r\nтретья", 3],
  ];
  for (const [text, expected] of cases) {
    it(JSON.stringify(text), () => assert.equal(countWords(text), expected));
  }
  it("считает большой текст быстро", () => {
    const started = performance.now();
    assert.equal(countWords("слово ".repeat(50_000)), 50_000);
    assert.ok(performance.now() - started < 200);
  });
});

describe("даты", () => {
  it("проверяет ключи дней", () => {
    assert.ok(isDayKey("2026-11-18"));
    assert.ok(isDayKey("2028-02-29"));
    assert.ok(!isDayKey("2026-02-29"));
    assert.ok(!isDayKey("2026-13-01"));
    assert.ok(!isDayKey("2026-11-18 (копия 101010)"));
  });
  it("переходит через границы месяцев и лет", () => {
    assert.equal(addDays("2026-12-31", 1), "2027-01-01");
    assert.equal(addDays("2028-03-01", -1), "2028-02-29");
  });
  it("переходит через смену летнего времени", () => {
    assert.equal(addDays("2026-03-28", 1), "2026-03-29");
    assert.equal(addDays("2026-03-29", 1), "2026-03-30");
    assert.equal(addDays("2026-10-25", 1), "2026-10-26");
  });
  it("учитывает час начала дня", () => {
    const night = new Date(2026, 10, 18, 2, 30);
    assert.equal(logicalDayKey(night, 0), "2026-11-18");
    assert.equal(logicalDayKey(night, 4), "2026-11-17");
    assert.equal(logicalDayKey(new Date(2026, 10, 18, 4, 0), 4), "2026-11-18");
    assert.equal(logicalDayKey(new Date(2027, 0, 1, 1, 0), 3), "2026-12-31");
  });
  it("строит месяц с понедельника", () => {
    const november = monthCells(2026, 11);
    assert.equal(november.length % 7, 0);
    assert.deepEqual(november.slice(0, 7), [
      null, null, null, null, null, null, "2026-11-01",
    ]);
    assert.equal(november.filter(Boolean).length, 30);
    assert.equal(monthCells(2028, 2).filter(Boolean).length, 29);
    assert.equal(daysInMonth(2026, 2), 28);
  });
  it("называет день по-русски", () => {
    assert.equal(formatDayLong("2026-11-18"), "среда, 18 ноября");
  });
});

describe("computeStreak", () => {
  const today = "2026-11-18";
  it("пустая история", () => {
    assert.deepEqual(computeStreak({}, 750, today), { current: 0, best: 0, todayDone: false });
  });
  it("сегодня выполнено", () => {
    const words = { "2026-11-16": 750, "2026-11-17": 800, "2026-11-18": 751 };
    assert.deepEqual(computeStreak(words, 750, today), { current: 3, best: 3, todayDone: true });
  });
  it("незаконченный сегодняшний день не обрывает серию", () => {
    const words = { "2026-11-16": 750, "2026-11-17": 800, "2026-11-18": 100 };
    assert.deepEqual(computeStreak(words, 750, today), { current: 2, best: 2, todayDone: false });
  });
  it("749 слов обрывают серию", () => {
    const words = { "2026-11-15": 750, "2026-11-16": 749, "2026-11-17": 750 };
    assert.deepEqual(computeStreak(words, 750, today), { current: 1, best: 1, todayDone: false });
  });
  it("пропущенный вчерашний день обнуляет серию", () => {
    const words = { "2026-11-15": 750, "2026-11-16": 750 };
    assert.equal(computeStreak(words, 750, today).current, 0);
    assert.equal(computeStreak(words, 750, today).best, 2);
  });
  it("лучшая серия не теряется и идёт через границу месяца", () => {
    const words: Record<string, number> = {};
    for (let i = 0; i < 40; i++) words[addDays("2026-08-20", i)] = 900;
    words["2026-11-18"] = 900;
    const streak = computeStreak(words, 750, today);
    assert.equal(streak.current, 1);
    assert.equal(streak.best, 40);
  });
  it("будущие даты не считаются", () => {
    assert.equal(computeStreak({ "2026-11-19": 900 }, 750, today).best, 0);
  });
});

describe("итоги", () => {
  it("месяц считает только прошедшие дни", () => {
    const words = { "2026-11-01": 800, "2026-11-02": 100, "2026-10-31": 900 };
    assert.deepEqual(monthSummary(words, 750, 2026, 11, "2026-11-18"), {
      goalDays: 1,
      elapsedDays: 18,
      words: 900,
    });
    assert.equal(monthSummary({}, 750, 2026, 10, "2026-11-18").elapsedDays, 31);
    assert.equal(monthSummary({}, 750, 2026, 12, "2026-11-18").elapsedDays, 0);
  });
  it("общие итоги и средняя скорость", () => {
    const stats = { "2026-11-01": { ...newDayStats(0), activeMs: 600_000, sessions: 1 } };
    const totals = computeTotals({ "2026-11-01": 300, "2026-11-02": 900, "2026-11-03": 0 }, 750, stats);
    assert.equal(totals.words, 1200);
    assert.equal(totals.daysWritten, 2);
    assert.equal(totals.goalDays, 1);
    assert.deepEqual(totals.bestDay, { key: "2026-11-02", words: 900 });
    assert.equal(totals.averageWpm, 30);
  });
});

describe("ActivityTracker", () => {
  it("отделяет паузы от письма", () => {
    const stats = newDayStats();
    const tracker = new ActivityTracker(stats, 30_000);
    tracker.input(0);
    tracker.input(10_000);
    tracker.input(20_000);
    tracker.input(60_000); // пауза 40 с
    tracker.input(65_000);
    assert.equal(stats.sessions, 1);
    assert.equal(stats.activeMs, 25_000);
    assert.equal(stats.pauses, 1);
    assert.equal(stats.longestFlowMs, 20_000);
  });
  it("разрыв ровно на пороге считается паузой", () => {
    const stats = newDayStats();
    const tracker = new ActivityTracker(stats, 30_000);
    tracker.input(0);
    tracker.input(30_000);
    assert.equal(stats.pauses, 1);
    assert.equal(stats.activeMs, 0);
  });
  it("не ломается, если часы пошли назад", () => {
    const stats = newDayStats();
    const tracker = new ActivityTracker(stats, 30_000);
    tracker.input(10_000);
    tracker.input(5_000);
    assert.equal(stats.activeMs, 0);
  });
  it("скорость не считает слова, написанные до измерения", () => {
    const stats = { ...newDayStats(100), activeMs: 600_000, sessions: 1 };
    assert.equal(dayWpm(stats, 400), 30);
    assert.equal(dayWpm(stats, 100), null);
    assert.equal(dayWpm({ ...stats, activeMs: 5_000 }, 400), null);
  });
});

describe("русские формулировки", () => {
  it("склоняет числительные", () => {
    const expected: [number, string][] = [
      [0, "слов"], [1, "слово"], [2, "слова"], [4, "слова"], [5, "слов"], [11, "слов"],
      [12, "слов"], [14, "слов"], [21, "слово"], [22, "слова"], [101, "слово"],
      [111, "слов"], [750, "слов"], [751, "слово"], [1002, "слова"],
    ];
    for (const [n, form] of expected) assert.equal(plural(n, WORD_FORMS), form, String(n));
  });
  it("форматирует числа и длительность", () => {
    assert.equal(formatNumber(184020), "184 020");
    assert.equal(formatNumber(750), "750");
    assert.equal(counted(21, DAY_FORMS), "21 день");
    assert.equal(formatDuration(20_000), "меньше минуты");
    assert.equal(formatDuration(60_000), "1 минуту");
    assert.equal(formatDuration(24 * 60_000), "24 минуты");
    assert.equal(formatDuration(65 * 60_000), "1 час 5 минут");
    assert.equal(formatDuration(120 * 60_000), "2 часа");
  });
  it("собирает итог дня", () => {
    const stats = { ...newDayStats(0), activeMs: 24 * 60_000, pauses: 3, sessions: 1 };
    assert.equal(
      workSentence(816, stats),
      "816 слов за 24 минуты, 34 слова в минуту, 3 паузы.",
    );
    assert.equal(
      goalSentence(750, { ...stats, pauses: 0 }),
      "День засчитан: 750 слов за 24 минуты, 31 слово в минуту, без пауз.",
    );
    assert.equal(workSentence(800, undefined), "800 слов.");
  });
  it("различает сегодня и прошлые дни", () => {
    assert.deepEqual(daySentences("2026-11-18", 0, 750, undefined, "2026-11-18"), [
      "Сегодня ещё ничего не написано.",
    ]);
    assert.deepEqual(daySentences("2026-11-10", 0, 750, undefined, "2026-11-18"), [
      "В этот день записи нет.",
    ]);
    assert.equal(
      daySentences("2026-11-18", 700, 750, undefined, "2026-11-18")[1],
      "До цели осталось 50 слов.",
    );
    assert.equal(
      daySentences("2026-11-10", 700, 750, undefined, "2026-11-18")[1],
      "До цели не хватило 50 слов.",
    );
  });
  it("описывает серию", () => {
    assert.deepEqual(streakSentences({ current: 12, best: 31, todayDone: false }), [
      "Серия: 12 дней подряд.",
      "Сегодняшний день ещё не засчитан.",
      "Лучшая серия: 31 день.",
    ]);
  });
  it("dayKey дополняет нули", () => assert.equal(dayKey(2026, 3, 5), "2026-03-05"));
});
