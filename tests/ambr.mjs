import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";

globalThis.window = globalThis;
await import("../docs/data.js");
await import("../docs/ambr.js");

function example() {
  // A two-voxel test with opposite signed velocities, unequal liquid fractions
  // and an external circuit. The face exchange is 0.15 L/s in each direction.
  const name = "sample/run_manifest.json";
  const manifest = {
    STR_oxygen_control: "bulk",
    STR_pump_route_ids: [1, 2],
    PFR_stages: 1,
    withdrawal_compartment_id: 2,
    return_compartment_id: 1,
    diagnostics: { STR_volume_L: 3, gas_driver_mg_L: 7 },
    effective_workbook_parameters: { "STR DO at 40% DOT": 0.003 },
  };
  const files = new Map([[name, { text: async () => JSON.stringify(manifest) }]]);
  const run = {
    reactor: "Ambr 250",
    source: [name],
    grid: {
      step: [0.1, 0.12, 0.08],
      cells: [
        [0, 0, 0, 1],
        [1, 0, 0, 2],
      ],
    },
    rows: [
      { id: 1, ux: -0.02, volume: 1, o2: 2.8, kla: 40, our: 40 * 4.2 + 0.042 * 3600 + (0.01 * 0.2) / 3 },
      { id: 2, ux: 0.04, volume: 2, o2: 3.1, kla: 40, our: 40 * 3.9 - 0.048 * 1800 - (0.01 * 0.1) / 3 },
    ],
    settings: { circulation_L_min: 0.6, fresh_feed_L_h: 0.01 },
    pfr: [{ o2: 3.1 }, { o2: 2.5 }],
  };
  return { run, files, manifest };
}

test("Ambr faces use averaged signed velocity and wet area in both directions", async () => {
  const { files, run } = example();
  const { edges, path } = await ChoAmbr.network(files, run);
  assert.deepEqual(path, [1, 2]);
  assert.equal(edges.length, 2);
  assert.deepEqual(
    edges.map((e) => e.slice(0, 2)),
    [
      [1, 2],
      [2, 1],
    ],
  );
  for (const [, , flow] of edges) assert(Math.abs(flow - 0.15) < 1e-12);
});

test("a changed velocity, invalid voxel or broken return route rejects the reconstruction", async () => {
  const { files, run, manifest } = example();
  const damaged = structuredClone(run);
  damaged.rows[0].ux = 0.02;
  await assert.rejects(ChoAmbr.network(files, damaged), /oxygen balance/);
  damaged.grid.cells[0][0] = 1;
  await assert.rejects(ChoAmbr.network(files, damaged), /wet voxel/);
  manifest.STR_pump_route_ids.reverse();
  await assert.rejects(ChoAmbr.network(files, run), /return path/);
});

if (process.argv[2]) {
  const root = process.argv[2];
  test("Ambr exchange frequencies and local oxygen balances agree for all 20 source snapshots", async () => {
    const { importResults } = await import("../build.mjs");
    const { cases, network: calibration } = await importResults(root);
    const runs = cases.filter((c) => c.reactor === "Ambr 250" && c.pfr);
    assert.equal(runs.length, 20);
    const byCase = new Map();
    const operators = new Map();
    for (const run of runs) {
      const files = new Map(
        run.source.map((file) => [file, { text: () => readFile(join(root, file), "utf8") }]),
      );
      const network = await ChoAmbr.network(files, run);
      if (run.day === 5) {
        operators.set(run.condition, ChoTransport.create(run, network, calibration));
      }
      assert.equal(network.edges.length, 2784);
      assert.equal(run.rows.length, 536);
      const byId = new Map(run.rows.map((r) => [r.id, r]));
      const freq = network.edges.map(([i, , flow]) => flow / byId.get(i).volume);
      if (byCase.has(run.condition)) {
        const reference = byCase.get(run.condition);
        assert(freq.every((q, k) => Math.abs(q - reference[k]) < 1e-10));
      } else byCase.set(run.condition, freq);
    }
    assert.equal(byCase.size, 4);
    // The new model uses instantaneous culture VCD in the fast oxygen
    // balance, while the saved solver had local VCD deviations. Isolate
    // this approximation by feeding each saved mean to the same operator
    // at the corresponding day, without using its local DO as input.
    for (const run of runs) {
      const oxygen = operators.get(run.condition);
      const { tank, pfr, driver, volume } = oxygen(run.day, ChoData.stats(run.rows, "vcd").mean);
      const src = run.source.find((f) => f.endsWith("/run_manifest.json"));
      const ref = JSON.parse(await readFile(join(root, src), "utf8")).diagnostics;
      assert.equal(tank.length, run.rows.length);
      assert.equal(pfr.length, run.pfr.length);
      assert(Math.abs(volume - ref.STR_volume_L) < 1e-9);
      assert(Math.abs(driver - ref.gas_driver_mg_L) < 0.002);
      assert(
        tank.every((v, i) => Math.abs(v - run.rows[i].do) < 0.0006),
        run.id,
      );
      assert(
        pfr.every((v, i) => Math.abs(v - run.pfr[i].do) < 0.008),
        run.id,
      );
    }
  });
}
