import SevenFiftyPlugin from "../src/main";
import { Vault, Workspace } from "obsidian";

const w = window as any;
export async function boot(seed: Record<string, string> = {}, daily: any = undefined, periodic: any = undefined) {
  const left = document.getElementById("left")!;
  const right = document.getElementById("right")!;
  const main = document.getElementById("main")!;
  const app: any = { viewRegistry: new Map(), vault: new Vault() };
  app.workspace = new Workspace(app, main, left, right);
  // «Ежедневные заметки»: настройки либо в самом плагине, либо только в файле.
  app.internalPlugins = { getPluginById: (id: string) => (id === "daily-notes" ? { instance: { options: daily === undefined ? {} : daily } } : null) };
  app.plugins = { getPlugin: (id: string) => (id === "periodic-notes" && periodic ? { settings: { daily: periodic } } : null) };
  app.metadataCache = {
    getFirstLinkpathDest: (link: string) => {
      const exact = app.vault.getAbstractFileByPath(link + ".md");
      if (exact) return exact;
      return app.vault.getMarkdownFiles().find((f: any) => f.path.endsWith("/" + link + ".md") || f.basename === link) ?? null;
    },
  };
  for (const [path, text] of Object.entries(seed)) app.vault.seed(path, text);
  const plugin = new (SevenFiftyPlugin as any)(app, {});
  await plugin.onload();
  await plugin.ready;
  w.app = app; w.plugin = plugin;
}
w.boot = boot;
