// After `tsc`, make dist/ valid browser ES modules: give every relative import an
// explicit file (".js" or "/index.js"), and point the NWB worker URL at the
// compiled worker. Applies to .js and .d.ts files.
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

const dist = resolve("dist");
const files = [];
(function walk(d) {
  for (const f of readdirSync(d)) {
    const p = join(d, f);
    if (statSync(p).isDirectory()) walk(p);
    else if (p.endsWith(".js") || p.endsWith(".d.ts")) files.push(p);
  }
})(dist);

const spec = /((?:from|import)\s*\(?\s*["'])(\.{1,2}\/[^"']*)(["'])/g;
let fixed = 0;
for (const file of files) {
  const dir = dirname(file);
  let src = readFileSync(file, "utf8");
  src = src.replace(spec, (m, pre, path, post) => {
    if (/\.(js|mjs|json|css)$/.test(path)) return m;
    if (existsSync(join(dir, path + ".js"))) { fixed++; return pre + path + ".js" + post; }
    if (existsSync(join(dir, path, "index.js"))) { fixed++; return pre + path + "/index.js" + post; }
    throw new Error(`${file}: cannot resolve ${path}`);
  });
  src = src.replace(/new URL\((["'])(\.{1,2}\/[^"']+)\.tsx?\1,\s*import\.meta\.url\)/g, (m, q, p) => { fixed++; return `new URL(${q}${p}.js${q}, import.meta.url)`; });
  writeFileSync(file, src);
}
console.log(`fix-esm: ${fixed} specifiers in ${files.length} files`);
