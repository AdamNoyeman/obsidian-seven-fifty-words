import esbuild from "esbuild";

await esbuild.build({
  entryPoints: ["src/main.ts"],
  bundle: true,
  outfile: "dist/main.js",
  format: "cjs",
  target: "es2020",
  platform: "browser",
  external: ["obsidian", "electron"],
  legalComments: "none",
  logLevel: "info",
});
