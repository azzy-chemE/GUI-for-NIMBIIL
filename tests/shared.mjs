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
  const { cases, ref, study, warnings } = JSON.parse(raw);
  assert.deepEqual(warnings, []);
  assert.equal(cases.length, manifest.cases);
  assert.equal(new Set(cases.map((c) => c.id)).size, manifest.cases);
  assert.equal(
    cases.reduce((n, c) => n + c.rows.length, 0),
    manifest.compartments,
  );
  assert.deepEqual([...new Set(cases.map((c) => c.reactor))].sort(), [
    "Ambr 250",
    "UniVessel",
    "Xcellerex 2000",
  ]);
  for (const [name, count] of Object.entries(manifest.reactors)) {
    assert.equal(cases.filter((c) => c.reactor === name).length, count);
  }
  assert(cases.every((c) => c.grid?.cells?.length && c.rows.length));
  assert.equal(study, 1);
  assert.deepEqual(manifest.reactors, { UniVessel: 4, "Ambr 250": 4, "Xcellerex 2000": 1 });
  for (const reactor of ["UniVessel", "Ambr 250"]) {
    const loops = cases.filter((c) => c.reactor === reactor);
    assert.deepEqual(
      loops.map((c) => c.pfr.at(-1).time),
      [70, 80, 90, 120],
    );
  }
  const xdr = cases.find((c) => c.reactor === "Xcellerex 2000");
  assert.equal(xdr.family, "38 s");
  assert(!xdr.pfr && !xdr.history);
  ChoKinetics.configure(ref);
  for (const c of cases) {
    const profiles = ChoKinetics.profile(c.condition);
    assert.equal(profiles.length, 113);
    const { summary, visits } = ChoExposure.analyze(c);
    assert.equal(summary.length, 3);
    assert(visits.length > 0);
    assert(
      c.rows.every((r) =>
        [
          "do",
          "kla",
          "gas",
          "vcd",
          "glucose",
          "lactate",
          "ammonia",
          "glutamine",
          "titer",
          "o2",
          "our",
          "volume",
        ].every((k) => Number.isFinite(r[k])),
      ),
    );
    assert(Math.abs(ChoData.stats(c.rows, "vcd").mean - profiles.find((r) => r.time === 5).vcd) < 1e-5);
  }
  assert(ref.profiles.length && ref.observations.length && ref.calibration.length);
  assert(cases.flatMap((c) => c.source).every((p) => p.startsWith("outputs/") && !p.includes("..")));
});

test("shared build refuses partial imports or paths to personal directories", () => {
  assert.throws(() => sharedDataset({ cases: [{}], warnings: ["failed import"] }));
  assert.throws(() => sharedDataset({ cases: [{ source: ["/home/example/tmp"] }], warnings: [] }));
});
