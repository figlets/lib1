// After `tsc`, copy the stylesheets the modules import (`import "./theme.css"`) from src/ into dist/,
// next to the compiled .js files that import them. tsc only emits .js and .d.ts.
import { cpSync, readdirSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";

const src = resolve("src"), dist = resolve("dist");
let copied = 0;
(function walk(d) {
  for (const f of readdirSync(d)) {
    const p = join(d, f);
    if (statSync(p).isDirectory()) walk(p);
    else if (p.endsWith(".css")) { cpSync(p, join(dist, relative(src, p))); copied++; }
  }
})(src);
console.log(`copy-css: ${copied} stylesheets`);
