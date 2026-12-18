// Shared CHO kinetic model. The calibrated fed-batch equations are from
// src/standalone/solve_novo_v2.py. Local chemistry also supplies the compartment
// balances in Final/src/compartment_model/str_pfr_model.py.
(function () {
  "use strict";

  // Fixed values from config/novo_v2_fitted_parameters.json, cross-checked with
  // the effective workbook parameters and fitted configuration in the saved runs.
  const model = {
    parameters: {
      u_max: 0.09777895438094315,
      kd: 0.02606348918966878,
      K_glc: 1.3757889827937382,
      K_o2: 0.0002,
      K_gln: 0.00687,
      Y_xo2: 300000000000,
      Y_xGlc: 2000000000,
      Y_xGln: 6670000000,
      m_glc: 2.8844032286284974e-15,
      m_gln: 2.7729503153975944e-13,
      Y_abx: 2.0963139447223088e-14,
      b: 7.691785900582082e-13,
      Y_AmmGln: 0.078,
    },
    shift: {
      K_lac_g2_L2: 7.224352140247652,
      K_L_g_L: 0.5743343323053808,
      Y_LG_g_g: 1.0727022393547503,
      alpha_I: 1,
      k_PC_max_h: 0.03628499301345667,
      O_trigger_g_L: 0.00072,
      n_DO: 1,
      tau_M_h: 9.441746327513835,
      tau50_s: 88.04291403967056,
      w_tau_s: 3.0944644051504095,
      D_act_s: 1.0202565891317978,
      M50_s: 7.279239434395646,
      w_M_s: 9.99414654592254,
      k_I_max_h: 0.013841609393324681,
      k_R_h: 0.2616587524514745,
      rho_I: 1,
      q_I_extra_g_cell_h: 7.04580548337882e-11,
      q_L_cons_g_cell_h: 1.7337605068809512e-12,
      lactate_growth_rate: "monod",
    },
    initial_state: [0.00288, 90858430.61463356, 0, 0, 24.583675326921547, 0, 0.5709011872349303, 0, 0, 0],
    operation: {
      initial_total_volume_L: 4.28,
      pfr_volume_L: 1.07,
      feed_rate_L_h: 0.007165,
      oxygen_saturation_g_L: 0.0072,
      oxygen_setpoint_g_L: 0.00288,
      oxygen_mode: "paper-setpoint",
    },
    feed_profile: {
      time_days: [0, 3, 5, 7, 9, 11, 14],
      glucose_g_L: [
        0.09288291529204021, 2.4971577745076132, 38.46934456767809, 36.88113285387582, 23.90574069911731,
        18.169291008209218, 4.972665485813296,
      ],
      glutamine_g_L: [
        18.56121474486996, 7.327183500273732, 10.370989286197227, 22.48802305520554, 9.434548912693769,
        5.167916237964297, 10.848307409714065,
      ],
    },
    figure4_scales_g_L: {
      titer: 3.6397447536628995,
      glucose: 27.8599295170256,
      lactate: 4.967392407438134,
      ammonia: 0.8680419436610513,
    },
  };
  const { parameters: p, shift: s, operation: op, feed_profile: feeds } = model;
  const setpoint = (100 * op.oxygen_setpoint_g_L) / op.oxygen_saturation_g_L;
  const trigger = (100 * s.O_trigger_g_L) / op.oxygen_saturation_g_L;
  const days = 14;
  const step = 1 / 16; // hours. Resolve rapid changes when glutamine is depleted.
  const sampleHours = 3;
  const profiles = new Map();
  let calibration;

  function configure(ref) {
    calibration = ref.calibration;
    profiles.clear();
  }

  // Per-hour local reaction rates before transport, feed and loop exposure.
  // Populations are in millions/mL, DO in % air saturation, chemicals in g/L.
  function rates(state) {
    return reactions(state, oxygenFactor(state.do));
  }

  function oxygenFactor(dot) {
    const o = (op.oxygen_saturation_g_L * Math.max(0, dot)) / 100;
    return o / (p.K_o2 + o);
  }

  function reactions(state, monod) {
    const xp = Math.max(0, state.producer);
    const xc = Math.max(0, state.consumer);
    const xi = Math.max(0, state.inhibited);
    const x = xp + xc + xi;
    const g = Math.max(0, state.glucose);
    const l = Math.max(0, state.lactate);
    const q = Math.max(0, state.glutamine);

    const gross =
      p.u_max * (g / (p.K_glc + g)) * (s.K_lac_g2_L2 / (s.K_lac_g2_L2 + l * l)) * monod * (q / (p.K_gln + q));
    const net = gross - p.kd;
    const sl = l / (s.K_L_g_L + l);
    const si = x > 0 ? Math.max(0, Math.min(1, 1 - (s.alpha_I * xi) / x)) : 1;
    const pc = s.k_PC_max_h * sl * si * xp;
    const recovery = s.k_R_h * xi;

    // 10^6 cells/mL = 10^9 cells/L. Retain the signed net-growth uptake laws.
    const glucose = (net / p.Y_xGlc + p.m_glc) * x * 1e9;
    const glutamine = (net / p.Y_xGln + p.m_gln) * x * 1e9;
    const muL = s.lactate_growth_rate === "monod" ? gross : net;
    const produced =
      s.Y_LG_g_g * (muL / p.Y_xGlc + p.m_glc) * (xp + s.rho_I * xi) + s.q_I_extra_g_cell_h * xi;
    const consumed = s.q_L_cons_g_cell_h * xc * sl;
    return {
      gross,
      net,
      producer: net * xp - pc + recovery,
      consumer: net * xc + pc,
      inhibited: net * xi - recovery,
      glucose: -glucose,
      glutamine: -glutamine,
      lactate: (produced - consumed) * 1e9,
      titer: (net * p.Y_abx + p.b) * x * 1e9,
      ammonia: p.Y_AmmGln * glutamine,
    };
  }

  const mix = (a, b, f) => a + (b - a) * f;
  function feedAt(day) {
    const times = feeds.time_days;
    let j = 1;
    while (j < times.length - 1 && day > times[j]) j++;
    const f = (day - times[j - 1]) / (times[j] - times[j - 1]);
    return {
      glucose: mix(feeds.glucose_g_L[j - 1], feeds.glucose_g_L[j], f),
      glutamine: mix(feeds.glutamine_g_L[j - 1], feeds.glutamine_g_L[j], f),
    };
  }

  // Eight-point Gauss-Legendre quadrature on each Figure 2 sensor interval.
  const nodes = [
    [-0.9602898564975363, 0.1012285362903763],
    [-0.7966664774136267, 0.2223810344533745],
    [-0.525532409916329, 0.3137066458778873],
    [-0.1834346424956498, 0.362683783378362],
    [0.1834346424956498, 0.362683783378362],
    [0.525532409916329, 0.3137066458778873],
    [0.7966664774136267, 0.2223810344533745],
    [0.9602898564975363, 0.1012285362903763],
  ];
  const stress = (dot) => Math.max(0, 1 - dot / trigger) ** s.n_DO;
  function passDose(tau) {
    if (!tau) return () => 0;
    const positions = [0.1, 0.4, 0.7, 0.96];
    const data = Array.from({ length: days * 2 + 1 }, () => []);
    for (const row of calibration ?? []) {
      if (row.tau !== tau) continue;
      const i = positions.indexOf(row.fraction);
      const values = data[row.time * 2];
      if (!values || i < 0 || values[i] !== undefined || !Number.isFinite(row.measured)) {
        throw Error("Invalid Figure 2 sensor series for " + tau + " s.");
      }
      values[i] = row.measured;
    }
    // In the source data the tank and first port are always above the trigger,
    // so the dose on [0, 0.1] is zero. The published table starts at 0.1.
    if (data.some((v) => !positions.every((_, i) => Number.isFinite(v[i])) || v[0] < trigger)) {
      throw Error("Missing or incompatible Figure 2 sensor series for " + tau + " s.");
    }
    return (day) => {
      const j = Math.min(Math.floor(day * 2), data.length - 2);
      const ports = data[j].map((v, i) => mix(v, data[j + 1][i], day * 2 - j));
      // Hold the return-port value for the final 4% of the pass.
      let integral = (1 - positions[3]) * stress(ports[3]);
      for (let i = 1; i < positions.length; i++) {
        if (Math.min(ports[i - 1], ports[i]) >= trigger) continue;
        const width = positions[i] - positions[i - 1];
        for (const [node, weight] of nodes) {
          integral += (width * weight * stress(mix(ports[i - 1], ports[i], (1 + node) / 2))) / 2;
        }
      }
      return tau * integral;
    };
  }

  // The culture states are shared across compartments. With those states held
  // fixed every local reaction is affine in O/(K_o2+O). Averaging that term
  // before evaluating reactions is equivalent to weighting each local rate.
  function localExposure(field, tau) {
    const dots = field?.do;
    const weights = field?.weights;
    const n = dots?.length;
    const firstLoop = field?.loopStart ?? n;
    if (
      !n ||
      n !== weights?.length ||
      !Number.isInteger(firstLoop) ||
      firstLoop < 1 ||
      (tau ? firstLoop >= n : firstLoop !== n)
    ) {
      throw Error("Expected matching oxygen and residence arrays, with tank entries before the loop.");
    }
    let total = 0,
      mean = 0,
      monod = 0,
      stressSum = 0,
      loopStress = 0,
      loopWeight = 0;
    for (let i = 0; i < n; i++) {
      const dot = dots[i],
        w = weights[i];
      if (!Number.isFinite(dot) || dot < 0 || !Number.isFinite(w) || w < 0) {
        throw Error("Invalid local oxygen or residence weight at index " + i + ".");
      }
      const burden = w * stress(dot);
      total += w;
      mean += w * dot;
      monod += w * oxygenFactor(dot);
      stressSum += burden;
      if (i >= firstLoop) {
        loopWeight += w;
        loopStress += burden;
      }
    }
    if (!Number.isFinite(total) || !Number.isFinite(mean) || total <= loopWeight || (tau && !loopWeight)) {
      throw Error("Missing tank or loop residence.");
    }
    return {
      do: mean / total,
      monod: monod / total,
      // Stress accumulates during actual residence in *all* zones. A pass
      // (and its inhibition hazard) exists only in reactors with a loop.
      stressFraction: stressSum / total,
      loopFraction: loopWeight / total,
      dose: tau ? (tau * loopStress) / loopWeight : 0,
    };
  }

  const logistic = (v) => 1 / (1 + Math.exp(-Math.max(-60, Math.min(60, v))));
  function integrate(condition, tau, exposureAt, stepHours) {
    const sampleStride = sampleHours / stepHours;
    if (!(stepHours > 0) || !Number.isSafeInteger(sampleStride) || sampleStride < 1) {
      throw Error("The positive integration step must divide the three-hour reporting interval.");
    }
    const residenceFactor = logistic((tau - s.tau50_s) / s.w_tau_s);
    const output = [];

    // Local oxygen is algebraic. Recompute it at each intermediate RK4 state,
    // not just when writing a result. The other nine states are differential.
    function derivative(h, y, save = false) {
      const [producer, consumer, inhibited, glucose, lactate, glutamine, titer, ammonia, memory_s] = y;
      const state = {
        condition,
        time: h / 24,
        vcd: producer + consumer + inhibited,
        glucose,
        lactate,
        glutamine,
        titer,
        ammonia,
        producer,
        consumer,
        inhibited,
        memory_s,
      };
      const volume = op.initial_total_volume_L + op.feed_rate_L_h * h;
      const field = exposureAt(h, state, volume);
      const rate = reactions(state, field.monod);
      if (save) {
        output.push({ ...state, do: field.do, dose_s: field.dose, growth_h: rate.gross, net_h: rate.net });
      }
      const dilution = op.feed_rate_L_h / volume;
      const feed = feedAt(h / 24);
      const activation = -Math.expm1(-field.dose / s.D_act_s);
      const recall = logistic((memory_s - s.M50_s) / s.w_M_s);
      // Passes per hour multiplied by tau/3600 equals the fraction of time
      // spent in the loop. In a tank-only system this fraction is zero.
      const hazard = field.loopFraction * s.k_I_max_h * residenceFactor * activation * recall;
      return [
        rate.producer - (dilution + hazard) * producer,
        rate.consumer - (dilution + hazard) * consumer,
        rate.inhibited - dilution * inhibited + hazard * (producer + consumer),
        rate.glucose + dilution * (feed.glucose - glucose),
        rate.lactate - dilution * lactate,
        rate.glutamine + dilution * (feed.glutamine - glutamine),
        rate.titer - dilution * titer,
        rate.ammonia - dilution * ammonia,
        3600 * field.stressFraction - memory_s / s.tau_M_h,
      ];
    }

    let y = model.initial_state.slice(1).map((v, i) => (i < 3 ? v / 1e9 : v));
    const advance = (k, dt) => y.map((v, i) => v + dt * k[i]);
    const steps = ((days * 24) / sampleHours) * sampleStride;
    for (let i = 0; i <= steps; i++) {
      const h = i * stepHours;
      const a = derivative(h, y, i % sampleStride === 0);
      if (i === steps) break;
      const b = derivative(h + stepHours / 2, advance(a, stepHours / 2));
      const c = derivative(h + stepHours / 2, advance(b, stepHours / 2));
      const d = derivative(h + stepHours, advance(c, stepHours));
      y = y.map((v, j) => v + (stepHours * (a[j] + 2 * b[j] + 2 * c[j] + d[j])) / 6);
      if (y.some((v, j) => !Number.isFinite(v) || ((j < 6 || j === 8) && v < -1e-10))) {
        throw Error("Culture trajectory left its physical domain at " + (h + stepHours) + " hours.");
      }
    }
    return output;
  }

  function residence(condition) {
    const loop = /^tau_(70|80|90|120)_s$/.exec(condition);
    if (!loop && condition !== "pfr_ref" && condition !== "xcellerex") {
      throw Error("Unknown CHO culture condition: " + condition);
    }
    return loop ? Number(loop[1]) : 0;
  }

  // fieldAt(hours, state) supplies local DO in % air saturation, residence
  // weights, and the first loop index (omit for tanks). No inlet duplicate.
  // Different reactors can share a condition, so never cache by condition here.
  function dynamic(condition, fieldAt, { stepHours = step } = {}) {
    const tau = residence(condition);
    return integrate(condition, tau, (h, state) => localExposure(fieldAt(h, state), tau), stepHours);
  }

  // Separate replay of the original 40% setpoint / Figure 2 reference, for
  // numerical regression against the saved fitted trajectories only.
  function profile(condition) {
    if (!profiles.has(condition)) {
      const tau = residence(condition);
      const doseAt = passDose(tau);
      const reference = (h, state, volume) => {
        const loopFraction = tau ? op.pfr_volume_L / volume : 0;
        const dose = doseAt(h / 24);
        return {
          do: setpoint,
          monod: oxygenFactor(setpoint),
          loopFraction,
          dose,
          stressFraction: tau ? (loopFraction * dose) / tau : 0,
        };
      };
      profiles.set(condition, integrate(condition, tau, reference, step));
    }
    return profiles.get(condition);
  }

  window.ChoKinetics = { configure, model, rates, feedAt, profile, dynamic };
})();
