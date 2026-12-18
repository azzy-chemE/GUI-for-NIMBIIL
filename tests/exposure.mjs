// Run the reference cross-check with node tests/exposure.mjs /path/to/Final
import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { importResults } from "../build.mjs";

const { analyze, prepare, attach } = globalThis.ChoExposure;
const state = { vcd: 1, o2: 2.88, glucose: 2, glutamine: 3, ammonia: 4, lactate: 5, titer: 6 };
const near = (a, b) => assert(Math.abs(a - b) < 1e-9, `${a} differs from ${b}`);

test("exposure uses elapsed time, a strict cutoff and distinct tank and loop IDs", () => {
  const run = {
    reactor: "Ambr 250",
    rows: [{ id: 1, do: 10, x: 1, y: 2, z: 3 }],
    pfr: [{ do: 10 }, { do: 2 }],
    tracks: [
      [1, 1, 3],
      [1, -1, 4],
    ],
  };
  const { visits, summary } = analyze(run);
  assert.equal(visits[0].x, 1);
  assert.equal(visits[1].x, null);
  assert.equal(visits[1].pfr_axial_fraction, 0.5);
  assert.deepEqual(summary[0], { cell: 1, visits: 2, total: 4, str: 3, pfr: 1, mean: 8, min: 2, below: 1 });
  for (const track of [
    [1, 2, 5],
    [1, -2, 5],
    [1, 1, 4],
    [1, 1, 121],
  ]) {
    assert.throws(() => analyze({ ...run, tracks: [...run.tracks, track] }));
  }
});

test("Xcellerex reuses zero-based paths but samples the recalculated field", () => {
  const run = {
    reactor: "Xcellerex 2000",
    rows: [{ ...state, id: 0, do: 40, x: 0, y: 1, z: 2 }],
    visits: [1, 2, 3].map((cell) => ({ cell, region: "STR", id: 0, start: 0, end: 120, do: 66 })),
  };
  prepare(run);
  assert(!run.visits);
  const { visits, summary } = analyze(run);
  assert(visits.every((r) => r.id === 0 && r.do === 40 && r.titer === 6));
  assert(summary.every((r) => r.total === 120 && r.str === 120 && r.pfr === 0));
  assert.throws(() => prepare({ ...run, visits: [{ start: 1, end: 120, cell: 1, id: 0, region: "STR" }] }));
});

test("Ambr paths stop at first exit or 120 s and reject missing segments or mismatched fields", async () => {
  const text = [
    "particle_id,region,compartment_id,PFR_stage,compartment_index,start_s,end_s,DO_percent",
    "1,STR,1,,0,0,80,40",
    "1,PFR,,1,1,80,100,30",
    "2,STR,1,,0,0,121,40",
    "3,STR,1,,0,0,122,40",
  ].join("\n");
  async function read(source) {
    const files = new Map([["particle_visits.csv", { text: async () => source }]]);
    const run = {
      reactor: "Ambr 250",
      source: [],
      rows: [{ id: 1, ...state, do: 40 }],
      pfr: [
        { ...state, do: 40 },
        { ...state, do: 30 },
      ],
      passes: [{ cell: 1, status: "completed", elapsed: 80, dwell: 20 }],
    };
    await attach(files, run, "");
    return analyze(prepare(run));
  }
  const { summary } = await read(text);
  assert.deepEqual(
    summary.map((s) => s.total),
    [100, 120, 120],
  );
  await assert.rejects(read(text.replace("80,100", "85,100")));
  await assert.rejects(read(text.replace("100,30", "100,12")));
  await assert.rejects(read(text.replace("121,40", "90,40")));
});

if (process.argv[2]) {
  test("the UniVessel 80 s projection recovers each reference path and coordinate", async () => {
    const root = process.argv[2];
    const { cases: sources, warnings } = await importResults(root, { study: true });
    const cases = sources.map((c) => ChoCulture.at(c, 112));
    assert.deepEqual(warnings, []);
    const ref = join(
      root,
      "outputs/univessel/day_5/n_50_cfd_fields/tau_80_s/ode_day5/day5_cell_metabolite_exposure_120s.csv",
    );
    const expected = ChoData.parseCSV(await readFile(ref, "utf8"));
    const run = cases.find((c) => c.reactor === "UniVessel" && c.condition === "tau_80_s");
    const { visits } = analyze(run);
    assert.equal(visits.length, expected.length);
    for (const [i, v] of visits.entries()) {
      const r = expected[i];
      assert.equal(v.cell, Number(r.cell_id));
      assert.equal(v.region, r.region);
      assert.equal(v.id, Number(r.compartment_id));
      near(v.start, Number(r.start_s));
      near(v.end, Number(r.end_s));
      if (v.region === "STR") {
        for (const k of ["x", "y", "z"]) near(v[k], Number(r["str_" + k + "_mm"]) / 1000);
      } else near(v.pfr_axial_fraction, Number(r.pfr_axial_fraction));
    }
    for (const c of cases) {
      const { visits, summary } = analyze(c);
      assert.equal(summary.length, 3);
      for (const s of summary) {
        near(s.str + s.pfr, s.total);
        assert(s.min <= s.mean && s.total <= 120);
        if (c.reactor !== "Ambr 250") assert.equal(s.total, 120);
      }
      assert(
        visits.every(
          (v) => v.do === (v.region === "STR" ? c.rows.find((r) => r.id === v.id) : c.pfr[v.id]).do,
        ),
      );
    }
  });
}
