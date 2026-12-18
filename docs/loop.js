// Steady spatial balances from Final/src/compartment_model/str_pfr_{model,day5}.py.
// Fixed volume-mean culture states supply the drift constraints. The same local
// reactions apply to the tank and each unaerated loop stage. Volumes in L, flows
// in L/s, rates per hour, cell populations in millions/mL, concentrations in g/L
// except oxygen in mg/L. Compartment IDs in incoming edges follow the row IDs.
(() => {
  "use strict";
  const { check, num, csv, json } = window.ChoData;
  const states = ["producer", "consumer", "inhibited", "glucose", "glutamine", "lactate", "ammonia", "titer"];
  const dir = "outputs/univessel/day_5/n_50_cfd_fields/tau_80_s/";
  const vcd = (r) => r.producer + r.consumer + r.inhibited;
  const sum = (rows) => rows.reduce((a, r) => a + r.volume, 0);

  // Saved Ambr fields can be reused only with the same kinetic, operating and
  // oxygen parameters as the calculated cases. Read just the relevant keys.
  async function verifyInputs(files, ambr, xdr) {
    const { parameters, shift, operation: op, feed_profile, initial_state: y } = window.ChoKinetics.model;
    const folders = ambr.map((r) => {
      const manifest = r.source.find((p) => p.endsWith("/run_manifest.json"));
      check(manifest, "Missing Ambr manifest for " + r.condition);
      return manifest.slice(0, -"run_manifest.json".length);
    });
    for (const folder of [dir, ...folders]) {
      const m = await json(files, folder + "run_manifest.json");
      const fit = await json(files, folder + "fitted_config_used.json");
      const p = (await json(files, folder + "particle_coupling_manifest.json")).settings;
      const same = (actual, expected) => {
        for (const [k, v] of Object.entries(expected)) {
          check(JSON.stringify(actual?.[k]) === JSON.stringify(v), folder + "mismatched " + k);
        }
      };
      same(m.effective_workbook_parameters, {
        ...parameters,
        "feed rate": op.feed_rate_L_h,
        "PFR volume": op.pfr_volume_L,
        "100% DOT concentration basis": op.oxygen_saturation_g_L,
        "STR DO at 40% DOT": op.oxygen_setpoint_g_L,
        "Initial viable cell density": (y[1] + y[2] + y[3]) / 1e9,
        "Initial/feed antibody concentration": y[7],
      });
      same(fit.initial, {
        glucose_g_L: y[4],
        lactate_g_L: y[5],
        glutamine_g_L: y[6],
        ammonia_g_L: y[8],
        memory_s: y[9],
        producer_fraction: y[1] / (y[1] + y[2] + y[3]),
        consumer_fraction: y[2] / (y[1] + y[2] + y[3]),
        inhibited_fraction: y[3] / (y[1] + y[2] + y[3]),
      });
      same(fit.shift, shift);
      same(fit.feed_profile, feed_profile);
      same(m, { STR_oxygen_control: "bulk", fresh_feed_L_h: op.feed_rate_L_h });
      same(p, {
        oxygen_uptake_mode: "constant_qO2",
        oxygen_availability_mg_L: xdr?.epsilon,
        hypoxic_threshold_mg_L: 1000 * shift.O_trigger_g_L,
        replace_Xi_extra_lactate: true,
      });
      check(
        (p.constant_qO2_pmol_cell_day * 32e-9) / 86400 === xdr?.q &&
          xdr.sat === op.oxygen_saturation_g_L * 1000,
        folder + "oxygen calibration differs from Xcellerex",
      );
    }
  }

  async function network(files) {
    const m = await json(files, dir + "run_manifest.json");
    const path = m.STR_pump_route_ids;
    const { withdrawal_compartment_id: withdrawal, return_compartment_id: returnPort } = m;
    check(
      m.STR_oxygen_control === "bulk" &&
        m.STR_compartments === 50 &&
        m.PFR_stages === 50 &&
        path?.[0] === returnPort &&
        path.at(-1) === withdrawal &&
        new Set(path).size === path.length,
      "Unexpected UniVessel control, partition or pump route",
    );
    // The backend preserves native CFD exchange frequencies as tank inventory changes.
    const scale = num(m.diagnostics.STR_volume_L) / num(m.gas_phase_treatment.native_CFD_volume_L);
    const edges = (await csv(files, dir + "str_exchanges.csv")).map((r) => [
      num(r.from_id),
      num(r.to_id),
      scale * num(r.balanced_CFD_L_s),
    ]);
    return { edges, path, withdrawal, returnPort };
  }

  // Factor the transport operator once and reuse it across all reaction fields
  // and iterations. Dense partial pivoting is sufficient for the 50+50 regions.
  function factor(a) {
    const n = a.length;
    const order = a.map((_, i) => i);
    for (let i = 0; i < n; i++) {
      let pivot = i;
      for (let j = i + 1; j < n; j++) if (Math.abs(a[j][i]) > Math.abs(a[pivot][i])) pivot = j;
      check(Math.abs(a[pivot][i]) > 1e-14, "Singular compartment balance");
      [a[i], a[pivot]] = [a[pivot], a[i]];
      [order[i], order[pivot]] = [order[pivot], order[i]];
      for (let j = i + 1; j < n; j++) {
        if (!a[j][i]) continue;
        const scale = (a[j][i] /= a[i][i]);
        for (let k = i + 1; k < n; k++) a[j][k] -= scale * a[i][k];
      }
    }
    return (rhs) => {
      const x = order.map((i) => rhs[i]);
      for (let i = 0; i < n; i++) for (let j = 0; j < i; j++) x[i] -= a[i][j] * x[j];
      for (let i = n - 1; i >= 0; i--) {
        for (let j = i + 1; j < n; j++) x[i] -= a[i][j] * x[j];
        x[i] /= a[i][i];
      }
      return x;
    };
  }

  function solve(rows, edges, anchor, settings, loop) {
    const { sat, q, epsilon } = settings;
    check(sat > 0 && q > 0 && epsilon > 0 && rows.length, "Invalid oxygen or geometry settings");
    check(
      states.every((k) => Number.isFinite(anchor[k]) && anchor[k] >= 0) && vcd(anchor) > 0,
      "Missing or invalid kinetic anchor",
    );
    const m = rows.length;
    const n = m + (loop?.stages ?? 0);
    const ids = new Map(rows.map((r, i) => [r.id, i]));
    check(ids.size === m && rows.every((r) => r.volume > 0 && r.kla >= 0), "Invalid tank regions");
    const total = sum(rows);
    const volume = rows.map((r) => r.volume);
    const flow = new Float64Array(n);
    const balance = new Float64Array(n);
    const transport = Array.from({ length: n }, () => new Float64Array(n));
    function connect(i, j, f) {
      check(i != null && j != null && i !== j && f >= 0 && Number.isFinite(f), "Invalid exchange");
      flow[i] += f;
      balance[i] -= f;
      balance[j] += f;
      transport[j][i] -= (3600 * f) / volume[j];
    }
    for (const [from, to, f] of edges) connect(ids.get(from), ids.get(to), f);
    if (loop) {
      // Close withdrawal -> PFR -> return -> internal STR route -> withdrawal.
      const route = loop.path.map((id) => ids.get(id));
      for (let i = m; i < n; i++) {
        volume.push(loop.volume / loop.stages);
        connect(i === m ? route.at(-1) : i - 1, i, loop.pump);
      }
      connect(n - 1, route[0], loop.pump);
      for (let i = 1; i < route.length; i++) connect(route[i - 1], route[i], loop.pump);
    }
    check(
      balance.every((f, i) => flow[i] > 0 && Math.abs(f) < 1e-8),
      "Unbalanced liquid circulation",
    );

    // For the no-loop tank, preserve the reference feed-to-volume ratio.
    // Uniform nutrient feed offsets disappear into each unknown bulk drift.
    const dilution = loop ? loop.feed / total : tankDilution(anchor.time);
    for (let i = 0; i < n; i++) {
      transport[i][i] = (3600 * flow[i]) / volume[i] + (i < m ? dilution : 0);
    }
    // Bordered systems enforce mean states by a uniform accumulation term.
    // Bulk oxygen control instead uses the common gas-driver concentration.
    const matrix = (oxygen) => {
      const bordered = !oxygen || !!loop;
      const length = n + Number(bordered);
      const a = Array.from({ length }, () => new Float64Array(length));
      for (let i = 0; i < n; i++) a[i].set(transport[i]);
      rows.forEach((r, i) => {
        if (oxygen) a[i][i] += r.kla;
        if (bordered) {
          a[i][n] = oxygen ? -r.kla : 1;
          a[n][i] = r.volume / total;
        }
      });
      return factor(a);
    };
    const chemistry = matrix(false);
    const oxygen = matrix(true);
    const target = (sat * anchor.do) / 100;
    const uptake = (r) => vcd(r) * 1e9 * q * 3600;
    let current = Array(n).fill(anchor);
    // Picard iteration for slow biological rates, with exact transport and gas
    // exchange at every step. Reject unsupported low-O2 states rather than
    // extrapolate a saturated uptake or ignore a hypoxic particle response.
    for (let pass = 0; pass < 30; pass++) {
      const rhs = current.map(
        (r, i) => (i < m ? dilution * target + (loop ? 0 : rows[i].kla * sat) : 0) - uptake(r),
      );
      if (loop) rhs.push(target);
      const o2 = oxygen(rhs);
      const next = current.map((_, i) => ({ o2: o2[i], do: (100 * o2[i]) / sat }));
      check(
        next.every((r, i) => r.o2 >= (i < m ? epsilon : loop.trigger)),
        "Outside calibrated aerobic range",
      );
      const rates = current.map((r, i) => window.ChoKinetics.rates({ ...r, do: next[i].do }));
      let delta = 0;
      for (const k of states) {
        const values = chemistry([...rates.map((rate) => rate[k]), anchor[k]]);
        for (let i = 0; i < n; i++) {
          check(Number.isFinite(values[i]) && values[i] >= -1e-12, "Invalid stationary " + k);
          next[i][k] = Math.max(0, values[i]);
          delta = Math.max(delta, Math.abs(next[i][k] - current[i][k]));
        }
      }
      current = next;
      if (delta > 1e-11) continue;
      const fields = next.map((r) => ({
        o2: r.o2,
        do: r.do,
        vcd: vcd(r),
        glucose: r.glucose,
        glutamine: r.glutamine,
        lactate: r.lactate,
        ammonia: r.ammonia,
        titer: r.titer,
        our: uptake(r),
      }));
      return {
        rows: rows.map((r, i) => ({ ...r, ...fields[i], residence: r.volume / flow[i] })),
        stages: fields.slice(m),
        driver: loop ? o2[n] : sat,
      };
    }
    throw Error("Stationary cell balances failed to converge");
  }

  // The reference starts with 4 x 1.07 L, receiving 0.007165 L/h. In the
  // tank-only anchor the full inventory is in the vessel.
  function tankDilution(day) {
    const op = window.ChoKinetics.model.operation;
    return op.feed_rate_L_h / (op.initial_total_volume_L + 24 * day * op.feed_rate_L_h);
  }
  function tank(rows, edges, anchor, settings) {
    return solve(rows, edges, anchor, settings).rows;
  }

  async function variants(files, cases, ref, net) {
    const base = cases.find((r) => r.id === "str-univessel-d5-n50-cfd-fields-tau_80_s");
    check(base?.pfr?.length === 51 && base.sensors?.length, "Missing UniVessel field reference");
    const { edges, path, withdrawal } = net ?? (await network(files));
    const particle = (await json(files, dir + "particle_coupling_manifest.json")).settings;
    const op = window.ChoKinetics.model.operation;
    const s = base.settings;
    check(
      s.PFR_volume_L === op.pfr_volume_L &&
        s.fresh_feed_L_h === op.feed_rate_L_h &&
        s.air_saturation_mg_L === op.oxygen_saturation_g_L * 1000 &&
        particle.oxygen_uptake_mode === "constant_qO2" &&
        s.qO2_pmol_cell_day === particle.constant_qO2_pmol_cell_day,
      "Inconsistent UniVessel kinetic or oxygen parameters",
    );
    const settings = {
      sat: s.air_saturation_mg_L,
      epsilon: particle.oxygen_availability_mg_L,
      q: (s.qO2_pmol_cell_day * 32e-9) / 86400, // pmol/(cell day) to mg/(cell s)
    };
    const inlet = base.rows.findIndex((r) => r.id === withdrawal);
    return [70, 80, 90, 120].map((tau) => {
      const condition = "tau_" + tau + "_s";
      const anchor = window.ChoKinetics.profile(condition).find((r) => r.time === base.day);
      check(
        anchor?.inhibited === 0 &&
          ref.profiles.some(
            (r) => r.condition === condition && r.time === base.day && Math.abs(r.vcd - anchor.vcd) < 1e-5,
          ),
        "Inconsistent culture state for " + condition,
      );
      const loop = {
        path,
        volume: s.PFR_volume_L,
        pump: s.PFR_volume_L / tau,
        stages: s.PFR_stages,
        feed: s.fresh_feed_L_h,
        trigger: s.hypoxic_threshold_mg_L,
      };
      const { rows, stages, driver } = solve(base.rows, edges, anchor, settings, loop);
      const pfr = [rows[inlet], ...stages].map((r, i) => ({
        time: (i * tau) / loop.stages,
        fraction: i / loop.stages,
        o2: r.o2,
        do: r.do,
        vcd: r.vcd,
        glucose: r.glucose,
        glutamine: r.glutamine,
        lactate: r.lactate,
        ammonia: r.ammonia,
        titer: r.titer,
        our: r.our,
      }));
      if (tau === 80) {
        // The RK4 bulk anchor and the reference integrator differ slightly.
        // Bound the resulting error at every tank compartment and loop stage.
        for (const [result, saved] of [
          [rows, base.rows],
          [pfr, base.pfr],
        ]) {
          result.forEach((r, i) => {
            for (const key of [
              "o2",
              "do",
              "our",
              "vcd",
              "glucose",
              "glutamine",
              "lactate",
              "ammonia",
              "titer",
            ]) {
              check(Math.abs(r[key] - saved[i][key]) < 1e-5, "UniVessel 80 s mismatch in " + key);
            }
          });
        }
      }
      const sensors = base.sensors.map((r) => pfr[Math.round(r.fraction * loop.stages)]);
      return {
        id: base.id.replace(base.condition, condition),
        reactor: base.reactor,
        family: base.family,
        day: base.day,
        condition,
        label: tau + " s · 50 STR · CFD fields",
        description:
          "Calculated steady fields using a 1.07 L loop with 50 mixed stages and bulk oxygen control.",
        rows,
        pfr,
        sensors,
        grid: base.grid,
        settings: { ...s, circulation_L_min: loop.pump * 60, gas_driver_mg_L: driver },
        source: [...base.source.filter((p) => !p.endsWith("particle_passes.csv")), dir + "str_exchanges.csv"],
        notes: [
          "The 80 s reference supplies the tank geometry, transfer coefficients and liquid exchange network.",
          "The loop flow and internal pump route enter a fresh balance at each residence time. The shared culture model fixes tank means.",
          "The calculated 80 s fields reproduce the saved reference within 0.00001 in each displayed concentration unit.",
        ],
      };
    });
  }
  window.ChoLoop = { variants, network, tank, tankDilution, verifyInputs, factor };
})();
