// 只读：列举 DSH 安装内文档目录，并搜索关键词。用法：node list_docs.js <installDir> <term...>
const fs = require("node:fs");
const path = require("node:path");
const root = process.argv[2];
const terms = process.argv.slice(3);
const docs = path.join(root, "docs");

function list(dir, depth) {
  if (depth > 3) return;
  let es = [];
  try { es = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { return; }
  for (const e of es) {
    if (e.name === "node_modules" || e.name.startsWith(".")) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) { console.log("[D] " + p.replace(root, "")); list(p, depth + 1); }
    else console.log("    " + p.replace(root, ""));
  }
}

if (!terms.length) { list(docs, 0); process.exit(0); }

const hits = [];
function walk(d, depth) {
  if (depth > 5) return;
  let es = [];
  try { es = fs.readdirSync(d, { withFileTypes: true }); } catch (e) { return; }
  for (const e of es) {
    if (e.name === "node_modules" || e.name.startsWith(".")) continue;
    const p = path.join(d, e.name);
    if (e.isDirectory()) { walk(p, depth + 1); continue; }
    if (!/\.(md|mdx|json|js|ts|yml)$/.test(e.name)) continue;
    let s = "";
    try { if (fs.statSync(p).size > 2e6) continue; s = fs.readFileSync(p, "utf8"); } catch (e) { continue; }
    for (const term of terms) {
      let idx = -1;
      while ((idx = s.indexOf(term, idx + 1)) !== -1) {
        const line = s.slice(0, idx).split("\n").length;
        hits.push(`${p.replace(root, "")}:${line}: ${s.split("\n")[line - 1].trim().slice(0, 150)}`);
        if (hits.length > 40) return;
      }
    }
  }
}
walk(docs, 0);
console.log("hits=" + hits.length);
console.log(hits.join("\n"));
