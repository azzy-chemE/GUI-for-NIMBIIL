/* Read the existing Final/ STR–PFR exports. No model execution or raw CFD parsing. */
(() => {
  "use strict";
  const { csv, json, num, unique, check } = window.ChoData;
  const chemicals = ["glucose", "glutamine", "lactate", "ammonia", "titer"];
  const close = (a, b) => Math.abs(a - b) <= 1e-7 * Math.max(1, Math.abs(b));
  const number = (row, name) => num(row[name], name);
  const positive = (row, name) => {
    const n = number(row, name);
    check(n > 0, `${name} must be positive`);
    return n;
  };
  const index = (row, name, count) => {
    const id = positive(row, name);
    check(Number.isInteger(id) && id <= count, `Invalid ${name}`);
    return id;
  };

  function concentrations(r, ctx, ode = false) {
    check(number(r, "culture_day") === ctx.day, "Mismatched culture day");
    const o2 = number(r, ode ? "dissolved_oxygen_mg_L" : "o2");
    const percent = (100 * o2) / ctx.saturation;
    const values = {
      o2,
      do: ode ? percent : number(r, "DOT_display"),
      vcd: number(r, ode ? "vcd_million_cells_mL" : "vcd_display"),
    };
    check(close(values.do, percent), "DO percentage disagrees with dissolved O₂ and saturation basis");
    // Raw snapshot states are mmol/L (product in mg/L). *_display is already g/L.
    for (const key of chemicals) values[key] = number(r, key + (ode ? "_g_L" : "_display"));
    if (!ode) values.our = number(r, "oxygen_uptake_mg_L_h");
    return values;
  }

  function tank(data, ctx) {
    const { m, uni } = ctx;
    const origin = uni ? m.gas_phase_treatment.origin_xyz_m : [0, 0, 0];
    check(origin?.length === 3 && data.length === m.STR_compartments, "Invalid STR geometry or row count");
    const rows = data.map((r) => {
      const row = {
        id: index(r, "compartment_id", data.length),
        volume: positive(r, "volume_L"),
        kla: number(r, "kLa_per_h"),
        gas: number(r, "dispersed_gas_volume_fraction") * 100,
        ux: number(r, "CFD_Ux_m_s"),
        uy: number(r, "CFD_Uy_m_s"),
        uz: number(r, "CFD_Uz_m_s"),
        ...concentrations(r, ctx),
      };
      row.speed = Math.hypot(row.ux, row.uy, row.uz);
      check(row.kla >= 0 && row.gas >= 0 && row.gas <= 100, "Invalid gas fraction or kLa");
      ["x", "y", "z"].forEach((axis, i) => {
        row[axis] = num(origin[i], "CFD origin") + number(r, axis + "_offset_mm") / 1000;
      });
      if (r.model_mean_residence_s !== undefined) {
        row.residence = positive(r, "model_mean_residence_s");
        check(
          close(row.residence, row.volume / positive(r, "model_total_outflow_L_s")),
          "Residence time disagrees with model flow",
        );
      }
      return row;
    });
    unique(rows, "id");
    const volume = rows.reduce((sum, row) => sum + row.volume, 0);
    const mean = rows.reduce((sum, row) => sum + row.volume * row.do, 0) / volume;
    check(close(volume, positive(m.diagnostics, "STR_volume_L")), "Incomplete or mismatched STR volume");
    check(close(mean, number(m.diagnostics, "STR_mean_DOT_percent")), "STR mean DO disagrees with diagnostics");
    return rows.sort((a, b) => a.id - b.id);
  }

  function axial(data, ctx, sensors = false) {
    const { m, tau } = ctx;
    const fractions = sensors ? m.geometry.reported_sensor_fractions : null;
    check(data.length === (sensors ? fractions.length : m.PFR_stages + 1), "Incomplete PFR profile");
    const rows = data
      .map((r) => ({
        time: number(r, "residence_s"),
        fraction: number(r, "residence_fraction"),
        ...concentrations(r, ctx),
      }))
      .sort((a, b) => a.time - b.time);
    rows.forEach((r, i) => {
      check(
        close(r.fraction, sensors ? fractions[i] : i / m.PFR_stages) && close(r.time, tau * r.fraction),
        "PFR residence fraction or time mismatch",
      );
    });
    return rows;
  }

  function particlePasses(data) {
    check(data.length, "Empty particle pass table");
    const read = (r, col) => (r[col] === "" ? null : number(r, col));
    const rows = data.map((r) => {
      const cell = index(r, "particle_id", data.length),
        status = r.status;
      const elapsed = read(r, "STR_time_to_PFR_s"),
        dwell = read(r, "PFR_residence_s");
      const hypoxic = read(r, "hypoxic_time_s");
      check(
        ["completed", "censored_in_STR", "censored_in_PFR"].includes(status) &&
          (elapsed !== null) === (status !== "censored_in_STR") &&
          (dwell !== null) === (status === "completed") &&
          [elapsed, dwell, hypoxic].every((t) => t === null || t >= 0),
        "Invalid pass status or duration",
      );
      return { cell, status, elapsed, dwell, hypoxic };
    });
    unique(rows, "cell");
    return rows;
  }

  function tracks(data, ctx, states) {
    const ends = new Map();
    const visits = data.map((r) => {
      const cell = index(r, "cell_id", Number.MAX_SAFE_INTEGER),
        region = r.region;
      const id = index(r, "compartment_id", region === "STR" ? ctx.m.STR_compartments : ctx.m.PFR_stages);
      const state = states.get(`${region}:${id}`);
      const start = number(r, "start_s"),
        end = number(r, "end_s");
      check(
        state && close(start, ends.get(cell) ?? 0) && end > start && close(end - start, number(r, "duration_s")),
        "Invalid tracking interval or compartment",
      );
      ends.set(cell, end);
      const values = concentrations(r, ctx, true);
      check(
        Object.keys(values).every((k) => close(values[k], state[k])),
        "Track concentrations disagree with the ODE endpoint",
      );
      const coords =
        region === "STR"
          ? ["x", "y", "z"].map((axis) => number(r, "str_" + axis + "_mm") / 1000)
          : [null, null, null];
      const axial = region === "PFR" ? number(r, "pfr_axial_fraction") : null;
      check(axial === null || (axial >= 0 && axial <= 1), "Invalid axial coordinate");
      return {
        cell,
        region,
        id,
        start,
        end,
        position_basis: r.position_basis,
        x: coords[0],
        y: coords[1],
        z: coords[2],
        pfr_axial_fraction: axial,
        ...values,
      };
    });
    check(ends.size && [...ends.values()].every((end) => close(end, 120)), "Incomplete 120 s cell tracks");
    return visits;
  }

  async function endpoint(files, ctx, base, add, warn) {
    const { dir, m, day, tau } = ctx;
    const ode = dir + "ode_day5/";
    const diag = ode + "ode_diagnostics.json",
      result = ode + "day5_compartment_concentrations.csv";
    const exposure = ode + "day5_cell_metabolite_exposure_120s.csv";
    if (![diag, result, exposure].some((p) => files.has(p))) return;
    const d = await json(files, diag);
    check(
      d.completed_time_s === day * 86400 &&
        d.PFR_residence_s === tau &&
        d.STR_compartments === m.STR_compartments &&
        d.PFR_stages === m.PFR_stages &&
        d.fitted_config_sha256 &&
        d.fitted_config_sha256 === m.fitted_config_sha256,
      "ODE duration, fit or topology differs from the selected run",
    );
    const states = new Map();
    for (const r of await csv(files, result)) {
      const region = r.region;
      check(region === "STR" || region === "PFR", "Invalid ODE region");
      const key = region + ":" + index(r, "compartment_id", region === "STR" ? d.STR_compartments : d.PFR_stages);
      check(!states.has(key), "Duplicate ODE compartment");
      states.set(key, { ...concentrations(r, ctx, true), volume: positive(r, "liquid_volume_L") });
    }
    check(states.size === d.STR_compartments + d.PFR_stages, "Incomplete ODE endpoint");
    // Reuse the matched CFD geometry and flow only. Never copy snapshot OUR or sensor values.
    const rows = base.rows.map(({ id, x, y, z, volume, speed, ux, uy, uz, kla, gas, residence }) => {
      const state = states.get("STR:" + id);
      check(close(state.volume, volume), "ODE and snapshot STR volumes differ");
      return { id, x, y, z, speed, ux, uy, uz, kla, gas, residence, ...state };
    });
    const pfr = Array.from({ length: d.PFR_stages + 1 }, (_, i) => {
      const key = i ? "PFR:" + i : "STR:" + m.withdrawal_compartment_id;
      const { volume, ...state } = states.get(key);
      if (i) check(close(volume, m.diagnostics.PFR_volume_L / d.PFR_stages), "Invalid ODE stage volume");
      return { fraction: i / d.PFR_stages, time: (tau * i) / d.PFR_stages, ...state };
    });
    const run = {
      id: base.id + "-ode",
      reactor: base.reactor,
      family: base.family,
      day,
      condition: base.condition,
      label: "Day 5 · 80 s · 50 STR · CFD fields · ODE",
      description: "Integrated from inoculation to day 5. The saved table contains the final state only.",
      settings: { ...base.settings, integration_seconds: d.completed_time_s },
      source: [
        ...base.source.filter((p) => ctx.core.includes(p) || p.endsWith("particle_coupling_manifest.json")),
        diag,
        result,
      ],
      command: "python3 run_univessel_day5_ode.py",
      rows,
      pfr,
      notes: [
        "The ODE uses the same CFD partition as the matching snapshot. Bulk STR oxygen was controlled at 40% air saturation.",
        "Glutamine is a model prediction. The PFR inlet is the STR withdrawal compartment.",
      ],
    };
    try {
      run.visits = tracks(await csv(files, exposure), ctx, states);
      run.source.push(exposure);
      run.notes.push(
        "The 120 s export includes only simulated cells that reached the PFR. Their elapsed time is separate from culture time.",
      );
    } catch (e) {
      warn(`${exposure}: ${e.message}`);
    }
    add(run);
  }

  async function snapshot(files, match, add, warn) {
    const [, dir, kind, dayText, count, fieldTag, condition, tauText] = match;
    const uni = kind === "univessel",
      bypass = condition === "pfr_ref";
    const day = Number(dayText),
      tau = bypass ? 12 : Number(tauText);
    const core = [dir + "run_status.json", dir + "run_manifest.json", dir + `str_compartments_day${day}.csv`];
    const status = await json(files, core[0]);
    check(
      status.status === "success" && status.condition === condition && status.particle_coupling_success === true,
      "Run or particle coupling did not complete successfully",
    );
    const m = await json(files, core[1]);
    check(
      m.diagnostics?.solver_success === true &&
        m.diagnostics.culture_day === day &&
        m.snapshot_day === day &&
        m.condition === condition &&
        m.residence_time_s === tau,
      "Manifest and selected condition disagree",
    );
    check(
      m.display_units?.DOT === "%" &&
        m.diagnostics.model_state_units?.o2 === "mg/L" &&
        m.display_units.vcd === "million cells/mL" &&
        chemicals.every((k) => m.display_units[k] === "g/L"),
      "Unsupported concentration units",
    );
    check(
      bypass
        ? m.PFR_stages === 0 && m.diagnostics.PFR_volume_L === 0 && m.fixed_PFR_circulation_L_min === 0
        : Number.isInteger(m.PFR_stages) &&
            m.PFR_stages > 0 &&
            close((m.fixed_PFR_circulation_L_min * tau) / 60, positive(m.diagnostics, "PFR_volume_L")),
      "PFR configuration disagrees with the saved residence condition",
    );
    const partition = fieldTag ? "cfd-fields" : "spatial";
    const sourcePath = String(m.CFD_case).replaceAll("\\", "/");
    check(
      uni
        ? sourcePath.endsWith("/Univessel") &&
            Number(count) === m.STR_compartments &&
            (m.gas_phase_treatment?.partition_method ?? "spatial") === partition
        : !count && sourcePath.endsWith("/AMBR250/Case1"),
      "Reactor or partition mismatch",
    );
    const saturation = positive(m.effective_workbook_parameters, "100% DOT concentration basis") * 1000;
    const ctx = { dir, day, tau, uni, m, core, saturation };
    const rows = tank(await csv(files, core[2]), ctx);
    const partitionLabel = uni ? (fieldTag ? "CFD fields" : "Spatial") : "OpenFOAM";
    const options = uni
      ? `--str-compartments ${Number(count)} --str-partition ${partition}`
      : "--cfd-case data/AMBR250/Case1";
    const run = {
      id: `str-${kind}-d${day}-n${rows.length}-${partition}-${condition}`,
      reactor: uni ? "UniVessel" : "Ambr 250",
      family: bypass ? "Bypass" : "STR + PFR",
      label: `Day ${day} · ${bypass ? "Bypass" : tau + " s"} · ${rows.length} STR · ${partitionLabel}`,
      description: bypass
        ? "Pump reference (12 s) with no attached PFR."
        : `Steady snapshot with ${m.PFR_stages} PFR stages. Sensor positions follow cumulative residence time.`,
      day,
      condition,
      rows,
      source: [...core],
      settings: {
        PFR_volume_L: m.diagnostics.PFR_volume_L,
        circulation_L_min: m.fixed_PFR_circulation_L_min,
        PFR_stages: m.PFR_stages,
        fresh_feed_L_h: m.fresh_feed_L_h,
        air_saturation_mg_L: saturation,
        native_CFD_volume_L: m.gas_phase_treatment?.native_CFD_volume_L,
        oxygen_control: m.STR_oxygen_control,
      },
      command:
        `python3 run_day5.py --snapshot-day ${day} --residence-time ${tau} ${options}` +
        (bypass ? "" : ` --pfr-cells ${m.PFR_stages}`),
      notes: [
        uni
          ? "CFD exchange frequencies are retained at the modeled working volume."
          : "Ambr 250 provides a proxy flow field for a nominal 5 L study. Coordinates are CFD grid offsets. Liquid volumes are rescaled to the modeled inventory.",
        "Bulk culture states come from fitted trajectories. Local deviations are stationary. Glutamine is predicted.",
        "Speed is the magnitude of the compartment’s mean CFD velocity. Gas is the dispersed fraction.",
      ],
    };
    const particleFile = dir + "particle_coupling_manifest.json";
    if (files.has(particleFile)) {
      try {
        const p = (await json(files, particleFile)).settings;
        if (uni && fieldTag && count === "50" && day === 5) {
          run.settings.track_seed = num(p.seed);
          run.settings.release_y_index = num(m.slice_planes.find((s) => s.plane === "XZ")?.grid_index);
        }
        const uptake = num(p.constant_qO2_pmol_cell_day);
        const cutoff = num(p.hypoxic_threshold_mg_L);
        if (p.oxygen_uptake_mode === "constant_qO2") run.settings.qO2_pmol_cell_day = uptake;
        run.settings.hypoxic_threshold_mg_L = cutoff;
        run.source.push(particleFile);
      } catch (e) {
        warn(particleFile + " • " + e.message);
      }
    }
    if (!bypass) {
      const profile = dir + `pfr_axial_day${day}.csv`;
      run.pfr = axial(await csv(files, profile), ctx);
      run.source.push(profile);
      for (const [key, name, parse] of [
        ["sensors", `pfr_sensors_day${day}.csv`, (data) => axial(data, ctx, true)],
        ["passes", "particle_passes.csv", particlePasses],
      ]) {
        try {
          run[key] = parse(await csv(files, dir + name));
          run.source.push(dir + name);
        } catch (e) {
          warn(`${dir}${name}: ${e.message}`);
        }
      }
      if (!uni && day === 5) {
        try {
          await window.ChoExposure.attach(files, run, dir);
        } catch (e) {
          warn(`${dir}particle_visits.csv: ${e.message}`);
        }
      }
    }
    add(run);
    if (uni && fieldTag && count === "50" && day === 5 && tau === 80) {
      try {
        await endpoint(files, ctx, run, add, warn);
      } catch (e) {
        warn(`${dir}ode_day5: ${e.message}`);
      }
    }
  }

  window.readStr = async function (files, add, warn) {
    const pattern =
      /^(outputs\/(constant_our_snapshots|univessel)\/day_(\d+(?:\.\d+)?)\/(?:n_(\d+)(_cfd_fields)?\/)?(pfr_ref|tau_(\d+)_s)\/)(?:run_(?:status|manifest)\.json|str_compartments_day[\d.]+\.csv)$/;
    const folders = new Map();
    for (const path of files.keys()) {
      const match = pattern.exec(path);
      if (match) folders.set(match[1], match);
    }
    for (const [dir, match] of folders) {
      try {
        await snapshot(files, match, add, warn);
      } catch (e) {
        warn(`${dir}: ${e.message}`);
      }
    }
  };
})();
