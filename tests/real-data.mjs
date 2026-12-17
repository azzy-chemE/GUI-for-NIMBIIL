// Opt in with: node tests/real-data.mjs /path/to/Final
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { importResults } from "../build.mjs";

assert(process.argv[2], "Pass the local Final folder as an argument");
const root = path.resolve(process.argv[2]);
const text = (p) => readFile(path.join(root, p), "utf8");
const source = (c, suffix) => c.source.find((p) => p.endsWith(suffix));
const { parseCSV, stats, load } = globalThis.ChoData;
const data = await importResults(root);
const { cases, ref, warnings } = data;
assert.deepEqual(warnings, []);
for (const c of cases) {
  assert(c.grid?.cells.length, "Missing spatial grid for " + c.id);
  assert.equal(new Set(c.grid.cells.map((v) => v[3])).size, c.rows.length);
}
const net = data.network;
assert(net?.checked >= 5 && net.error < 1e-5);
for (const c of cases.filter((r) => r.family === "38 s" && r.visits)) {
  const { rows, maxResidual } = ChoOxygen.solve(net, c.rows[0].vcd, stats(c.rows, "kla").mean);
  assert(maxResidual < 1e-9);
  assert(rows.every((r, i) => Math.abs(r.do - c.rows[i].do) < 1e-5));
}
assert(ChoOxygen.solve(net, 0, net.mean).rows.every((r) => Math.abs(r.do - 100) < 1e-7));
assert.throws(() => ChoOxygen.solve(net, 21, net.mean));
assert.throws(() => ChoOxygen.solve(net, 10, 0));
assert.equal(new Set(cases.map((c) => c.id)).size, cases.length);
assert(!JSON.stringify(data).includes(root), "Local path leaked into the portable results");
for (const p of [...ref.sources, ...cases.flatMap((c) => c.source)]) {
  assert(!path.posix.isAbsolute(p) && !path.win32.isAbsolute(p) && !p.includes(".."));
}

const bypass = cases.find((c) => c.reactor === "Ambr 250" && c.family === "Bypass");
assert(bypass && !bypass.pfr && !bypass.passes && !bypass.sensors);
const ode = cases.find((c) => c.reactor === "UniVessel" && source(c, "ode_diagnostics.json"));
const str = cases.find((c) => c.id + "-ode" === ode.id);
assert(ode.visits.length && !ode.passes && str.passes.length);
const manifest = JSON.parse(await text(source(str, "run_manifest.json")));
assert.equal(str.pfr.length, manifest.PFR_stages + 1);
assert.equal(str.pfr.at(-1).time, manifest.residence_time_s);
assert.deepEqual(
  str.sensors.map((r) => r.fraction),
  manifest.geometry.reported_sensor_fractions,
);
const endpoint = parseCSV(await text(source(ode, "day5_compartment_concentrations.csv")));
for (const r of endpoint) {
  const match = r.region === "STR" ? ode.rows.find((x) => x.id === +r.compartment_id) : ode.pfr[+r.compartment_id];
  assert.equal(match.o2, +r.dissolved_oxygen_mg_L);
  assert.equal(match.vcd, +r.vcd_million_cells_mL);
}
const large = cases.find((c) => c.reactor === "Xcellerex 2000" && c.rows.length === 50_000);
const mesh = JSON.parse(await text(source(large, "run_manifest.json")));
assert(Math.abs(stats(large.rows).total - mesh.total_liquid_volume_L) < 1e-6);
const paired = cases.filter((c) => source(c, "paired_visits.csv") || source(c, "cell_visits_120s.csv"));
assert(paired.length >= 5 && paired.some((c) => c.history?.length));
const trace = (c) => c.visits.map((r) => [r.cell, r.id, r.start, r.end]);
for (const c of paired) assert.deepEqual(trace(c), trace(paired[0]));
for (const c of [ode, ...paired]) {
  const ends = new Map();
  for (const r of c.visits) {
    assert.equal(r.start, ends.get(r.cell) ?? 0);
    ends.set(r.cell, r.end);
  }
  assert(ends.size && [...ends.values()].every((t) => t === 120));
}
for (const [c, file, field] of [
  [str, "str_compartments_day5.csv", "dispersed_gas_volume_fraction"],
  [paired[0], "compartments.csv", "gas_fraction"],
]) {
  const raw = parseCSV(await text(source(c, file))).find((r) => +r[field] > 0);
  assert.equal(c.rows.find((r) => r.id === +raw.compartment_id).gas, 100 * +raw[field]);
}
const profile = parseCSV(await text(ref.sources.find((p) => p.endsWith("trajectories.csv"))));
assert.equal(profile.length, ref.profiles.length);
assert(ref.observations.length && ref.calibration.length && ref.score.length);
for (const r of profile) {
  const saved = ref.profiles.find((p) => p.condition === r.condition && p.time === +r.time_d);
  assert.equal(saved.glutamine, +r.Q_g_L);
  assert.equal(saved.titer, +r.P_g_L);
}

// Damage only in-memory copies. Each error must leave the unrelated bypass accessible.
const originals = new Map([...bypass.source, ...str.source].map((p) => [p, { text: () => text(p) }]));
for (const [suffix, mutate] of [
  ["run_status.json", () => JSON.stringify({ status: "failed" })],
  ["str_compartments_day5.csv", (s) => s.trim().split("\n").slice(0, -1).join("\n")],
  ["pfr_axial_day5.csv", (s) => s.replace("residence_s,", "unknown_unit,")],
]) {
  const files = new Map(originals),
    p = source(str, suffix);
  files.set(p, { text: async () => mutate(await text(p)) });
  const partial = await load(files);
  assert(partial.warnings.length);
  assert.deepEqual(
    partial.cases.map((c) => c.id),
    [bypass.id],
  );
}
console.log(`Verified ${cases.length} cases, ${profile.length} reference points and three isolated failures.`);
