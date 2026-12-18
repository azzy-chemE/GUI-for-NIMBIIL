// Shared by the offline build and the browser's local folder reader.
(function () {
  "use strict";
  function check(ok, message) {
    if (!ok) throw new Error(message);
  }
  function num(value, label = "value") {
    check(
      (typeof value === "string" || typeof value === "number") &&
        String(value).trim() !== "" &&
        Number.isFinite(Number(value)),
      `Missing or invalid ${label}`,
    );
    return Number(value);
  }
  function unique(rows, key) {
    const map = new Map();
    for (const row of rows) {
      const id = row[key];
      check(
        id != null && String(id).trim() !== "" && !map.has(String(id)),
        `Missing or duplicate ${key} (${id})`,
      );
      map.set(String(id), row);
    }
    return map;
  }

  // One record at a time, with quoted fields, embedded line breaks and escaped quotes.
  function parseCSV(text) {
    text = text.replace(/^\uFEFF/, "");
    let headers,
      values = [],
      field = "",
      quoted = false,
      closed = false;
    const rows = [];
    for (let i = 0; i <= text.length; i++) {
      const c = text[i] ?? "\n";
      if (quoted) {
        if (c !== '"') field += c;
        else if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          quoted = false;
          closed = true;
        }
      } else if (c === "," || c === "\r" || c === "\n") {
        values.push(field.trim());
        field = "";
        closed = false;
        if (c === ",") continue;
        if (c === "\r" && text[i + 1] === "\n") i++;
        if (values.length !== 1 || values[0] !== "") {
          if (!headers) {
            headers = values;
            check(
              headers.every(Boolean) && new Set(headers).size === headers.length,
              "Missing or duplicate CSV header",
            );
          } else {
            check(values.length === headers.length, `Wrong column count at record ${rows.length + 1}`);
            const row = Object.create(null);
            headers.forEach((h, j) => {
              row[h] = values[j];
            });
            rows.push(row);
          }
        }
        values = [];
      } else if (c === '"' && !field && !closed) quoted = true;
      else {
        check(!closed && c !== '"', "Invalid CSV quoting");
        field += c;
      }
    }
    check(!quoted && headers && rows.length, "Empty or incomplete CSV");
    return rows;
  }
  async function read(files, path, parse) {
    const file = files.get(path);
    check(file, `Missing ${path}`);
    try {
      return parse(await file.text());
    } catch (e) {
      throw new Error(`${path} • ${e.message}`);
    }
  }
  const csv = (files, path) => read(files, path, parseCSV);
  const json = (files, path) => read(files, path, JSON.parse);
  const refPaths = {
    profiles: "inputs/day5_reference/trajectories.csv",
    fit: "inputs/day5_reference/fitted_config.json",
    observations: "data/raw/anana_figure4_six_states.csv",
    calibration: "outputs/constant_our_calibration/figure2_observations_and_predictions.csv",
    score: "outputs/constant_our_calibration/leave_one_residence_out.csv",
    status: "outputs/constant_our_calibration/run_status.json",
  };
  async function references(files, warn) {
    const ref = { sources: [] };
    async function take(key, convert) {
      const p = refPaths[key];
      if (!files.has(p)) return;
      try {
        const result = await (p.endsWith(".json") ? json : csv)(files, p);
        ref[key] = convert(result);
        ref.sources.push(p);
      } catch (e) {
        warn(`Reference file ${p} • ${e.message}`);
      }
    }
    await take("profiles", (rows) =>
      rows.map((r) => ({
        condition: r.condition,
        time: num(r.time_d),
        do: num(r.DO_percent),
        vcd: num(r.vcd_million_cells_mL),
        glucose: num(r.G_g_L),
        lactate: num(r.L_g_L),
        ammonia: num(r.A_g_L),
        glutamine: num(r.Q_g_L),
        titer: num(r.P_g_L),
      })),
    );
    await take("observations", (rows) =>
      rows.map((r) => {
        const normalized = r.normalized.toLowerCase() === "true";
        check(
          normalized
            ? r.unit === "normalized" && r.state !== "vcd"
            : r.state === "vcd" && r.unit === "10^6 cells/mL",
          "Unexpected observation units",
        );
        return {
          condition: r.condition,
          time: num(r.time_d),
          state: r.state,
          value: num(r.value),
          unit: r.unit,
          normalized,
        };
      }),
    );
    await take("fit", (r) => {
      const scales = {};
      for (const k of ["titer", "glucose", "ammonia", "lactate"]) {
        scales[k] = num(r.figure4_scales_g_L[k]);
        check(scales[k] > 0, "Invalid concentration scale");
      }
      const f = r.feed_profile;
      return {
        scales,
        feed: f?.time_days?.map((d, i) => ({
          time: num(d),
          glucose: num(f.glucose_g_L[i]),
          glutamine: num(f.glutamine_g_L[i]),
        })),
      };
    });
    if (files.has(refPaths.calibration) || files.has(refPaths.score)) {
      await take("status", (r) => {
        check(r.status === "success" && r.fit_completed === true, "Incomplete oxygen calibration");
        return { validated: r.constant_hypothesis_validated === true };
      });
      if (ref.status) {
        await take("calibration", (rows) =>
          rows.map((r) => ({
            tau: num(r.residence_time_s),
            time: num(r.time_d),
            fraction: num(r.sensor_fraction),
            measured: num(r.observed_DO_percent),
            predicted: num(r.predicted_DO_percent),
            included: r.included_in_fit === "True",
            censored: r.near_zero_censored === "True",
          })),
        );
        await take("score", (rows) =>
          rows.map((r) => ({
            tau: num(r.held_out_residence_s),
            n: num(r.n),
            rmse: num(r.RMSE_DO_percentage_points),
            bias: num(r.bias_DO_percentage_points),
          })),
        );
      } else warn("Oxygen fit unavailable. Check its run status.");
    }
    return ref;
  }
  function stats(rows, key = "do", threshold = 10) {
    let total = 0,
      integral = 0,
      low = 0,
      min = Infinity,
      max = -Infinity;
    for (const r of rows) {
      if (!Number.isFinite(r[key])) return null;
      min = Math.min(min, r[key]);
      max = Math.max(max, r[key]);
      total += r.volume;
      integral += r.volume * r[key];
      if (r[key] < threshold) low += r.volume;
    }
    return total > 0 ? { mean: integral / total, min, max, total, below: (100 * low) / total } : null;
  }
  async function load(files) {
    const cases = [],
      warnings = [],
      ids = new Set();
    const warn = (message) => warnings.push(String(message));
    function add(c) {
      check(c.id && !ids.has(c.id) && c.rows?.length, "Invalid or duplicate case");
      unique(c.rows, "id");
      for (const row of c.rows) {
        for (const key of ["x", "y", "z", "do", "id", "volume"]) {
          check(Number.isFinite(row[key]), `Invalid ${key} in compartment ${row.id}`);
        }
        check(row.volume > 0, "Non-positive liquid volume");
      }
      ids.add(c.id);
      cases.push(c);
    }
    for (const readReactor of [window.readStr, window.readXdr]) {
      try {
        await readReactor(files, add, warn);
      } catch (e) {
        warn(e.message);
      }
    }
    await window.attachGrids(files, cases, warn);
    const ref = await references(files, warn);
    const network = await window.ChoOxygen.network(files, cases, warn);
    return { cases, ref, warnings, network };
  }
  const allowed = (p) =>
    /^data\/AMBR250\/Case1\/5\/(?:C|U|alpha\.water)$/.test(p) ||
    (/^(?:outputs\/(?:univessel|constant_our_snapshots|constant_our_calibration|xcellerex2000)\/|inputs\/day5_reference\/|data\/raw\/anana_figure4_six_states\.csv$)/.test(
      p,
    ) &&
      /\.(csv|json)$/i.test(p) &&
      !p.includes("/archive/") &&
      !p.includes(".."));
  function assay(text) {
    const rows = parseCSV(text),
      keys = ["G0F_pct", "G1F_pct", "G2F_pct", "Man5_pct", "Other_pct"];
    let last = -1;
    return rows.map((row, i) => {
      const time = num(row.time_hr, "time_hr");
      check(time >= 0 && time > last, "Use unique, increasing, nonnegative times in hours.");
      last = time;
      const values = keys.map((k) => num(row[k], k));
      check(
        values.every((v) => v >= 0 && v <= 100) && Math.abs(values.reduce((a, b) => a + b) - 100) <= 0.5,
        `Check row ${i + 2}. Percentages must be in [0, 100] and sum to 100 ± 0.5.`,
      );
      return { time_hr: time, ...Object.fromEntries(keys.map((k, i) => [k, values[i]])) };
    });
  }
  window.ChoData = { check, num, unique, parseCSV, csv, json, stats, load, allowed, assay };
})();
