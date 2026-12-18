// Retain only occupied voxels. Empty grid positions are outside the saved liquid mask.
(() => {
  "use strict";
  const axes = ["x", "y", "z"];
  const { csv, json, check, num } = window.ChoData;
  const close = (a, b) => Math.abs(a - b) <= 1e-8 * Math.max(1, Math.abs(b));
  const positiveInt = (n) => Number.isSafeInteger(n) && n > 0;

  function grid(origin, step, shape) {
    for (const vector of [origin, step, shape]) {
      check(
        Array.isArray(vector) && vector.length === 3 && vector.every(Number.isFinite),
        "Invalid grid metadata",
      );
    }
    check(step.every((d) => d > 0) && shape.every(positiveInt), "Invalid grid dimensions");
    return { origin, step, shape, cells: [] };
  }

  // For unmerged grids each compartment already corresponds to one occupied voxel.
  function regular(rows, manifest, ambr) {
    // Ambr coordinates are offsets. Slice indices are padded and begin at 1.
    const step = ambr
      ? ["YZ", "XZ", "XY"].map((plane) => {
          const s = manifest.slice_planes.find((p) => p.plane === plane);
          return num(s.offset_mm_from_CFD_bbox_origin) / (num(s.grid_index) - 0.5) / 1000;
        })
      : manifest.compartment_widths_xyz_m;
    const origin = axes.map((axis, k) =>
      ambr ? 0 : rows.reduce((low, r) => Math.min(low, r[axis]), Infinity) - step[k] / 2,
    );
    const result = grid(origin, step, [1, 1, 1]);
    const occupied = new Set();
    for (const r of rows) {
      const index = axes.map((axis, k) => {
        const raw = (r[axis] - origin[k]) / step[k] - 0.5;
        const i = Math.round(raw);
        check(Number.isSafeInteger(i) && i >= 0 && Math.abs(raw - i) < 1e-7, "Off-grid compartment centre");
        result.shape[k] = Math.max(result.shape[k], i + 1);
        return i;
      });
      const key = index.join(",");
      check(!occupied.has(key), "Duplicate compartment position");
      occupied.add(key);
      result.cells.push([...index, r.id]);
    }
    return result;
  }

  function merged(rows, manifest, members, uni, gas) {
    const p = uni ? manifest.gas_phase_treatment : manifest;
    const expected = uni ? p.native_wet_voxels : gas ? p.partition.sourceVoxelCount : p.source_liquid_voxels;
    check(members.length === expected, "Incomplete voxel membership");
    const origin = uni ? p.origin_xyz_m : gas ? p.gridOriginM : p.source_grid_origin_xyz_m;
    const step = gas ? p.gridSpacingM : p.source_voxel_widths_xyz_m;
    const shape = uni ? [1, 1, 1] : gas ? p.gridShape : p.source_grid_shape_xyz;
    const result = grid(origin, step, shape);
    const scale = uni ? num(p.model_STR_volume_L) / num(p.native_CFD_volume_L) : 1;
    const voxelLitres = 1000 * step[0] * step[1] * step[2];
    const sums = new Map(rows.map((r) => [r.id, { volume: 0, count: 0, gas: 0, moment: [0, 0, 0] }]));
    const occupied = new Set();
    for (const v of members) {
      const id = num(v.compartment_id),
        volume = num(v.liquid_volume_L);
      const acc = sums.get(id);
      check(
        acc && volume > 0 && volume <= voxelLitres * (1 + 1e-7),
        "Unknown compartment or invalid voxel volume",
      );
      const index = axes.map((axis, k) => {
        const i = num(v[axis + "_index"]) - (uni ? 1 : 0);
        check(Number.isSafeInteger(i) && i >= 0 && (uni || i < shape[k]), "Voxel outside the source grid");
        if (uni) shape[k] = Math.max(shape[k], i + 1);
        acc.moment[k] += volume * (i + 0.5);
        return i;
      });
      const key = index.join(",");
      check(!occupied.has(key), "Duplicate voxel position");
      occupied.add(key);
      acc.volume += volume;
      acc.count++;
      if (gas) acc.gas += volume * num(v.source_gas_fraction);
      result.cells.push([...index, id]);
    }
    for (const r of rows) {
      const a = sums.get(r.id);
      check(a.volume > 0 && close(a.volume * scale, r.volume), "Voxel and compartment volumes disagree");
      if (gas) check(close((100 * a.gas) / a.volume, r.gas), "Gas partition differs from the selected run");
      // The 38 s producer locates liquid at subvoxel quadrature points. The centroid
      // shift in voxel widths is bounded by both the occupied and unfilled volume.
      const slack = gas ? 0.5 * Math.min(1, Math.max(0, (a.count * voxelLitres) / a.volume - 1)) : 0;
      axes.forEach((axis, k) => {
        const location = (r[axis] - origin[k]) / step[k];
        check(
          Math.abs(location - a.moment[k] / a.volume) <= slack + 1e-7,
          "Voxel and compartment centroids disagree",
        );
      });
    }
    return result;
  }

  window.attachGrids = async (files, cases, warn) => {
    const cache = new Map();
    for (const c of cases) {
      const gas = c.family === "38 s";
      const meta = c.source.find((p) => p.endsWith(gas ? "/partition.json" : "/run_manifest.json"));
      if (!meta) continue;
      const uni = meta.startsWith("outputs/univessel/");
      const ambr = meta.startsWith("outputs/constant_our_snapshots/");
      if (!uni && !ambr && !meta.startsWith("outputs/xcellerex2000/")) continue;
      try {
        const dir = meta.slice(0, meta.lastIndexOf("/") + 1);
        const path = dir + (uni ? "str_voxel_membership.csv" : "voxel_membership.csv");
        const cached = cache.get(meta);
        if (cached) {
          // The UniVessel ODE and 38 s loading comparisons use their parent mesh.
          check(
            cached.rows.length === c.rows.length &&
              c.rows.every((r, i) => {
                const other = cached.rows[i];
                return r.id === other.id && ["x", "y", "z", "volume", "gas"].every((k) => close(r[k], other[k]));
              }),
            "Shared grid differs from this case",
          );
          c.grid = cached.grid;
        } else {
          const manifest = await json(files, meta);
          if (ambr || manifest.compartment_widths_xyz_m) {
            c.grid = regular(c.rows, manifest, ambr);
            continue;
          }
          if (!files.has(path)) continue;
          c.grid = merged(c.rows, manifest, await csv(files, path), uni, gas);
          cache.set(meta, { rows: c.rows, grid: c.grid });
        }
        if (!c.source.includes(path)) c.source.push(path);
      } catch (e) {
        delete c.grid;
        warn(c.label + " · Voxel map unavailable — " + e.message);
      }
    }
  };
})();
