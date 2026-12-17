import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { gunzipSync } from "node:zlib";

globalThis.window = globalThis;
await import("../docs/kinetics.js");
const { configure, model, profile, rates, feedAt } = window.ChoKinetics;
const { ref } = JSON.parse(
  gunzipSync(await readFile(new URL("../docs/data/results.json.gz", import.meta.url))),
);

test("the same ODE reproduces all 565 saved bulk culture time points", () => {
  // The saved reference used BDF. RK4 should agree in absolute concentration
  // units to 1e-5, including the sharp glutamine depletion near peak density.
  configure(ref);
  assert.equal(ref.profiles.length, 565);
  for (const condition of ["pfr_ref", "tau_70_s", "tau_80_s", "tau_90_s", "tau_120_s"]) {
    const saved = ref.profiles.filter((r) => r.condition === condition);
    const calculated = profile(condition);
    assert.equal(saved.length, 113);
    assert.equal(calculated.length, saved.length);
    for (const [i, row] of calculated.entries()) {
      assert.equal(row.condition, condition);
      assert.equal(row.time, saved[i].time);
      for (const key of ["do", "vcd", "glucose", "glutamine", "lactate", "ammonia", "titer"]) {
        assert.ok(Math.abs(row[key] - saved[i][key]) < 1e-5, condition + ", day " + row.time + ", " + key);
      }
      assert.equal(row.vcd, row.producer + row.consumer + row.inhibited);
      for (const key of ["producer", "consumer", "inhibited", "memory_s", "dose_s"]) {
        assert.ok(Number.isFinite(row[key]) && row[key] >= 0);
      }
    }
  }
  for (const point of ref.fit.feed) {
    const { time, glucose, glutamine } = point;
    const feed = feedAt(time);
    assert.ok(Math.abs(feed.glucose - glucose) < 1e-12 && Math.abs(feed.glutamine - glutamine) < 1e-12);
  }
  assert.deepEqual(model.figure4_scales_g_L, ref.fit.scales);
});

test("the tank has no loop dose and no phenotype inhibition from a fictitious pass", () => {
  configure(ref);
  const tank = profile("xcellerex");
  assert.deepEqual(
    tank,
    profile("pfr_ref").map((r) => ({ ...r, condition: "xcellerex" })),
  );
  assert.ok(tank.every((r) => r.dose_s === 0 && r.memory_s === 0 && r.inhibited === 0));
  assert.ok(profile("tau_120_s").some((r) => r.dose_s > 0 && r.inhibited > 0 && r.memory_s > 0));
  assert.throws(() => profile("tau_38_s"), /Unknown/);
});

test("local reactions conserve cell transfers and use compartment oxygen", () => {
  configure(ref);
  const state = profile("tau_120_s").find((r) => r.time === 9);
  const reaction = rates(state);
  const depleted = rates({ ...state, do: 0 });
  const total = reaction.producer + reaction.consumer + reaction.inhibited;
  assert.ok(Math.abs(total - state.vcd * reaction.net) < 1e-12);
  assert.equal(reaction.ammonia, -reaction.glutamine * model.parameters.Y_AmmGln);
  assert.ok(reaction.gross > 0);
  assert.equal(depleted.gross, 0);
  assert.equal(depleted.net, -model.parameters.kd);
});

test("loop calculations require the matching sensor series and invalidate cached results", () => {
  configure(ref);
  const original = profile("tau_120_s");
  configure({ calibration: ref.calibration.map((r) => ({ ...r, measured: 40 })) });
  const noStress = profile("tau_120_s");
  assert.notDeepEqual(noStress, original);
  assert.equal(noStress.at(-1).memory_s, 0);
  configure({ calibration: ref.calibration.filter((r) => r.tau !== 120 || r.time > 0) });
  assert.throws(() => profile("tau_120_s"), /Figure 2/);
  assert.equal(profile("xcellerex").length, 113);
});
