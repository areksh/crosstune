/**
 * Build the web UI frontend into `dist/web`.
 *
 * esbuild bundles the TypeScript entry point into a single ES module with no
 * runtime dependencies, and Compare's analysis worker into another; the static
 * HTML and CSS, and the self-hosted fonts with their licence, are copied
 * alongside them. This runs as part of `npm run build`,
 * after `tsc` compiles the server and CLI.
 */

import { build } from "esbuild";
import { copyFileSync, cpSync, mkdirSync } from "node:fs";

const outDir = "dist/web";

await build({
  entryPoints: ["src/web/main.ts"],
  bundle: true,
  format: "esm",
  target: "es2020",
  minify: true,
  // Server code the page imports but never runs (src/services/read-context.ts).
  alias: { "node:async_hooks": "./src/web/shims/async-hooks.ts" },
  outfile: `${outDir}/main.js`,
});

// A classic script (no imports left once bundled), so any browser can start it.
await build({
  entryPoints: ["src/web/analysis-worker.ts"],
  bundle: true,
  format: "iife",
  target: "es2020",
  minify: true,
  outfile: `${outDir}/analysis-worker.js`,
});

mkdirSync(outDir, { recursive: true });
copyFileSync("src/web/index.html", `${outDir}/index.html`);
copyFileSync("src/web/styles.css", `${outDir}/styles.css`);
cpSync("src/web/fonts", `${outDir}/fonts`, { recursive: true });

console.log(`Built web UI into ${outDir}`);
