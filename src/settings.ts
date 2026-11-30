import { App, Platform, PluginSettingTab, Setting } from "obsidian";
import type SevenFiftyPlugin from "./main";

export interface SevenFiftySettings {
  folder: string;
  goal: number;
  dayStartHour: number;
  pauseSeconds: number;
  hideSidebars: boolean;
  showStatusBar: boolean;
  transferHeading: string;
  transferStats: boolean;
  autoTransfer: boolean;
}

export const DEFAULT_SETTINGS: SevenFiftySettings = {
  folder: "750 слов",
  goal: 750,
  dayStartHour: 0,
  pauseSeconds: 30,
  hideSidebars: true,
  showStatusBar: true,
  transferHeading: "750 слов",
  transferStats: true,
  autoTransfer: false,
};

export class SevenFiftySettingTab extends PluginSettingTab {
  constructor(
    app: App,
    private readonly plugin: SevenFiftyPlugin,
  ) {
    super(app, plugin);
  }

  display(): void {
    const { containerEl, plugin } = this;
    const { settings } = plugin;
    containerEl.empty();

    new Setting(containerEl)
      .setName("Папка для записей")
      .setDesc("Каждый день сохраняется сюда отдельным файлом. Уже написанное при смене папки не переносится.")
      .addText((text) =>
        text
          .setPlaceholder("750 слов")
          .setValue(settings.folder)
          .onChange(async (value) => {
            settings.folder = value;
            await plugin.settingsChanged({ folderChanged: true });
          }),
      );

    new Setting(containerEl)
      .setName("Цель на день")
      .setDesc("Сколько слов нужно написать, чтобы день вошёл в серию. Прошлые дни пересчитываются по новой цели.")
      .addText((text) => {
        text.inputEl.type = "number";
        text.inputEl.min = "1";
        text.setValue(String(settings.goal)).onChange(async (value) => {
          const goal = Number.parseInt(value, 10);
          if (!Number.isFinite(goal) || goal < 1) return;
          settings.goal = goal;
          await plugin.settingsChanged();
        });
      });

    new Setting(containerEl)
      .setName("Начало дня")
      .setDesc("Если вы пишете по ночам, день может заканчиваться позже полуночи.")
      .addDropdown((dropdown) => {
        for (let hour = 0; hour <= 6; hour++) {
          dropdown.addOption(String(hour), `${String(hour).padStart(2, "0")}:00`);
        }
        dropdown.setValue(String(settings.dayStartHour)).onChange(async (value) => {
          settings.dayStartHour = Number(value);
          await plugin.settingsChanged();
        });
      });

    new Setting(containerEl)
      .setName("Пауза, секунд")
      .setDesc("Перерыв такой длины не входит во время письма и считается паузой.")
      .addText((text) => {
        text.inputEl.type = "number";
        text.inputEl.min = "5";
        text.setValue(String(settings.pauseSeconds)).onChange(async (value) => {
          const seconds = Number.parseInt(value, 10);
          if (!Number.isFinite(seconds) || seconds < 5) return;
          settings.pauseSeconds = seconds;
          await plugin.settingsChanged();
        });
      });

    if (!Platform.isMobile) {
      new Setting(containerEl)
        .setName("Скрывать боковые панели")
        .setDesc("Панели сворачиваются при открытии страницы и возвращаются, когда вы её закрываете.")
        .addToggle((toggle) =>
          toggle.setValue(settings.hideSidebars).onChange(async (value) => {
            settings.hideSidebars = value;
            await plugin.settingsChanged();
          }),
        );

      new Setting(containerEl)
        .setName("Счётчик в строке состояния")
        .setDesc("Показывает, сколько слов написано сегодня.")
        .addToggle((toggle) =>
          toggle.setValue(settings.showStatusBar).onChange(async (value) => {
            settings.showStatusBar = value;
            await plugin.settingsChanged();
          }),
        );
    }

    new Setting(containerEl).setName("Перенос в дневные заметки").setHeading();

    const where = new Setting(containerEl).setName("Куда переносится запись");
    const describeWhere = (): void => {
      const daily = plugin.dailyNoteSettings();
      const folder = daily.folder ? `папка «${daily.folder}»` : "корень хранилища";
      where.setDesc(
        `${folder}, имя по формату ${daily.format}. Это задаётся в настройках плагина «${daily.source}». Если заметки на этот день нет, она создаётся по шаблону оттуда же.`,
      );
    };
    describeWhere();
    void plugin.refreshDailySettings().then(describeWhere);

    new Setting(containerEl)
      .setName("Переносить автоматически")
      .setDesc(
        "Когда цель дня выполнена, запись сама появится в дневной заметке и будет обновляться, пока вы пишете. Раздел, исправленный в заметке вручную, автоперенос не трогает.",
      )
      .addToggle((toggle) =>
        toggle.setValue(settings.autoTransfer).onChange(async (value) => {
          settings.autoTransfer = value;
          await plugin.settingsChanged();
          if (value) plugin.autoTransferEnabled();
        }),
      );

    new Setting(containerEl)
      .setName("Заголовок раздела")
      .setDesc("Запись появится в конце дневной заметки под этим заголовком. Оставьте поле пустым, чтобы вставлять без заголовка.")
      .addText((text) =>
        text
          .setPlaceholder("Без заголовка")
          .setValue(settings.transferHeading)
          .onChange(async (value) => {
            settings.transferHeading = value;
            await plugin.settingsChanged();
          }),
      );

    new Setting(containerEl)
      .setName("Добавлять итог дня")
      .setDesc("Под текстом появится строка с числом слов, временем, скоростью и паузами.")
      .addToggle((toggle) =>
        toggle.setValue(settings.transferStats).onChange(async (value) => {
          settings.transferStats = value;
          await plugin.settingsChanged();
        }),
      );
  }
}
