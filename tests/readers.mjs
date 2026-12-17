import test from "node:test";
import assert from "node:assert/strict";
import { bundle } from "../build.mjs";

const { parseCSV, unique, num, stats, assay, load } = globalThis.ChoData;

test("quoted values, embedded newlines and strict record shape", () => {
  const row = parseCSV('\uFEFFid,description\r\n0,"a,b\n""quoted"""\r\n')[0];
  assert.equal(row.description, 'a,b\n"quoted"');
  assert.equal(num(row.id), 0);
  for (const text of ["a,a\n1,2", "a,b\n1", 'a\n"unfinished', "x\n"]) assert.throws(() => parseCSV(text));
  for (const v of [null, undefined, "", "  ", "NaN", Infinity, false]) assert.throws(() => num(v));
  assert.throws(() => unique([{ id: 0 }, { id: "0" }], "id"));
});

test("liquid volume weights, strict DO cutoff and supersaturation", () => {
  const rows = [
    { volume: 3, do: 10 },
    { volume: 1, do: 110 },
  ];
  assert.deepEqual(stats(rows), { min: 10, max: 110, total: 4, mean: 35, below: 0 });
  assert.equal(stats(rows, "do", 11).below, 75);
  assert.equal(stats(rows, "missing"), null);
});

test("assay imports reject incomplete, negative or unordered compositions", () => {
  const header = "time_hr,G0F_pct,G1F_pct,G2F_pct,Man5_pct,Other_pct\n";
  assert.equal(assay(header + "0,25,25,25,25,0")[0].Other_pct, 0);
  for (const row of ["0,25,25,25,25,", "0,25,25,25,25,2", "0,25,-5,25,25,30", "1,25,25,25,25,0\n1,25,25,25,25,0"])
    assert.throws(() => assay(header + row));
});

test("an empty project has no fabricated cases and HTML has no external dependencies", async () => {
  const d = await load(new Map());
  assert.equal(d.cases.length, 0);
  const html = await bundle(d);
  assert.doesNotMatch(html, /<script src=|<link rel="stylesheet"|<!--RESULTS-->/);
  assert.match(html, /<script id="bundle" type="application\/octet-stream">[A-Za-z0-9+/=]+<\/script>/);
});
