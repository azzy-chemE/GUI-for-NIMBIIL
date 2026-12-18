// Build the offline app or explicitly refresh the dataset served by GitHub Pages.
import { createHash } from "node:crypto";
import { readdir, readFile, writeFile, rename } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";

const root = fileURLToPath(new URL(".", import.meta.url));
globalThis.window = globalThis;
await import("./docs/data.js");
await import("./docs/str.js");
await import("./docs/xdr.js");
await import("./docs/grids.js");
await import("./docs/oxygen.js");

await import("./docs/kinetics.js");
await import("./docs/loop.js");
await import("./docs/exposure.js");
await import("./docs/ambr.js");
await import("./docs/ambr-map.js");
await import("./docs/transport.js");
await import("./docs/culture.js");
await import("./docs/study.js");

export async function importResults(folder, { study = false } = {}) {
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
  if (study) await index("data/AMBR250/Case1/5");
  const data = await ChoData.load(files);
  return study ? ChoStudy.prepare(files, data) : data;
}

export async function bundle(result) {
  const asset = (name) => readFile(path.join(root, "docs", name), "utf8");
  let html = (await asset("index.html")).replace(/\?v=\d+(?=")/g, "");
  for (const [, src] of html.matchAll(/<script src="([\w.-]+)"><\/script>/g)) {
    const source = await asset(src);
    html = html.replace('<script src="' + src + '"></script>', () => "<script>" + source + "</script>");
  }
  const css = await asset("style.css");
  html = html.replace('<link rel="stylesheet" href="style.css">', () => "<style>" + css + "</style>");
  const payload = gzipSync(JSON.stringify(result)).toString("base64");
  return html.replace("<!--RESULTS-->", () => payload);
}

export function sharedDataset(result) {
  if (!result.cases?.length || result.warnings?.length)
    throw Error("Resolve import warnings before publication.");
  const raw = JSON.stringify(result);
  if (
    /\/Users\/|\/home\/|OneDrive|[a-z]:\\\\|https?:\/\/|[\w.+-]+@[\w.-]+\.[a-z]{2,}|-----BEGIN [A-Z ]*PRIVATE KEY/i.test(
      raw,
    )
  )
    throw Error("Check the shared dataset for personal paths, links or sensitive material.");
  const cases = result.cases;
  const bytes = gzipSync(raw, { level: 9 });
  const manifest = {
    schema: 1,
    sha256: createHash("sha256").update(raw).digest("hex"),
    bytes: bytes.length,
    cases: cases.length,
    compartments: cases.reduce((n, c) => n + c.rows.length, 0),
    reactors: Object.fromEntries(
      [...new Set(cases.map((c) => c.reactor))].map((name) => [
        name,
        cases.filter((c) => c.reactor === name).length,
      ]),
    ),
  };
  return { bytes, manifest };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const shared = process.argv[2] === "--shared";
  const folder = path.resolve(process.argv[shared ? 3 : 2] || path.join(root, "../Use/Code/10/Final"));
  const result = await importResults(folder, { study: true });
  for (const warning of result.warnings) console.warn(warning);
  if (!result.cases.length)
    throw Error("No complete cases. Pass the path to the Final directory containing outputs/.");
  if (shared) {
    const { bytes, manifest } = sharedDataset(result);
    await writeFile(path.join(root, "docs/data/results.json.gz"), bytes);
    await writeFile(path.join(root, "docs/data/manifest.json"), JSON.stringify(manifest, null, 2) + "\n");
    console.log("Prepared the public dataset. Review changes before committing.", manifest);
  } else {
    const html = await bundle(result);
    const target = path.join(root, "CHOMatrix.local.html");
    await writeFile(target + ".tmp", html, { mode: 0o600 });
    await rename(target + ".tmp", target);
    console.log("Open " + target);
  }
  const counts = {};
  for (const c of result.cases) counts[c.reactor] = (counts[c.reactor] || 0) + 1;
  console.log(counts, result.cases.length + " cases, " + result.warnings.length + " warnings");
}
