(() => {
  "use strict";
  const $ = (id) => document.getElementById(id);
  const { stats, check } = window.ChoData;
  const esc = (value) =>
    String(value ?? "").replace(
      /[&<>"']/g,
      (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch],
    );
  const fmt = (n, d = 2) =>
    !Number.isFinite(n)
      ? "—"
      : n !== 0 && Math.abs(n) < 0.01
        ? n.toPrecision(3)
        : n.toLocaleString("en-US", { maximumFractionDigits: d, minimumFractionDigits: d });
  const precise = (n) => (Number.isFinite(n) ? Number(n.toPrecision(7)).toString() : "—");
  const distinct = (values) => [...new Set(values)];
  const names = {
    growth_h: ["Specific growth rate", "h⁻¹"],
    net_h: ["Net growth rate", "h⁻¹"],
    memory_s: ["Oxygen stress memory", "s"],
    dose_s: ["Dose per loop pass", "s"],
    below_trigger_pct: ["Residence below 10% DO", "%"],
    minimum_DO_pct: ["Minimum DO", "% air sat."],
    tank_DO_pct: ["Tank mean DO", "% air sat."],
    producer: ["Producer cells", "10⁶ cells/mL"],
    consumer: ["Consumer cells", "10⁶ cells/mL"],
    inhibited: ["Inhibited cells", "10⁶ cells/mL"],
    do: ["Dissolved oxygen", "% air sat."],
    kla: ["kLa", "h⁻¹"],
    gas: ["Gas fraction", "%"],
    residence: ["Residence time", "s"],
    speed: ["CFD speed", "m/s"],
    ux: ["Velocity X", "m/s"],
    uy: ["Velocity Y", "m/s"],
    uz: ["Velocity Z", "m/s"],
    epsilon: ["Dissipation", "m²/s³"],
    vcd: ["Viable cell density", "10⁶ cells/mL"],
    glucose: ["Glucose", "g/L"],
    glutamine: ["Glutamine", "g/L"],
    lactate: ["Lactate", "g/L"],
    ammonia: ["Ammonia", "g/L"],
    titer: ["Titer", "g/L"],
    o2: ["Oxygen", "mg/L"],
    our: ["Oxygen uptake", "mg/L/h"],
    volume: ["Liquid volume", "L"],
  };
  const fields = (rows) => Object.keys(names).filter((k) => Number.isFinite(rows?.[0]?.[k]));
  const metricLabel = (k) => `${names[k][0]} (${names[k][1]})`;
  const cultureLabel = (k) => (k === "do" ? "Cell exposure DO (% air sat.)" : metricLabel(k));
  const options = (pairs, selected) =>
    pairs
      .map(([v, t]) => `<option value="${esc(v)}"${v === selected ? " selected" : ""}>${esc(t)}</option>`)
      .join("");
  const select = (id, label, pairs, value) =>
    `<select id="${id}" aria-label="${esc(label)}">${options(pairs, value)}</select>`;
  const variable = (id, keys, val, describe = metricLabel) =>
    select(
      id,
      "Variable",
      keys.map((k) => [k, describe(k)]),
      val,
    );
  const card = (name, detail, contents, tool = "") =>
    `<div class="card"><div class="toolbar"><div><h2>${esc(name)}</h2>${detail ? `<p>${esc(detail)}</p>` : ""}</div>${tool}</div>${contents}</div>`;
  const table = (headers, body) =>
    `<div class="scroll"><table><thead><tr>${headers.map((h) => `<th>${esc(h)}</th>`).join("")}</tr></thead><tbody>${body.map((row) => `<tr>${row.map((v) => `<td>${esc(v)}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`;
  const dlIcon =
    '<svg viewBox="0 0 22 22" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="M11 2v12m-5-5 5 5 5-5M3 14v5h16v-5" stroke-linejoin="round"/></svg>';

  const reactors = ["UniVessel", "Ambr 250", "Xcellerex 2000"];
  const residence = [70, 80, 90, 120];
  const tabs = {
    Overview: overview,
    "Cell kinetics": kinetics,
    "Cell exposure": exposure,
    Compare: compare,
    Glycosylation: glyco,
    Export: exportsView,
  };
  const view = $("view");
  const embedded = $("bundle").textContent.trim();
  const hasBundle = embedded && !embedded.startsWith("<!--");
  const hosted = !hasBundle && ["http:", "https:"].includes(location.protocol);
  const shared = hosted || $("bundle").dataset.source === "shared";
  const caseStatus = () => `${db.cases.length} ${shared ? "shared" : "local"} cases`;
  const tauOf = (c) => Number(c.condition?.match(/^tau_(\d+)_s$/)?.[1]);
  const label = (c) => `${c.reactor} · ${c.label}`;
  const kineticsFor = (c) => c.profile;
  let originalCases,
    sample = 112;
  const elapsed = () => run.day * 24;
  const stamp = () => elapsed() + " h · " + run.day + " d";
  function setTime(index) {
    const id = run?.id;
    sample = index;
    db.cases = originalCases.map((c) => ChoAmbrMap.display(ChoCulture.at(c, sample), db.ambrMap));
    run = db.cases.find((c) => c.id === id);
    if (run) render();
  }
  const compareFields = [
    "do",
    "growth_h",
    "net_h",
    "kla",
    "gas",
    "vcd",
    "glucose",
    "lactate",
    "ammonia",
    "glutamine",
    "titer",
    "o2",
    "our",
    "volume",
  ];
  const visitFields = [
    "do",
    "growth_h",
    "net_h",
    "o2",
    "vcd",
    "glucose",
    "glutamine",
    "lactate",
    "ammonia",
    "titer",
  ];
  let db,
    run,
    tab = "Overview",
    seconds = 80,
    key = "do",
    variableKey = "vcd",
    visitKey = "do",
    threshold = 10,
    compareId = null,
    compareKey = "do",
    trendKey = "vcd",
    cell = "all",
    assay = null,
    focusId = null,
    fitMode = "native";
  function choose(next) {
    if (!next) return;
    run = next;
    if (run.pfr) seconds = tauOf(run);
    focusId = null;
    compareId = null;
    cell = "all";
    controls();
    render();
  }
  function controls() {
    const loop = Boolean(run.pfr);
    $("selectors").innerHTML = `<div class="setup">
      <div role="group" aria-label="Bioreactor" class="reactors">
        ${reactors.map((name, i) => `<button data-reactor="${i}" aria-pressed="${name === run.reactor}">${name}</button>`).join("")}
      </div>
      <div class="loop" role="group" aria-label="Loop residence">
        <span>Loop residence</span>
        ${loop ? residence.map((t) => `<button data-time="${t}" aria-pressed="${seconds === t}">${t} s</button>`).join("") : "<strong>No external loop</strong>"}
      </div>
    </div>
    <div class="timebar">
      <label for="sample">Culture time</label>
      <button id="earlier" aria-label="Previous 3 hours">−</button>
      <input type="range" id="sample" min="0" max="112" value="${sample}" step="1">
      <button id="later" aria-label="Next 3 hours">+</button>
      <output for="sample" id="clock"></output>
    </div>`;
    $("sample").oninput = (e) => setTime(+e.target.value);
    $("earlier").onclick = () => setTime(Math.max(0, sample - 1));
    $("later").onclick = () => setTime(Math.min(112, sample + 1));
    for (const b of document.querySelectorAll("[data-reactor]"))
      b.onclick = () => {
        const index = b.dataset.reactor;
        choose(db.cases.find((c) => c.reactor === reactors[index] && (!c.pfr || tauOf(c) === seconds)));
        document.querySelector(`[data-reactor="${index}"]`).focus({ preventScroll: true });
      };
    for (const b of document.querySelectorAll("[data-time]"))
      b.onclick = () => {
        const t = +b.dataset.time;
        choose(db.cases.find((c) => c.reactor === run.reactor && tauOf(c) === t));
        document.querySelector(`[data-time="${t}"]`).focus({ preventScroll: true });
      };
  }
  function go(name) {
    tab = name;
    render();
    $("tabs").querySelector('[aria-selected="true"]').focus({ preventScroll: true });
  }
  function render() {
    $("heading").textContent = label(run) + " / " + tab + " / " + stamp();
    $("sample").value = sample;
    $("sample").setAttribute("aria-valuetext", stamp());
    $("clock").textContent = stamp();
    $("earlier").disabled = sample === 0;
    $("later").disabled = sample === 112;
    $("print").hidden = false;
    $("print").onclick = () => window.print();
    const bar = $("tabs");
    const labels = Object.keys(tabs);
    if (!bar.childElementCount) {
      bar.innerHTML = labels
        .map(
          (t, i) =>
            `<button role="tab" id="tab-${i}" aria-controls="view">${t === "Export" ? dlIcon : ""}${t}</button>`,
        )
        .join("");
      Array.from(bar.children).forEach((b, i) => {
        b.onclick = () => go(labels[i]);
        b.onkeydown = (e) => {
          const index = {
            ArrowRight: (i + 1) % labels.length,
            ArrowLeft: (i - 1 + labels.length) % labels.length,
            Home: 0,
            End: labels.length - 1,
          }[e.key];
          if (index === undefined) return;
          e.preventDefault();
          go(labels[index]);
        };
      });
    }
    Array.from(bar.children).forEach((b, i) => {
      const active = labels[i] === tab;
      b.tabIndex = active ? 0 : -1;
      b.setAttribute("aria-selected", active);
      if (active) view.setAttribute("aria-labelledby", b.id);
    });
    tabs[tab]();
  }

  function distribution(rows, k, s) {
    const count = s.max === s.min ? 1 : 12,
      width = (s.max - s.min) / count;
    const bins = Array(count).fill(0);
    for (const r of rows)
      bins[width ? Math.min(count - 1, Math.floor((r[k] - s.min) / width)) : 0] += (100 * r.volume) / s.total;
    const top = Math.max(...bins);
    return `<div class="bounds"><span>Peak bin</span><strong>${fmt(top, 1)}% by volume</strong></div><div class="bars" role="group" aria-label="Liquid volume by interval">${bins
      .map((n, i) => {
        const tip = `${precise(s.min + i * width)} – ${precise(s.min + (i + 1) * width)} ${names[k][1]}\n${fmt(n)}% of liquid volume`;
        return `<div class="bar" style="background:${ChoScale(width ? (i + 0.5) / count : 0.5)};height:${(100 * n) / top}%" tabindex="0" data-tip="${esc(tip)}" aria-label="${esc(tip)}"></div>`;
      })
      .join(
        "",
      )}</div><div class="bounds"><span>${precise(s.min)}</span><span>${esc(names[k][1])}</span><span>${precise(s.max)}</span></div>`;
  }
  function overview() {
    const rows = run.rows,
      d = stats(rows),
      s = stats(rows, key),
      k = stats(rows, "kla");
    const measure = (name, value, unit) =>
      `<div class="fieldrow"><span>${name}</span><strong>${value} <small>${unit}</small></strong></div>`;
    view.innerHTML = `<div class="grid">
      ${card(
        "Compartment map",
        run.sourceRows
          ? `${rows.length} tank compartments, with an external loop. Grouped by flow and position from ${run.sourceRows.length} grid cells.`
          : `${rows.length} tank compartments, ${run.pfr ? "with an external loop" : "tank only"}. Select a region to inspect its values.`,
        '<div id="sections"></div><div class="picked" id="picked" aria-live="polite"></div>',
        variable("variable", compareFields, key),
      )}
      <section class="stats">
        <h2>Tank summary</h2>
        <p>${run.pfr ? "Cell exposure includes time in the loop." : "Cells circulate within the tank."}</p>
        ${measure("Tank DO", fmt(d.mean), "% air sat.")}
        ${measure("Cell exposure DO", fmt(run.population.do), "% air sat.")}
        ${measure("Mass transfer, kLa", fmt(k.mean), "h⁻¹")}
        ${measure("Viable cell density", fmt(stats(rows, "vcd").mean), "10⁶ cells/mL")}
        ${measure("Liquid volume", fmt(d.total, d.total > 100 ? 1 : 3), "L")}
        ${run.pfr ? measure("Loop outlet DO", fmt(run.pfr.at(-1).do), "% air sat.") : measure("Minimum tank DO", fmt(d.min), "% air sat.")}
        <div class="rule"></div>
        <h3>${names[key][0]} distribution</h3>
        ${distribution(rows, key, s)}
        ${measure("Weighted mean", precise(s.mean), names[key][1])}
        <div class="rule"></div>
        <div class="fieldrow"><label for="limit">DO below (% air sat.)</label><input id="limit" type="number" min="0" step="any" aria-describedby="below" value="${threshold}"></div>
        <div id="below" aria-live="polite"></div>
      </section>
    </div>
    <section class="card"><div class="toolbar"><div><h2>Compartment values</h2><p>Sorted tank inventory. CSV includes all variables at full precision.</p></div><div class="flex">
      ${select(
        "sort",
        "Sort order",
        [
          ["low", "Lowest first"],
          ["high", "Highest first"],
          ["id", "Compartment ID"],
        ],
        "low",
      )}
      <button id="csv">${dlIcon}CSV</button></div></div><div id="values"></div><div class="fieldrow" id="pager"></div></section>`;
    function pick(r) {
      focusId = r.id;
      $("picked").innerHTML =
        `<div><strong>STR ${r.id}</strong><span>${names[key][0]} &nbsp; <b>${precise(r[key])} ${names[key][1]}</b></span></div>
      <div>Centroid (m) &nbsp; ${["x", "y", "z"].map((k) => k.toUpperCase() + " " + fmt(r[k], 4)).join(" &nbsp; ")} <span>${precise(r.volume)} L</span></div>`;
    }
    pick(rows.find((r) => r.id === focusId) || rows.reduce((a, b) => (a[key] <= b[key] ? a : b)));
    showSections($("sections"), run, key, { label: names[key][0], unit: names[key][1], onPick: pick });
    function zones() {
      const cells = run.sourceRows ?? rows;
      const z = stats(cells, "do", threshold);
      const n = cells.filter((r) => r.do < threshold).length;
      $("below").innerHTML =
        `<strong>${fmt(z.below)}%</strong> of tank volume &nbsp; (${n} of ${cells.length} ${run.sourceRows ? "grid cells" : "compartments"})`;
    }
    zones();
    $("limit").oninput = (e) => {
      const v = e.target.valueAsNumber;
      if (Number.isFinite(v) && v >= 0) {
        threshold = v;
        zones();
      } else $("below").textContent = "Enter a nonnegative cutoff.";
    };
    $("variable").onchange = (e) => {
      key = e.target.value;
      overview();
      $("variable").focus({ preventScroll: true });
    };
    $("csv").onclick = () => downloadRows("compartments", zoneRows());
    let page = 0;
    const sorted = rows.slice();
    function pageTable() {
      const cols = distinct(["id", key, "do", "kla", "gas", "vcd", "volume"]).filter((k) => k in rows[0]);
      $("values").innerHTML = table(
        cols.map((k) => (k === "id" ? "STR" : metricLabel(k))),
        sorted
          .slice(page * 15, page * 15 + 15)
          .map((r) => cols.map((k) => (k === "id" ? r[k] : fmt(r[k], k === key ? 5 : 3)))),
      );
      $("pager").innerHTML =
        `<span>${page * 15 + 1}–${Math.min((page + 1) * 15, rows.length)} of ${rows.length.toLocaleString("en-US")}</span>
        <div class="flex"><button id="prev" ${page === 0 ? "disabled" : ""}>Previous</button><button id="next" ${(page + 1) * 15 >= rows.length ? "disabled" : ""}>Next</button></div>`;
      $("prev").onclick = () => {
        page--;
        pageTable();
      };
      $("next").onclick = () => {
        page++;
        pageTable();
      };
    }
    $("sort").onchange = () => {
      page = 0;
      const ord = $("sort").value;
      sorted.sort((a, b) => (ord === "id" ? a.id - b.id : (a[key] - b[key]) * (ord === "low" ? 1 : -1)));
      pageTable();
    };
    $("sort").onchange();
  }

  const plot = (id, xLabel, yLabel, series, vertical = null, height = 285) =>
    lineChart($(id), { xLabel, yLabel, series, vertical, height });
  const trace = (label, rows, x, y, extra = {}) => ({
    name: label,
    points: rows.map((r) => [r[x], r[y]]),
    ...extra,
  });

  const refKey = (c) => (c.pfr ? c.condition : "pfr_ref");
  const cultureFields = [
    "vcd",
    "glucose",
    "glutamine",
    "lactate",
    "ammonia",
    "titer",
    "producer",
    "consumer",
    "inhibited",
    "growth_h",
    "net_h",
    "memory_s",
    "dose_s",
    "below_trigger_pct",
    "minimum_DO_pct",
    "tank_DO_pct",
    "do",
  ];
  function kinetics() {
    const k = variableKey,
      rows = kineticsFor(run);
    const measured = db.ref.observations.filter((r) => r.condition === refKey(run) && r.state === k);
    const scale = db.ref.fit.scales[k];
    const allowScale = measured[0]?.normalized && scale;
    const normalized = allowScale && fitMode === "scaled";
    const showFit = measured.length && (!allowScale || normalized);
    const measure = normalized ? names[k][0] + " (normalized)" : cultureLabel(k);
    const series = [{ name: label(run), points: rows.map((r) => [r.time, r[k] / (normalized ? scale : 1)]) }];
    if (showFit) series.push(trace("Study reference", measured, "time", "value", { dots: true }));
    const context =
      "Local oxygen enters the growth equation in each compartment. The model weights those rates by expected cell residence time. " +
      (run.pfr
        ? "Loop exposure also drives stress memory and inhibition."
        : "There is no loop pass. Local tank oxygen still affects growth and stress memory.");
    const note = showFit
      ? `Points show the Figure 4 calibration data shared across vessel geometries.${normalized ? ` The model is divided by ${precise(scale)} g/L.` : ""}`
      : allowScale
        ? "Choose Normalized overlay to include the study observations."
        : k === "glutamine"
          ? "Glutamine is a model prediction. The study measured glutamate."
          : "";
    view.innerHTML =
      card(
        "Culture trajectory",
        `${label(run)}. The vertical line marks the time used for the tank map.`,
        `<div id="kineticPlot"></div><div class="basis">${context} ${note}</div>`,
        `<div class="flex">${variable("kineticKey", cultureFields, k, cultureLabel)}${
          allowScale
            ? select(
                "units",
                "Units",
                [
                  ["native", "Model in g/L"],
                  ["scaled", "Normalized overlay"],
                ],
                fitMode,
              )
            : ""
        }<button id="fitCsv">${dlIcon}CSV</button></div>`,
      ) +
      `<div class="grid equal">${card(
        "Culture at " + stamp(),
        "Predicted population and exposure at the selected time.",
        table(
          ["Variable", "Population value"],
          [
            "do",
            "tank_DO_pct",
            "growth_h",
            "memory_s",
            "vcd",
            "glucose",
            "glutamine",
            "lactate",
            "ammonia",
            "titer",
          ].map((field) => [cultureLabel(field), fmt(rows[sample][field], 4)]),
        ),
      )}
      ${card("Inferred feed", "Fitted concentrations in the shared reference model.", '<div id="feed"></div>')}</div>`;
    plot("kineticPlot", "Time (d)", measure, series, run.day, 327);
    const feed = rows.map((r) => ({ time: r.time, ...ChoKinetics.feedAt(r.time) }));
    plot(
      "feed",
      "Time (d)",
      "Feed (g/L)",
      ["glucose", "glutamine"].map((k) => trace(names[k][0], feed, "time", k)),
      run.day,
      224,
    );
    $("kineticKey").onchange = (e) => {
      variableKey = e.target.value;
      kinetics();
      $("kineticKey").focus({ preventScroll: true });
    };
    if ($("units"))
      $("units").onchange = (e) => {
        fitMode = e.target.value;
        kinetics();
        $("units")?.focus({ preventScroll: true });
      };
    $("fitCsv").onclick = () => downloadRows("kinetics", rows);
  }

  function exposure() {
    const { visits, summary, description } = ChoExposure.analyze(run, threshold);
    const choices = summary.map((s) => [String(s.cell), `Cell ${s.cell}`]);
    const selected = summary.filter((s) => cell === "all" || String(s.cell) === cell);
    const ids = selected.map((s) => s.cell),
      k = visitKey;
    const groups = ids.map((id) => visits.filter((v) => v.cell === id));
    const paths = groups.map((g, i) => ({
      name: `Cell ${ids[i]}`,
      step: true,
      points: [...g.map((v) => [v.start, v[k]]), [g.at(-1).end, g.at(-1)[k]]],
    }));
    const dwell = groups.map((g) => {
      const totals = new Map();
      for (const v of g) {
        const name = v.region + " " + v.id;
        totals.set(name, (totals.get(name) || 0) + v.end - v.start);
      }
      return totals;
    });
    const totals = distinct(dwell.flatMap((d) => [...d.keys()])).sort(
      (a, b) => b[0].localeCompare(a[0]) || Number(a.split(" ")[1]) - Number(b.split(" ")[1]),
    );
    view.innerHTML =
      card(
        "Oxygen exposure across 14 days",
        "Residence-weighted DO includes every tank compartment and loop stage. The minimum is the lowest local DO at each time.",
        '<div id="cultureExposure"></div>',
      ) +
      card(
        "Exposure along cell paths at " + elapsed() + " h",
        description,
        '<div id="tracks"></div>',
        `<div class="flex">${select("cell", "Cell", [["all", "All tracked cells"], ...choices], cell)}${variable("visitKey", visitFields, k)}<button id="visitsCsv">${dlIcon}Visits CSV</button></div>`,
      ) +
      card(
        "Residence and oxygen exposure",
        `Mean DO is time-weighted. Time below ${fmt(threshold, 1)}% follows the cutoff on Overview.`,
        table(
          [
            "Cell",
            "Visits",
            "Total (s)",
            "Tank (s)",
            "Loop (s)",
            "Mean DO (%)",
            "Min DO (%)",
            "Below cutoff (s)",
          ],
          selected.map((s) => [
            s.cell,
            s.visits,
            fmt(s.total),
            fmt(s.str),
            fmt(s.pfr),
            fmt(s.mean),
            fmt(s.min),
            fmt(s.below),
          ]),
        ),
      ) +
      card(
        "Time by compartment",
        run.sourceRows
          ? "Residence times use the 50 map compartments. Cell paths and DO values use the original grid."
          : "Each point sums all visits to one compartment.",
        `<div id="dwell"></div><details class="gap"><summary>Show residence table</summary>
        ${table(
          ["Region", ...ids.map((id) => `Cell ${id} (s)`)],
          totals.map((t) => [t, ...dwell.map((d) => fmt(d.get(t) || 0, 4))]),
        )}</details>`,
      );
    const exposureLines = [
      trace("Cell exposure", run.profile, "time", "do"),
      trace("Lowest local DO", run.profile, "time", "minimum_DO_pct"),
    ];
    if (run.pfr) exposureLines.push(trace("Tank mean", run.profile, "time", "tank_DO_pct"));
    plot("cultureExposure", "Time (d)", "Dissolved oxygen (% air sat.)", exposureLines, run.day, 248);
    plot("tracks", "Time along reference path (s)", metricLabel(k), paths, null, 302);
    // Keep PFR and STR IDs distinct even when they share the same number.
    const nTank = run.rows.length;
    plot(
      "dwell",
      run.pfr ? `Compartment index (PFR stages start at ${nTank + 1})` : "STR compartment ID",
      "Residence (s)",
      dwell.map((d, i) => ({
        name: `Cell ${ids[i]}`,
        dots: true,
        points: totals.map((t) => [
          (t.startsWith("PFR") ? nTank : 0) + Number(t.split(" ")[1]),
          d.get(t) || 0,
        ]),
      })),
      run.pfr ? nTank + 0.5 : null,
      235,
    );
    $("visitKey").onchange = (e) => {
      visitKey = e.target.value;
      exposure();
      $("visitKey").focus({ preventScroll: true });
    };
    $("cell").onchange = (e) => {
      cell = e.target.value;
      exposure();
      $("cell").focus({ preventScroll: true });
    };
    $("visitsCsv").onclick = () => downloadRows("visits", groups.flat());
  }

  function compare() {
    const others = db.cases.filter((c) => c !== run);
    const other =
      others.find((c) => c.id === compareId) ||
      others.find((c) => c.condition === run.condition) ||
      others.find((c) => tauOf(c) === seconds) ||
      others[0];
    const k = compareKey,
      unit = names[k][1];
    const summary = db.cases.map((c) => {
      const s = stats(c.rows, k);
      return {
        reactor: c.reactor,
        culture_hour: elapsed(),
        case: c.label,
        compartments: c.rows.length,
        field: k,
        unit,
        min: s.min,
        mean: s.mean,
        max: s.max,
        DO_cutoff_pct: threshold,
        volume_below_pct: stats(c.sourceRows ?? c.rows, "do", threshold).below,
        residence_weighted_DO_pct: c.population.do,
        loop_outlet_DO_pct: c.pfr?.at(-1).do,
      };
    });
    const delta = stats(run.rows, k).mean - stats(other.rows, k).mean;
    view.innerHTML =
      card(
        "Tank distributions at " + elapsed() + " h",
        "Each curve shows the share of liquid at or below each value across 50 tank compartments.",
        `<div id="contrast"></div><div class="basis"><strong>Difference in means</strong> ${label(run)} minus ${label(other)} is ${precise(Math.abs(delta) < 1e-10 ? 0 : delta)} ${k === "do" || k === "gas" ? "percentage points" : unit}. Each tank uses its own liquid volume and grid.</div>`,
        `<div class="flex">${select(
          "compareCase",
          "Compare with",
          others.map((c) => [c.id, label(c)]),
          other.id,
        )}${variable("compareKey", compareFields, k)}</div>`,
      ) +
      card(
        "Culture trajectories",
        "Both curves use the same kinetic equations and parameters with each reactor’s own oxygen field.",
        `<div id="trends"></div><div class="basis" id="trendReadout"></div>`,
        `<div class="flex">${variable("trendKey", cultureFields, trendKey, cultureLabel)}<button id="trendCSV">${dlIcon}Trajectories CSV</button></div>`,
      ) +
      card(
        `Case summary · ${metricLabel(k)}`,
        `Min, mean and max describe the mapped compartments. Low DO is the share of tank volume below ${threshold}% on the original grid. Cell exposure includes the loop where present.`,
        '<div class="scroll"><table><thead><tr><th>Reactor and case</th><th>Min</th><th>Mean</th><th>Max</th><th>Low DO (vol %)</th><th>Cell exposure DO (%)</th><th>Loop outlet DO (%)</th></tr></thead><tbody>' +
          summary
            .map(
              (
                s,
                i,
              ) => `<tr class="${db.cases[i] === run ? "selected" : ""}"><td><button data-case="${i}">${esc(label(db.cases[i]))}</button></td>
        <td>${precise(s.min)}</td><td>${precise(s.mean)}</td><td>${precise(s.max)}</td><td>${fmt(s.volume_below_pct)}</td><td>${fmt(s.residence_weighted_DO_pct)}</td><td>${fmt(s.loop_outlet_DO_pct)}</td></tr>`,
            )
            .join("") +
          '</tbody></table></div><p class="gap">Ambr 250 uses a geometry proxy for a nominal 5 L model. Xcellerex has no loop and uses the original gas transfer field. Differences reflect these assumptions as well as the vessel geometry.</p>',
        '<button id="summary">Summary CSV</button>',
      );
    const pair = [run, other];
    plot(
      "trends",
      "Time (d)",
      cultureLabel(trendKey),
      pair.map((c) => trace(label(c), c.profile, "time", trendKey)),
      run.day,
      268,
    );
    $("trendReadout").textContent =
      stamp() +
      "   /   " +
      pair
        .map((c) => label(c) + "   " + precise(c.population[trendKey]) + " " + names[trendKey][1])
        .join("    |    ");
    $("trendKey").onchange = (e) => {
      trendKey = e.target.value;
      compare();
      $("trendKey").focus({ preventScroll: true });
    };
    $("trendCSV").onclick = () =>
      downloadRows(
        "trajectories",
        pair.flatMap((c) => c.profile.map((r) => ({ reactor: c.reactor, ...r }))),
      );
    $("summary").onclick = () => downloadRows("comparison", summary);
    for (const btn of view.querySelectorAll("[data-case]"))
      btn.onclick = () => {
        tab = "Overview";
        choose(db.cases[btn.dataset.case]);
        $("selectors").scrollIntoView({ block: "start" });
      };
    $("compareCase").onchange = (e) => {
      compareId = e.target.value;
      compare();
      $("compareCase").focus({ preventScroll: true });
    };
    $("compareKey").onchange = (e) => {
      compareKey = e.target.value;
      compare();
      $("compareKey").focus({ preventScroll: true });
    };
    plot(
      "contrast",
      metricLabel(k),
      "Cumulative volume (%)",
      [run, other].map((c) => {
        let cumulative = 0;
        const total = stats(c.rows, k).total;
        const sorted = c.rows.slice().sort((a, b) => a[k] - b[k]);
        const points = [[sorted[0][k], 0]];
        for (const r of sorted) {
          cumulative += r.volume;
          points.push([r[k], (100 * cumulative) / total]);
        }
        return { name: label(c), points, step: true };
      }),
      null,
      310,
    );
  }

  function glyco() {
    const header = "time_hr,G0F_pct,G1F_pct,G2F_pct,Man5_pct,Other_pct";
    const current = assay?.caseId === run.id ? assay : null;
    view.innerHTML =
      card(
        "Glycosylation measurements",
        "Measured data are kept separately for this case.",
        `<p>Import a measured CSV for <strong>${esc(run.reactor + " · " + run.label)}</strong>. Use increasing times in hours. The five percentages must sum to 100 ± 0.5 for each sample.</p>
       <pre>${header}</pre><div class="flex"><input aria-label="Measured glycoforms CSV" type="file" accept=".csv" id="assay"><button id="template">Download header</button></div>
       <p id="assayError" role="alert"></p><p class="gap">The file stays in this browser session. It is associated only with the selected case and does not change the model.</p>`,
      ) +
      (current
        ? card(
            "Imported measurements",
            current.filename,
            '<div id="glyPlot"></div>',
            '<div class="flex"><button id="assayCsv">CSV</button><button id="clear">Remove</button></div>',
          )
        : "");
    $("template").onclick = () => download("glycoform-header.csv", header + "\r\n", "text/csv");
    $("assay").onchange = async (e) => {
      const f = e.target.files[0],
        id = run.id;
      if (!f) return;
      try {
        check(f.size < 5_000_000, "Select a CSV under 5 MB.");
        const rows = ChoData.assay(await f.text());
        if (id === run.id && tab === "Glycosylation") {
          assay = { caseId: id, filename: f.name, rows };
          glyco();
        }
      } catch (err) {
        if ($("assayError")) $("assayError").textContent = `File rejected. ${err.message}`;
      }
    };
    if (current) {
      plot(
        "glyPlot",
        "Culture time (h)",
        "Abundance (%)",
        Object.keys(current.rows[0])
          .slice(1)
          .map((k) =>
            trace(k.replace("_pct", ""), current.rows, "time_hr", k, { dots: current.rows.length === 1 }),
          ),
      );
      $("assayCsv").onclick = () => downloadRows("glycoforms", current.rows);
      $("clear").onclick = () => {
        assay = null;
        glyco();
      };
    }
  }
  function download(name, body, type) {
    const link = document.createElement("a"),
      url = URL.createObjectURL(new Blob([body], { type }));
    link.download = name;
    link.href = url;
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  }
  const exportKeys = {
    id: "compartment_id",
    x: "x_m",
    y: "y_m",
    z: "z_m",
    volume: "liquid_volume_L",
    do: "DO_pct_air_saturation",
    o2: "oxygen_mg_L",
    kla: "kLa_per_h",
    residence: "mean_residence_s",
    gas: "gas_fraction_pct",
    epsilon: "epsilon_m2_s3",
    speed: "speed_m_s",
    ux: "Ux_m_s",
    uy: "Uy_m_s",
    uz: "Uz_m_s",
    our: "oxygen_uptake_mg_L_h",
    vcd: "vcd_million_cells_mL",
    glucose: "glucose_g_L",
    lactate: "lactate_g_L",
    titer: "titer_g_L",
    ammonia: "ammonia_g_L",
    glutamine: "glutamine_g_L",
    cell: "cell_id",
    start: "entry_s",
    end: "exit_s",
    fraction: "residence_fraction",
    elapsed: "STR_time_to_PFR_s",
    dwell: "PFR_residence_s",
    hypoxic: "hypoxic_time_s",
    predicted: "predicted_DO_pct",
    measured: "observed_DO_pct",
    growth_h: "specific_growth_per_h",
    net_h: "net_growth_per_h",
    producer: "producer_million_cells_mL",
    consumer: "consumer_million_cells_mL",
    inhibited: "inhibited_million_cells_mL",
  };
  function downloadRows(kind, rows) {
    if (!rows?.length) return;
    const keys = distinct(rows.flatMap((r) => Object.keys(r))),
      day = ["kinetics", "trajectories", "observations", "inferred-feed"].includes(kind);
    const unitNames = { ...exportKeys, time: day ? "culture_day" : "time_s" };
    if (day && (kind === "kinetics" || kind === "trajectories")) unitNames.do = "residence_weighted_DO_pct";
    if (kind === "visits") {
      keys.push("culture_hour");
      rows = rows.map((r) => ({ ...r, culture_hour: elapsed() }));
    }
    const safe = (v) => {
      if (v == null) return "";
      if (typeof v === "number") return String(v);
      let t = String(v);
      if (/^\s*[=+@-]/.test(t)) t = "'" + t;
      return '"' + t.replaceAll('"', '""') + '"';
    };
    const csv = [
      keys.map((k) => unitNames[k] || k).join(","),
      ...rows.map((r) => keys.map((k) => safe(r[k])).join(",")),
    ].join("\r\n");
    download(`${run.id}-${day ? "" : elapsed() + "h-"}${kind}.csv`, csv + "\r\n", "text/csv;charset=utf-8");
  }
  function zoneRows() {
    const low = new Map();
    for (const cell of run.sourceRows ?? run.rows) {
      const id = run.regionById?.get(cell.id) ?? cell.id;
      if (cell.do < threshold) low.set(id, (low.get(id) ?? 0) + cell.volume);
    }
    return run.rows.map((r) => ({
      ...r,
      culture_hour: elapsed(),
      DO_cutoff_pct: threshold,
      below_cutoff: r.do < threshold,
      volume_below_cutoff_L: low.get(r.id) ?? 0,
    }));
  }
  function exportsView() {
    const { rows, grid, pfr, sensors, tracks, releases, profile, sourceRows, regionById, ...meta } = run;
    const { visits, description } = ChoExposure.analyze(run, threshold);
    const tables = [
      ["compartments", "Tank compartments", zoneRows()],
      ["visits", "Cell visits", visits],
      ["kinetics", "Cell kinetics", kineticsFor(run)],
      ["inferred-feed", "Inferred feed", db.ref.fit.feed],
      ["observations", "Study observations", db.ref.observations.filter((r) => r.condition === refKey(run))],
      ["assay", "Measured glycoforms", assay?.caseId === run.id ? assay.rows : null],
    ].filter((t) => t[2]?.length);
    const metadata = {
      ...meta,
      units: Object.fromEntries(fields(rows).map((k) => [k, names[k][1]])),
      compartments: rows.length,
      source_cell_count: sourceRows?.length,
      DO_cutoff_pct: threshold,
      summary: Object.fromEntries(
        fields(rows).map((k) => {
          const { min, mean, max } = stats(rows, k);
          return [k, { min, volume_weighted_mean: mean, max }];
        }),
      ),
      liquid_volume_L: stats(rows).total,
      volume_below_cutoff_pct: stats(sourceRows ?? rows, "do", threshold).below,
      loop_outlet_DO_pct: pfr?.at(-1).do,
      cell_exposure: description,
      reference_sources: db.ref.sources,
      figure4_fitted_scales_g_L: db.ref.fit.scales,
      culture_hour: elapsed(),
      bulk_model: {
        ...ChoKinetics.model,
        operation: {
          ...ChoKinetics.model.operation,
          oxygen_mode: "local-compartment-residence",
          controlled_tank: !!run.pfr,
        },
      },
      rate_basis: "Residence-weighted local Monod rates at each RK4 stage",
      trigger_pct: ChoCulture.trigger,
      observation_reference: refKey(run),
    };
    const paramLabels = {
      track_seed: "Particle seed",
      release_y_index: "Release plane",
      gas_driver_mg_L: "Oxygen driver (mg/L)",
      PFR_volume_L: "PFR volume (L)",
      circulation_L_min: "Loop circulation (L/min)",
      PFR_stages: "PFR stages",
      fresh_feed_L_h: "Fresh feed (L/h)",
      air_saturation_mg_L: "Air saturation (mg/L)",
      native_CFD_volume_L: "Native CFD liquid volume (L)",
      oxygen_control: "Oxygen control",
      oxygen_availability_mg_L: "Oxygen uptake limit (mg/L)",
      qO2_pmol_cell_day: "Specific uptake (pmol O₂/cell/day)",
      hypoxic_threshold_mg_L: "Hypoxia threshold (mg/L)",
      integration_seconds: "Integration time (s)",
      CFD_nodes: "CFD nodes",
      bubble_diameter_mm: "Bubble diameter (mm)",
    };
    const sources = (list) =>
      `<ul class="sources">${list.map((p) => `<li><code>${esc(p)}</code></li>`).join("")}</ul>`;
    view.innerHTML =
      card(
        "Download results at " + elapsed() + " h",
        label(run) +
          ". The kinetics CSV spans all 14 days. Tank and visit files use the selected time. The summary includes the fitted ODE parameters.",
        `<div class="downloads">${tables.map(([kind, title]) => `<button data-save="${kind}">${dlIcon}${title}</button>`).join("")}
       <button id="metadata" class="primary">${dlIcon}Model summary (JSON)</button></div>
       <p class="gap">Study observations come from the original calibration. They are shared across geometries. The tank-only case uses the bypass reference for comparison.</p>`,
      ) +
      card(
        "Model and inputs",
        description,
        `<div class="gap">${table(
          ["Parameter", "Value"],
          Object.entries(run.settings)
            .filter(([, v]) => v != null)
            .map(([k, v]) => [paramLabels[k] ?? k, Number.isFinite(v) ? precise(v) : v]),
        )}</div>
          <details class="gap"><summary>Source files and study references</summary>
          ${sources([...run.source, ...db.ref.sources])}</details>
          ${sourceRows ? `<button class="gap" id="sourceCsv">${dlIcon}Original grid CSV (${sourceRows.length} cells)</button>` : ""}`,
      ) +
      card(
        "Tank statistics",
        "Statistics use the 50 mapped compartments. Means are weighted by liquid volume.",
        table(
          ["Variable", "Min", "Mean", "Max"],
          Object.entries(metadata.summary).map(([k, s]) => [
            metricLabel(k),
            precise(s.min),
            precise(s.volume_weighted_mean),
            precise(s.max),
          ]),
        ),
      );
    if (sourceRows)
      $("sourceCsv").onclick = () =>
        downloadRows(
          "source-cells",
          sourceRows.map(({ id, ...values }) => ({
            source_compartment_id: id,
            id: regionById.get(id),
            ...values,
            culture_hour: elapsed(),
            DO_cutoff_pct: threshold,
            below_cutoff: values.do < threshold,
          })),
        );
    $("metadata").onclick = () =>
      download(run.id + "-" + elapsed() + "h.json", JSON.stringify(metadata, null, 2), "application/json");
    for (const button of view.querySelectorAll("[data-save]"))
      button.onclick = () => {
        const [kind, , data] = tables.find((t) => t[0] === button.dataset.save);
        downloadRows(kind, data);
      };
  }

  function showData(result) {
    check(
      result.cases?.length,
      "No complete model cases found. Choose the Final folder containing outputs/. " +
        (result.warnings?.[0] || ""),
    );
    check(
      result.study === 2 &&
        result.cases.length === 9 &&
        result.cases.every((c) => c.culture?.profile.length === 113 && c.culture?.frames.length === 113),
      "This app needs the current nine-case dataset. Rebuild from the source project.",
    );
    ChoKinetics.configure(result.ref);
    originalCases = result.cases;
    // Older portable builds contain only the coarse Ambr grid.
    const ambr = result.cases.find((c) => c.reactor === "Ambr 250");
    const ambrMap = result.ambrMap ?? { ...ChoAmbrMap.partition(ambr.rows, ambr.grid), sources: [] };
    db = { ref: result.ref, warnings: result.warnings, ambrMap };
    run = null;
    setTime(112);
    assay = null;
    tab = "Overview";
    $("start").hidden = true;
    $("workspace").hidden = false;
    $("status").textContent = caseStatus();
    $("message").hidden = !db.warnings.length;
    $("message").innerHTML = db.warnings.length
      ? `<details><summary>${db.warnings.length} import warnings</summary>${db.warnings.map((w) => `<div>${esc(w)}</div>`).join("")}</details>`
      : "";
    choose(db.cases.find((c) => c.reactor === "UniVessel" && tauOf(c) === 80));
  }
  function empty(error) {
    if (db) {
      $("message").textContent = `${error} The previous dataset remains open.`;
      $("message").hidden = false;
      $("status").textContent = caseStatus();
    } else {
      $("status").textContent = "No cases loaded";
      $("startText").textContent =
        (error ? error + " " : "") +
        "Select the project’s Final folder to read saved results from outputs/ and matched study inputs. Files are read locally in your browser. No data is sent to a server.";
      $("browse").hidden = false;
    }
  }
  $("browse").onclick = $("open").onclick = () => $("folder").click();
  $("folder").onchange = async (event) => {
    const files = new Map();
    for (const file of event.target.files) {
      const p = file.webkitRelativePath.split("/").slice(1).join("/");
      if (ChoData.allowed(p)) files.set(p, file);
    }
    event.target.value = "";
    $("open").disabled = $("browse").disabled = true;
    $("status").textContent = "Checking exports…";
    try {
      showData(await ChoStudy.prepare(files, await ChoData.load(files)));
    } catch (e) {
      empty(e.message);
    } finally {
      $("open").disabled = $("browse").disabled = false;
    }
  };
  async function unpack(bytes) {
    // Some HTTP hosts decode .gz files before returning the response body.
    if (bytes[0] !== 0x1f || bytes[1] !== 0x8b) return bytes;
    const decoded = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"));
    return new Uint8Array(await new Response(decoded).arrayBuffer());
  }

  async function fetchShared() {
    const index = await fetch("./data/manifest.json?study=2&map=1", { cache: "no-cache" });
    check(index.ok, "The results index could not be loaded.");
    const info = await index.json();
    check(
      info.schema === 1 && /^[0-9a-f]{64}$/.test(info.sha256) && info.bytes > 0,
      "Invalid results index.",
    );
    $("startText").textContent =
      `Loading ${info.cases} cases for ${Object.keys(info.reactors).length} bioreactors…`;
    const response = await fetch("./data/results.json.gz?v=" + info.sha256);
    check(response.ok, "The result file could not be downloaded.");
    const reader = response.body.getReader();
    const chunks = [];
    const progress = $("loading");
    progress.max = info.bytes;
    progress.value = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      progress.value += value.byteLength;
    }
    $("startText").textContent = "Checking the downloaded results…";
    const raw = await unpack(new Uint8Array(await new Blob(chunks).arrayBuffer()));
    const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", raw));
    check(
      Array.from(hash, (x) => x.toString(16).padStart(2, "0")).join("") === info.sha256,
      "The results do not match the published version.",
    );
    const result = JSON.parse(new TextDecoder().decode(raw));
    check(
      result.cases.length === info.cases &&
        result.cases.reduce((n, c) => n + c.rows.length, 0) === info.compartments,
      "The result set is incomplete.",
    );
    return result;
  }

  async function start() {
    $("open").hidden = shared;
    $("retry").hidden = true;
    $("loading").hidden = !hosted;
    $("open").disabled = true;
    $("status").textContent = "Loading results…";
    try {
      if (hosted) showData(await fetchShared());
      else if (hasBundle) {
        const bytes = Uint8Array.from(atob(embedded), (ch) => ch.charCodeAt(0));
        showData(JSON.parse(new TextDecoder().decode(await unpack(bytes))));
      } else empty();
    } catch (e) {
      if (!shared) return empty(`Could not open the local build. ${e.message}`);
      $("start").hidden = false;
      $("workspace").hidden = true;
      $("loading").hidden = true;
      $("status").textContent = "Results unavailable";
      $("startText").textContent = `The shared results could not be opened. ${e.message}`;
      $("retry").hidden = false;
    } finally {
      $("open").disabled = false;
    }
  }
  $("retry").onclick = start;
  start();
})();
