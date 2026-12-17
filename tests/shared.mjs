import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { gunzipSync } from "node:zlib";
import { sharedDataset } from "../build.mjs";

const asset = (name) => readFile(new URL("../docs/data/" + name, import.meta.url));

test("published snapshot matches the index and supports all analysis views", async () => {
  const manifest = JSON.parse(await asset("manifest.json"));
  const bytes = await asset("results.json.gz");
  const raw = gunzipSync(bytes);
  assert.equal(manifest.schema, 1);
  assert.equal(bytes.length, manifest.bytes);
  assert.equal(createHash("sha256").update(raw).digest("hex"), manifest.sha256);
  const { cases, ref, network, warnings } = JSON.parse(raw);
  assert.deepEqual(warnings, []);
  assert.equal(cases.length, manifest.cases);
  assert.equal(new Set(cases.map((c) => c.id)).size, manifest.cases);
  assert.equal(
    cases.reduce((n, c) => n + c.rows.length, 0),
    manifest.compartments,
  );
  assert.deepEqual([...new Set(cases.map((c) => c.reactor))].sort(), ["Ambr 250", "UniVessel", "Xcellerex 2000"]);
  for (const [name, count] of Object.entries(manifest.reactors)) {
    assert.equal(cases.filter((c) => c.reactor === name).length, count);
  }
  assert(cases.every((c) => c.grid?.cells?.length && c.rows.length));
  assert(cases.some((c) => c.pfr && c.visits) && cases.some((c) => c.history));
  assert(ref.profiles.length && ref.observations.length && ref.calibration.length);
  assert(network.checked >= 5 && network.error < 1e-5);
  assert(cases.flatMap((c) => c.source).every((p) => p.startsWith("outputs/") && !p.includes("..")));
});

test("shared build refuses partial imports or paths to personal directories", () => {
  assert.throws(() => sharedDataset({ cases: [{}], warnings: ["failed import"] }));
  assert.throws(() => sharedDataset({ cases: [{ source: ["/home/example/tmp"] }], warnings: [] }));
});
