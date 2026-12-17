// Build a single set of matched spatial cases for the shared and offline apps.
// Original exports remain available to the independent reader tests.
(() => {
  "use strict";
  const { check, stats } = ChoData;
  const conditions = [70, 80, 90, 120].map((t) => `tau_${t}_s`);
  const concentrations = ["vcd", "glucose", "glutamine", "lactate", "ammonia", "titer"];

  function dayFive(condition) {
    const r = ChoKinetics.profile(condition).find((p) => p.time === 5);
    check(r && concentrations.every((k) => Number.isFinite(r[k])), "Missing culture model anchor.");
    return r;
  }

  function projectTank(original, net) {
    check(original && net && net.error < 1e-5, "Missing checked Xcellerex network.");
    const { base, edges, sat, epsilon, q } = net;
    const anchor = dayFive("xcellerex");
    const rows = ChoLoop.tank(base, edges, anchor, { sat, epsilon, q });
    const settings = {
      ...original.settings,
      oxygen_control: "Local transfer at native kLa",
      fresh_feed_L_h: stats(rows).total * ChoLoop.tankDilution(5),
    };
    return {
      id: "xdr-38s-tank",
      reactor: original.reactor,
      family: "38 s",
      condition: "xcellerex",
      day: 5,
      label: "Tank only",
      description:
        "Calculated on the 38 s flow field with the original gas transfer coefficients and no external loop.",
      notes: [
        "The bulk culture model uses the zero-pass reference. Its predicted cell density supplies the stationary tank calculation.",
        "Oxygen follows the local exchange, transfer and consumption balance. The tank has no imposed oxygen target. A single CFD field cannot establish the time evolution of mixing.",
      ],
      settings,
      rows,
      grid: original.grid,
      visits: original.visits,
      source: [
        ...original.source.filter((p) => !p.includes("history_") && !p.includes("compartment_DO.csv")),
        ...net.source,
      ],
    };
  }

  async function prepare(files, data) {
    check(data.cases.length, "The source project contains no reactor results.");
    ChoKinetics.configure(data.ref);
    const net = await ChoLoop.network(files);
    const uni = await ChoLoop.variants(files, data.cases, data.ref, net);
    const ambr = data.cases.filter(
      (c) => c.reactor === "Ambr 250" && c.day === 5 && conditions.includes(c.condition),
    );
    await ChoLoop.verifyInputs(files, ambr, data.network);
    const xdr = projectTank(
      data.cases.find((c) => c.id === "xdr-38s-10m"),
      data.network,
    );
    for (const group of [uni, ambr]) {
      check(
        group.length === 4 && conditions.every((cond) => group.some((c) => c.condition === cond)),
        "Missing a loop residence condition.",
      );
      group.sort((a, b) => conditions.indexOf(a.condition) - conditions.indexOf(b.condition));
    }
    const cases = [...uni, ...ambr, xdr];
    for (const c of cases) {
      const anchor = dayFive(c.condition);
      check(c.grid?.cells?.length && c.rows?.length, "Missing tank grid for " + c.id);
      for (const k of concentrations) {
        const s = stats(c.rows, k);
        check(
          s && Math.abs(s.mean - anchor[k]) <= 5e-4 * Math.max(1, anchor[k]),
          `${c.id} has a different ${k} anchor (${s?.mean}, expected ${anchor[k]}).`,
        );
      }
      if (c !== xdr) {
        const seconds = Number(c.condition.split("_")[1]);
        c.label = seconds + " s loop";
        check(c.pfr?.length && Math.abs(c.pfr.at(-1).time - seconds) < 1e-6, "Invalid residence time.");
      }
      c.basis = c.reactor === "Ambr 250" ? "Saved spatial model" : "Calculated spatial model";
      // Avoid attaching 80 s pass statistics or command lines to other loop lengths.
      delete c.passes;
      delete c.command;
      c.source = c.source.filter((p) => !p.endsWith("/particle_passes.csv"));
      ChoExposure.prepare(c, net);
      const analysis = ChoExposure.analyze(c);
      check(analysis.summary.length && analysis.visits.length, "No simulated cell paths in " + c.id);
    }
    return { study: 1, cases, ref: data.ref, warnings: data.warnings };
  }

  window.ChoStudy = { prepare, conditions };
})();
