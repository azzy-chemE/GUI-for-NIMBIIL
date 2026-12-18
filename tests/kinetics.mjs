import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { gunzipSync } from "node:zlib";

globalThis.window = globalThis;
await import("../docs/kinetics.js");
const { configure, dynamic, model, profile, rates, feedAt } = window.ChoKinetics;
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

test("dynamic culture uses the local reaction at each DO, including in tanks without a loop", () => {
  const mixed = dynamic("xcellerex", () => ({ do: [0, 40], weights: [1, 3] }));
  const uniform = dynamic("xcellerex", () => ({ do: [30], weights: [1] }));
  const initial = mixed[0];
  assert.equal(initial.do, uniform[0].do);
  assert.equal(initial.do, 30);
  const expected = (rates({ ...initial, do: 0 }).gross + 3 * rates({ ...initial, do: 40 }).gross) / 4;
  assert.ok(Math.abs(initial.growth_h - expected) < 1e-14);
  assert.ok(initial.growth_h < uniform[0].growth_h);
  assert.ok(Math.abs(initial.net_h - (initial.growth_h - model.parameters.kd)) < 1e-14);
  assert.notEqual(mixed[40].vcd, uniform[40].vcd);
  assert.ok(mixed.every((r) => r.dose_s === 0 && r.inhibited === 0));
  const tau = model.shift.tau_M_h;
  // One quarter of the time at zero oxygen gives 900 seconds of stress per hour.
  const memory = 900 * tau * (1 - Math.exp(-3 / tau));
  assert.ok(Math.abs(mixed[1].memory_s - memory) < 1e-6);
});

test("loop inhibition uses only the loop part of the path and no Figure 2 forcing", () => {
  configure({ calibration: [] });
  const field = { do: [40, 0, 60], weights: [6, 1, 1] };
  const loopStress = dynamic("tau_120_s", () => ({ ...field, loopStart: 1 }));
  const tankStress = dynamic("tau_120_s", () => ({ ...field, loopStart: 2 }));
  assert.ok(loopStress.every((r) => r.dose_s === 60));
  assert.ok(loopStress.at(-1).inhibited > 0);
  assert.ok(tankStress.every((r) => r.dose_s === 0 && r.inhibited === 0));
  // The same overall residence distribution drives the same memory.
  assert.equal(loopStress.at(-1).memory_s, tankStress.at(-1).memory_s);
  assert.notEqual(loopStress.at(-1).lactate, tankStress.at(-1).lactate);
});

test("oxygen is refreshed with intermediate cell states throughout all 336 hours", () => {
  let calls = 0;
  const early = [];
  function field(h, state) {
    if (calls++ < 5) early.push([h, state.vcd]);
    return { do: [80 - state.vcd, 40 - state.vcd], weights: [3, 1], loopStart: 1 };
  }
  const trajectory = dynamic("tau_80_s", field);
  assert.equal(calls, 336 * 16 * 4 + 1);
  assert.deepEqual(
    early.map(([h]) => h),
    [0, 1 / 32, 1 / 32, 1 / 16, 1 / 16],
  );
  assert.notEqual(early[1][1], early[2][1]);
  const refined = dynamic("tau_80_s", field, { stepHours: 1 / 32 });
  assert.equal(trajectory.length, 113);
  for (const [i, point] of trajectory.entries()) {
    assert.equal(point.time, i / 8);
    assert.ok(Math.abs(point.do - (70 - point.vcd)) < 1e-12);
    assert.ok(Math.abs(point.vcd - refined[i].vcd) < 1e-6);
  }
});

test("dynamic culture rejects incomplete and inconsistent oxygen fields", () => {
  const loop = { do: [40, 20], weights: [3, 1], loopStart: 1 };
  for (const invalid of [
    { do: [40, NaN] },
    { do: [-1, 3] },
    { weights: [3] },
    { weights: [1, 0] },
    { weights: [-1, 1] },
    { weights: [0, 1] },
    { loopStart: 2 },
  ]) {
    assert.throws(() => dynamic("tau_70_s", () => ({ ...loop, ...invalid })), /residence/);
  }
  assert.throws(() => dynamic("xcellerex", () => loop), /residence/);
  assert.throws(() => dynamic("tau_70_s", () => loop, { stepHours: 0 }), /step/);
});
