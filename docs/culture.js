// Culture-scale ODE, reconstructed oxygen at every stage, and spatial outputs.
(() => {
  "use strict";
  const { check } = ChoData;
  const { operation: op, shift } = ChoKinetics.model;
  const trigger = (100 * shift.O_trigger_g_L) / op.oxygen_saturation_g_L;

  // Two spatial diagnostic corrections: local growth and feed into tank.
  // At shared chemistry all reaction terms are affine in local gross growth.
  // L u = V (source - mean) with balanced flow Laplacian L in L/h.
  function mixing(run, net) {
    const n = run.rows.length,
      slots = run.settings.PFR_stages || 0;
    const pump = (run.settings.circulation_L_min || 0) * 60;
    const index = new Map(run.rows.map((r, i) => [r.id, i]));
    const route = (net.path || []).map((id) => index.get(id));
    const matrix = run.rows.map(() => new Float64Array(n));
    const add = (i, j, q) => {
      matrix[i][i] += q;
      matrix[j][i] -= q;
    };
    for (const [i, j, q] of net.edges) add(index.get(i), index.get(j), q * 3600);
    for (const [k, i] of route.entries()) add(route.at(k - 1), i, pump);
    // Replace dependent equation, then shift to zero inventory mean.
    matrix[n - 1].fill(0);
    matrix[n - 1][n - 1] = 1;
    const solve = ChoLoop.factor(matrix);
    const baseV = run.rows.reduce((s, r) => s + r.volume, 0);
    return (source, weights, volume) => {
      const full = weights.reduce((a, b) => a + b);
      const mean = weights.reduce((s, w, i) => s + w * source[i], 0) / full;
      const z = baseV / volume;
      const rhs = run.rows.map((r, i) => r.volume * (source[i] - mean));
      const offsets = [];
      let drop = 0;
      for (let i = n; i < n + slots; i++) {
        drop += (weights[i] * (source[i] - mean)) / pump;
        offsets.push(drop);
      }
      if (slots) rhs[route[0]] += z * pump * drop;
      rhs[n - 1] = 0;
      let u = solve(rhs);
      if (slots && z !== 1) {
        // Reuse reference factorization. Only pump frequencies change.
        for (let pass = 0; ; pass++) {
          const b = rhs.slice();
          for (const [k, i] of route.entries()) b[i] -= (z - 1) * pump * (u[i] - u[route.at(k - 1)]);
          b[n - 1] = 0;
          const next = solve(b);
          const delta = route.reduce((d, i) => Math.max(d, Math.abs(next[i] - u[i])), 0);
          u = next;
          if (delta < 1e-14) break;
          check(pass < 40, "Spatial correction failed to converge.");
        }
      }
      for (const v of offsets) u.push(u[route.at(-1)] + v);
      const center = weights.reduce((s, w, i) => s + w * u[i], 0) / full;
      return u.map((v) => v - center);
    };
  }

  function reconstruct(state, frame, i) {
    const { parameters: p, shift: s, operation: op } = ChoKinetics.model;
    const feed = ChoKinetics.feedAt(state.time);
    const d = (frame.feed[i] * op.feed_rate_L_h) / frame.volume;
    const dx = frame.growth[i];
    const consumed = (dx * state.vcd * 1e9) / p.Y_xGln;
    return {
      vcd: state.vcd * (1 + dx - d),
      glucose: state.glucose - (dx * state.vcd * 1e9) / p.Y_xGlc + d * (feed.glucose - state.glucose),
      glutamine: state.glutamine - consumed + d * (feed.glutamine - state.glutamine),
      ammonia: state.ammonia + p.Y_AmmGln * consumed - d * state.ammonia,
      titer: state.titer + dx * p.Y_abx * state.vcd * 1e9 - d * state.titer,
      lactate:
        state.lactate +
        (dx * s.Y_LG_g_g * (state.producer + s.rho_I * state.inhibited) * 1e9) / p.Y_xGlc -
        d * state.lactate,
    };
  }

  // In a balanced network the expected fraction of time a cell spends
  // in each region is proportional to volume: arrivals Q times dwell V/Q.
  // The inlet is a boundary, not an extra loop stage.
  function simulate(run, net, calibration, options) {
    const oxygen = ChoTransport.create(run, net, calibration);
    const mix = mixing(run, net);
    const n = run.rows.length,
      stages = run.settings.PFR_stages || 0;
    const loop = run.settings.PFR_volume_L || 0;
    const baseV = run.rows.reduce((s, r) => s + r.volume, 0);
    const fractions = run.rows.map((r) => r.volume / baseV);
    const weights = new Float64Array(n + stages);
    if (stages) weights.fill(loop / stages, n);
    const dots = new Float64Array(n + stages);
    const stageAt = (_, state) => {
      const f = oxygen(state.time, state.vcd);
      for (let i = 0; i < n; i++) weights[i] = fractions[i] * f.volume;
      dots.set(f.tank);
      if (stages) dots.set(f.pfr.subarray(1), n);
      return { do: dots, weights, loopStart: n, field: f };
    };
    const profile = ChoKinetics.dynamic(run.condition, stageAt, options);
    const frames = profile.map((state) => {
      const { field } = stageAt(null, state);
      const { volume, driver } = field;
      const rates = Array.from(dots, (dot) => ChoKinetics.rates({ ...state, do: dot }).gross);
      const meanGrowth = rates.reduce((a, g, i) => a + g * weights[i], 0) / (volume + loop);
      check(Math.abs(meanGrowth - state.growth_h) < 1e-10, "Inconsistent local growth rate.");
      const zeros = () => new Array(dots.length).fill(0);
      const growth = state.time ? mix(rates, weights, volume) : zeros();
      const feed = state.time && stages ? mix(zeros().fill(1, 0, n), weights, volume) : zeros();
      state.tank_DO_pct = field.tank.reduce((a, b, i) => a + b * fractions[i], 0);
      state.minimum_DO_pct = Math.min(...dots);
      if (stages) state.outlet_DO_pct = field.pfr.at(-1);
      state.tank_volume_L = volume;
      state.oxygen_driver_mg_L = driver;
      state.below_trigger_pct =
        (100 * dots.reduce((a, b, i) => a + (b < trigger ? weights[i] : 0), 0)) / (volume + loop);
      const frame = { volume, driver, dots: Array.from(dots), growth, feed };
      for (let i = 0; i < dots.length; i++)
        for (const [key, v] of Object.entries(reconstruct(state, frame, i)))
          check(Number.isFinite(v) && v >= 0, run.id + " invalid " + key + " " + v + " at " + state.time);
      return frame;
    });
    return {
      profile,
      frames,
      availability: calibration.epsilon,
      uptake: calibration.q,
      inlet: net.withdrawal,
      route: net.path,
    };
  }

  // Materialize only the requested time. The reference fields remain
  // separate for numerical regression, not as fallback values for display.
  function at(source, index) {
    const { culture, rows: base, pfr: stages, ...meta } = source;
    const { profile, frames, availability, uptake, route = [], inlet } = culture;
    const state = profile[index],
      f = frames[index];
    check(
      f && state && f.dots.length === base.length + (stages?.length - 1 || 0),
      "Incomplete culture frame.",
    );
    const ref = base.reduce((s, r) => s + r.volume, 0);
    const loop = Boolean(stages);
    const settings = {
      ...source.settings,
      gas_driver_mg_L: f.driver,
      oxygen_availability_mg_L: availability,
    };
    if (!loop) settings.fresh_feed_L_h = f.volume * ChoLoop.tankDilution(state.time);
    const pump = (settings.circulation_L_min || 0) / 60;
    const field = (i) => {
      const dot = f.dots[i],
        o2 = dot * op.oxygen_saturation_g_L * 10;
      const { gross, net } = ChoKinetics.rates({ ...state, do: dot });
      return {
        do: dot,
        o2,
        our: uptake * 1e9 * 3600 * state.vcd * Math.min(1, o2 / availability),
        growth_h: gross,
        net_h: net,
        ...reconstruct(state, f, i),
      };
    };
    const rows = base.map((r, i) => {
      const { id, x, y, z, kla, gas, speed, ux, uy, uz } = r;
      const volume = (r.volume * f.volume) / ref;
      const output = { id, x, y, z, kla, gas, volume, ...field(i) };
      if (speed != null) Object.assign(output, { speed, ux, uy, uz });
      if (r.residence != null) {
        const extra = route.includes(id) ? pump * (1 / volume - 1 / r.volume) : 0;
        output.residence = 1 / (1 / r.residence + extra);
      }
      return output;
    });
    const pfr = stages?.map(({ time, fraction }, i) => ({
      time,
      fraction,
      ...field(i ? base.length + i - 1 : base.findIndex((r) => r.id === inlet)),
    }));
    const controlled =
      "The tank mean is held at 40% air saturation by an ideal controller. The calculated oxygen supply may exceed air equilibrium. Actual delivery has not been demonstrated.";
    const tankOnly =
      "The original 38 s CFD field sets transfer and exchange. Feed and withdrawal preserve the reference dilution rate in a tank of constant volume.";
    const assumption = loop ? controlled : tankOnly;
    const origin =
      source.reactor === "Ambr 250"
        ? "The nominal 5 L study uses an Ambr flow proxy. Adjacent velocities determine the symmetric exchanges."
        : loop
          ? "The UniVessel flow field sets tank exchange frequencies. The pump rate changes with the selected loop residence."
          : "No loop dose is applied.";
    return {
      ...meta,
      day: state.time,
      settings,
      profile,
      rows,
      pfr,
      population: state,
      basis: "Local oxygen model",
      description: origin,
      notes: [
        assumption,
        "The culture model weights local reaction rates by expected residence across the full circulation network. The three short reference tracks illustrate exposure.",
        "Oxygen uses current population density. Local cell and metabolite deviations are first-order mixing estimates. The original flow pattern and transfer coefficients stay fixed over 14 days.",
      ],
    };
  }

  window.ChoCulture = { simulate, trigger, at };
})();
