// XDR 38 s transport model. Solve the steady balances on the saved network.
// Units here are litres, seconds and mg oxygen. No gas or liquid field is regenerated.
(function () {
  "use strict";
  const { check, num, json, csv, stats } = window.ChoData;
  function eliminate(a) {
    const n = a.length,
      answer = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      let pivot = i;
      for (let j = i + 1; j < n; j++) if (Math.abs(a[j][i]) > Math.abs(a[pivot][i])) pivot = j;
      [a[i], a[pivot]] = [a[pivot], a[i]];
      check(Math.abs(a[i][i]) > 1e-14, "Singular oxygen balance");
      for (let j = i + 1; j < n; j++) {
        const ratio = a[j][i] / a[i][i];
        if (!ratio) continue;
        for (let k = i; k <= n; k++) a[j][k] -= ratio * a[i][k];
      }
    }
    for (let i = n - 1; i >= 0; i--) {
      let b = a[i][n];
      for (let j = i + 1; j < n; j++) b -= a[i][j] * answer[j];
      answer[i] = b / a[i][i];
    }
    return answer;
  }

  function solve(net, density, kla) {
    const { base, edges, sat, epsilon, q, mean } = net,
      n = base.length;
    check(
      Number.isFinite(density) && density >= 0 && density <= 20,
      "Select a density between 0 and 20 million/mL.",
    );
    check(
      Number.isFinite(kla) && kla >= 2 && kla <= mean + 1e-8,
      "Select a transfer rate within the displayed range.",
    );
    const demand = density * 1e9 * q; // 10^6 cells/mL to cells/L
    const transfer = base.map((r) => (r.kla * kla) / mean / 3600);
    // Begin with all sinks oxygen-limited. Saturating a sink can only increase
    // the next solution, so each compartment changes branch at most once.
    const saturated = new Set();
    for (let iteration = 0; iteration <= n; iteration++) {
      const a = base.map((r, i) => {
        const row = new Float64Array(n + 1);
        row[i] = r.volume * (transfer[i] + (saturated.has(i) ? 0 : demand / epsilon));
        row[n] = r.volume * (transfer[i] * sat - (saturated.has(i) ? demand : 0));
        return row;
      });
      for (const [i, j, flow] of edges) {
        a[i][i] += flow;
        a[j][i] -= flow;
      }
      const c = eliminate(a);
      const count = saturated.size;
      c.forEach((v, i) => {
        if (v > epsilon) saturated.add(i);
      });
      if (count !== saturated.size) continue;
      const residual = c.map(
        (v, i) => base[i].volume * (transfer[i] * (sat - v) - demand * Math.min(1, v / epsilon)),
      );
      for (const [i, j, f] of edges) {
        residual[i] -= f * c[i];
        residual[j] += f * c[i];
      }
      const maxResidual = Math.max(...residual.map((r, i) => Math.abs(r) / base[i].volume));
      check(maxResidual < 1e-9 && c.every((v) => v >= 0 && v <= sat + 1e-8), "Oxygen balance check failed.");
      const rows = base.map((r, i) => ({
        ...r,
        kla: transfer[i] * 3600,
        vcd: density,
        o2: c[i],
        do: (100 * c[i]) / sat,
        our: 3600 * demand * Math.min(1, c[i] / epsilon),
      }));
      return { rows, maxResidual };
    }
    throw Error("Oxygen balance did not converge.");
  }

  async function network(files, cases, warn) {
    const ref = cases.find((c) => c.id === "xdr-38s-10m");
    if (!ref) return;
    const path = ref.source
      .find((p) => p.endsWith("/compartments.csv"))
      .replace(/compartments\.csv$/, "exchanges.csv");
    const cal = "outputs/constant_our_calibration/calibration.json";
    if (!files.has(path) || !files.has(cal)) return;
    try {
      const m = await json(
        files,
        ref.source.find((p) => p.endsWith("/run_manifest.json")),
      );
      const settings = await json(files, cal);
      const q = num(settings.constant_qO2_mg_cell_s),
        sat = num(m.airEquilibriumMgL),
        epsilon = num(m.availabilityMgL);
      check(
        q > 0 &&
          epsilon > 0 &&
          sat > 0 &&
          m.qO2_pmol_cell_day === settings.constant_qO2_pmol_cell_day &&
          sat === settings.air_saturation_mg_L &&
          epsilon === settings.oxygen_availability_mg_L,
        "Mismatched calibration",
      );
      const base = ref.rows.map(({ id, volume, x, y, z, residence, kla, gas }) => ({
        id,
        volume,
        x,
        y,
        z,
        residence,
        kla,
        gas,
      }));
      const inflow = base.map(() => 0),
        outflow = inflow.slice(),
        seen = new Set();
      const edges = (await csv(files, path)).map((r) => {
        const i = num(r.from_id),
          j = num(r.to_id),
          f = num(r.liquid_flow_L_s);
        check(base[i] && base[j] && i !== j && f >= 0 && !seen.has(i + ":" + j), "Invalid exchange");
        seen.add(i + ":" + j);
        inflow[j] += f;
        outflow[i] += f;
        return [i, j, f];
      });
      check(
        base.every(
          (r, i) =>
            Math.abs(outflow[i] - inflow[i]) < 1e-7 && Math.abs(r.volume / r.residence - outflow[i]) < 1e-7,
        ),
        "Unbalanced flow network",
      );
      const net = {
        base,
        edges,
        q,
        sat,
        epsilon,
        mean: stats(base, "kla").mean,
        source: [path, cal],
        checked: 0,
        error: 0,
      };
      for (const saved of cases.filter((c) => c.family === "38 s" && c.id !== "xdr-38s-0m")) {
        const { rows } = solve(net, saved.rows[0].vcd, stats(saved.rows, "kla").mean);
        for (const r of saved.rows) net.error = Math.max(net.error, Math.abs(rows[r.id].do - r.do));
        net.checked++;
      }
      check(net.error < 1e-5, "Oxygen fields disagree with the saved solutions");
      return net;
    } catch (e) {
      warn("Xcellerex sensitivity unavailable • " + e.message);
    }
  }
  window.ChoOxygen = { solve, network };
})();
