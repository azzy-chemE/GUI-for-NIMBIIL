import { readFile } from "node:fs/promises";
import { gunzipSync } from "node:zlib";
import test from "node:test";
import assert from "node:assert/strict";
import "../build.mjs";
const published = JSON.parse(
  gunzipSync(await readFile(new URL("../docs/data/results.json.gz", import.meta.url))),
);
const { cases } = published;
ChoKinetics.configure(published.ref);
const near = (a, b, tol = 1e-9) => assert.ok(Math.abs(a - b) < tol, a + " differs from " + b);

test("all 1,017 spatial fields match the local-rate, volume, and dose balances", () => {
  for (const source of cases) {
    const { profile, frames } = source.culture;
    assert.equal(profile.length, 113);
    assert.equal(frames.length, 113);
    for (let k = 0; k <= 112; k++) {
      const c = ChoCulture.at(source, k),
        p = c.population;
      assert.equal(p.time, k / 8);
      assert.equal(c.day, k / 8);
      const loop = c.pfr?.slice(1) || [];
      const w = c.settings.PFR_volume_L / loop.length;
      const zone = [...c.rows, ...loop.map((r) => ({ ...r, volume: w }))];
      const total = zone.reduce((a, r) => a + r.volume, 0);
      const mean = (field) => zone.reduce((a, r) => a + r.volume * r[field], 0) / total;
      near(total, c.pfr ? 4.28 + 3 * k * 0.007165 : profile[0].tank_volume_L);
      for (const key of [
        "do",
        "vcd",
        "glucose",
        "glutamine",
        "titer",
        "lactate",
        "ammonia",
        "growth_h",
        "net_h",
      ]) {
        near(mean(key), p[key]);
        assert(zone.every((r) => Number.isFinite(r[key]) && (key === "net_h" || r[key] >= 0)));
      }
      near(ChoData.stats(c.rows).mean, p.tank_DO_pct);
      near(p.minimum_DO_pct, Math.min(...zone.map((r) => r.do)));
      near(p.below_trigger_pct, (100 * zone.reduce((a, r) => a + (r.do < 10 ? r.volume : 0), 0)) / total);
      if (c.pfr) {
        near(p.tank_DO_pct, 40);
        near(p.outlet_DO_pct, loop.at(-1).do);
        near(
          p.dose_s,
          (loop.reduce((a, r) => a + Math.max(0, 1 - r.do / 10), 0) * loop.at(-1).time) / loop.length,
        );
        for (const [i, r] of loop.entries())
          near(((c.pfr[i].o2 - r.o2) * 3600) / (r.time - c.pfr[i].time), r.our, 1e-8);
      } else {
        near(p.dose_s, 0);
        near(p.inhibited, 0);
      }
    }
  }
});

test("no 120-hour reset or shared trajectory for different flow fields", () => {
  const end = cases.map((c) => c.culture.profile.at(-1));
  assert.equal(new Set(end.map((p) => p.vcd)).size, 9);
  for (const c of cases) {
    const { profile } = c.culture;
    assert(profile[0].vcd < 1 && profile[112].vcd > 1);
    const fitted = ChoKinetics.profile(c.condition)[40];
    assert(Math.abs(profile[40].vcd - fitted.vcd) > 0.01);
    assert(profile[39].vcd < profile[40].vcd && profile[40].vcd < profile[41].vcd);
    assert(profile.some((r) => r.memory_s > 0));
    const first = ChoCulture.at(c, 0),
      last = ChoCulture.at(c, 112);
    const path = (c) => ChoExposure.analyze(c).visits;
    const a = path(first),
      b = path(last);
    assert.notEqual(a[0].growth_h, b[0].growth_h);
    assert(a.some((r, i) => Math.abs(r.do - b[i].do) > 1e-4));
    for (let i = 0; i < a.length; i++) {
      assert.equal(a[i].end, b[i].end);
      assert.equal(a[i].id, b[i].id);
    }
  }
});
