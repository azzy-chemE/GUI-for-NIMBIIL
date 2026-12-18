// Reconstruct the Ambr approximation in Final/src/compartment_model/
// o2_compartment_model.py::build_flows_3d. These symmetric exchanges are
// derived from adjacent compartment velocities, not signed CFD face fluxes.
(() => {
  "use strict";
  const { check, json, num } = window.ChoData;

  function exchanges(rows, grid) {
    const { cells, step } = grid;
    const axisVelocity = ["ux", "uy", "uz"];
    check(
      rows.length === cells.length && step.length === 3 && step.every((v) => Number.isFinite(v) && v > 0),
      "Ambr requires a regular grid with one wet voxel per compartment.",
    );
    const byId = new Map(rows.map((r) => [r.id, r]));
    const occupied = new Map();
    const seen = new Set();
    const edges = [];
    for (const [x, y, z, id] of cells) {
      const key = [x, y, z].join(",");
      const r = byId.get(id);
      check(r && r.volume > 0 && !occupied.has(key) && !seen.has(id), "Invalid Ambr wet voxel.");
      seen.add(id);
      occupied.set(key, r);
    }
    for (const [x, y, z, id] of cells) {
      const a = byId.get(id);
      for (let k = 0; k < 3; k++) {
        const neighbor = [x, y, z];
        neighbor[k]++;
        const b = occupied.get(neighbor.join(","));
        if (!b) continue;
        const field = axisVelocity[k];
        // V_i = liquid_fraction_i * dx*dy*dz * 1000 * model_volume_scale (L).
        // The averaged wet face area is therefore the mean of the two volumes
        // divided by their separation. Scaling flow with volume preserves Q/V.
        const velocity = Math.abs(a[field] + b[field]) / 2;
        const q = (velocity * (a.volume + b.volume)) / (2 * step[k]);
        check(Number.isFinite(q), "Invalid Ambr velocity.");
        if (q > 0) edges.push([a.id, b.id, q], [b.id, a.id, q]);
      }
    }
    return edges;
  }

  // Check the recovered exchanges against the source solver's *local* oxygen
  // residual before using them for other days. Native and pump flows are in L/s.
  function verify(run, net, m) {
    const { rows, pfr, settings } = run;
    const { path, edges, withdrawal, returnPort } = net;
    const byId = new Map(rows.map((r) => [r.id, r]));
    check(
      m.STR_oxygen_control === "bulk" &&
        pfr?.length === m.PFR_stages + 1 &&
        path?.[0] === returnPort &&
        path.at(-1) === withdrawal &&
        path.every((id) => byId.has(id)) &&
        new Set(path).size === path.length,
      "Invalid Ambr port or return path.",
    );
    const transfer = new Map(rows.map((r) => [r.id, 0]));
    const add = (id, source, q) => transfer.set(id, transfer.get(id) + q * (source - byId.get(id).o2));
    for (const [i, j, q] of edges) add(j, byId.get(i).o2, q);
    const pump = settings.circulation_L_min / 60;
    add(returnPort, pfr.at(-1).o2, pump);
    for (let k = 1; k < path.length; k++) add(path[k], byId.get(path[k - 1]).o2, pump);
    const target = num(m.effective_workbook_parameters["STR DO at 40% DOT"]) * 1000;
    const driver = num(m.diagnostics.gas_driver_mg_L);
    const dilution = settings.fresh_feed_L_h / num(m.diagnostics.STR_volume_L);
    for (const r of rows) {
      const residual =
        transfer.get(r.id) / r.volume + (r.kla * (driver - r.o2) + dilution * (target - r.o2) - r.our) / 3600;
      check(Math.abs(residual) < 1e-8, "Inconsistent Ambr oxygen balance in compartment " + r.id);
    }
  }

  async function network(files, run) {
    check(run.reactor === "Ambr 250" && run.grid?.cells?.length, "Missing Ambr grid.");
    const src = run.source.find((file) => file.endsWith("/run_manifest.json"));
    const m = await json(files, src);
    const net = {
      edges: exchanges(run.rows, run.grid),
      path: m.STR_pump_route_ids,
      withdrawal: m.withdrawal_compartment_id,
      returnPort: m.return_compartment_id,
    };
    verify(run, net, m);
    return net;
  }
  window.ChoAmbr = { network };
})();
