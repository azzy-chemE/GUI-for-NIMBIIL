// Ambr reporting geometry. The oxygen solver and particle tracks retain the
// original OpenFOAM compartment IDs. Only the reported tank regions are merged.
(() => {
  "use strict";
  const { check } = ChoData;
  const inputs = ["C", "U", "alpha.water"].map((key) => "data/AMBR250/Case1/5/" + key);

  // Read only the ASCII internal field. Boundary values are not cell samples.
  async function field(file, width) {
    const text = await file.text();
    const header = /internalField\s+nonuniform\s+List<(\w+)>\s+(\d+)\s*\(/.exec(text);
    check(header && header[1] === (width === 3 ? "vector" : "scalar"), "Invalid Ambr field header.");
    const start = header.index + header[0].length;
    const end = text.indexOf(";", start);
    const values = new Float64Array(Number(header[2]) * width);
    let n = 0;
    const tokens = /[^\s()]+/g;
    tokens.lastIndex = start;
    for (let token; (token = tokens.exec(text)) && token.index < end; ) {
      values[n++] = Number(token[0]);
    }
    check(
      n > 0 && n === values.length && values.every(Number.isFinite),
      "Invalid Ambr field length or value.",
    );
    return values;
  }

  // Resolve the vessel wall from the actual OpenFOAM cell centres. The
  // 4 × 4 × 2 subdivisions are nearly cubic. Occupancy sets geometry only,
  // never volume weights or extra local measurements.
  async function mask(files, grid) {
    if (!inputs.some((p) => files.has(p))) return grid;
    check(
      inputs.every((p) => files.has(p)),
      "Incomplete Ambr CFD geometry.",
    );
    const xyz = await field(files.get(inputs[0]), 3);
    const u = await field(files.get(inputs[1]), 3);
    const water = await field(files.get(inputs[2]), 1);
    check(xyz.length === u.length && xyz.length === 3 * water.length, "Ambr CFD fields differ in length.");
    const factor = [4, 4, 2];
    const shape = grid.shape.map((n, j) => n * factor[j]);
    const step = grid.step.map((d, j) => d / factor[j]);
    const low = [Infinity, Infinity, Infinity],
      high = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < xyz.length; i++) {
      const j = i % 3;
      low[j] = Math.min(low[j], xyz[i]);
      high[j] = Math.max(high[j], xyz[i]);
    }
    // The original grid bins the full height into 172 layers before
    // coarsening by eight and excluding the free surface.
    check(
      [6, 6, 172 / 8].every((n, j) => Math.abs((high[j] - low[j]) / grid.step[j] - n) < 1e-7),
      "Ambr geometry does not match the solver grid.",
    );
    const [nx, ny, nz] = shape;
    const occupied = new Uint8Array(nx * ny * nz);
    for (let i = 0; i < water.length; i++) {
      const k = 3 * i;
      if (water[i] < 0.25 || Math.hypot(u[k], u[k + 1], u[k + 2]) < 1e-5) continue;
      const z = Math.floor((xyz[k + 2] - low[2]) / step[2]);
      if (z >= nz) continue;
      const x = Math.min(nx - 1, Math.floor((xyz[k] - low[0]) / step[0]));
      const y = Math.min(ny - 1, Math.floor((xyz[k + 1] - low[1]) / step[1]));
      occupied[x + nx * (y + ny * z)] = 1;
    }
    const cells = [];
    for (const [a, b, c, id] of grid.cells) {
      const start = cells.length;
      for (let z = c * factor[2]; z < (c + 1) * factor[2]; z++)
        for (let y = b * factor[1]; y < (b + 1) * factor[1]; y++)
          for (let x = a * factor[0]; x < (a + 1) * factor[0]; x++)
            if (occupied[x + nx * (y + ny * z)]) cells.push([x, y, z, id]);
      check(cells.length > start, "Missing Ambr solver cell in the liquid mask.");
    }
    return { shape, origin: grid.origin, step, cells };
  }

  // Same feature weights as UniVessel's cfd-fields partition. Position,
  // speed and gas transfer each contribute one unit of weighted variance.
  function features(rows) {
    const V = rows.reduce((sum, r) => sum + r.volume, 0);
    const keys = ["x", "y", "z", "speed", "gas", "kla"];
    const cols = keys.map((key) => {
      const mean = rows.reduce((s, r) => s + r.volume * r[key], 0) / V;
      check(Number.isFinite(mean), "Missing Ambr partition field: " + key);
      return rows.map((r) => r[key] - mean);
    });
    const variance = cols.map((col) => col.reduce((s, v, i) => s + v * v * rows[i].volume, 0) / V);
    const space = variance[0] + variance[1] + variance[2];
    const scales = [space, space, space, variance[3], 2 * variance[4], 2 * variance[5]].map(
      (v) => Math.sqrt(v) || 1,
    );
    return rows.map((_, i) => cols.map((col, k) => col[i] / scales[k]));
  }

  function partition(rows, grid) {
    const vectors = features(rows);
    const regions = new Map(
      rows.map((r, i) => [r.id, { mass: r.volume, center: vectors[i], ids: [r.id], adj: new Set() }]),
    );
    const [nx, ny, nz] = grid.shape;
    const voxels = new Int32Array(nx * ny * nz);
    for (const [x, y, z, id] of grid.cells) voxels[x + nx * (y + ny * z)] = id;
    function link(i, j) {
      if (j && i !== j) {
        regions.get(i).adj.add(j);
        regions.get(j).adj.add(i);
      }
    }
    for (const [x, y, z, id] of grid.cells) {
      const offset = x + nx * (y + ny * z);
      if (x) link(id, voxels[offset - 1]);
      if (y) link(id, voxels[offset - nx]);
      if (z) link(id, voxels[offset - nx * ny]);
    }
    // Face-constrained Ward merges. Use the lower source ID as the
    // surviving label, independent of the order of the four loop cases.
    while (regions.size > 50) {
      let best = Infinity,
        left,
        right;
      for (const [i, a] of regions) {
        for (const j of a.adj) {
          if (j <= i) continue;
          const b = regions.get(j);
          const distance = a.center.reduce((s, v, k) => s + (v - b.center[k]) ** 2, 0);
          const cost = ((a.mass * b.mass) / (a.mass + b.mass)) * distance;
          if (cost < best) {
            best = cost;
            left = i;
            right = j;
          }
        }
      }
      check(Number.isFinite(best), "Disconnected Ambr compartments.");
      const a = regions.get(left),
        b = regions.get(right);
      a.center = a.center.map((v, k) => (a.mass * v + b.mass * b.center[k]) / (a.mass + b.mass));
      a.mass += b.mass;
      a.ids.push(...b.ids);
      a.adj.delete(right);
      for (const id of b.adj) {
        if (id === left) continue;
        const adj = regions.get(id).adj;
        adj.delete(right);
        adj.add(left);
        a.adj.add(id);
      }
      regions.delete(right);
    }
    check(regions.size === 50, "Ambr needs 50 map regions.");
    const groups = Array.from(regions.values(), (r) => r.ids.sort((a, b) => a - b));
    const region = new Map(groups.flatMap((ids, i) => ids.map((id) => [id, i + 1])));
    return { groups, grid: { ...grid, cells: grid.cells.map(([x, y, z, id]) => [x, y, z, region.get(id)]) } };
  }

  async function build(files, cases) {
    const { grid, rows } = cases[0];
    check(
      cases.every(
        (c) =>
          JSON.stringify(c.grid) === JSON.stringify(grid) && JSON.stringify(c.rows) === JSON.stringify(rows),
      ),
      "The four Ambr cases must share a single flow grid.",
    );
    const geometry = await mask(files, grid);
    return { ...partition(rows, geometry), sources: geometry === grid ? [] : inputs };
  }

  // Average only intensive fields. Source coordinates and volume fractions
  // come from the original model, independent of the display resolution.
  function display(run, map) {
    if (run.reactor !== "Ambr 250") return run;
    const byId = new Map(run.rows.map((r) => [r.id, r]));
    const fields = Object.keys(run.rows[0]).filter((k) => k !== "id" && k !== "volume");
    const regionById = new Map();
    const rows = map.groups.map((ids, i) => {
      const id = i + 1;
      const members = ids.map((n) => {
        check(byId.has(n) && !regionById.has(n), "Invalid Ambr compartment membership.");
        regionById.set(n, id);
        return byId.get(n);
      });
      const volume = members.reduce((s, r) => s + r.volume, 0);
      check(volume > 0, "Empty Ambr map region.");
      const row = { id, volume };
      for (const key of fields) row[key] = members.reduce((s, r) => s + r.volume * r[key], 0) / volume;
      return row;
    });
    check(regionById.size === byId.size && rows.length === 50, "Incomplete Ambr partition.");
    return {
      ...run,
      rows,
      grid: map.grid,
      sourceRows: run.rows,
      regionById,
      source: [...run.source, ...map.sources],
    };
  }
  window.ChoAmbrMap = { build, display, partition };
})();
