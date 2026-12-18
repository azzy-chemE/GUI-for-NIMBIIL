// A compact path stores [cell, tank ID or negative loop stage, exit seconds].
// The case supplies the concentrations. Changing kinetics never leaves stale values on a path.
(() => {
  "use strict";
  const { check, num, csv } = window.ChoData;
  const horizon = 120;
  const fields = ["do", "o2", "vcd", "glucose", "glutamine", "lactate", "ammonia", "titer"];
  const close = (a, b) => Math.abs(a - b) < 1e-8 * Math.max(1, Math.abs(b));

  // Ambr exports stop on first exit from the loop. Do not extrapolate a short trace.
  async function attach(files, run, dir) {
    const file = dir + "particle_visits.csv";
    const ends = new Map(),
      tracks = [];
    for (const row of await csv(files, file)) {
      const cell = num(row.particle_id);
      if (cell > 3 || ends.get(cell) === horizon) continue;
      const tank = row.region === "STR";
      const id = num(tank ? row.compartment_id : row.PFR_stage);
      const state = tank ? run.rows[id - 1] : run.pfr[id];
      const start = num(row.start_s),
        end = num(row.end_s);
      check(
        (tank || row.region === "PFR") &&
          id > 0 &&
          state &&
          num(row.compartment_index) === (tank ? id : run.rows.length + id) - 1 &&
          close(num(row.DO_percent), state.do),
        "Particle visit differs from the saved compartment field",
      );
      check(start === (ends.get(cell) ?? 0) && end > start, "Broken particle time sequence");
      ends.set(cell, Math.min(horizon, end));
      tracks.push([cell, tank ? id : -id, ends.get(cell)]);
    }
    for (const cell of [1, 2, 3]) {
      const pass = run.passes?.find((p) => p.cell === cell);
      const expected = pass?.status === "completed" ? Math.min(pass.elapsed + pass.dwell, horizon) : horizon;
      check(close(ends.get(cell), expected), "Truncated particle trace");
    }
    run.source.push(file);
    run.tracks = tracks;
  }

  // Same random stream, jump law, destination order and release sites as
  // Final/univessel_cell_tracks.mjs. Rebuild jump rates when the pump flow changes.
  function uniTracks(run, network) {
    const { track_seed, release_y_index, circulation_L_min, PFR_volume_L } = run.settings;
    const count = run.rows.length,
      stages = run.pfr.length - 1;
    const pump = circulation_L_min / 60;
    check(
      Number.isSafeInteger(track_seed) &&
        count === 50 &&
        stages > 0 &&
        pump > 0 &&
        close(PFR_volume_L / pump, run.pfr.at(-1).time),
      "Check particle seed and loop geometry",
    );
    const rates = new Map();
    for (let i = 1; i <= count + stages; i++) rates.set(i, new Map());
    function flow(from, to, q) {
      const out = rates.get(from);
      check(out && rates.has(to) && from !== to && q >= 0 && Number.isFinite(q), "Invalid particle flow");
      if (q > 0) out.set(to, (out.get(to) ?? 0) + q);
    }
    for (const edge of network.edges) flow(...edge);
    const route = [network.withdrawal, ...run.pfr.slice(1).map((_, i) => count + i + 1), ...network.path];
    check(route.at(-1) === route[0], "Open pump route");
    for (let i = 1; i < route.length; i++) flow(route[i - 1], route[i], pump);
    const nodes = new Map();
    for (const [id, out] of rates) {
      const volume = id <= count ? run.rows[id - 1].volume : PFR_volume_L / stages;
      let rate = 0;
      const destinations = [...out]
        .sort(([a], [b]) => a - b)
        .map(([to, q]) => {
          rate += q / volume;
          return { to, cumulative: rate };
        });
      check(rate > 0 && Number.isFinite(rate), "Unreachable particle destination");
      if (id <= count)
        check(close(1 / rate, run.rows[id - 1].residence), "Particle exit rate disagrees with flow");
      nodes.set(id, { rate, destinations });
    }
    const { cells, origin, step } = run.grid;
    const sites = [
      [4, 7],
      [13, 7],
      [7, 15],
      [4, 23],
    ];
    let seed = track_seed >>> 0;
    function uniform() {
      seed = (seed + 0x6d2b79f5) >>> 0;
      let v = Math.imul(seed ^ (seed >>> 15), seed | 1);
      v ^= v + Math.imul(v ^ (v >>> 7), v | 61);
      return (((v ^ (v >>> 14)) >>> 0) + 0.5) / 4294967296;
    }
    const tracks = [];
    run.releases = {};
    // Simulate cell 3 to advance the shared RNG. Publish the same cells (1, 2, 4)
    // that reached the loop in the original 80 s reference, even if their routes change.
    for (const [index, [x, z]] of sites.entries()) {
      const cell = index + 1,
        site = [x - 1, release_y_index - 1, z - 1];
      let id = cells.find((v) => site.every((a, i) => a === v[i]))?.[3];
      check(nodes.has(id), "Unknown release location");
      if (cell !== 3) run.releases[cell] = site.map((a, i) => origin[i] + (a + 0.5) * step[i]);
      let time = 0;
      while (time < horizon) {
        const { rate, destinations } = nodes.get(id);
        const end = Math.min(horizon, time - Math.log(uniform()) / rate);
        check(end > time, "Invalid particle interval");
        if (cell !== 3) tracks.push([cell, id <= count ? id : count - id, end]);
        time = end;
        if (time === horizon) break;
        const threshold = rate * uniform();
        id = destinations.find((d) => threshold < d.cumulative).to;
      }
    }
    return tracks;
  }

  const descriptions = {
    UniVessel:
      "Simulated for 120 s at the selected flow. The same three release sites were used for every setting. Cells 1, 2 and 4 entered the loop in the 80 s reference.",
    "Ambr 250":
      "First three saved particle paths. Each ends after 120 s or at its first loop exit, whichever comes first.",
    "Xcellerex 2000": "Three saved 120 s paths through the 38 s CFD flow field.",
  };

  function prepare(run, network) {
    if (run.reactor === "UniVessel") run.tracks = uniTracks(run, network);
    if (run.reactor === "Xcellerex 2000" && run.visits) {
      const ends = new Map();
      run.tracks = run.visits.map(({ cell, id, region, start, end }) => {
        check(region === "STR" && id >= 0 && start === (ends.get(cell) ?? 0), "Invalid Xcellerex track");
        ends.set(cell, end);
        return [cell, id, end];
      });
    }
    const { summary, visits } = analyze(run);
    check(
      summary.length === 3 && summary.every((s) => s.total === horizon || run.reactor === "Ambr 250"),
      "Incomplete cell histories",
    );
    check(
      visits.every((v) => fields.every((key) => Number.isFinite(v[key]))),
      "Missing cell exposure concentrations",
    );
    delete run.visits;
    return run;
  }

  function analyze(run, cutoff = 10) {
    check(run.tracks?.length && Number.isFinite(cutoff), "Missing cell tracks or invalid DO threshold");
    const tank = new Map((run.sourceRows ?? run.rows).map((r) => [r.id, r]));
    const byCell = new Map();
    const visits = run.tracks.map(([cell, code, end]) => {
      const id = Math.abs(code),
        str = code >= 0;
      const state = str ? tank.get(id) : run.pfr?.[id];
      const s = byCell.get(cell) ?? {
        cell,
        visits: 0,
        total: 0,
        str: 0,
        pfr: 0,
        mean: 0,
        min: Infinity,
        below: 0,
      };
      const start = s.total,
        dt = end - start;
      check(
        state &&
          Number.isSafeInteger(cell) &&
          cell > 0 &&
          Number.isSafeInteger(code) &&
          Number.isFinite(end) &&
          dt > 0 &&
          end <= horizon &&
          Number.isFinite(state.do),
        "Unknown compartment or invalid visit",
      );
      const release = start === 0 && run.releases?.[cell];
      const [x, y, z] = release || (str ? [state.x, state.y, state.z] : [null, null, null]);
      const row = {
        cell,
        id,
        region: str ? "STR" : "PFR",
        start,
        end,
        x,
        y,
        z,
        position_basis: release ? "release_grid_center" : str ? "compartment_centroid" : "pfr_stage_midpoint",
        pfr_axial_fraction: str ? null : (id - 0.5) / (run.pfr.length - 1),
      };
      if (str && run.regionById) {
        row.source_compartment_id = id;
        row.id = run.regionById.get(id);
        check(row.id, "Missing Ambr map region for a recorded visit.");
        if (!release) row.position_basis = "source_compartment_centroid";
      }
      for (const key of fields) if (Number.isFinite(state[key])) row[key] = state[key];
      if (Number.isFinite(state.growth_h))
        Object.assign(row, { growth_h: state.growth_h, net_h: state.net_h });
      s.visits++;
      s.total = end;
      s[str ? "str" : "pfr"] += dt;
      s.mean += dt * state.do;
      s.min = Math.min(s.min, state.do);
      if (state.do < cutoff) s.below += dt;
      byCell.set(cell, s);
      return row;
    });
    const summary = [...byCell.values()].map((s) => ({ ...s, mean: s.mean / s.total }));
    const description =
      descriptions[run.reactor] +
      " The same short reference paths sample the updated fields at the selected culture time. They illustrate local conditions and do not define population weights.";
    return { visits, summary, description };
  }

  window.ChoExposure = { attach, prepare, analyze };
})();
