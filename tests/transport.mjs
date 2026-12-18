// Optional real-field checks: node tests/transport.mjs /path/to/Final
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";

globalThis.window = globalThis;
for (const f of ["data", "kinetics", "loop", "transport"]) await import("../docs/" + f + ".js");

const near = (a, b, limit = 1e-9) => assert.ok(Math.abs(a - b) < limit, a + " vs " + b);
const calibration = { sat: 7.2, epsilon: 0.001, q: (4.262558904067756 * 32e-9) / 86400 };
const { sat, epsilon, q } = calibration;
const rows = [
  { id: 4, volume: 1, kla: 7 },
  { id: 2, volume: 1.2698, kla: 17 },
  { id: 8, volume: 1.8, kla: 32 },
];
const edges = [
  [4, 2, 0.9],
  [2, 8, 0.9],
  [8, 4, 0.9],
];
const pump = { PFR_stages: 50, PFR_volume_L: 1.07, circulation_L_min: (60 * 1.07) / 120 };
const net = { edges, path: [4, 2, 8], withdrawal: 8, returnPort: 4 };

// Independent, unreduced residual in mg/L/s for every tank and loop stage.
function verify(run, network, oxygen, day, vcd) {
  const { rows, settings } = run;
  const { tank, pfr, volume, turnover, driver } = oxygen(day, vcd);
  const loop = settings.PFR_volume_L > 0;
  const sourceVolume = rows.reduce((s, r) => s + r.volume, 0);
  const total = 4.28 + day * 24 * 0.007165;
  near(volume, loop ? total - 1.07 : sourceVolume);
  const scale = volume / sourceVolume;
  const dilution = 0.007165 / (loop ? volume : total) / 3600;
  const demand = vcd * 1e9 * q;
  const consumption = (c) => demand * Math.min(1, c / epsilon);
  const C = new Map(rows.map((r, i) => [r.id, (tank[i] * sat) / 100]));
  const mass = new Map(rows.map((r) => [r.id, 0]));
  const outgoing = new Map(mass);
  function transport(from, to, flow, oxygen = C.get(from)) {
    mass.set(to, mass.get(to) + flow * oxygen);
    mass.set(from, mass.get(from) - flow * C.get(from));
    outgoing.set(from, outgoing.get(from) + flow);
  }
  for (const [i, j, f] of network.edges) transport(i, j, scale * f);
  if (loop) {
    near(
      rows.reduce((s, r) => s + (C.get(r.id) * r.volume) / sourceVolume, 0),
      2.88,
    );
    near(C.get(network.withdrawal), (pfr[0] * sat) / 100);
    assert.equal(pfr.length, settings.PFR_stages + 1);
    const flow = settings.circulation_L_min / 60;
    const dt = settings.PFR_volume_L / (flow * settings.PFR_stages);
    for (let i = 1; i < pfr.length; i++) {
      assert.ok(pfr[i] >= 0 && pfr[i] <= pfr[i - 1]);
      near(((pfr[i - 1] - pfr[i]) * sat) / 100 / dt, consumption((pfr[i] * sat) / 100), 1e-11);
    }
    transport(network.withdrawal, network.returnPort, flow, (pfr.at(-1) * sat) / 100);
    for (let k = 1; k < network.path.length; k++) transport(network.path[k - 1], network.path[k], flow);
  } else {
    assert.equal(pfr.length, 0);
    near(driver, sat);
  }
  for (const [i, r] of rows.entries()) {
    const c = C.get(r.id);
    assert.ok(c >= 0 && Number.isFinite(c));
    near(turnover[i], (r.volume * scale) / outgoing.get(r.id));
    near(
      mass.get(r.id) / (r.volume * scale) + (r.kla * (driver - c)) / 3600 + dilution * (2.88 - c),
      consumption(c),
      1e-9,
    );
  }
  return { tank, pfr, driver, turnover };
}

test("growing tanks preserve bulk DO, pump recirculation and limited loop uptake", () => {
  const run = { rows, settings: pump };
  const oxygen = ChoTransport.create(run, net, calibration);
  const a = verify(run, net, oxygen, 0, 0.1);
  const b = verify(run, net, oxygen, 3.125, 12);
  const c = verify(run, net, oxygen, 14, 23);
  assert.ok(a.pfr.at(-1) > b.pfr.at(-1));
  assert.ok(c.pfr.at(-1) < (epsilon * 100) / sat);
  assert.ok(a.driver < b.driver && b.driver < c.driver);
  assert.ok(a.turnover[0] < c.turnover[0]);
  assert.throws(() => oxygen(-1, 1));
  assert.throws(() => oxygen(15, 1));
  assert.throws(() => oxygen(14, -1));
  assert.throws(() => ChoTransport.create(run, { ...net, edges: edges.slice(1) }, calibration));
  assert.throws(() => ChoTransport.create(run, { ...net, path: [4, 2] }, calibration));
});

test("fixed-volume tank uses native transfer and solves the low-oxygen branch", () => {
  const run = { rows, settings: {} };
  const oxygen = ChoTransport.create(run, net, calibration);
  const a = verify(run, net, oxygen, 0, 0.1);
  const b = verify(run, net, oxygen, 4.75, 12);
  const c = verify(run, net, oxygen, 14, 28);
  const d = verify(run, net, oxygen, 14, 60);
  assert.ok(a.tank[0] > b.tank[0] && b.tank[0] > c.tank[0]);
  assert.ok(c.tank.some((v) => v < (epsilon * 100) / sat));
  assert.ok(c.tank.some((v) => v > (epsilon * 100) / sat));
  assert.ok(d.tank.every((v) => v < (epsilon * 100) / sat));
  assert.deepEqual(a.turnover, c.turnover);
});

if (process.argv[2]) {
  test("the reconstructed networks conserve oxygen throughout the 14-day culture", async () => {
    const { importResults } = await import("../build.mjs");
    const root = process.argv[2];
    const { cases, network: xdr } = await importResults(root);
    const files = { get: (file) => ({ text: () => readFile(join(root, file), "utf8") }) };
    const uni = await ChoLoop.network(files);
    const runs = cases.filter(
      (r) =>
        r.id === "str-univessel-d5-n50-cfd-fields-tau_80_s" ||
        (r.reactor === "Ambr 250" && r.day === 5 && r.pfr) ||
        r.id === "xdr-38s-10m",
    );
    assert.equal(runs.length, 6);
    for (const run of runs) {
      const flow =
        run.reactor === "UniVessel"
          ? uni
          : run.reactor === "Ambr 250"
            ? await ChoAmbr.network(files, run)
            : xdr;
      const oxygen = ChoTransport.create(run, flow, xdr);
      for (const [day, vcd] of [
        [0, 0.09],
        [1.5, 0.6],
        [4, 7],
        [8.125, 22],
        [11, 25],
        [14, 14],
      ]) {
        verify(run, flow, oxygen, day, vcd);
      }
      if (run.reactor === "UniVessel") {
        const vcd = ChoData.stats(run.rows, "vcd").mean;
        const result = verify(run, flow, oxygen, 5, vcd);
        run.rows.forEach((r, i) => near(result.tank[i], r.do, 0.0003));
        run.pfr.forEach((r, i) => near(result.pfr[i], r.do, 0.0033));
      }
      if (run.reactor === "Xcellerex 2000") verify(run, flow, oxygen, 10, 35);
    }
  });
}
