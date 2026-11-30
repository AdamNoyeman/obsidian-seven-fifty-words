// Упрощённая замена API Obsidian для проверки интерфейса в браузере.
import momentLib from "moment";
type Fn = (...args: any[]) => any;

export const moment = momentLib;

const proto = HTMLElement.prototype as any;
proto.createEl = function (tag: string, o: any = {}, cb?: Fn) {
  const el = document.createElement(tag);
  if (o.cls) el.className = Array.isArray(o.cls) ? o.cls.join(" ") : o.cls;
  if (o.text !== undefined) el.textContent = o.text;
  for (const [k, v] of Object.entries(o.attr ?? {})) el.setAttribute(k, String(v));
  this.appendChild(el);
  cb?.(el);
  return el;
};
proto.createDiv = function (o: any = {}) { return this.createEl("div", typeof o === "string" ? { cls: o } : o); };
proto.createSpan = function (o: any = {}) { return this.createEl("span", typeof o === "string" ? { cls: o } : o); };
proto.empty = function () { this.replaceChildren(); };
proto.addClass = function (...c: string[]) { this.classList.add(...c); };
proto.removeClass = function (...c: string[]) { this.classList.remove(...c); };
proto.toggleClass = function (c: string, v: boolean) { this.classList.toggle(c, v); };
proto.hasClass = function (c: string) { return this.classList.contains(c); };
proto.setText = function (t: string) { this.textContent = t; };
proto.setAttr = function (k: string, v: any) { this.setAttribute(k, String(v)); };
proto.hide = function () { this.style.display = "none"; };
proto.show = function () { this.style.display = ""; };
proto.toggle = function (v: boolean) { this.style.display = v ? "" : "none"; };

export const Platform = { isMobile: new URLSearchParams(location.search).has("mobile") };

export function normalizePath(p: string): string {
  return p.replace(/\\/g, "/").replace(/\/+/g, "/").replace(/^\/|\/$/g, "") || "/";
}

export function debounce(fn: Fn, ms = 0, reset = false) {
  let t: number | null = null;
  const d: any = (...a: any[]) => {
    if (t !== null && !reset) return d;
    if (t !== null) clearTimeout(t);
    t = window.setTimeout(() => { t = null; fn(...a); }, ms);
    return d;
  };
  d.cancel = () => { if (t !== null) clearTimeout(t); t = null; return d; };
  return d;
}

const ICONS: Record<string, string> = {
  "calendar-days": '<rect x="3" y="4" width="18" height="18" rx="2"/><path d="M16 2v4M8 2v4M3 10h18"/>',
  maximize: '<path d="M8 3H5a2 2 0 0 0-2 2v3M21 8V5a2 2 0 0 0-2-2h-3M3 16v3a2 2 0 0 0 2 2h3M16 21h3a2 2 0 0 0 2-2v-3"/>',
  "chevron-left": '<path d="m15 18-6-6 6-6"/>',
  "chevron-right": '<path d="m9 18 6-6-6-6"/>',
  feather: '<path d="M20 4a6 6 0 0 0-9 0l-6 6v9h9l6-6a6 6 0 0 0 0-9zM16 8 2 22"/>',
};
export function setIcon(el: HTMLElement, name: string) {
  el.innerHTML = `<svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${ICONS[name] ?? ""}</svg>`;
}

export class Modal {
  containerEl: HTMLElement;
  modalEl: HTMLElement;
  titleEl: HTMLElement;
  contentEl: HTMLElement;
  constructor(public app: any) {
    this.containerEl = document.createElement("div");
    this.containerEl.className = "modal-container";
    this.modalEl = (this.containerEl as any).createDiv({ cls: "modal" });
    this.titleEl = (this.modalEl as any).createDiv({ cls: "modal-title" });
    this.contentEl = (this.modalEl as any).createDiv({ cls: "modal-content" });
  }
  open() { document.body.appendChild(this.containerEl); (this as any).onOpen?.(); }
  close() { this.containerEl.remove(); (this as any).onClose?.(); }
}

export class Notice {
  constructor(message: string) {
    ((window as any).__notices ??= []).push(message);
  }
}

class Events {
  private handlers = new Map<string, Set<Fn>>();
  on(name: string, fn: Fn) {
    if (!this.handlers.has(name)) this.handlers.set(name, new Set());
    this.handlers.get(name)!.add(fn);
    return { name, fn, owner: this };
  }
  offref(ref: any) { this.handlers.get(ref.name)?.delete(ref.fn); }
  trigger(name: string, ...args: any[]) { this.handlers.get(name)?.forEach((fn) => fn(...args)); }
}

export class TAbstractFile { path = ""; name = ""; parent: any = null; vault: any; }
export class TFolder extends TAbstractFile { children: TAbstractFile[] = []; }
export class TFile extends TAbstractFile {
  basename = ""; extension = ""; stat = { ctime: 0, mtime: 0, size: 0 };
  setPath(path: string) {
    this.path = path; this.name = path.split("/").pop()!;
    const i = this.name.lastIndexOf(".");
    this.basename = this.name.slice(0, i); this.extension = this.name.slice(i + 1);
  }
}

const tick = () => new Promise<void>((r) => queueMicrotask(r));

export class Vault extends Events {
  configDir = ".obsidian";
  adapter = {
    exists: async (p: string) => this.content.has(p),
    read: async (p: string) => { if (!this.content.has(p)) throw new Error("нет файла " + p); return this.content.get(p)!; },
  };
  files = new Map<string, TAbstractFile>();
  content = new Map<string, string>();
  failWrites = 0;
  writes = 0;
  private fail() { if (this.failWrites > 0) { this.failWrites--; throw new Error("запись отклонена"); } }
  getAbstractFileByPath(p: string) { return this.files.get(normalizePath(p)) ?? null; }
  getMarkdownFiles() { return [...this.files.values()].filter((f) => f instanceof TFile && (f as TFile).extension === "md") as TFile[]; }
  async read(f: TFile) { await tick(); return this.content.get(f.path) ?? ""; }
  async cachedRead(f: TFile) { return this.read(f); }
  seed(path: string, text: string) {
    const parts = path.split("/");
    for (let i = 1; i < parts.length; i++) {
      const dir = parts.slice(0, i).join("/");
      if (!this.files.has(dir)) { const d = new TFolder(); d.path = dir; this.files.set(dir, d); }
    }
    const f = new TFile(); f.setPath(path); this.files.set(path, f); this.content.set(path, text);
    return f;
  }
  async create(path: string, text: string) {
    await tick(); this.fail();
    path = normalizePath(path);
    if (this.files.has(path)) throw new Error("File already exists.");
    const parent = path.split("/").slice(0, -1).join("/");
    if (parent && !this.files.has(parent)) throw new Error("Folder does not exist.");
    const f = this.seed(path, text); this.writes++;
    this.trigger("create", f);
    return f;
  }
  async createFolder(path: string) {
    await tick();
    if (this.files.has(path)) throw new Error("Folder already exists.");
    const d = new TFolder(); d.path = path; this.files.set(path, d); return d;
  }
  async process(f: TFile, fn: (s: string) => string) {
    await tick(); this.fail();
    const next = fn(this.content.get(f.path) ?? "");
    this.content.set(f.path, next); this.writes++;
    this.trigger("modify", f);
    return next;
  }
  async modify(f: TFile, text: string) { await tick(); this.content.set(f.path, text); this.trigger("modify", f); }
  async delete(f: TFile) { await tick(); this.files.delete(f.path); this.content.delete(f.path); this.trigger("delete", f); }
  async rename(f: TFile, path: string) {
    await tick(); const old = f.path; const text = this.content.get(old) ?? "";
    this.files.delete(old); this.content.delete(old); f.setPath(path);
    this.files.set(path, f); this.content.set(path, text); this.trigger("rename", f, old);
  }
}

class Split {
  collapsed = false;
  constructor(private el: HTMLElement) {}
  collapse() { this.collapsed = true; this.el.style.display = "none"; }
  expand() { this.collapsed = false; this.el.style.display = ""; }
}

export class WorkspaceLeaf {
  view: any = null;
  containerEl: HTMLElement;
  constructor(public app: any, parent: HTMLElement) {
    this.containerEl = parent.createDiv({ cls: "workspace-leaf" });
  }
  async setViewState(s: any) {
    const make = this.app.viewRegistry.get(s.type);
    this.view = make(this);
    this.containerEl.empty();
    const content = this.containerEl.createDiv({ cls: "workspace-leaf-content", attr: { "data-type": s.type } });
    content.appendChild(this.view.containerEl);
    this.app.workspace.leaves.push(this);
    if (s.active) this.app.workspace.activeLeaf = this;
    await this.view.onOpen();
  }
  async detach() {
    await this.view?.onClose(); this.view?.__cleanup();
    this.app.workspace.leaves = this.app.workspace.leaves.filter((l: any) => l !== this);
    this.containerEl.remove();
  }
  async openFile(file: TFile) { (window as any).__opened = file.path; }
}

export class Workspace extends Events {
  leaves: WorkspaceLeaf[] = [];
  activeLeaf: WorkspaceLeaf | null = null;
  leftSplit: Split; rightSplit: Split;
  constructor(public app: any, public rootEl: HTMLElement, left: HTMLElement, right: HTMLElement) {
    super(); this.leftSplit = new Split(left); this.rightSplit = new Split(right);
  }
  onLayoutReady(fn: Fn) { setTimeout(fn, 0); }
  getLeavesOfType(t: string) { return this.leaves.filter((l) => l.view?.getViewType() === t); }
  getLeaf() { return new WorkspaceLeaf(this.app, this.rootEl); }
  async revealLeaf(l: WorkspaceLeaf) { this.activeLeaf = l; }
  getActiveViewOfType(C: any) { const v = this.activeLeaf?.view; return v instanceof C ? v : null; }
}

class Lifecycle {
  private cleanups: Fn[] = [];
  register(fn: Fn) { this.cleanups.push(fn); }
  registerEvent(ref: any) { this.cleanups.push(() => ref.owner.offref(ref)); }
  registerDomEvent(el: any, name: string, fn: any) { el.addEventListener(name, fn); this.cleanups.push(() => el.removeEventListener(name, fn)); }
  registerInterval(id: number) { this.cleanups.push(() => clearInterval(id)); return id; }
  __cleanup() { this.cleanups.forEach((f) => f()); this.cleanups = []; }
}

export class ItemView extends Lifecycle {
  app: any; containerEl: HTMLElement; contentEl: HTMLElement; navigation = true;
  constructor(public leaf: WorkspaceLeaf) {
    super(); this.app = leaf.app;
    this.containerEl = document.createElement("div"); this.containerEl.className = "view-container";
    this.contentEl = (this.containerEl as any).createDiv({ cls: "view-content" });
  }
}

export class Plugin extends Lifecycle {
  statusBar: HTMLElement;
  commands: any[] = [];
  settingTab: any = null;
  constructor(public app: any, public manifest: any) { super(); this.statusBar = document.getElementById("status")!; }
  async loadData() { return (window as any).__data ?? null; }
  async saveData(d: any) { (window as any).__data = JSON.parse(JSON.stringify(d)); }
  registerView(t: string, make: Fn) { this.app.viewRegistry.set(t, make); }
  addRibbonIcon(_i: string, _t: string, fn: Fn) { document.getElementById("ribbon")!.addEventListener("click", fn); }
  addCommand(c: any) { this.commands.push(c); return c; }
  addSettingTab(t: any) { this.settingTab = t; }
  addStatusBarItem() { if (Platform.isMobile) throw new Error("Строка состояния недоступна на мобильных устройствах"); return (this.statusBar as any).createDiv({ cls: "status-bar-item" }); }
}

export class PluginSettingTab { containerEl = document.createElement("div"); constructor(public app: any, public plugin: any) {} }

class TextC {
  inputEl: HTMLInputElement;
  constructor(p: HTMLElement) { this.inputEl = (p as any).createEl("input", { attr: { type: "text" } }); }
  setPlaceholder(v: string) { this.inputEl.placeholder = v; return this; }
  setValue(v: string) { this.inputEl.value = v; return this; }
  onChange(fn: Fn) { this.inputEl.addEventListener("input", () => fn(this.inputEl.value)); return this; }
}
class DropC {
  el: HTMLSelectElement;
  constructor(p: HTMLElement) { this.el = (p as any).createEl("select"); }
  addOption(v: string, t: string) { (this.el as any).createEl("option", { text: t, attr: { value: v } }); return this; }
  setValue(v: string) { this.el.value = v; return this; }
  onChange(fn: Fn) { this.el.addEventListener("change", () => fn(this.el.value)); return this; }
}
class ToggleC {
  el: HTMLInputElement;
  constructor(p: HTMLElement) { this.el = (p as any).createEl("input", { attr: { type: "checkbox" } }); }
  setValue(v: boolean) { this.el.checked = v; return this; }
  onChange(fn: Fn) { this.el.addEventListener("change", () => fn(this.el.checked)); return this; }
}
export class Setting {
  el: HTMLElement; ctl: HTMLElement; info: HTMLElement;
  constructor(p: HTMLElement) {
    this.el = (p as any).createDiv({ cls: "setting-item" });
    this.info = (this.el as any).createDiv({ cls: "setting-item-info" });
    this.ctl = (this.el as any).createDiv({ cls: "setting-item-control" });
  }
  setHeading() { this.el.classList.add("setting-item-heading"); return this; }
  setName(t: string) { (this.info as any).createDiv({ cls: "setting-item-name", text: t }); return this; }
  setDesc(t: string) {
    let d = this.info.querySelector(".setting-item-description");
    if (!d) d = (this.info as any).createDiv({ cls: "setting-item-description" });
    d!.textContent = t; return this;
  }
  addText(fn: Fn) { fn(new TextC(this.ctl)); return this; }
  addDropdown(fn: Fn) { fn(new DropC(this.ctl)); return this; }
  addToggle(fn: Fn) { fn(new ToggleC(this.ctl)); return this; }
}
export type App = any;
