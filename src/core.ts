/**
 * Логика плагина без зависимости от Obsidian: подсчёт слов, даты, серия,
 * статистика и русские формулировки. Всё здесь проверяется автотестами.
 */

export interface DayStats {
  /** Время письма без пауз, мс. */
  activeMs: number;
  pauses: number;
  longestFlowMs: number;
  sessions: number;
  /** Сколько слов уже было на странице, когда началось измерение. */
  baseWords: number;
  /** Время письма к моменту выполнения цели, мс. */
  goalActiveMs: number | null;
}

export type WordsByDay = Record<string, number>;

export function newDayStats(baseWords = 0): DayStats {
  return {
    activeMs: 0,
    pauses: 0,
    longestFlowMs: 0,
    sessions: 0,
    baseWords,
    goalActiveMs: null,
  };
}

/* ---------- Подсчёт слов ---------- */

const FRONTMATTER_RE = /^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/;
const INVISIBLE_RE = /[­​-‍⁠﻿]/g;
const WORD_RE =
  /[\p{L}\p{N}][\p{L}\p{M}\p{N}]*(?:['’ʼ\-‐‑][\p{L}\p{N}][\p{L}\p{M}\p{N}]*)*/gu;

export function countWords(text: string): number {
  const body = text.replace(INVISIBLE_RE, "").replace(FRONTMATTER_RE, "");
  const found = body.match(WORD_RE);
  return found ? found.length : 0;
}

/* ---------- Даты ---------- */

const pad = (n: number): string => String(n).padStart(2, "0");

export function dayKey(year: number, month: number, day: number): string {
  return `${year}-${pad(month)}-${pad(day)}`;
}

function keyToUtc(key: string): Date {
  const [y, m, d] = key.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d));
}

export function isDayKey(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  return keyToUtc(value).toISOString().slice(0, 10) === value;
}

export function addDays(key: string, amount: number): string {
  const date = keyToUtc(key);
  date.setUTCDate(date.getUTCDate() + amount);
  return date.toISOString().slice(0, 10);
}

/** Текущий день с учётом часа, в который он начинается. */
export function logicalDayKey(now: Date, dayStartHour: number): string {
  const shifted = new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate(),
    now.getHours() - dayStartHour,
    now.getMinutes(),
  );
  return dayKey(shifted.getFullYear(), shifted.getMonth() + 1, shifted.getDate());
}

export function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

/** Ячейки месяца с понедельника; пустые места заполнены null. */
export function monthCells(year: number, month: number): (string | null)[] {
  const firstWeekday = (new Date(Date.UTC(year, month - 1, 1)).getUTCDay() + 6) % 7;
  const cells: (string | null)[] = Array(firstWeekday).fill(null);
  const total = daysInMonth(year, month);
  for (let day = 1; day <= total; day++) cells.push(dayKey(year, month, day));
  while (cells.length % 7 !== 0) cells.push(null);
  return cells;
}

/* ---------- Серия и итоги ---------- */

export interface Streak {
  current: number;
  best: number;
  todayDone: boolean;
}

/**
 * День засчитывается только при выполненной цели. Сегодняшний день не обрывает
 * серию, пока он не закончился.
 */
export function computeStreak(words: WordsByDay, goal: number, today: string): Streak {
  const done = (key: string): boolean => (words[key] ?? 0) >= goal;
  const todayDone = done(today);

  let current = 0;
  let cursor = todayDone ? today : addDays(today, -1);
  while (done(cursor)) {
    current++;
    cursor = addDays(cursor, -1);
  }

  let best = 0;
  let run = 0;
  let previous: string | null = null;
  for (const key of Object.keys(words).filter((k) => k <= today && done(k)).sort()) {
    run = previous !== null && addDays(previous, 1) === key ? run + 1 : 1;
    best = Math.max(best, run);
    previous = key;
  }
  return { current, best, todayDone };
}

export interface MonthSummary {
  goalDays: number;
  elapsedDays: number;
  words: number;
}

export function monthSummary(
  words: WordsByDay,
  goal: number,
  year: number,
  month: number,
  today: string,
): MonthSummary {
  const summary: MonthSummary = { goalDays: 0, elapsedDays: 0, words: 0 };
  for (let day = 1; day <= daysInMonth(year, month); day++) {
    const key = dayKey(year, month, day);
    if (key > today) break;
    summary.elapsedDays++;
    const count = words[key] ?? 0;
    summary.words += count;
    if (count >= goal) summary.goalDays++;
  }
  return summary;
}

export interface Totals {
  words: number;
  daysWritten: number;
  goalDays: number;
  bestDay: { key: string; words: number } | null;
  averageWpm: number | null;
}

export function computeTotals(
  words: WordsByDay,
  goal: number,
  stats: Record<string, DayStats>,
): Totals {
  const totals: Totals = {
    words: 0,
    daysWritten: 0,
    goalDays: 0,
    bestDay: null,
    averageWpm: null,
  };
  let measuredWords = 0;
  let measuredMs = 0;
  for (const [key, count] of Object.entries(words)) {
    if (count <= 0) continue;
    totals.words += count;
    totals.daysWritten++;
    if (count >= goal) totals.goalDays++;
    if (!totals.bestDay || count > totals.bestDay.words) totals.bestDay = { key, words: count };
    const day = stats[key];
    if (day && day.activeMs > 0 && count > day.baseWords) {
      measuredWords += count - day.baseWords;
      measuredMs += day.activeMs;
    }
  }
  if (measuredMs >= MIN_MEASURED_MS) {
    totals.averageWpm = Math.round(measuredWords / (measuredMs / 60000));
  }
  return totals;
}

/* ---------- Время письма ---------- */

const MIN_MEASURED_MS = 30_000;

/** Считает время письма по нажатиям: всё, что дольше порога, становится паузой. */
export class ActivityTracker {
  private last: number | null = null;
  private flowMs = 0;
  private readonly stats: DayStats;
  private readonly pauseMs: number;

  constructor(stats: DayStats, pauseMs: number) {
    this.stats = stats;
    this.pauseMs = pauseMs;
  }

  input(now: number): void {
    if (this.last === null) {
      this.stats.sessions++;
    } else {
      const gap = Math.max(0, now - this.last);
      if (gap < this.pauseMs) {
        this.stats.activeMs += gap;
        this.flowMs += gap;
        this.stats.longestFlowMs = Math.max(this.stats.longestFlowMs, this.flowMs);
      } else {
        this.stats.pauses++;
        this.flowMs = 0;
      }
    }
    this.last = now;
  }
}

export function dayWpm(stats: DayStats, words: number): number | null {
  const written = words - stats.baseWords;
  if (stats.activeMs < MIN_MEASURED_MS || written <= 0) return null;
  return Math.round(written / (stats.activeMs / 60000));
}

/* ---------- Русские формулировки ---------- */

type Forms = readonly [string, string, string];

export const WORD_FORMS: Forms = ["слово", "слова", "слов"];
export const DAY_FORMS: Forms = ["день", "дня", "дней"];
const MINUTE_FORMS: Forms = ["минуту", "минуты", "минут"];
const HOUR_FORMS: Forms = ["час", "часа", "часов"];
const PAUSE_FORMS: Forms = ["пауза", "паузы", "пауз"];
const TIMES_FORMS: Forms = ["раз", "раза", "раз"];

export function plural(n: number, forms: Forms): string {
  const abs = Math.abs(n);
  const lastTwo = abs % 100;
  const last = abs % 10;
  if (lastTwo >= 11 && lastTwo <= 14) return forms[2];
  if (last === 1) return forms[0];
  if (last >= 2 && last <= 4) return forms[1];
  return forms[2];
}

export function formatNumber(n: number): string {
  return String(n).replace(/\B(?=(\d{3})+(?!\d))/g, " ");
}

export function counted(n: number, forms: Forms): string {
  return `${formatNumber(n)} ${plural(n, forms)}`;
}

/** «24 минуты», «1 час 5 минут», «меньше минуты». */
export function formatDuration(ms: number): string {
  const minutes = Math.round(ms / 60000);
  if (minutes < 1) return "меньше минуты";
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  if (hours === 0) return counted(rest, MINUTE_FORMS);
  if (rest === 0) return counted(hours, HOUR_FORMS);
  return `${counted(hours, HOUR_FORMS)} ${counted(rest, MINUTE_FORMS)}`;
}

function durationWithPreposition(ms: number): string {
  return ms < 30_000 ? "меньше чем за минуту" : `за ${formatDuration(ms)}`;
}

const MONTHS_NOMINATIVE = [
  "Январь", "Февраль", "Март", "Апрель", "Май", "Июнь",
  "Июль", "Август", "Сентябрь", "Октябрь", "Ноябрь", "Декабрь",
];
const MONTHS_GENITIVE = [
  "января", "февраля", "марта", "апреля", "мая", "июня",
  "июля", "августа", "сентября", "октября", "ноября", "декабря",
];
const WEEKDAYS = [
  "воскресенье", "понедельник", "вторник", "среда", "четверг", "пятница", "суббота",
];
export const WEEKDAY_SHORT = ["пн", "вт", "ср", "чт", "пт", "сб", "вс"];

export function monthTitle(year: number, month: number): string {
  return `${MONTHS_NOMINATIVE[month - 1]} ${year}`;
}

export function formatDayShort(key: string): string {
  const date = keyToUtc(key);
  return `${date.getUTCDate()} ${MONTHS_GENITIVE[date.getUTCMonth()]}`;
}

export function formatDayLong(key: string): string {
  return `${WEEKDAYS[keyToUtc(key).getUTCDay()]}, ${formatDayShort(key)}`;
}

function pausesPhrase(pauses: number): string {
  return pauses === 0 ? "без пауз" : counted(pauses, PAUSE_FORMS);
}

/** «812 слов за 24 минуты, 34 слова в минуту, 3 паузы.» */
export function workSentence(words: number, stats: DayStats | undefined): string {
  const base = counted(words, WORD_FORMS);
  if (!stats || stats.sessions === 0) return `${base}.`;
  const parts = [`${base} ${durationWithPreposition(stats.activeMs)}`];
  const wpm = dayWpm(stats, words);
  if (wpm !== null) parts.push(`${counted(wpm, WORD_FORMS)} в минуту`);
  parts.push(pausesPhrase(stats.pauses));
  return `${parts.join(", ")}.`;
}

export function goalSentence(words: number, stats: DayStats | undefined): string {
  return `День засчитан: ${workSentence(words, stats)}`;
}

export function daySentences(
  key: string,
  words: number,
  goal: number,
  stats: DayStats | undefined,
  today: string,
): string[] {
  if (words <= 0) {
    return [key === today ? "Сегодня ещё ничего не написано." : "В этот день записи нет."];
  }
  const sentences = [workSentence(words, stats)];
  if (words >= goal) {
    sentences.push("Цель выполнена.");
  } else {
    const missing = counted(goal - words, WORD_FORMS);
    sentences.push(
      key === today ? `До цели осталось ${missing}.` : `До цели не хватило ${missing}.`,
    );
  }
  if (stats && stats.longestFlowMs >= 60_000) {
    sentences.push(`Самый долгий отрезок без пауз: ${formatDuration(stats.longestFlowMs)}.`);
  }
  return sentences;
}

export function streakLabel(current: number): string {
  return current === 0 ? "Серии пока нет" : `${counted(current, DAY_FORMS)} подряд`;
}

export function streakSentences(streak: Streak): string[] {
  const sentences: string[] = [];
  if (streak.current === 0) {
    sentences.push("Серия начнётся с первого дня с выполненной целью.");
  } else {
    sentences.push(`Серия: ${counted(streak.current, DAY_FORMS)} подряд.`);
    if (!streak.todayDone) sentences.push("Сегодняшний день ещё не засчитан.");
  }
  if (streak.best > 0) sentences.push(`Лучшая серия: ${counted(streak.best, DAY_FORMS)}.`);
  return sentences;
}

export function totalsSentences(totals: Totals): string[] {
  const sentences = [
    `Написано ${counted(totals.words, WORD_FORMS)} за ${counted(totals.daysWritten, DAY_FORMS)}.`,
    `Цель выполнена ${counted(totals.goalDays, TIMES_FORMS)}.`,
  ];
  if (totals.bestDay) {
    sentences.push(
      `Самый длинный день: ${formatDayShort(totals.bestDay.key)}, ${counted(totals.bestDay.words, WORD_FORMS)}.`,
    );
  }
  if (totals.averageWpm !== null) {
    sentences.push(`Средняя скорость: ${counted(totals.averageWpm, WORD_FORMS)} в минуту.`);
  }
  return sentences;
}
