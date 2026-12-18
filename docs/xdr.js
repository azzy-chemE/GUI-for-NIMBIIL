// The two Fluent snapshots have different meshes, ID bases, units and oxygen models.
(() => {
  "use strict";
  const root = "outputs/xcellerex2000/";
  const gas = root + "sparging_38s/gas_fraction_n50/";
  const base = gas + "bubbles_1mm/";
  const loads = base + "10M_per_mL_vs_20M_per_mL/";
  const targets = gas + "10M_per_mL_target_kLa/";
  const reactor = "Xcellerex 2000";

  window.readXdr = async function (files, add, warn) {
    const { csv, json, num, unique, check } = window.ChoData;
    const paths = [...files.keys()].filter((p) => p.startsWith(root));
    const has = (dir) => paths.some((p) => p.startsWith(dir));
    async function attempt(name, read) {
      try {
        return await read();
      } catch (error) {
        warn(reactor + " · " + name + " — " + error.message);
      }
    }
    const value = (row, key) => num(row[key], key);
    const total = (rows) => rows.reduce((s, r) => s + r.volume, 0);
    const mean = (rows, key) => rows.reduce((s, r) => s + r.volume * r[key], 0) / total(rows);
    function agree(a, b, label) {
      check(Math.abs(a - num(b, label)) <= 1e-7 * Math.max(1, Math.abs(a)), label + " mismatch");
    }
    function geometry(r, isGas) {
      const row = {
        id: value(r, "compartment_id"),
        x: value(r, isGas ? "x_m" : "x_center_m"),
        y: value(r, isGas ? "y_m" : "y_center_m"),
        z: value(r, isGas ? "z_m" : "z_center_m"),
        volume: value(r, isGas ? "volume_L" : "liquid_volume_L"),
        gas: 100 * value(r, isGas ? "gas_fraction" : "dispersed_gas_fraction"),
        kla: 3600 * value(r, isGas ? "kLa_s-1" : "kLa_per_s"),
        residence: value(r, isGas ? "mean_residence_s" : "mean_residence_time_s"),
      };
      check(
        Number.isSafeInteger(row.id) &&
          row.volume > 0 &&
          row.residence > 0 &&
          row.kla >= 0 &&
          row.gas >= 0 &&
          row.gas <= 100,
        "Invalid compartment " + row.id,
      );
      if (!isGas) {
        row.epsilon = value(r, "epsilon_m2_s3");
        check(row.epsilon >= 0, "Invalid dissipation in compartment " + row.id);
      }
      return row;
    }
    async function grid(path, count, isGas) {
      const byId = unique(await csv(files, path), "compartment_id");
      check(byId.size === count && count > 0, "Unexpected compartment count");
      return Array.from({ length: count }, (_, i) => {
        const id = String(isGas ? i : i + 1);
        check(byId.has(id), "Missing compartment " + id);
        return geometry(byId.get(id), isGas);
      });
    }
    async function join(mesh, path, key, convert) {
      const map = unique(await csv(files, path), key);
      check(map.size === mesh.length, "Incomplete compartment data");
      return mesh.map((g) => {
        const r = map.get(String(g.id));
        check(r, "Missing state for compartment " + g.id);
        const state = convert(r, g);
        check(
          Object.values(state).every((x) => Number.isFinite(x) && x >= 0),
          "Invalid state in compartment " + g.id,
        );
        return { ...g, ...state };
      });
    }

    // Never infer a successful solve from output CSVs left by a failed rerun.
    const dayDirs = new Set();
    for (const path of paths) {
      const match = path
        .slice(root.length)
        .match(/^(day_\d+(?:_count_sweep(?:_50000)?\/n_(\d+))?\/)\w+\.(?:csv|json)$/);
      if (match) dayDirs.add(match[1]);
    }
    for (const dir of [...dayDirs].sort())
      await attempt(dir, async () => {
        const source = ["run_status.json", "run_manifest.json", "compartments.csv", "culture_states.csv"].map(
          (p) => root + dir + p,
        );
        const status = await json(files, source[0]);
        check(status.status === "success", "No successful run status");
        const manifest = await json(files, source[1]);
        const n = value(manifest, "compartment_count");
        const day = Number(dir.match(/^day_(\d+)/)[1]);
        const count = dir.match(/\/n_(\d+)/);
        check(
          day >= 1 &&
            day <= 14 &&
            manifest.culture_day === day &&
            manifest.anchor_condition === "pfr_ref" &&
            (!count || Number(count[1]) === n),
          "Run metadata does not match the selected case",
        );
        const mesh = await grid(source[2], n, false);
        agree(total(mesh), manifest.total_liquid_volume_L, "Liquid volume");
        const rows = await join(mesh, source[3], "compartment_id", (r) => ({
          do: value(r, "DO_percent"),
          o2: value(r, "oxygen_mg_L"),
          our: 3600 * value(r, "oxygen_uptake_mg_L_s"),
          vcd: value(r, "vcd_million_cells_mL"),
          glucose: value(r, "glucose_g_L"),
          glutamine: value(r, "glutamine_g_L"),
          lactate: value(r, "lactate_g_L"),
          ammonia: value(r, "ammonia_g_L"),
          titer: value(r, "titer_g_L"),
        }));
        const refinement = manifest.source_refinement_xyz;
        let command = "python3 run_xcellerex.py --snapshot-day " + day;
        if (count) command += " --compartment-counts " + n;
        if (refinement) {
          check(
            Array.isArray(refinement) &&
              refinement.length === 3 &&
              refinement.every((x) => Number.isSafeInteger(x) && x > 0),
            "Invalid source refinement",
          );
          command += " --source-refinement " + refinement.join(" ");
        }
        if (count) command += " --output-root " + root + dir.split("/")[0];
        add({
          id: "xdr-5m-" + dir.slice(0, -1).replaceAll("/", "-"),
          reactor,
          family: "5 min",
          label: "5 min CFD · Day " + day + " · " + n.toLocaleString("en-US") + " compartments",
          day,
          condition: "pfr_ref",
          rows,
          source,
          command,
          settings: {
            qO2_pmol_cell_day: manifest.constant_qO2_pmol_cell_day,
            fresh_feed_L_h: manifest.fresh_feed_L_h,
            CFD_nodes: manifest.node_count,
          },
          description:
            "Tank-only culture snapshot using the five-minute Fluent field and the fitted bypass trajectory.",
          notes: [
            "Bulk DO is controlled at 40% air saturation. Local values can exceed 100%.",
            "The model uses reconstructed liquid volume. Culture means are constrained by the fitted reference.",
          ],
        });
      });

    if (!has(gas)) return;
    await attempt("38 s partition", async () => {
      const common = [base + "partition.json", base + "compartments.csv"];
      const partition = await json(files, common[0]);
      check(
        partition.snapshotSecondsFromFilename === 38 &&
          partition.compartmentCount === 50 &&
          partition.transfer?.bubbleDiameterM === 0.001 &&
          partition.sourceSha256,
        "Unexpected CFD partition",
      );
      const mesh = await grid(common[1], 50, true);
      agree(total(mesh), partition.totalVolumeL, "Partition volume");
      const baseline = mean(mesh, "kla");
      const commonCase = { reactor, family: "38 s", day: null, condition: null };
      const note = "One fixed 38 s CFD field. Oxygen and tracked-cell times start independently of the CFD clock.";
      async function readHistory(path, rows, time) {
        const series = await csv(files, path);
        let previous = -1;
        const history = series.map((r) => {
          const point = {
            time: value(r, "time_s"),
            mean: value(r, "mean_DO_pct"),
            min: num(r.min_DO_pct ?? r.minimum_DO_pct),
            max: num(r.max_DO_pct ?? r.maximum_DO_pct),
          };
          check(
            point.time > previous &&
              point.min >= 0 &&
              point.min <= point.mean + 1e-8 &&
              point.mean <= point.max + 1e-8,
            "Invalid oxygen history",
          );
          previous = point.time;
          return point;
        });
        const point = history.find((p) => p.time === time);
        check(point && history[0].time === 0, "Incomplete oxygen history");
        agree(mean(rows, "do"), point.mean, "History and spatial DO");
        return history;
      }
      async function readVisits(path, rows, key) {
        const ends = new Map();
        const visits = (await csv(files, path)).map((r) => {
          const id = num(r.zone_id ?? r.compartment_id),
            cell = value(r, "cell_id");
          const start = value(r, "entry_s"),
            end = value(r, "exit_s"),
            oxygen = value(r, key);
          check(
            rows[id] && Number.isSafeInteger(cell) && cell > 0 && end > start && start === (ends.get(cell) ?? 0),
            "Invalid visit sequence",
          );
          agree(rows[id].do, oxygen, "Visit and spatial DO");
          ends.set(cell, end);
          const { x, y, z } = rows[id];
          return {
            cell,
            id,
            start,
            end,
            do: oxygen,
            region: "STR",
            x,
            y,
            z,
            position_basis: "compartment_centroid",
          };
        });
        check(ends.size === 3 && [...ends.values()].every((t) => t === 120), "Incomplete 120 s cell tracks");
        return visits;
      }
      async function extras(run, historyPath, time, visitsPath, key) {
        // An optional damaged trace should not hide a valid spatial result.
        if (historyPath && files.has(historyPath)) {
          const history = await attempt(run.label + " history", () => readHistory(historyPath, run.rows, time));
          if (history) {
            run.history = history;
            run.source.push(historyPath);
          }
        }
        if (visitsPath && files.has(visitsPath)) {
          const visits = await attempt(run.label + " cell tracks", () => readVisits(visitsPath, run.rows, key));
          if (visits) {
            run.visits = visits;
            run.source.push(visitsPath);
          }
        }
        add(run);
      }
      for (const density of [10, 20, 0]) {
        const dir = density ? loads : base + "cell_free/";
        if (!has(dir)) continue;
        const label = "38 s CFD · " + (density ? density + "M cells/mL · 1 mm" : "Cell-free · 120 s");
        await attempt(label, async () => {
          const manifestPath = dir + "run_manifest.json",
            dataPath = dir + "compartment_DO.csv";
          const manifest = await json(files, manifestPath);
          check(
            manifest.cfd?.sourceSha256 === partition.sourceSha256 &&
              manifest.cfd.compartmentCount === mesh.length &&
              manifest.cfd.transfer?.bubbleDiameterM === 0.001,
            "CFD source or partition mismatch",
          );
          const sat = value(manifest, "airEquilibriumMgL");
          const result = density && manifest.results?.find((r) => r.densityCellsMl === density * 1e6);
          check(sat > 0 && (density ? result : manifest.cellDensityCellsMl === 0), "Unexpected cell loading");
          const tag = density + "M_per_mL";
          const rows = await join(mesh, dataPath, "zone_id", (r, g) => {
            agree(g.kla, 3600 * value(r, "kLa_s-1"), "Local kLa");
            agree(g.gas, 100 * value(r, "gas_fraction"), "Local gas fraction");
            if (density) agree(g.volume, r.volume_L, "Local volume");
            const oxygen = value(r, density ? tag + "_DO_pct" : "DO_120s_pct");
            return { do: oxygen, o2: (oxygen * sat) / 100, vcd: density };
          });
          if (density) agree(mean(rows, "do"), result.meanPct, "Mean DO");
          const run = {
            ...commonCase,
            id: "xdr-38s-" + density + "m",
            label,
            rows,
            source: [...common, manifestPath, dataPath],
            settings: {
              air_saturation_mg_L: sat,
              qO2_pmol_cell_day: manifest.qO2_pmol_cell_day,
              bubble_diameter_mm: 1,
              CFD_nodes: partition.nodeCount,
            },
            command: density ? "node run_xdr2000_oxygen.mjs 10 20" : "node run_xdr2000_cell_free.mjs",
            description: density
              ? "Steady dissolved oxygen at fixed cell density with 1 mm bubbles."
              : "Cell-free oxygen transfer from initially oxygen-free liquid. The compartment map shows 120 seconds.",
            notes: [
              note,
              density
                ? "Cell density is an input. The simulated uptake uses the fitted constant oxygen demand."
                : "The transient simulation continues for one hour with zero cellular oxygen uptake.",
            ],
          };
          await extras(
            run,
            dir + (density ? "history_" + tag + ".csv" : "tank_history.csv"),
            density ? result.convergenceS : 120,
            density ? dir + "cell_visits_120s.csv" : null,
            "DO_pct_" + tag,
          );
        });
      }
      if (!has(targets)) return;
      const summaryPath = targets + "summary.json",
        summary = await json(files, summaryPath);
      check(
        summary.flowSnapshotS === 38 && summary.densityCellsPerMl === 1e7 && summary.baselineDiameterMm === 1,
        "Unexpected target kLa study",
      );
      const sat = value(summary, "airSaturationMgL");
      check(sat > 0, "Invalid oxygen saturation");
      agree(baseline, summary.baselineMeanPerH, "Baseline kLa");
      for (const target of [2, 5, 10]) {
        const path = targets + "mean_" + target + "_per_h/local_transfer.csv";
        if (!files.has(path)) continue;
        const label = "38 s CFD · 10M cells/mL · " + target + " h⁻¹";
        await attempt(label, async () => {
          const result = summary.cases.find((c) => c.target === target);
          check(result, "Missing target summary");
          const rows = await join(mesh, path, "compartment_id", (r, g) => {
            const oxygen = value(r, "DO_pct_air_saturation"),
              kla = value(r, "kLa_per_h");
            agree((g.kla * target) / baseline, kla, "Scaled kLa");
            return { do: oxygen, o2: (oxygen * sat) / 100, kla, vcd: summary.densityCellsPerMl / 1e6 };
          });
          agree(mean(rows, "do"), result.meanPct, "Mean DO");
          const run = {
            ...commonCase,
            id: "xdr-38s-kla-" + target,
            label,
            rows,
            source: [...common, summaryPath, path],
            settings: {
              air_saturation_mg_L: sat,
              qO2_pmol_cell_day: summary.qO2_pmol_cell_day,
              bubble_diameter_mm: result.d32_mm,
              CFD_nodes: partition.nodeCount,
            },
            command: "node run_xdr2000_target_kla.mjs && node plot_xdr2000_target_cell_tracks.mjs",
            description: "Steady DO at 10 million cells/mL with a volume-weighted mean kLa of " + target + " h⁻¹.",
            notes: [
              note,
              "This sensitivity case scales local kLa using an effective bubble diameter of " +
                value(result, "d32_mm").toFixed(3) +
                " mm. Cell density is fixed.",
            ],
          };
          await extras(
            run,
            null,
            null,
            targets + "same_cell_trajectories/paired_visits.csv",
            "DO_pct_kLa" + target,
          );
        });
      }
    });
  };
})();
