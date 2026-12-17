// Offline compiler. Only normalized results enter the local HTML file.
import { readdir, readFile, writeFile, rename } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";

const root = fileURLToPath(new URL(".", import.meta.url));
globalThis.window = globalThis;
await import("./web/data.js");
await import("./web/str.js");
await import("./web/xdr.js");
await import("./web/grids.js");
await import("./web/oxygen.js");

export async function importResults(folder) {
  const files = new Map();
  async function index(prefix) {
    let entries;
    try {
      entries = await readdir(path.join(folder, prefix), { withFileTypes: true });
    } catch (err) {
      if (err.code === "ENOENT") return;
      throw err;
    }
    for (const e of entries.sort((a, b) => a.name.localeCompare(b.name, "en", { numeric: true }))) {
      if (e.isSymbolicLink() || e.name.startsWith(".") || e.name === "archive") continue;
      const rel = prefix + "/" + e.name;
      if (e.isDirectory()) await index(rel);
      else if (e.isFile() && ChoData.allowed(rel))
        files.set(rel, { text: () => readFile(path.join(folder, rel), "utf8") });
    }
  }
  for (const prefix of ["outputs", "data/raw", "inputs/day5_reference"]) await index(prefix);
  return ChoData.load(files);
}

export async function bundle(result) {
  const asset = (name) => readFile(path.join(root, "web", name), "utf8");
  let html = await asset("index.html");
  for (const [, src] of html.matchAll(/<script src="([\w.-]+)"><\/script>/g)) {
    const source = await asset(src);
    html = html.replace('<script src="' + src + '"></script>', () => "<script>" + source + "</script>");
  }
  const css = await asset("style.css");
  html = html.replace('<link rel="stylesheet" href="style.css">', () => "<style>" + css + "</style>");
  const payload = gzipSync(JSON.stringify(result)).toString("base64");
  return html.replace("<!--RESULTS-->", () => payload);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const folder = path.resolve(process.argv[2] || path.join(root, "../Use/Code/10/Final"));
  const result = await importResults(folder);
  for (const warning of result.warnings) console.warn(warning);
  if (!result.cases.length)
    throw Error("No complete cases. Pass the path to the Final directory containing outputs/.");
  const html = await bundle(result);
  const target = path.join(root, "CHOMatrix.local.html");
  await writeFile(target + ".tmp", html, { mode: 0o600 });
  await rename(target + ".tmp", target);
  const counts = {};
  for (const c of result.cases) counts[c.reactor] = (counts[c.reactor] || 0) + 1;
  console.log(counts, result.cases.length + " cases, " + result.warnings.length + " warnings");
  console.log("Open " + target);
}
