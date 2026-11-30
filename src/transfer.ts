/**
 * Перенос записи в дневную заметку без зависимости от Obsidian.
 *
 * Запись вставляется разделом между двумя невидимыми в режиме чтения отметками:
 *
 *   %%750-слов 2026-11-28 1k9x0q%%
 *   ## 750 слов
 *   текст
 *   *итог дня*
 *   %%/750-слов%%
 *
 * В первой отметке хранится отпечаток вставленного текста. По нему видно,
 * правили ли раздел в дневной заметке после переноса.
 */

import type { DayStats } from "./core.ts";
import { counted, WORD_FORMS, workSentence } from "./core.ts";

const START_RE = /^%%750-слов (\d{4}-\d{2}-\d{2}) ([0-9a-z]+)%%[ \t]*$/gm;
const END_RE = /^%%\/750-слов%%[ \t]*$/m;
const END_LINE = "%%/750-слов%%";

export type UpsertStatus = "added" | "replaced" | "unchanged" | "edited";

export interface UpsertResult {
  status: UpsertStatus;
  text: string;
}

function normalize(text: string): string {
  return text.replace(/\r\n?/g, "\n").replace(/\s+$/, "");
}

/** Короткий отпечаток текста (FNV-1a). */
export function fingerprint(text: string): string {
  let hash = 0x811c9dc5;
  for (const char of normalize(text)) {
    hash ^= char.codePointAt(0) ?? 0;
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(36);
}

export function transferStatsLine(words: number, goal: number, stats: DayStats | undefined): string {
  const result = words >= goal ? "Цель выполнена." : `Цель: ${counted(goal, WORD_FORMS)}.`;
  return `${workSentence(words, stats)} ${result}`;
}

export function buildBody(text: string, heading: string, statsLine: string | null): string {
  const parts: string[] = [];
  if (heading.trim()) parts.push(`## ${heading.trim()}`);
  parts.push(normalize(text));
  if (statsLine) parts.push(`*${statsLine}*`);
  return parts.join("\n\n");
}

function buildBlock(date: string, body: string, eol: string): string {
  const lines = `%%750-слов ${date} ${fingerprint(body)}%%\n${normalize(body)}\n${END_LINE}`;
  return eol === "\n" ? lines : lines.replace(/\n/g, eol);
}

interface FoundBlock {
  start: number;
  end: number;
  body: string;
  storedPrint: string;
}

/** Ищет последний целый раздел за этот день. */
function findBlock(note: string, date: string): FoundBlock | null {
  let found: FoundBlock | null = null;
  START_RE.lastIndex = 0;
  for (let match = START_RE.exec(note); match; match = START_RE.exec(note)) {
    if (match[1] !== date) continue;
    const afterStart = match.index + match[0].length;
    const rest = note.slice(afterStart);
    const endMatch = END_RE.exec(rest);
    if (!endMatch) continue;
    const bodyStart = afterStart + (note.startsWith("\r\n", afterStart) ? 2 : 1);
    const endLineStart = afterStart + endMatch.index;
    found = {
      start: match.index,
      end: endLineStart + endMatch[0].length,
      body: note.slice(bodyStart, Math.max(bodyStart, endLineStart)),
      storedPrint: match[2],
    };
  }
  return found;
}

/**
 * Добавляет раздел в конец заметки или заменяет прежний.
 * Если прежний раздел правили вручную, без force ничего не меняет.
 */
export function upsertBlock(note: string, date: string, body: string, force = false): UpsertResult {
  const eol = note.includes("\r\n") ? "\r\n" : "\n";
  const block = buildBlock(date, body, eol);
  const existing = findBlock(note, date);

  if (!existing) {
    const base = note.replace(/\s+$/, "");
    const text = base ? `${base}${eol}${eol}${block}${eol}` : `${block}${eol}`;
    return { status: "added", text };
  }

  if (normalize(existing.body) === normalize(body)) return { status: "unchanged", text: note };
  if (fingerprint(existing.body) !== existing.storedPrint && !force) {
    return { status: "edited", text: note };
  }
  return {
    status: "replaced",
    text: note.slice(0, existing.start) + block + note.slice(existing.end),
  };
}

/** Подставляет {{title}}, {{date}}, {{time}} и {{date:ФОРМАТ}}, как плагин «Ежедневные заметки». */
export function fillTemplate(
  template: string,
  title: string,
  formatDate: (format?: string) => string,
  formatTime: (format?: string) => string,
): string {
  return template.replace(
    /{{\s*(date|time|title)\s*(?::([^}]*))?}}/gi,
    (_all, kind: string, format: string | undefined) => {
      const custom = format?.trim() || undefined;
      switch (kind.toLowerCase()) {
        case "title":
          return title;
        case "date":
          return formatDate(custom);
        default:
          return formatTime(custom);
      }
    },
  );
}
