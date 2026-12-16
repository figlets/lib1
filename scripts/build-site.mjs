// Assemble site/ for GitHub Pages: every released tarball (releases/*.tgz, committed),
// a "latest" copy of the current version, the atlas assets, and an index page.
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";

const { name, version } = JSON.parse(readFileSync("package.json", "utf8"));
const file = (v) => `figlets-lib1-${v}.tgz`;
if (!existsSync(`releases/${file(version)}`)) {
  console.error(`releases/${file(version)} is missing: run "npm run release" and commit it.`);
  process.exit(1);
}
rmSync("site", { recursive: true, force: true });
mkdirSync("site", { recursive: true });
const releases = readdirSync("releases").filter((f) => f.endsWith(".tgz")).sort();
for (const f of releases) cpSync(`releases/${f}`, `site/${f}`);
cpSync(`releases/${file(version)}`, `site/figlets-lib1-latest.tgz`);
cpSync("assets", "site/assets", { recursive: true });
writeFileSync("site/.nojekyll", "");
const versions = releases.map((f) => f.replace(/^figlets-lib1-|\.tgz$/g, ""));
const base = "https://figlets.github.io/lib1";
const cdn = (v) => `https://cdn.jsdelivr.net/gh/figlets/lib1@v${v}/releases/${file(v)}`;
// "install" works everywhere, including npm inside WebContainers (GitHub Pages rejects npm's CORS preflight).
writeFileSync("site/versions.json", JSON.stringify({ name, latest: version, install: cdn(version), versions }, null, 2));
writeFileSync("site/index.html", `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${name}</title>
<style>body{font:15px/1.55 system-ui,sans-serif;max-width:720px;margin:40px auto;padding:0 16px;color:#1f1e1c}
code,pre{font-family:ui-monospace,Menlo,monospace;font-size:13px}pre{background:#f4f2ed;padding:12px;border-radius:6px;overflow:auto}
a{color:#c8623f}li{margin:4px 0}</style></head><body>
<h1>${name}</h1>
<p>Building blocks for interactive, synchronized visualizations of scientific experiments and datasets.
Source, docs and examples: <a href="https://github.com/figlets/lib1">github.com/figlets/lib1</a>.</p>
<h2>Install</h2>
<pre>npm install ${cdn(version)}</pre>
<p>On a normal machine <code>npm install ${base}/${file(version)}</code> works too. Inside WebContainers
(e.g. App Builder) use the jsDelivr URL above. Latest tarball: <a href="figlets-lib1-latest.tgz">figlets-lib1-latest.tgz</a>
(currently ${version}). <a href="versions.json">versions.json</a></p>
<h2>Versions</h2>
<ul>${versions.slice().reverse().map((v) => `<li><a href="${file(v)}">${v}</a></li>`).join("")}</ul>
<p>Atlas assets: <code>${base}/assets/atlas</code> (<code>ATLAS_URL</code> in <code>@figlets/lib1/ephys</code>).</p>
</body></html>
`);
console.log(`site/: ${releases.length} release(s), latest ${version}`);
