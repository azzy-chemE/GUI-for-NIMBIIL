// Quasi-steady oxygen for the fast-mixing CFD compartments at each culture ODE
// stage. Uniform instantaneous VCD sets the demand. kLa and native exchange
// frequencies stay fixed. Units here are litre, second and mg oxygen.
(() => {
  "use strict";
  const { check } = window.ChoData;

  // An unaerated, mixed stage has the implicit balance
  // C_in - C_out = budget * min(1, C_out / epsilon).
  function stages(inlet, budget, epsilon, pfr) {
    pfr[0] = inlet;
    const fraction = epsilon / (epsilon + budget);
    for (let i = 1; i < pfr.length; i++) {
      const c = pfr[i - 1];
      pfr[i] = c >= epsilon + budget ? c - budget : c * fraction;
    }
    return inlet - pfr[pfr.length - 1];
  }

  // On the tank without bulk control, some zones can reach the uptake limit.
  // Start with all sinks proportional to oxygen. Capping a sink can only
  // increase the new concentrations, so each zone changes branch at most once.
  function limited(matrix, kla, sat, dilution, target, demand, epsilon) {
    const full = new Set();
    for (;;) {
      const rhs = new Float64Array(kla.length);
      const a = matrix.map((row, i) => {
        const next = row.slice();
        next[i] += dilution + (full.has(i) ? 0 : demand / epsilon);
        rhs[i] = kla[i] * sat + dilution * target - (full.has(i) ? demand : 0);
        return next;
      });
      const c = ChoLoop.factor(a)(rhs);
      const count = full.size;
      c.forEach((v, i) => {
        if (v >= epsilon) full.add(i);
      });
      if (full.size === count) return c;
    }
  }

  function create(run, net, calibration = net) {
    const { rows, settings } = run;
    const { sat, epsilon, q } = calibration;
    const { operation } = window.ChoKinetics.model;
    const target = operation.oxygen_setpoint_g_L * 1000;
    const feed = operation.feed_rate_L_h;
    const n = rows.length;
    const indices = new Map(rows.map((r, i) => [r.id, i]));
    const loop = settings.PFR_volume_L > 0;
    const count = loop ? settings.PFR_stages : 0;
    const pump = loop ? settings.circulation_L_min / 60 : 0;
    const step = loop ? settings.PFR_volume_L / pump / count : 0;
    const route = loop ? net.path.map((id) => indices.get(id)) : [];
    const withdrawal = route.at(-1);
    const inlet = route[0];
    check(
      sat > 0 && epsilon > 0 && q > 0 && sat === 1000 * operation.oxygen_saturation_g_L,
      "Invalid oxygen calibration",
    );
    check(
      n && indices.size === n && rows.every((r) => r.volume > 0 && r.kla >= 0),
      "Invalid tank geometry or transfer",
    );
    if (loop)
      check(
        pump > 0 &&
          Number.isInteger(count) &&
          count > 0 &&
          route.length > 1 &&
          route.every(Number.isInteger) &&
          new Set(route).size === route.length &&
          net.path[0] === net.returnPort &&
          net.path.at(-1) === net.withdrawal,
        "Invalid pump or circulation path",
      );

    // Preserve the CFD volume for XDR. Its equivalent replacement rate per
    // litre follows the shared fed-batch dilution. In loop systems the
    // expanding inventory goes into the STR, with a fixed external volume.
    const sumV = rows.reduce((sum, r) => sum + r.volume, 0);
    const inventory = (day) =>
      operation.initial_total_volume_L + 24 * day * feed - (loop ? settings.PFR_volume_L : 0);
    // For a fixed CFD inventory, expand the dilution about mid-culture.
    const refV = loop ? sumV : inventory(7);
    const referenceDilution = feed / refV / 3600;
    const ratio = (day) => refV / inventory(day);
    const weights = rows.map((r) => r.volume / sumV);
    const kla = rows.map((r) => r.kla / 3600);
    const native = new Float64Array(n);
    const balance = new Float64Array(n);
    const matrix = rows.map((r, i) => {
      const row = new Float64Array(n);
      row[i] = kla[i];
      return row;
    });
    for (const [from, to, f] of net.edges) {
      const i = indices.get(from),
        j = indices.get(to);
      check(
        i !== undefined && j !== undefined && i !== j && f >= 0 && Number.isFinite(f),
        "Invalid liquid exchange",
      );
      balance[i] -= f;
      balance[j] += f;
      native[i] += f / rows[i].volume;
      matrix[j][i] -= f / rows[j].volume;
    }
    check(
      balance.every((b, i) => Math.abs(b) < 1e-8 && native[i] > 0),
      "Unbalanced exchange network",
    );
    for (let i = 0; i < n; i++) matrix[i][i] += native[i];

    // Close the STR pump route with a direct edge from withdrawal to return.
    // The oxygen loss in the loop enters separately at the return port.
    const pumped = new Float64Array(n);
    const a = matrix.map((row, i) => {
      const copy = row.slice();
      copy[i] += referenceDilution;
      return copy;
    });
    const upstream = new Map();
    for (let k = 0; k < route.length; k++) {
      const i = route[k],
        j = route.at(k - 1);
      upstream.set(i, j);
      pumped[i] = pump / rows[i].volume;
      a[i][i] += pumped[i];
      a[i][j] -= pumped[i];
    }
    const solve = ChoLoop.factor(a);
    const mean = (values) => weights.reduce((s, w, i) => s + w * values[i], 0);
    const gas = loop && solve(kla);
    const gain = loop && mean(gas);
    check(!loop || gain > 0, "Missing oxygen transfer for bulk control");

    // A(z) = A(1) + (z - 1) B, where z = V_ref / V(day) scales only
    // dilution and pump terms. For each right-hand side, compute the power
    // series once by triangular solves. The extra entry stores the gas driver.
    const radius = Math.max(Math.abs(ratio(0) - 1), Math.abs(ratio(14) - 1));
    function response(rhs, scales) {
      const terms = [];
      let b = rhs;
      for (let k = 0; k < 40; k++) {
        const v = solve(b);
        if (loop) {
          const g = -mean(v) / gain;
          for (let i = 0; i < n; i++) v[i] += g * gas[i];
          v.push(g);
        }
        terms.push(v);
        if (k >= 3 && Math.max(...v.map(Math.abs)) * radius ** k < 1e-12) return terms;
        b = new Float64Array(n);
        for (let i = 0; i < n; i++) b[i] = -referenceDilution * v[i];
        for (const [i, j] of upstream) b[i] += pumped[i] * (v[j] - v[i]);
        if (!k && scales) b[inlet] += rhs[inlet];
      }
      throw Error("Volume-dependent transport expansion did not converge");
    }
    const unit = response(new Float64Array(n).fill(-1), false);
    const loss =
      loop &&
      response(
        rows.map((_, i) => (i === inlet ? -pumped[i] : 0)),
        true,
      );
    function at(coefficients, i, x) {
      let v = 0;
      for (let k = coefficients.length - 1; k >= 0; k--) v = coefficients[k][i] + v * x;
      return v;
    }

    return function oxygen(day, vcd) {
      check(
        Number.isFinite(day) && day >= 0 && day <= 14 && Number.isFinite(vcd) && vcd >= 0,
        "Invalid culture day or density",
      );
      const z = ratio(day);
      const x = z - 1;
      const demand = vcd * 1e9 * q;
      const tank = new Float64Array(n);
      const pfr = new Float64Array(loop ? count + 1 : 0);
      const turnover = new Float64Array(n);
      let driver = sat;
      if (loop) {
        // Solve the scalar feedback from the last PFR stage to the STR.
        const start = target + demand * at(unit, withdrawal, x);
        const sensitivity = at(loss, withdrawal, x);
        let drop = 0;
        for (let pass = 0; ; pass++) {
          const c = start + sensitivity * drop;
          check(c > epsilon && pass < 30, "Loop inlet oxygen failed to converge");
          const updated = stages(c, demand * step, epsilon, pfr);
          if (Math.abs(drop - updated) < 1e-13) break;
          drop = updated;
        }
        for (let i = 0; i < n; i++) {
          tank[i] = target + demand * at(unit, i, x) + drop * at(loss, i, x);
          check(tank[i] >= epsilon, "Controlled tank outside the aerobic uptake range");
        }
        driver = target + demand * at(unit, n, x) + drop * at(loss, n, x);
      } else {
        const sink = demand + referenceDilution * z * (sat - target);
        let low = false;
        for (let i = 0; i < n; i++) {
          tank[i] = sat + sink * at(unit, i, x);
          low ||= tank[i] < epsilon;
        }
        if (low) tank.set(limited(matrix, kla, sat, referenceDilution * z, target, demand, epsilon));
      }
      for (let i = 0; i < n; i++) {
        turnover[i] = 1 / (native[i] + pumped[i] * z);
        tank[i] *= 100 / sat;
      }
      for (let j = 0; j < pfr.length; j++) pfr[j] *= 100 / sat;
      return { tank, pfr, driver, volume: loop ? inventory(day) : sumV, turnover };
    };
  }
  window.ChoTransport = { create };
})();
