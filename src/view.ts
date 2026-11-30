import { ItemView, Notice, Platform, setIcon, TFile, WorkspaceLeaf } from "obsidian";
import {
  ActivityTracker,
  computeTotals,
  counted,
  countWords,
  DayStats,
  daySentences,
  formatDayLong,
  formatDayShort,
  formatNumber,
  goalSentence,
  monthCells,
  monthSummary,
  monthTitle,
  streakLabel,
  streakSentences,
  totalsSentences,
  WEEKDAY_SHORT,
  WORD_FORMS,
} from "./core";
import type SevenFiftyPlugin from "./main";

export const VIEW_TYPE = "seven-fifty-words";
export type ViewMode = "write" | "ledger";

const SAVE_DELAY_MS = 500;
const SAVE_RETRY_MS = 5000;
const TYPING_IDLE_MS = 2500;
const FRESH_NOTE_MS = 7000;
const DAY_CHECK_MS = 15_000;
/** Если человек не пишет столько времени, новый день открывается сам. */
const NEW_DAY_IDLE_MS = 5 * 60_000;

export class WritingView extends ItemView {
  navigation = false;

  private date = "";
  private file: TFile | null = null;
  private savedText = "";
  private dirty = false;
  private words = 0;
  private saveFailed = false;
  private loading = false;
  private closed = false;
  private lastInputAt = 0;
  private queue: Promise<void> = Promise.resolve();

  private stats: DayStats | null = null;
  private tracker: ActivityTracker | null = null;

  private saveTimer: number | null = null;
  private typingTimer: number | null = null;
  private freshTimer: number | null = null;

  private mode: ViewMode = "write";
  private calendarYear = 0;
  private calendarMonth = 0;
  private selectedDay = "";
  private sidebarsBefore: { left: boolean; right: boolean } | null = null;

  private rootEl!: HTMLElement;
  private dateEl!: HTMLElement;
  private streakEl!: HTMLElement;
  private ledgerButton!: HTMLElement;
  private sidebarsButton: HTMLElement | null = null;
  private newDayEl!: HTMLElement;
  private pageEl!: HTMLElement;
  private headEl!: HTMLElement;
  private headCountEl!: HTMLElement;
  private headGoalEl!: HTMLElement;
  private textareaEl!: HTMLTextAreaElement;
  private noteEl!: HTMLElement;
  private ledgerEl!: HTMLElement;

  constructor(
    leaf: WorkspaceLeaf,
    private readonly plugin: SevenFiftyPlugin,
  ) {
    super(leaf);
  }

  getViewType(): string {
    return VIEW_TYPE;
  }

  getDisplayText(): string {
    return "750 слов";
  }

  getIcon(): string {
    return "feather";
  }

  async onOpen(): Promise<void> {
    this.buildInterface();
    // Не ждём здесь готовности плагина: при запуске Obsidian открывает вкладки
    // раньше, чем заканчивает загрузку хранилища.
    void this.plugin.ready.then(() => this.loadDay(this.plugin.today()));

    this.registerInterval(window.setInterval(() => this.checkDay(), DAY_CHECK_MS));
    this.registerDomEvent(window, "focus", () => this.checkDay());
    this.registerDomEvent(document, "visibilitychange", () => {
      // На телефоне приложение могут закрыть сразу после сворачивания.
      if (document.visibilityState === "hidden") void this.plugin.flushAll();
      else this.checkDay();
    });
  }

  async onClose(): Promise<void> {
    this.closed = true;
    await this.flush();
    await this.plugin.runAutoTransfer();
    this.restoreSidebars();
    this.plugin.clearLiveWords();
    await this.plugin.persist();
  }

  /* ---------- Открытие ---------- */

  async present(mode: ViewMode): Promise<void> {
    this.checkDay();
    this.setMode(mode);
    if (mode === "write") {
      if (this.plugin.settings.hideSidebars) this.hideSidebars();
      this.focusText();
    }
  }

  async reload(): Promise<void> {
    await this.loadDay(this.plugin.today());
  }

  refresh(): void {
    this.updateCounter();
    this.updateHeader();
    this.updateNote();
    if (this.mode === "ledger") this.renderLedger();
  }

  dayChanged(date: string): void {
    if (date === this.date) this.enqueue(() => this.syncFromDisk());
    this.updateHeader();
    if (this.mode === "ledger") this.renderLedger();
  }

  /* ---------- Разметка ---------- */

  private buildInterface(): void {
    const root = this.contentEl;
    root.empty();
    root.addClass("sfw");
    this.rootEl = root;

    const bar = root.createDiv({ cls: "sfw-bar" });
    this.dateEl = bar.createDiv({ cls: "sfw-date" });
    const tools = bar.createDiv({ cls: "sfw-tools" });
    this.streakEl = tools.createDiv({ cls: "sfw-streak" });
    this.ledgerButton = this.iconButton(tools, "calendar-days", "Календарь и статистика", () =>
      this.setMode(this.mode === "write" ? "ledger" : "write"),
    );
    if (!Platform.isMobile) {
      this.sidebarsButton = this.iconButton(tools, "maximize", "Скрыть или показать боковые панели", () =>
        this.toggleSidebars(),
      );
    }

    this.newDayEl = root.createDiv({ cls: "sfw-newday" });
    this.newDayEl.createSpan({ text: "Наступил новый день. Эта страница пока открыта." });
    this.newDayEl
      .createEl("button", { text: "Начать новую страницу" })
      .addEventListener("click", () => void this.loadDay(this.plugin.today()));
    this.newDayEl.hide();

    this.pageEl = root.createDiv({ cls: "sfw-page" });
    const margin = this.pageEl.createDiv({ cls: "sfw-margin" });
    const track = margin.createDiv({ cls: "sfw-track" });
    track.createDiv({ cls: "sfw-rule" });
    for (const position of ["first", "second", "third"]) {
      track.createDiv({ cls: `sfw-tick sfw-tick-${position}` });
    }
    track.createDiv({ cls: "sfw-ink" });
    this.headEl = track.createDiv({ cls: "sfw-head" });
    this.headCountEl = this.headEl.createDiv({ cls: "sfw-head-count" });
    this.headGoalEl = this.headEl.createDiv({ cls: "sfw-head-goal" });

    const column = this.pageEl.createDiv({ cls: "sfw-column" });
    this.textareaEl = column.createEl("textarea", {
      cls: "sfw-text",
      attr: { "aria-label": "Страница на сегодня", spellcheck: "true" },
    });
    this.textareaEl.disabled = true;
    this.noteEl = column.createDiv({ cls: "sfw-note", attr: { "aria-live": "polite" } });

    this.ledgerEl = root.createDiv({ cls: "sfw-ledger", attr: { tabindex: "-1" } });
    this.ledgerEl.hide();

    this.registerDomEvent(this.textareaEl, "beforeinput", (event) => {
      if (this.shouldOpenNewDay()) {
        event.preventDefault();
        void this.loadDay(this.plugin.today());
      }
    });
    this.registerDomEvent(this.textareaEl, "input", () => this.handleInput());
    this.registerDomEvent(this.textareaEl, "blur", () => void this.flush());
    this.registerDomEvent(this.textareaEl, "keydown", (event) => {
      if (event.key !== "Tab" || event.shiftKey) return;
      event.preventDefault();
      this.textareaEl.setRangeText("\t", this.textareaEl.selectionStart, this.textareaEl.selectionEnd, "end");
      this.handleInput();
    });
    this.registerDomEvent(root, "mousemove", () => this.stopTyping());
    this.registerDomEvent(root, "keydown", (event) => {
      if (event.key === "Escape" && this.mode === "ledger") this.setMode("write");
    });
  }

  private iconButton(parent: HTMLElement, icon: string, label: string, onClick: () => void): HTMLElement {
    const button = parent.createEl("button", {
      cls: "clickable-icon sfw-icon",
      attr: { "aria-label": label, type: "button" },
    });
    setIcon(button, icon);
    button.addEventListener("click", onClick);
    return button;
  }

  private setMode(mode: ViewMode): void {
    this.mode = mode;
    this.pageEl.toggle(mode === "write");
    this.ledgerEl.toggle(mode === "ledger");
    this.ledgerButton.toggleClass("is-active", mode === "ledger");
    if (mode === "ledger") {
      const [year, month] = this.plugin.today().split("-").map(Number);
      this.calendarYear = year;
      this.calendarMonth = month;
      this.selectedDay = this.plugin.today();
      this.renderLedger();
      this.ledgerEl.focus({ preventScroll: true });
      // Настройки дневных заметок могли измениться: обновляем ссылку на заметку.
      void this.plugin.refreshDailySettings().then(() => {
        if (this.mode === "ledger") this.renderLedger();
      });
    } else {
      this.focusText();
    }
  }

  /* ---------- Загрузка дня ---------- */

  private async loadDay(date: string): Promise<void> {
    if (this.loading) return;
    this.loading = true;
    this.textareaEl.disabled = true;
    try {
      await this.flush();
      const file = this.plugin.fileFor(date);
      const text = file ? await this.app.vault.read(file) : "";
      if (this.closed) return;
      this.date = date;
      this.file = file;
      this.savedText = text;
      this.dirty = false;
      this.saveFailed = false;
      this.stats = this.plugin.days[date] ?? null;
      this.tracker = null;
      this.lastInputAt = 0;
      this.textareaEl.value = text;
      this.words = countWords(text);
      this.plugin.setLiveWords(date, this.words);
      this.newDayEl.hide();
      this.refresh();
    } finally {
      this.textareaEl.disabled = false;
      this.loading = false;
    }
    this.focusText();
  }

  private focusText(): void {
    if (this.mode !== "write" || this.loading) return;
    if (this.app.workspace.getActiveViewOfType(WritingView) !== this) return;
    const end = this.textareaEl.value.length;
    this.textareaEl.focus();
    if (this.textareaEl.selectionStart === 0 && this.textareaEl.selectionEnd === 0) {
      this.textareaEl.setSelectionRange(end, end);
      this.textareaEl.scrollTop = this.textareaEl.scrollHeight;
    }
  }

  private shouldOpenNewDay(): boolean {
    return (
      !this.loading &&
      this.date !== "" &&
      this.plugin.today() !== this.date &&
      Date.now() - this.lastInputAt >= NEW_DAY_IDLE_MS
    );
  }

  private checkDay(): void {
    if (this.date === "" || this.loading) return;
    if (this.plugin.today() === this.date) {
      this.newDayEl.hide();
    } else if (this.shouldOpenNewDay()) {
      void this.loadDay(this.plugin.today());
    } else {
      this.newDayEl.show();
    }
  }

  /* ---------- Письмо ---------- */

  private handleInput(): void {
    const now = Date.now();
    this.lastInputAt = now;

    if (!this.tracker) {
      this.stats = this.plugin.statsFor(this.date, this.words);
      this.tracker = new ActivityTracker(this.stats, this.plugin.settings.pauseSeconds * 1000);
    }
    this.tracker.input(now);

    const before = this.words;
    this.words = countWords(this.textareaEl.value);
    this.plugin.setLiveWords(this.date, this.words);

    const { goal } = this.plugin.settings;
    const stats = this.stats;
    if (stats && before < goal && this.words >= goal && stats.goalActiveMs === null) {
      stats.goalActiveMs = stats.activeMs;
      this.showFreshNote();
    }
    this.plugin.markStatsChanged();

    this.dirty = true;
    this.updateCounter();
    this.updateHeader();
    this.startTyping();
    this.scheduleSave(SAVE_DELAY_MS);
  }

  private startTyping(): void {
    this.rootEl.addClass("is-typing");
    if (this.typingTimer !== null) window.clearTimeout(this.typingTimer);
    this.typingTimer = window.setTimeout(() => this.stopTyping(), TYPING_IDLE_MS);
  }

  private stopTyping(): void {
    if (!this.rootEl.hasClass("is-typing")) return;
    this.rootEl.removeClass("is-typing");
    this.updateNote();
  }

  private showFreshNote(): void {
    this.updateNote();
    this.noteEl.addClass("is-fresh");
    if (this.freshTimer !== null) window.clearTimeout(this.freshTimer);
    this.freshTimer = window.setTimeout(() => this.noteEl.removeClass("is-fresh"), FRESH_NOTE_MS);
  }

  /* ---------- Сохранение ---------- */

  private enqueue(task: () => Promise<void>): Promise<void> {
    this.queue = this.queue.then(task, task);
    return this.queue;
  }

  private scheduleSave(delay: number): void {
    if (this.saveTimer !== null) window.clearTimeout(this.saveTimer);
    this.saveTimer = window.setTimeout(() => {
      this.saveTimer = null;
      void this.enqueue(() => this.save());
    }, delay);
  }

  async flush(): Promise<void> {
    if (this.saveTimer !== null) {
      window.clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }
    await this.enqueue(() => this.save());
  }

  private async save(): Promise<void> {
    if (!this.dirty) return;
    const text = this.textareaEl.value;
    try {
      if (!this.file) this.file = this.plugin.fileFor(this.date);
      if (!this.file) {
        if (text.trim() === "") {
          this.dirty = false;
          return;
        }
        this.file = await this.createOrAdopt(text);
      }
      if (this.file && this.savedText !== text) await this.writeToFile(this.file, text);
      this.dirty = this.textareaEl.value !== text;
      this.markSaved();
      this.plugin.noteSaved(this.date, countWords(text));
    } catch (error) {
      console.error("750 слов: не удалось сохранить запись", error);
      this.markSaveFailed();
    }
  }

  /** Создаёт файл дня. Если он уже появился, например через синхронизацию, берёт его. */
  private async createOrAdopt(text: string): Promise<TFile | null> {
    try {
      const file = await this.plugin.createDayFile(this.date, text);
      this.savedText = text;
      return file;
    } catch (error) {
      const existing = this.plugin.fileFor(this.date);
      if (existing) return existing;
      const path = `${this.plugin.folderPath()}/${this.date}.md`;
      const found = this.app.vault.getAbstractFileByPath(path);
      if (found instanceof TFile) return found;
      throw error;
    }
  }

  private async writeToFile(file: TFile, text: string): Promise<void> {
    const expected = this.savedText;
    const external: { text: string | null } = { text: null };
    await this.app.vault.process(file, (current) => {
      if (current !== expected && current !== text) external.text = current;
      return text;
    });
    this.savedText = text;
    if (external.text !== null && external.text.trim() !== "") {
      await this.plugin.saveConflictCopy(this.date, external.text);
    }
  }

  private markSaved(): void {
    if (!this.saveFailed) return;
    this.saveFailed = false;
    this.updateNote();
  }

  private markSaveFailed(): void {
    if (!this.saveFailed) new Notice("Запись не сохранена. Текст остаётся на экране, повторяю попытку.", 8000);
    this.saveFailed = true;
    this.updateNote();
    this.scheduleSave(SAVE_RETRY_MS);
  }

  /** Подхватывает изменения файла, сделанные не на этом экране. */
  private async syncFromDisk(): Promise<void> {
    const file = this.plugin.fileFor(this.date);
    if (!file) {
      if (this.file) {
        this.file = null;
        this.savedText = "";
        if (!this.dirty) this.replaceText("");
      }
      return;
    }
    this.file = file;
    const current = await this.app.vault.read(file);
    if (current === this.savedText) return;
    if (current === this.textareaEl.value) {
      this.savedText = current;
      this.dirty = false;
      return;
    }
    // Если на экране есть несохранённый текст, расхождение разберёт save().
    if (this.dirty) return;
    this.savedText = current;
    this.replaceText(current);
  }

  private replaceText(text: string): void {
    const atEnd = this.textareaEl.selectionStart === this.textareaEl.value.length;
    const position = atEnd ? text.length : Math.min(this.textareaEl.selectionStart, text.length);
    this.textareaEl.value = text;
    this.textareaEl.setSelectionRange(position, position);
    this.words = countWords(text);
    this.plugin.setLiveWords(this.date, this.words);
    this.refresh();
  }

  /* ---------- Показания на экране ---------- */

  private updateCounter(): void {
    const { goal } = this.plugin.settings;
    const progress = Math.min(1, this.words / goal);
    const done = this.words >= goal;
    this.rootEl.style.setProperty("--sfw-progress", String(progress));
    this.rootEl.toggleClass("is-done", done);
    this.headCountEl.setText(formatNumber(this.words));
    this.headGoalEl.setText(`из ${formatNumber(goal)}`);
    this.textareaEl.placeholder = `Пишите о чём угодно. Цель на сегодня: ${counted(goal, WORD_FORMS)}.`;
  }

  private updateHeader(): void {
    if (this.date) this.dateEl.setText(formatDayLong(this.date));
    this.streakEl.setText(streakLabel(this.plugin.streak().current));
  }

  private updateNote(): void {
    this.noteEl.toggleClass("is-error", this.saveFailed);
    if (this.saveFailed) {
      this.noteEl.setText("Запись не сохранена. Текст остаётся на экране, повторяю попытку.");
    } else if (this.words >= this.plugin.settings.goal) {
      this.noteEl.setText(goalSentence(this.words, this.stats ?? undefined));
    } else {
      this.noteEl.setText("");
    }
  }

  /* ---------- Боковые панели ---------- */

  private hideSidebars(): void {
    if (Platform.isMobile || this.sidebarsBefore) return;
    const { leftSplit, rightSplit } = this.app.workspace;
    this.sidebarsBefore = { left: leftSplit.collapsed, right: rightSplit.collapsed };
    leftSplit.collapse();
    rightSplit.collapse();
    this.sidebarsButton?.addClass("is-active");
  }

  private restoreSidebars(): void {
    if (!this.sidebarsBefore) return;
    const { leftSplit, rightSplit } = this.app.workspace;
    if (!this.sidebarsBefore.left) leftSplit.expand();
    if (!this.sidebarsBefore.right) rightSplit.expand();
    this.sidebarsBefore = null;
    this.sidebarsButton?.removeClass("is-active");
  }

  private toggleSidebars(): void {
    if (this.sidebarsBefore) this.restoreSidebars();
    else this.hideSidebars();
  }

  /* ---------- Календарь и статистика ---------- */

  private shiftMonth(amount: number): void {
    const index = this.calendarYear * 12 + (this.calendarMonth - 1) + amount;
    this.calendarYear = Math.floor(index / 12);
    this.calendarMonth = (index % 12) + 1;
    this.renderLedger();
    const label = amount < 0 ? "Предыдущий месяц" : "Следующий месяц";
    const button = this.ledgerEl.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`);
    if (button && !button.disabled) button.focus();
    else this.ledgerEl.focus({ preventScroll: true });
  }

  private renderLedger(): void {
    const el = this.ledgerEl;
    const scroll = el.scrollTop;
    el.empty();
    const column = el.createDiv({ cls: "sfw-ledger-column" });
    const { goal } = this.plugin.settings;
    const today = this.plugin.today();
    const words = this.plugin.wordsByDay();

    const back = column.createEl("button", { cls: "sfw-back", text: "Вернуться к странице" });
    back.addEventListener("click", () => this.setMode("write"));

    const heading = column.createDiv({ cls: "sfw-month" });
    heading.createEl("h2", { text: monthTitle(this.calendarYear, this.calendarMonth) });
    const nav = heading.createDiv({ cls: "sfw-month-nav" });
    this.iconButton(nav, "chevron-left", "Предыдущий месяц", () => this.shiftMonth(-1));
    const next = this.iconButton(nav, "chevron-right", "Следующий месяц", () => this.shiftMonth(1));
    const currentMonth = today.slice(0, 7);
    const shownMonth = `${this.calendarYear}-${String(this.calendarMonth).padStart(2, "0")}`;
    next.toggleAttribute("disabled", shownMonth >= currentMonth);

    const summary = monthSummary(words, goal, this.calendarYear, this.calendarMonth, today);
    column.createEl("p", {
      cls: "sfw-sentence",
      text: `Дней с выполненной целью: ${summary.goalDays} из ${summary.elapsedDays}. Слов за месяц: ${formatNumber(summary.words)}.`,
    });

    const grid = column.createDiv({ cls: "sfw-calendar" });
    for (const name of WEEKDAY_SHORT) grid.createDiv({ cls: "sfw-weekday", text: name });
    for (const key of monthCells(this.calendarYear, this.calendarMonth)) {
      if (key === null) {
        grid.createDiv({ cls: "sfw-cell-empty" });
        continue;
      }
      this.renderCell(grid, key, words[key] ?? 0, goal, today);
    }

    this.renderSelectedDay(column, words[this.selectedDay] ?? 0, goal, today);

    column.createEl("h3", { text: "За всё время" });
    const totals = computeTotals(words, goal, this.plugin.days);
    if (totals.daysWritten === 0) {
      column.createEl("p", {
        cls: "sfw-sentence",
        text: "Итоги появятся после первой записи.",
      });
    } else {
      const streak = this.plugin.streak();
      column.createEl("p", { cls: "sfw-sentence", text: streakSentences(streak).join(" ") });
      column.createEl("p", { cls: "sfw-sentence", text: totalsSentences(totals).join(" ") });
    }
    el.scrollTop = scroll;
  }

  private renderCell(grid: HTMLElement, key: string, count: number, goal: number, today: string): void {
    const day = Number(key.slice(8));
    const future = key > today;
    const cell = grid.createEl("button", {
      cls: "sfw-cell",
      attr: {
        type: "button",
        "aria-label": `${formatDayShort(key)}: ${counted(count, WORD_FORMS)}`,
      },
    });
    cell.toggleClass("is-goal", count >= goal);
    cell.toggleClass("is-today", key === today);
    cell.toggleClass("is-selected", key === this.selectedDay);
    cell.toggleClass("is-future", future);
    if (future) cell.setAttribute("disabled", "");
    const fill = cell.createDiv({ cls: "sfw-cell-ink" });
    fill.style.setProperty("--sfw-fill", `${Math.min(100, (count / goal) * 100)}%`);
    cell.createSpan({ cls: "sfw-cell-day", text: String(day) });
    cell.addEventListener("click", () => {
      this.selectedDay = key;
      this.renderLedger();
      this.ledgerEl.querySelector<HTMLElement>(".sfw-cell.is-selected")?.focus();
    });
  }

  private renderSelectedDay(column: HTMLElement, count: number, goal: number, today: string): void {
    const key = this.selectedDay;
    const section = column.createDiv({ cls: "sfw-day" });
    section.createEl("h3", { text: formatDayLong(key) });
    section.createEl("p", {
      cls: "sfw-sentence",
      text: daySentences(key, count, goal, this.plugin.days[key], today).join(" "),
    });
    const file = this.plugin.fileFor(key);
    if (!file || count === 0) return;

    const actions = section.createDiv({ cls: "sfw-day-actions" });
    if (key !== today) this.linkButton(actions, "Открыть запись", file);
    const transfer = actions.createEl("button", { cls: "sfw-open", text: "Перенести в дневную заметку" });
    transfer.addEventListener("click", async () => {
      transfer.disabled = true;
      await this.plugin.transferToDailyNote(key);
      if (this.mode === "ledger") this.renderLedger();
      else transfer.disabled = false;
    });
    const daily = this.plugin.existingDailyNote(key);
    if (daily) this.linkButton(actions, "Открыть дневную заметку", daily);
  }

  private linkButton(parent: HTMLElement, text: string, file: TFile): void {
    parent
      .createEl("button", { cls: "sfw-open", text })
      .addEventListener("click", () => void this.app.workspace.getLeaf("tab").openFile(file));
  }
}
