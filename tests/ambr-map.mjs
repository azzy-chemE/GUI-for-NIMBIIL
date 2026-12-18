import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { gunzipSync } from "node:zlib";
import test from "node:test";
import "../build.mjs";

const { cases, ref, ambrMap } = JSON.parse(
  gunzipSync(await readFile(new URL("../docs/data/results.json.gz", import.meta.url))),
);
ChoKinetics.configure(ref);
const ambr = cases.filter((c) => c.reactor === "Ambr 250");
const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-9 * Math.max(1, Math.abs(b)), a + " differs from " + b);

test("the Ambr mask assigns each source cell once and every region is face-connected", () => {
  const { grid, groups } = ambrMap;
  assert.equal(ambr.length, 4);
  assert.equal(groups.length, 50);
  assert.deepEqual(
    groups.flat().sort((a, b) => a - b),
    ambr[0].rows.map((r) => r.id),
  );
  assert.deepEqual(grid.shape, [24, 24, 30]);
  assert.equal(grid.cells.length, 14313);
  const original = ambr[0].grid;
  const byPosition = new Map(original.cells.map(([x, y, z, id]) => [[x, y, z].join(), id]));
  const scale = grid.shape.map((d, i) => d / original.shape[i]);
  const covered = new Set();
  const occupied = new Map();
  const sourceGrid = [];
  for (const [x, y, z, id] of grid.cells) {
    const key = [x, y, z].join();
    assert(!occupied.has(key));
    occupied.set(key, id);
    const source = byPosition.get([x, y, z].map((v, j) => Math.floor(v / scale[j])).join());
    assert(groups[id - 1].includes(source));
    sourceGrid.push([x, y, z, source]);
    covered.add(source);
  }
  assert.equal(covered.size, 536);
  assert.deepEqual(ChoAmbrMap.partition(ambr[0].rows, { ...grid, cells: sourceGrid }).groups, groups);
  const seen = new Set();
  for (const [x, y, z, id] of grid.cells) {
    if (!occupied.delete([x, y, z].join())) continue;
    assert(!seen.has(id), "Detached geometry for " + id);
    seen.add(id);
    const stack = [[x, y, z]];
    while (stack.length) {
      const pos = stack.pop();
      for (let j = 0; j < 3; j++)
        for (const sign of [-1, 1]) {
          const neighbor = pos.slice();
          neighbor[j] += sign;
          const key = neighbor.join();
          if (occupied.get(key) === id) {
            occupied.delete(key);
            stack.push(neighbor);
          }
        }
    }
  }
  assert.equal(seen.size, 50);
  for (const [depth, k] of [
    [1, 11],
    [2, 14],
  ]) {
    const slice = grid.cells.filter((v) => v[depth] === k);
    assert(new Set(slice.map((v) => v[3])).size > 5);
    if (depth === 2) assert(!slice.some(([x, y]) => x === 0 && y === 0));
  }
});

test("the same 50 IDs conserve tank inventory and weighted fields for all 452 Ambr snapshots", () => {
  for (const source of cases) {
    const frame = ChoCulture.at(source, 0);
    const rendered = ChoAmbrMap.display(frame, ambrMap);
    assert.equal(rendered.rows.length, 50);
    if (source.reactor !== "Ambr 250") assert.equal(rendered, frame);
  }
  for (const source of ambr) {
    for (let i = 0; i < 113; i++) {
      const native = ChoCulture.at(source, i);
      const view = ChoAmbrMap.display(native, ambrMap);
      assert.equal(view.sourceRows, native.rows);
      assert.equal(view.profile, native.profile);
      assert.equal(view.pfr, native.pfr);
      assert.equal(view.grid, ambrMap.grid);
      near(ChoData.stats(view.rows).total, ChoData.stats(native.rows).total);
      for (const key of Object.keys(native.rows[0]).filter((k) => k !== "volume" && k !== "id")) {
        near(ChoData.stats(view.rows, key).mean, ChoData.stats(native.rows, key).mean);
      }
      for (const r of view.rows) {
        const cells = ambrMap.groups[r.id - 1].map((id) => native.rows[id - 1]);
        near(r.volume, ChoData.stats(cells).total);
        near(r.do, ChoData.stats(cells).mean);
      }
    }
  }
});

test("mapped visits preserve point concentrations, times, loop stages and exposure totals", () => {
  for (const c of ambr) {
    const frame = ChoCulture.at(c, 112);
    const view = ChoAmbrMap.display(frame, ambrMap);
    const original = ChoExposure.analyze(frame, 40);
    const mapped = ChoExposure.analyze(view, 40);
    assert.deepEqual(mapped.summary, original.summary);
    assert.equal(mapped.visits.length, original.visits.length);
    for (const [i, r] of mapped.visits.entries()) {
      const v = original.visits[i];
      assert.equal(r.start, v.start);
      assert.equal(r.end, v.end);
      assert.equal(r.do, v.do);
      assert.equal(r.growth_h, v.growth_h);
      if (r.region === "PFR") assert.deepEqual(r, v);
      else {
        assert.equal(r.source_compartment_id, v.id);
        assert(ambrMap.groups[r.id - 1].includes(v.id));
      }
    }
  }
});
