import { App, Modal } from "obsidian";

interface ConfirmOptions {
  title: string;
  message: string;
  confirmText: string;
}

class ConfirmModal extends Modal {
  private confirmed = false;

  constructor(
    app: App,
    private readonly options: ConfirmOptions,
    private readonly done: (confirmed: boolean) => void,
  ) {
    super(app);
  }

  onOpen(): void {
    this.titleEl.setText(this.options.title);
    this.contentEl.createEl("p", { text: this.options.message });
    const buttons = this.contentEl.createDiv({ cls: "modal-button-container" });
    const confirm = buttons.createEl("button", { cls: "mod-warning", text: this.options.confirmText });
    confirm.addEventListener("click", () => {
      this.confirmed = true;
      this.close();
    });
    buttons.createEl("button", { text: "Отмена" }).addEventListener("click", () => this.close());
  }

  onClose(): void {
    this.contentEl.empty();
    this.done(this.confirmed);
  }
}

export function confirmAction(app: App, options: ConfirmOptions): Promise<boolean> {
  return new Promise((resolve) => new ConfirmModal(app, options, resolve).open());
}
