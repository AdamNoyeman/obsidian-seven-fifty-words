import {
  debounce,
  moment,
  normalizePath,
  Notice,
  Platform,
  Plugin,
  TAbstractFile,
  TFile,
  TFolder,
} from "obsidian";
import {
  computeStreak,
  countWords,
  DayStats,
  formatDayShort,
  formatNumber,
  isDayKey,
  logicalDayKey,
  newDayStats,
  Streak,
  WordsByDay,
} from "./core";
import { confirmAction } from "./confirm";
import { DEFAULT_SETTINGS, SevenFiftySettings, SevenFiftySettingTab } from "./settings";
import { buildBody, fillTemplate, transferStatsLine, upsertBlock, UpsertStatus } from "./transfer";
import { VIEW_TYPE, ViewMode, WritingView } from "./view";

/** Через сколько после последнего сохранения срабатывает автоперенос. */
const AUTO_TRANSFER_DELAY_MS = 10_000;

interface PluginData {
  settings: SevenFiftySettings;
  days: Record<string, DayStats>;
}

interface IndexedDay {
  file: TFile;
  words: number;
}

export interface DailyNoteSettings {
  folder: string;
  format: string;
  template: string;
  /** Какой плагин задаёт дневные заметки. */
  source: "Ежедневные заметки" | "Periodic Notes";
}

interface RawDailySettings {
  enabled?: boolean;
  folder?: string;
  format?: string;
  template?: string;
}

export default class SevenFiftyPlugin extends Plugin {
  settings: SevenFiftySettings = { ...DEFAULT_SETTINGS };
  days: Record<string, DayStats> = {};

  /** Разрешается, когда прочитаны все записи из папки. */
  ready!: Promise<void>;

  private index = new Map<string, IndexedDay>();
  private live: { date: string; words: number } | null = null;
  private statusEl: HTMLElement | null = null;

  private dailyFromFile: RawDailySettings = {};

  private autoTimer: number | null = null;
  private autoPending: string | null = null;
  private transferQueue: Promise<unknown> = Promise.resolve();
  /** Предупреждения, которые автоперенос показывает только один раз. */
  private warned = new Set<string>();

  private requestPersist = debounce(() => void this.persist(), 3000, true);
  private requestReindex = debounce(() => void this.reindexAfterFolderChange(), 1000, true);

  async onload(): Promise<void> {
    await this.loadPluginData();

    this.registerView(VIEW_TYPE, (leaf) => new WritingView(leaf, this));
    this.addRibbonIcon("feather", "750 слов", () => void this.open("write"));
    this.addSettingTab(new SevenFiftySettingTab(this.app, this));

    this.addCommand({
      id: "open-today",
      name: "Открыть страницу на сегодня",
      callback: () => void this.open("write"),
    });
    this.addCommand({
      id: "open-stats",
      name: "Показать календарь и статистику",
      callback: () => void this.open("ledger"),
    });
    this.addCommand({
      id: "transfer-today",
      name: "Перенести сегодняшнюю запись в дневную заметку",
      callback: () => void this.transferToDailyNote(this.today()),
    });

    // На телефонах и планшетах строки состояния нет.
    if (!Platform.isMobile) {
      this.statusEl = this.addStatusBarItem();
      this.statusEl.addClass("sfw-status");
      this.statusEl.setAttr("aria-label", "Открыть страницу на сегодня");
      this.registerDomEvent(this.statusEl, "click", () => void this.open("write"));
    }

    this.registerEvent(
      this.app.workspace.on("quit", (tasks) => tasks.add(() => this.flushAll())),
    );

    this.ready = new Promise((resolve) => {
      this.app.workspace.onLayoutReady(() => {
        void Promise.all([this.rebuildIndex(), this.refreshDailySettings()]).then(() => {
          this.registerVaultEvents();
          this.refreshStatus();
          resolve();
        });
      });
    });
  }

  onunload(): void {
    if (this.autoTimer !== null) window.clearTimeout(this.autoTimer);
    void this.persist();
  }

  /* ---------- Данные ---------- */

  private async loadPluginData(): Promise<void> {
    const stored = ((await this.loadData()) ?? {}) as Partial<PluginData>;
    this.settings = { ...DEFAULT_SETTINGS, ...(stored.settings ?? {}) };
    this.days = stored.days ?? {};
  }

  async persist(): Promise<void> {
    await this.saveData({ settings: this.settings, days: this.days } satisfies PluginData);
  }

  markStatsChanged(): void {
    this.requestPersist();
  }

  async settingsChanged(options: { folderChanged?: boolean } = {}): Promise<void> {
    await this.persist();
    if (!this.settings.autoTransfer) this.cancelAutoTransfer();
    if (options.folderChanged) this.requestReindex();
    this.refreshAll();
  }

  /** Сохраняет всё несохранённое и сразу выполняет отложенный автоперенос. */
  async flushAll(): Promise<void> {
    await this.flushViews();
    await this.runAutoTransfer();
  }

  private async flushViews(): Promise<void> {
    await Promise.all(this.views().map((view) => view.flush()));
    await this.persist();
  }

  /* ---------- Записи ---------- */

  folderPath(): string {
    return normalizePath(this.settings.folder.trim() || DEFAULT_SETTINGS.folder);
  }

  today(): string {
    return logicalDayKey(new Date(), this.settings.dayStartHour);
  }

  fileFor(date: string): TFile | null {
    return this.index.get(date)?.file ?? null;
  }

  wordsByDay(): WordsByDay {
    const words: WordsByDay = {};
    for (const [date, day] of this.index) words[date] = day.words;
    if (this.live) words[this.live.date] = this.live.words;
    return words;
  }

  streak(): Streak {
    return computeStreak(this.wordsByDay(), this.settings.goal, this.today());
  }

  statsFor(date: string, baseWords: number): DayStats {
    return (this.days[date] ??= newDayStats(baseWords));
  }

  /** Показывает новый счёт сразу, не дожидаясь записи на диск. */
  setLiveWords(date: string, words: number): void {
    this.live = { date, words };
    this.refreshStatus();
  }

  clearLiveWords(): void {
    this.live = null;
    this.refreshStatus();
  }

  async createDayFile(date: string, text: string): Promise<TFile> {
    await this.ensureFolder(this.folderPath());
    const file = await this.app.vault.create(normalizePath(`${this.folderPath()}/${date}.md`), text);
    this.index.set(date, { file, words: countWords(text) });
    return file;
  }

  /** Сохраняет версию, пришедшую извне, чтобы при расхождении ничего не пропало. */
  async saveConflictCopy(date: string, text: string): Promise<void> {
    await this.ensureFolder(this.folderPath());
    const stamp = new Date().toTimeString().slice(0, 8).replace(/:/g, "");
    let path = normalizePath(`${this.folderPath()}/${date} (копия ${stamp}).md`);
    for (let n = 2; this.app.vault.getAbstractFileByPath(path); n++) {
      path = normalizePath(`${this.folderPath()}/${date} (копия ${stamp}-${n}).md`);
    }
    await this.app.vault.create(path, text);
    new Notice(
      `Запись за ${formatDayShort(date)} изменилась вне этого окна. Другая версия сохранена рядом как копия.`,
      10000,
    );
  }

  async ensureFolder(path: string): Promise<void> {
    let current = "";
    for (const part of path.split("/")) {
      current = current ? `${current}/${part}` : part;
      if (this.app.vault.getAbstractFileByPath(current) instanceof TFolder) continue;
      try {
        await this.app.vault.createFolder(current);
      } catch (error) {
        if (!(this.app.vault.getAbstractFileByPath(current) instanceof TFolder)) throw error;
      }
    }
  }

  /** Дата записи по файлу. Учитываются только файлы прямо в папке записей. */
  private dateOf(file: TAbstractFile): string | null {
    if (!(file instanceof TFile) || file.extension !== "md") return null;
    const slash = file.path.lastIndexOf("/");
    const dir = slash === -1 ? "" : file.path.slice(0, slash);
    if (dir !== this.folderPath()) return null;
    return isDayKey(file.basename) ? file.basename : null;
  }

  private async rebuildIndex(): Promise<void> {
    const next = new Map<string, IndexedDay>();
    const files = this.app.vault.getMarkdownFiles();
    await Promise.all(
      files.map(async (file) => {
        const date = this.dateOf(file);
        if (!date) return;
        next.set(date, { file, words: countWords(await this.app.vault.cachedRead(file)) });
      }),
    );
    this.index = next;
  }

  private async indexFile(file: TAbstractFile): Promise<void> {
    const date = this.dateOf(file);
    if (!date || !(file instanceof TFile)) return;
    const text = await this.app.vault.cachedRead(file);
    this.index.set(date, { file, words: countWords(text) });
    this.dayChanged(date);
  }

  private forget(path: string): void {
    for (const [date, day] of this.index) {
      if (day.file.path === path) {
        this.index.delete(date);
        this.dayChanged(date);
      }
    }
  }

  private registerVaultEvents(): void {
    const { vault } = this.app;
    this.registerEvent(vault.on("create", (file) => void this.indexFile(file)));
    this.registerEvent(vault.on("modify", (file) => void this.indexFile(file)));
    this.registerEvent(vault.on("delete", (file) => this.forget(file.path)));
    this.registerEvent(
      vault.on("rename", (file, oldPath) => {
        this.forget(oldPath);
        for (const [date, day] of this.index) {
          if (day.file === file && this.dateOf(file) !== date) {
            this.index.delete(date);
            this.dayChanged(date);
          }
        }
        void this.indexFile(file);
      }),
    );
  }

  private async reindexAfterFolderChange(): Promise<void> {
    await this.flushAll();
    await this.rebuildIndex();
    await Promise.all(this.views().map((view) => view.reload()));
    this.refreshAll();
  }

  /* ---------- Перенос в дневную заметку ---------- */

  /** Настройки дневных заметок: из Periodic Notes, если он включён, иначе из «Ежедневных заметок». */
  dailyNoteSettings(): DailyNoteSettings {
    const app = this.app as unknown as {
      plugins?: { getPlugin?: (id: string) => { settings?: { daily?: RawDailySettings } } | null };
      internalPlugins?: {
        getPluginById?: (id: string) => { instance?: { options?: RawDailySettings } } | null;
      };
    };
    const periodic = app.plugins?.getPlugin?.("periodic-notes")?.settings?.daily;
    const core = app.internalPlugins?.getPluginById?.("daily-notes")?.instance?.options;
    const usePeriodic = periodic?.enabled === true;
    const raw = usePeriodic ? periodic : core && Object.keys(core).length > 0 ? core : this.dailyFromFile;
    return {
      folder: normalizeFolder(raw?.folder ?? ""),
      format: raw?.format?.trim() || "YYYY-MM-DD",
      template: raw?.template?.trim() ?? "",
      source: usePeriodic ? "Periodic Notes" : "Ежедневные заметки",
    };
  }

  /** Читает настройки «Ежедневных заметок» из файла, если плагин их не отдаёт. */
  async refreshDailySettings(): Promise<void> {
    const path = normalizePath(`${this.app.vault.configDir}/daily-notes.json`);
    try {
      if (await this.app.vault.adapter.exists(path)) {
        this.dailyFromFile = JSON.parse(await this.app.vault.adapter.read(path)) as RawDailySettings;
      }
    } catch (error) {
      console.warn("750 слов: не удалось прочитать настройки дневных заметок", error);
    }
  }

  dailyNotePath(date: string, daily = this.dailyNoteSettings()): string {
    const name = moment(date, "YYYY-MM-DD", true).format(daily.format);
    return normalizePath(daily.folder ? `${daily.folder}/${name}.md` : `${name}.md`);
  }

  existingDailyNote(date: string): TFile | null {
    const file = this.app.vault.getAbstractFileByPath(this.dailyNotePath(date));
    return file instanceof TFile ? file : null;
  }

  /** Копирует запись дня в дневную заметку. Запись и статистика остаются на месте. */
  async transferToDailyNote(date: string): Promise<boolean> {
    await this.ready;
    await this.flushViews();
    // Ручной перенос делает то же самое, поэтому отложенный автоперенос этого дня не нужен.
    if (this.autoPending === date) this.cancelAutoTransfer();
    return this.enqueueTransfer(() => this.transfer(date, false));
  }

  /* ---------- Автоперенос ---------- */

  /** Вызывается после каждого сохранения записи. */
  noteSaved(date: string, words: number): void {
    if (!this.settings.autoTransfer) return;
    const goalReached = words >= this.settings.goal || this.days[date]?.goalActiveMs != null;
    if (!goalReached) return;
    if (this.autoPending !== null && this.autoPending !== date) void this.runAutoTransfer();
    this.autoPending = date;
    if (this.autoTimer !== null) window.clearTimeout(this.autoTimer);
    this.autoTimer = window.setTimeout(() => void this.runAutoTransfer(), AUTO_TRANSFER_DELAY_MS);
  }

  /** После включения автопереноса сразу подхватывает сегодняшнюю выполненную цель. */
  autoTransferEnabled(): void {
    const today = this.today();
    this.noteSaved(today, this.wordsByDay()[today] ?? 0);
  }

  async runAutoTransfer(): Promise<void> {
    if (this.autoTimer !== null) {
      window.clearTimeout(this.autoTimer);
      this.autoTimer = null;
    }
    const date = this.autoPending;
    this.autoPending = null;
    if (!date || !this.settings.autoTransfer) return;
    await this.enqueueTransfer(() => this.transfer(date, true));
  }

  private cancelAutoTransfer(): void {
    if (this.autoTimer !== null) window.clearTimeout(this.autoTimer);
    this.autoTimer = null;
    this.autoPending = null;
  }

  private enqueueTransfer<T>(task: () => Promise<T>): Promise<T> {
    const run = this.transferQueue.then(task, task);
    this.transferQueue = run.catch(() => undefined);
    return run;
  }

  private noticeOnce(key: string, message: string): void {
    if (this.warned.has(key)) return;
    this.warned.add(key);
    new Notice(message, 10000);
  }

  /** Общая часть ручного и автоматического переноса. Автоперенос не задаёт вопросов. */
  private async transfer(date: string, auto: boolean): Promise<boolean> {
    await this.refreshDailySettings();

    const source = this.fileFor(date);
    const text = source ? await this.app.vault.read(source) : "";
    const words = countWords(text);
    const day = formatDayShort(date);
    if (words === 0) {
      if (!auto) new Notice(`За ${day} записи нет, переносить нечего.`);
      return false;
    }

    const daily = this.dailyNoteSettings();
    const path = this.dailyNotePath(date, daily);
    if (source && path === source.path) {
      const message =
        "Дневные заметки и записи «750 слов» попадают в один и тот же файл. Укажите для них разные папки.";
      if (auto) this.noticeOnce(`same:${path}`, message);
      else new Notice(message, 10000);
      return false;
    }

    const stats = this.settings.transferStats
      ? transferStatsLine(words, this.settings.goal, this.days[date])
      : null;
    const body = buildBody(text, this.settings.transferHeading, stats);

    let status: UpsertStatus;
    try {
      status = await this.writeDailyNote(date, path, daily, body, auto);
    } catch (error) {
      console.error("750 слов: не удалось перенести запись", error);
      const message = `Запись за ${day} не перенесена: не удалось записать дневную заметку «${path}».`;
      if (auto) this.noticeOnce(`error:${date}`, message);
      else new Notice(message, 10000);
      return false;
    }

    const name = path.split("/").pop()!.replace(/\.md$/, "");
    if (status === "edited") {
      if (auto) {
        this.noticeOnce(
          `edited:${date}`,
          `Раздел «750 слов» в заметке «${name}» правили вручную, поэтому автоперенос его не меняет. Чтобы заменить его, перенесите запись вручную.`,
        );
      }
      return false;
    }
    this.warned.delete(`edited:${date}`);
    this.warned.delete(`error:${date}`);

    const messages: Record<UpsertStatus, string> = {
      added: `Запись за ${day} перенесена в дневную заметку «${name}».`,
      replaced: `Запись за ${day} обновлена в дневной заметке «${name}».`,
      unchanged: `В дневной заметке «${name}» уже есть эта запись.`,
      edited: "",
    };
    // Автоперенос сообщает только о первом появлении записи в заметке.
    if (!auto || status === "added") new Notice(messages[status]);
    this.refreshAll();
    return true;
  }

  private async writeDailyNote(
    date: string,
    path: string,
    daily: DailyNoteSettings,
    body: string,
    auto: boolean,
  ): Promise<UpsertStatus> {
    let file = this.app.vault.getAbstractFileByPath(path);
    if (!file) {
      const initial = await this.dailyTemplate(date, path, daily);
      const slash = path.lastIndexOf("/");
      if (slash !== -1) await this.ensureFolder(path.slice(0, slash));
      try {
        await this.app.vault.create(path, upsertBlock(initial, date, body).text);
        return "added";
      } catch (error) {
        // Заметку могла только что создать синхронизация или другой плагин.
        file = this.app.vault.getAbstractFileByPath(path);
        if (!file) throw error;
      }
    }
    if (!(file instanceof TFile)) throw new Error(`${path} не является файлом`);

    const current = await this.app.vault.read(file);
    let force = false;
    if (upsertBlock(current, date, body).status === "edited") {
      if (auto) return "edited";
      force = await confirmAction(this.app, {
        title: "Заменить запись в дневной заметке?",
        message: `Раздел «750 слов» в заметке «${file.basename}» правили после прошлого переноса. Если заменить его, эти правки пропадут.`,
        confirmText: "Заменить",
      });
      if (!force) return "edited";
    }

    let status = "unchanged" as UpsertStatus;
    await this.app.vault.process(file, (text) => {
      const result = upsertBlock(text, date, body, force);
      status = result.status;
      return result.text;
    });
    if (status === "edited" && !auto) {
      new Notice(`Раздел в заметке «${file.basename}» изменился во время переноса. Повторите перенос.`);
    }
    return status;
  }

  /** Текст новой дневной заметки по шаблону из настроек дневных заметок. */
  private async dailyTemplate(date: string, path: string, daily: DailyNoteSettings): Promise<string> {
    if (!daily.template) return "";
    const linkpath = daily.template.replace(/\.md$/, "");
    const template =
      this.app.metadataCache.getFirstLinkpathDest(linkpath, "") ??
      this.app.vault.getAbstractFileByPath(normalizePath(`${linkpath}.md`));
    if (!(template instanceof TFile)) return "";
    const title = path.split("/").pop()!.replace(/\.md$/, "");
    const day = moment(date, "YYYY-MM-DD", true);
    return fillTemplate(
      await this.app.vault.read(template),
      title,
      (format) => day.format(format ?? daily.format),
      (format) => moment().format(format ?? "HH:mm"),
    );
  }

  /* ---------- Интерфейс ---------- */

  async open(mode: ViewMode): Promise<void> {
    await this.ready;
    const { workspace } = this.app;
    let leaf = workspace.getLeavesOfType(VIEW_TYPE)[0];
    if (!leaf) {
      leaf = workspace.getLeaf("tab");
      await leaf.setViewState({ type: VIEW_TYPE, active: true });
    }
    await workspace.revealLeaf(leaf);
    await (leaf as unknown as { loadIfDeferred?: () => Promise<void> }).loadIfDeferred?.();
    if (leaf.view instanceof WritingView) await leaf.view.present(mode);
  }

  private views(): WritingView[] {
    return this.app.workspace
      .getLeavesOfType(VIEW_TYPE)
      .map((leaf) => leaf.view)
      .filter((view): view is WritingView => view instanceof WritingView);
  }

  private dayChanged(date: string): void {
    this.views().forEach((view) => view.dayChanged(date));
    this.refreshStatus();
  }

  private refreshAll(): void {
    this.views().forEach((view) => view.refresh());
    this.refreshStatus();
  }

  refreshStatus(): void {
    if (!this.statusEl) return;
    this.statusEl.toggle(this.settings.showStatusBar);
    const today = this.wordsByDay()[this.today()] ?? 0;
    const { goal } = this.settings;
    const streak = this.streak().current;
    const progress = `${formatNumber(today)} из ${formatNumber(goal)}`;
    this.statusEl.setText(streak > 0 ? `${progress}, серия ${streak}` : progress);
  }
}

function normalizeFolder(folder: string): string {
  const trimmed = folder.trim();
  return trimmed === "" || trimmed === "/" ? "" : normalizePath(trimmed);
}
