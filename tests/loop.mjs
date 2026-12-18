import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";

globalThis.window = globalThis;
await import("../docs/data.js");
await import("../docs/kinetics.js");
await import("../docs/loop.js");
await import("../docs/culture.js");
const { stats } = ChoData;
const chemistry = ["vcd", "glucose", "lactate", "glutamine", "titer", "ammonia"];
const near = (x, y, tol = 1e-9) => assert.ok(Math.abs(x - y) < tol, x + " vs. " + y);
const tank = [
  { id: 1, volume: 1, kla: 14 },
  { id: 20, volume: 3, kla: 27 },
];
const exchange = [
  [1, 20, 0.02],
  [20, 1, 0.02],
];
const settings = { q: (4.262558904067756 * 32e-9) / 86400, sat: 7.2, epsilon: 0.001 };
const anchor = ChoKinetics.profile("xcellerex").find((r) => r.time === 5);

test("tank-only balances close locally with oxygen feedback and no fixed tank setpoint", () => {
  const rows = ChoLoop.tank(tank, exchange, anchor, settings);
  assert.ok(rows[0].do < rows[1].do && rows[0].do > anchor.do);
  assert.ok(rows[0].vcd < rows[1].vcd);
  for (const k of chemistry) near(stats(rows, k).mean, anchor[k]);
  const dilution = 0.007165 / (4.28 + 120 * 0.007165);
  near(ChoLoop.tankDilution(5), dilution);
  for (const [i, r] of rows.entries()) {
    near(r.residence, r.volume / 0.02);
    near(r.our, r.vcd * 1e9 * settings.q * 3600);
    const exchangeRate = ((rows[1 - i].o2 - r.o2) * 3600) / r.residence;
    near(r.kla * (settings.sat - r.o2) + dilution * (2.88 - r.o2) + exchangeRate, r.our);
  }
  assert.deepEqual(
    ChoLoop.tank([...tank].reverse(), exchange, anchor, settings).map((r) => r.id),
    [20, 1],
  );
});

test("the solver rejects missing exchanges, unusable anchors, and unsupported low oxygen", () => {
  assert.throws(() => ChoLoop.tank(tank, exchange.slice(1), anchor, settings), /Unbalanced/);
  assert.throws(() => ChoLoop.tank(tank, [[1, 2, 1]], anchor, settings), /exchange/);
  assert.throws(() => ChoLoop.tank(tank, exchange, { ...anchor, glucose: NaN }, settings), /anchor/);
  assert.throws(() => ChoLoop.tank(tank, exchange, anchor, { ...settings, q: settings.q * 10 }), /aerobic/);
});

test("published UniVessel solutions conserve oxygen along the loop and across the tank", async () => {
  const data = JSON.parse(
    gunzipSync(await readFile(new URL("../docs/data/results.json.gz", import.meta.url))),
  );
  ChoKinetics.configure(data.ref);
  const runs = data.cases.filter((c) => c.reactor === "UniVessel");
  assert.equal(runs.length, 4);
  const outlets = [];
  for (const tau of [70, 80, 90, 120]) {
    const source = runs.find((r) => r.condition === "tau_" + tau + "_s");
    for (const index of [0, 31, 40, 77, 112]) {
      const { rows, pfr, settings: s } = ChoCulture.at(source, index);
      near(stats(rows, "do").mean, 40);
      near(s.circulation_L_min, (60 * 1.07) / tau);
      near(pfr.at(-1).time, tau);
      const step = tau / s.PFR_stages;
      for (let j = 1; j < pfr.length; j++) {
        near(pfr[j].time - pfr[j - 1].time, step);
        near(((pfr[j - 1].o2 - pfr[j].o2) * 3600) / step, pfr[j].our);
      }
      const gasSurplus = rows.reduce(
        (sum, r) => sum + r.volume * (r.kla * (s.gas_driver_mg_L - r.o2) - r.our),
        0,
      );
      const oxygenDrop = pfr[0].o2 - pfr.at(-1).o2;
      near(gasSurplus, s.circulation_L_min * 60 * oxygenDrop, 1e-8);
      if (index === 112) outlets.push(pfr.at(-1).do);
    }
  }
  assert.ok(outlets.every((v, i) => !i || v < outlets[i - 1]));
  near(outlets[1], 1.4741246, 1e-5);
});

// Local source compatibility tests: node tests/loop.mjs /path/to/Final
if (process.argv[2]) {
  test("each reactor uses the same fitted rates, feeds and oxygen calibration", async () => {
    const data = JSON.parse(
      gunzipSync(await readFile(new URL("../docs/data/results.json.gz", import.meta.url))),
    );
    const ambr = data.cases.filter((r) => r.reactor === "Ambr 250");
    const uni = data.cases.find((r) => r.reactor === "UniVessel");
    const files = new Map();
    for (const run of [...ambr, uni]) {
      const folder = run.source
        .find((p) => p.endsWith("/run_manifest.json"))
        .replace(/run_manifest\.json$/, "");
      for (const suffix of [
        "run_manifest.json",
        "fitted_config_used.json",
        "particle_coupling_manifest.json",
      ]) {
        const file = folder + suffix;
        files.set(file, { text: () => readFile(join(process.argv[2], file), "utf8") });
      }
    }
    await ChoLoop.verifyInputs(files, ambr, settings);
    assert.equal(ambr.length, 4);
    const fields = [
      ["run_manifest.json", (r) => (r.effective_workbook_parameters.kd *= 2)],
      ["fitted_config_used.json", (r) => (r.shift.tau_M_h *= 2)],
      ["fitted_config_used.json", (r) => (r.feed_profile.glutamine_g_L[0] *= 2)],
      ["particle_coupling_manifest.json", (r) => (r.settings.constant_qO2_pmol_cell_day *= 2)],
    ];
    for (const [i, [suffix, mutate]] of fields.entries()) {
      const manifest = ambr[i].source.find((p) => p.endsWith("/run_manifest.json"));
      const file = manifest.replace(/run_manifest\.json$/, suffix);
      const value = JSON.parse(await files.get(file).text());
      mutate(value);
      const temp = new Map(files);
      temp.set(file, { text: async () => JSON.stringify(value) });
      await assert.rejects(ChoLoop.verifyInputs(temp, ambr, settings), /mismatched|oxygen calibration/);
    }
    await assert.rejects(ChoLoop.verifyInputs(files, ambr, { ...settings, sat: 8 }), /oxygen calibration/);
  });
}
