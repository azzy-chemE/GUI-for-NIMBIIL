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
  const options = (pairs, selected) =>
    pairs
      .map(([v, t]) => `<option value="${esc(v)}"${v === selected ? " selected" : ""}>${esc(t)}</option>`)
      .join("");
  const select = (id, label, pairs, value) =>
    `<select id="${id}" aria-label="${esc(label)}">${options(pairs, value)}</select>`;
  const variable = (id, keys, val) =>
    select(
      id,
      "Variable",
      keys.map((k) => [k, metricLabel(k)]),
      val,
    );
  const control = (label, id, pairs, value) =>
    `<div><label for="${id}">${label}</label>${select(id, label, pairs, value)}</div>`;
  const metric = (name, value, unit, hint) =>
    `<div class="metric"><div class="name">${esc(name)}</div><div class="value">${esc(value)} <span class="unit">${esc(unit)}</span></div><div class="quiet">${esc(hint)}</div></div>`;
  const card = (name, detail, contents, tool = "") =>
    `<div class="card"><div class="toolbar"><div><h2>${esc(name)}</h2>${detail ? `<p>${esc(detail)}</p>` : ""}</div>${tool}</div>${contents}</div>`;
  const table = (headers, body) =>
    `<div class="scroll"><table><thead><tr>${headers.map((h) => `<th>${esc(h)}</th>`).join("")}</tr></thead><tbody>${body.map((row) => `<tr>${row.map((v) => `<td>${esc(v)}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`;
  const dlIcon =
    '<svg viewBox="0 0 22 22" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="M11 2v12m-5-5 5 5 5-5M3 14v5h16v-5" stroke-linejoin="round"/></svg>';
  const reactors = ["UniVessel", "Ambr 250", "Xcellerex 2000"];
  const icons = [
    "M7 7h16v15q-8 6-16 0z M5 7h20 M12 3h6v4h-6z M15 7v13m-4 0h8M10 7v8 M20 7v5M7 14h16",
    "M8 6h14v15l-3 4h-8l-3-4zM7 3h16v3H7z M11 6v6M15 6v16m-4-3 8 3 M8 13h14",
    "M5 10q0-5 10-5t10 5v11q-10 5-20 0z M5 10h20M5 20h20M9 23v4m12-4v4M15 2v16m-4-2 8 2M10 3v2m10-2v2",
  ];
  let db,
    run,
    tab = "Overview",
    key = "do",
    threshold = 10,
    assay = null,
    variableKey = "vcd",
    fitMode = "native",
    overlayCell = null;
  let focusId = null,
    profileKey = "do",
    compareId = null,
    scope = "family",
    compareKey = "do",
    visitKey = "do",
    sensor = 0.96;
  const view = $("view");
  // The hosted app reads only the version published alongside its assets.
  const embedded = $("bundle").textContent.trim();
  const hasBundle = embedded && !embedded.startsWith("<!--");
  const hosted = !hasBundle && ["http:", "https:"].includes(location.protocol);
  const shared = hosted || $("bundle").dataset.source === "shared";
  const caseStatus = () => `${db.cases.length} ${shared ? "shared" : "local"} cases`;
  const byId = (id) => db.cases.find((c) => c.id === id);
  const tauOf = (c) => Number(c.condition?.match(/^tau_(\d+)_s$/)?.[1]);
  const conditionName = (c) => (c.condition === "pfr_ref" ? "Bypass reference" : `${tauOf(c)} s PFR`);
  const refFor = (key) => (db.ref[key] || []).filter((r) => r.condition === run.condition);
  const calibrationFor = () => (db.ref.calibration || []).filter((r) => r.tau === tauOf(run));
  const peers = (reactor) => db.cases.filter((c) => c.reactor === reactor);
  function initial(cases) {
    return (
      cases.find((c) => c.id === "str-univessel-d5-n50-cfd-fields-tau_80_s") ||
      cases.find((c) => c.id === "xdr-38s-10m") ||
      cases.find((c) => c.day === 5 && tauOf(c) === 80) ||
      cases[0]
    );
  }
  function choose(next) {
    if (!next) return;
    run = next;
    focusId = null;
    compareId = null;
    overlayCell = null;
    if (!fields(run.rows).includes(key)) key = "do";
    if (!fields(run.pfr).includes(profileKey)) profileKey = "do";
    if (!fields(run.visits).includes(visitKey)) visitKey = "do";
    render();
  }
  function sidebar() {
    const group = peers(run.reactor);
    const titles = reactors
      .map((r, i) => {
        const n = peers(r).length;
        return n
          ? `<button class="reactor ${r === run.reactor ? "active" : ""}" aria-pressed="${r === run.reactor}" data-reactor="${i}">
        <svg viewBox="0 0 30 30" width="28" height="29" stroke="currentColor" stroke-width="1.55" fill="none" stroke-linejoin="round" stroke-linecap="round" aria-hidden="true"><path d="${icons[i]}"/></svg>
        <span>${r}</span><b>${n}</b></button>`
          : "";
      })
      .join("");
    const xdr = run.reactor === reactors[2],
      ambr = run.reactor === reactors[1];
    const groupKey = (c) => (xdr ? c.family : c.day);
    const sets = distinct(group.map(groupKey)).sort((a, b) => (xdr ? String(a).localeCompare(b) : a - b));
    const subset = group.filter((c) => groupKey(c) === groupKey(run));
    const labels = (c) =>
      xdr
        ? c.label.split(" · ").slice(1).join(" · ")
        : ambr
          ? c.pfr
            ? `${tauOf(c)} s`
            : "Bypass (12 s)"
          : `${c.rows.length} · ${c.label.split(" · ").slice(3).join(" · ")}${distinct(subset.map((r) => r.condition)).length > 1 ? " · " + conditionName(c) : ""}`;
    $("sidebar").innerHTML = `<div class="eyebrow">Bioreactor</div><div class="reactors">${titles}</div>
      <hr><div class="eyebrow">Saved conditions</div><div class="controls">
      ${control(
        xdr ? "CFD snapshot" : "Culture day",
        "set",
        sets.map((s) => [s, xdr ? s : `Day ${s}`]),
        groupKey(run),
      )}
      ${control(
        xdr ? "Model case" : ambr ? "Loop residence" : "STR partition",
        "case",
        subset.map((c) => [c.id, labels(c)]),
        run.id,
      )}
      </div>
      <div class="basis"><h3>${ambr ? "Geometry proxy" : run.id.endsWith("-ode") ? "Integrated endpoint" : run.family === "38 s" ? "Fixed flow field" : "Model basis"}</h3>
      <p>${esc(ambr ? run.notes[0] : run.description)}</p></div>
      <div class="quiet">${esc(ambr ? run.description : run.notes[0])}</div>
      <hr><div class="eyebrow">Data source</div>
      <div class="quiet">${shared ? "Published model results" : "Local model exports"}<br>${db.cases.length} cases across ${distinct(db.cases.map((c) => c.reactor)).length} reactors</div>
      <div class="downloads"><button id="provenance">Sources & commands</button>${shared ? "" : '<button id="newRun">Prepare model run</button>'}</div>`;
    for (const el of document.querySelectorAll("[data-reactor]"))
      el.onclick = () => choose(initial(peers(reactors[el.dataset.reactor])));
    $("set").onchange = (e) => {
      const next = group.filter((c) => String(groupKey(c)) === e.target.value);
      choose(
        next.find((c) => !xdr && c.condition === run.condition && c.rows.length === run.rows.length) ||
          initial(next),
      );
    };
    $("case").onchange = (e) => choose(byId(e.target.value));
    $("provenance").onclick = () => go("Export");
    if ($("newRun")) $("newRun").onclick = () => go("Prepare run");
  }
  function go(name) {
    tab = name;
    render();
  }
  function render() {
    sidebar();
    const tabs = { Overview: overview };
    if (run.pfr) tabs["PFR profile"] = profile;
    if (run.history) tabs["Oxygen history"] = historyPlot;
    if (run.family === "38 s" && db.network) tabs["Oxygen sensitivity"] = sensitivity;
    if (run.condition && refFor("profiles").length) tabs["Cell kinetics"] = kinetics;
    if (run.visits || run.passes) tabs["Cell exposure"] = exposure;
    tabs["Compare"] = compare;
    tabs["Glycosylation"] = glyco;
    tabs["Export"] = exportsView;
    if (tab === "Prepare run") tabs[tab] = prepare;
    if (!tabs[tab]) tab = "Overview";
    $("heading").innerHTML =
      `<div class="titleRow"><div><div class="eyebrow accent">CHO culture &nbsp; / &nbsp; ${run.pfr ? "STR + PFR" : run.family === "Bypass" ? "Bypass" : "Stirred tank"}</div>
      <h1>${esc(run.reactor)}</h1><p>${esc(run.label)}</p></div><div class="flex">
      <button id="print">Print / PDF</button><button class="primary" id="get">${dlIcon}Export data</button></div></div>`;
    $("print").onclick = () => window.print();
    $("get").onclick = () => go("Export");
    $("tabs").innerHTML = Object.keys(tabs)
      .map((t) => `<button aria-current="${tab === t}">${t}</button>`)
      .join("");
    for (const b of $("tabs").children) b.onclick = () => go(b.textContent);
    const active = $("tabs").querySelector("[aria-current=true]");
    if (
      active.offsetLeft + active.offsetWidth > $("tabs").getBoundingClientRect().right ||
      active.getBoundingClientRect().left < $("tabs").getBoundingClientRect().left
    )
      $("tabs").scrollLeft += active.getBoundingClientRect().left - $("tabs").getBoundingClientRect().left;
    tabs[tab]();
  }
  function distribution(rows, k, s) {
    const count = s.max === s.min ? 1 : 12,
      width = (s.max - s.min) / count;
    const bins = Array(count).fill(0);
    for (const r of rows)
      bins[width ? Math.min(count - 1, Math.floor((r[k] - s.min) / width)) : 0] += (100 * r.volume) / s.total;
    const top = Math.max(...bins);
    return `<div class="bounds"><span>Largest interval</span><strong>${fmt(top, 1)}% of volume</strong></div><div class="bars" role="group" aria-label="Liquid volume by interval">${bins
      .map((n, i) => {
        const tip = `${precise(s.min + i * width)} – ${precise(s.min + (i + 1) * width)} ${names[k][1]}\n${fmt(n)}% of liquid volume`;
        return `<div class="bar" style="height:${(100 * n) / top}%" tabindex="0" data-tip="${esc(tip)}" aria-label="${esc(tip)}"></div>`;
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
    const end = run.pfr?.at(-1),
      density = stats(rows, "vcd");
    const fieldsHere = fields(rows);
    view.innerHTML = `<div class="metrics">
      ${metric("Mean DO", fmt(d.mean), "%", `Range ${fmt(d.min)} – ${fmt(d.max)}%`)}
      ${metric("Mean kLa", fmt(k?.mean), "h⁻¹", "Liquid-volume weighted")}
      ${metric("STR liquid volume", fmt(d.total, d.total > 100 ? 1 : 3), "L", `${rows.length.toLocaleString("en-US")} compartments`)}
      ${
        end
          ? metric("PFR outlet DO", fmt(end.do), "%", `${fmt(run.pfr[0].do - end.do)} pp decline`)
          : metric(
              run.family === "38 s" ? "Cell loading" : "Viable cell density",
              fmt(density?.mean),
              "10⁶/mL",
              run.family === "38 s" ? "Specified input" : "Tank mean",
            )
      }
      </div>
      <div class="grid">
        ${card(
          "Compartment map",
          "Select a compartment to inspect its values.",
          '<div id="sections"></div><div class="picked" id="picked" aria-live="polite"></div>',
          variable("variable", fieldsHere, key),
        )}
        ${card(
          "Volume distribution",
          names[key][0] + " · STR liquid volume per interval",
          `${distribution(rows, key, s)}
          <div class="fieldrow"><span>Volume-weighted mean</span><strong>${precise(s.mean)} ${names[key][1]}</strong></div>
          <div class="rule"></div><h3>Low-oxygen zones</h3>
          <div class="fieldrow"><label for="limit">DO below (% air sat.)</label><input id="limit" type="number" min="0" step="any" value="${threshold}"></div>
          <div id="below"></div><p class="quiet">Changing the cutoff reclassifies saved compartments. The model solution stays fixed.</p>`,
        )}
      </div>
      ${run.reactor === "Ambr 250" ? '<div class="notice warn">The Ambr 250 flow field is a geometry proxy. The liquid inventory represents the modeled 5 L study.</div>' : ""}
      <div class="card"><div class="toolbar"><div><h2>Compartment values</h2><p>Full STR inventory · ${esc(metricLabel(key))}</p></div><div class="flex">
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
        <button id="csv">${dlIcon}CSV</button></div></div><div id="values"></div><div class="fieldrow" id="pager"></div></div>`;
    function pick(r) {
      focusId = r.id;
      $("picked").innerHTML =
        `<strong>STR ${r.id}</strong> &nbsp; · &nbsp; ${esc(names[key][0])} ${precise(r[key])} ${names[key][1]} &nbsp; · &nbsp; ${precise(r.volume)} L<br>Centroid (m) &nbsp; ${["x", "y", "z"].map((k) => `${k} ${fmt(r[k], 4)}`).join(" &nbsp; ")}`;
    }
    pick(rows.find((r) => r.id === focusId) || rows.reduce((a, b) => (a[key] <= b[key] ? a : b)));
    showSections($("sections"), run, key, { label: names[key][0], unit: names[key][1], onPick: pick });
    function zones() {
      const z = stats(rows, "do", threshold),
        n = rows.filter((r) => r.do < threshold).length;
      $("below").innerHTML =
        `<div class="value">${fmt(z.below)}<span class="unit">% of STR volume</span></div><div class="fieldrow"><span>${n.toLocaleString("en-US")} compartments</span><strong>${fmt((z.total * z.below) / 100, 3)} L</strong></div>`;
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
    };
    $("csv").onclick = () => downloadRows("compartments", zoneRows());
    let page = 0;
    const sorted = rows.slice();
    function pageTable() {
      const cols = distinct(["id", key, "do", "kla", "gas", "residence", "speed", "vcd", "volume"]).filter(
        (k) => k in rows[0],
      );
      $("values").innerHTML = table(
        cols.map((k) => (k === "id" ? "STR" : metricLabel(k))),
        sorted.slice(page * 15, page * 15 + 15).map((r) => cols.map((k) => precise(r[k]))),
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
  function profile() {
    const p = run.pfr,
      last = p.at(-1),
      k = profileKey,
      sensorData = run.sensors || [];
    const delta = last[k] - p[0][k];
    view.innerHTML = `<div class="metrics">
      ${metric("Inlet", precise(p[0][k]), names[k][1], "STR withdrawal")}
      ${metric("Outlet", precise(last[k]), names[k][1], "Final PFR stage")}
      ${metric("Outlet − inlet", precise(delta), k === "do" ? "pp" : names[k][1], "Across the PFR")}
      ${metric("Residence time", fmt(last.time, 0), "s", `${p.length - 1} mixed stages`)}</div>
      ${card(
        "Axial profile",
        "The horizontal coordinate follows the liquid through the loop.",
        '<div id="axial"></div>',
        variable("profileKey", fields(p), k),
      )}
      ${
        sensorData.length
          ? card(
              "Predicted sensor values",
              "Model values at the four sampling ports.",
              table(
                [
                  "Loop position",
                  "Residence (s)",
                  "DO (%)",
                  "O₂ (mg/L)",
                  "VCD (10⁶/mL)",
                  "Glucose (g/L)",
                  "Lactate (g/L)",
                ],
                sensorData.map((r) => [
                  fmt(r.fraction * 100, 0) + "%",
                  fmt(r.time, 1),
                  fmt(r.do, 3),
                  fmt(r.o2, 4),
                  fmt(r.vcd, 5),
                  fmt(r.glucose, 5),
                  fmt(r.lactate, 5),
                ]),
              ),
            )
          : ""
      }`;
    const s = [trace("Model stages", p, "time", k)];
    if (sensorData.length) s.push(trace("Model at sensor positions", sensorData, "time", k, { dots: true }));
    plot("axial", "Residence time (s)", metricLabel(k), s);
    $("profileKey").onchange = (e) => {
      profileKey = e.target.value;
      profile();
    };
  }
  function historyPlot() {
    const p = run.history,
      end = p.at(-1);
    view.innerHTML = card(
      "Tank oxygen over time",
      "Simulated transient on a single, fixed CFD field.",
      `<div id="history"></div><div class="notice">At ${fmt(end.time, 0)} s the volume-weighted mean is <strong>${fmt(end.mean)}%</strong> air saturation. ${esc(run.description)}</div>`,
    );
    plot(
      "history",
      "Elapsed time (s)",
      "DO (% air sat.)",
      ["mean", "min", "max"].map((k, i) => trace(["Mean", "Minimum", "Maximum"][i], p, "time", k)),
      run.id === "xdr-38s-0m" ? 120 : null,
    );
  }
  function kinetics() {
    const k = variableKey,
      refs = refFor("profiles"),
      measured = refFor("observations").filter((r) => r.state === k);
    const scale = db.ref.fit?.scales?.[k],
      isNorm = measured[0]?.normalized;
    const overlay = Boolean(measured.length && (!isNorm || (fitMode === "scaled" && scale)));
    const cal = calibrationFor(),
      held = db.ref.score?.find((r) => r.tau === tauOf(run));
    const fitted = cal.filter((r) => r.included);
    const error = fitted.length
      ? Math.sqrt(fitted.reduce((a, r) => a + (r.measured - r.predicted) ** 2, 0) / fitted.length)
      : null;
    const feed = db.ref.fit?.feed;
    const scaleSwitch =
      isNorm && scale
        ? select(
            "units",
            "Units",
            [
              ["native", "Model in g/L"],
              ["scaled", "Normalized overlay"],
            ],
            fitMode,
          )
        : "";
    view.innerHTML =
      card(
        "Fitted culture trajectory",
        `${conditionName(run)} · Shared reference fit, independent of the CFD partition.`,
        `<div id="kineticPlot"></div><div class="notice">${
          overlay
            ? isNorm
              ? `The model is divided by its fitted scale of ${precise(scale)} g/L. Observations are normalized in the source.`
              : "Points are digitized observations used in the Figure 4 fit."
            : k === "glutamine"
              ? "The source reports glutamate. Glutamine is an unmeasured prediction."
              : isNorm && scale
                ? "Choose Normalized overlay to compare with digitized Figure 4 data."
                : "No matching absolute observations are available."
        }
      The vertical guide marks the selected culture day. This fit does not establish independent validation.</div>`,
        `<div class="flex">${variable("kineticKey", fields(refs), k)}${scaleSwitch}</div>`,
      ) +
      (cal.length
        ? card(
            "Oxygen calibration",
            "Figure 2 · Analytical model fit across culture days, separate from the spatial prediction.",
            `<div id="cal"></div><div class="rule"></div><div class="flex">
          <span>All ports · fit RMSE <strong>${fmt(error)} pp</strong> (n = ${fitted.length})</span>
          ${held ? `<span> &nbsp; Held-out residence RMSE <strong>${fmt(held.rmse)} pp</strong> (n = ${held.n})</span>` : ""}</div>
        <p>Errors use oxygen percentage points. ${cal.filter((r) => r.censored).length} records are flagged near zero across the ports. ${db.ref.status?.validated ? "" : "The saved fit does not validate the constant-uptake assumption."}</p>`,
            select(
              "sensor",
              "PFR sensor",
              distinct(cal.map((r) => r.fraction))
                .sort((a, b) => a - b)
                .map((f) => [f, `${fmt(100 * f, 0)}% along PFR`]),
              sensor,
            ),
          )
        : "") +
      (feed?.length
        ? card(
            "Inferred feed concentrations",
            "Fitted effective concentrations. The experimental recipe was unavailable.",
            '<div id="feed"></div>',
          )
        : "");
    const s = [
      { name: "Fitted model", points: refs.map((r) => [r.time, r[k] / (overlay && isNorm ? scale : 1)]) },
    ];
    if (overlay) s.push(trace("Digitized Figure 4", measured, "time", "value", { dots: true }));
    plot(
      "kineticPlot",
      "Culture day",
      overlay && isNorm ? names[k][0] + " (normalized)" : metricLabel(k),
      s,
      run.day,
    );
    $("kineticKey").onchange = (e) => {
      variableKey = e.target.value;
      kinetics();
    };
    if ($("units"))
      $("units").onchange = (e) => {
        fitMode = e.target.value;
        kinetics();
      };
    if (cal.length) {
      const port = cal.filter((r) => r.fraction === Number($("sensor").value));
      plot(
        "cal",
        "Culture day",
        "DO (% air sat.)",
        [
          trace("Analytical fit", port, "time", "predicted"),
          trace("Digitized Figure 2", port, "time", "measured", { dots: true }),
        ],
        run.day,
      );
      $("sensor").onchange = (e) => {
        sensor = Number(e.target.value);
        kinetics();
      };
    }
    if (feed?.length)
      plot(
        "feed",
        "Culture day",
        "Feed (g/L)",
        [trace("Glucose", feed, "time", "glucose"), trace("Glutamine", feed, "time", "glutamine")],
        run.day,
        230,
      );
  }
  function exposure() {
    if (run.passes) {
      const done = run.passes.filter((r) => r.status === "completed");
      const mean = (key) => (done.length ? done.reduce((s, r) => s + r[key], 0) / done.length : null);
      view.innerHTML =
        `<div class="metrics">
        ${metric("Tracked parcels", run.passes.length, "", "Simulated passes")}
        ${metric("Completed", done.length, "", `${run.passes.length - done.length} censored`)}
        ${metric("Mean PFR time", fmt(mean("dwell")), "s", "Completed passes")}
        ${metric("Mean hypoxic time", fmt(mean("hypoxic")), "s", "Completed passes")}
        </div>` +
        card(
          "Residence and exposure",
          "Each point represents one completed pass. Censored passes remain in the CSV.",
          `<div id="pass"></div><p>Hypoxic time uses the saved model criterion.${run.settings.hypoxic_threshold_mg_L != null ? " Threshold " + precise(run.settings.hypoxic_threshold_mg_L) + " mg/L." : ""} The cutoff on Overview only filters tank compartments.</p>`,
          '<button id="passCsv">Passes CSV</button>',
        );
      plot("pass", "PFR residence (s)", "Hypoxic time (s)", [
        trace("Completed passes", done, "dwell", "hypoxic", { dots: true }),
      ]);
      $("passCsv").onclick = () => downloadRows("passes", run.passes);
      return;
    }
    const ids = distinct(run.visits.map((r) => r.cell)),
      k = visitKey;
    const groups = ids.map((id) => run.visits.filter((v) => v.cell === id));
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
        "Cell histories",
        run.id.endsWith("-ode")
          ? "Simulated PFR entrants only · ODE endpoint concentrations."
          : "Matched paths through the steady oxygen field.",
        '<div id="tracks"></div>',
        variable("visitKey", fields(run.visits), k),
      ) +
      card(
        "Residence by compartment",
        "Time in each region includes all visits within the tracked interval.",
        `<div id="dwell"></div><div class="gap">${table(
          ["Cell", "Visits", "Total (s)", "STR (s)", "PFR (s)", "Mean DO (%)", "Minimum DO (%)"],
          groups.map((g, i) => {
            const time = (region) =>
              g.reduce((sum, v) => sum + (!region || region === v.region ? v.end - v.start : 0), 0);
            return [
              ids[i],
              g.length,
              fmt(time()),
              fmt(time("STR")),
              fmt(time("PFR")),
              fmt(g.reduce((sum, v) => sum + (v.end - v.start) * v.do, 0) / time()),
              fmt(Math.min(...g.map((v) => v.do))),
            ];
          }),
        )}</div><details class="gap"><summary>Time in each compartment</summary>
        ${table(
          ["Region", ...ids.map((id) => `Cell ${id} (s)`)],
          totals.map((t) => [t, ...dwell.map((d) => fmt(d.get(t) || 0, 4))]),
        )}</details>`,
        '<button id="visitsCsv">Visits CSV</button>',
      );
    plot("tracks", "Elapsed time (s)", metricLabel(k), paths);
    // Keep PFR and STR IDs distinct even when they share the same number.
    const nTank = run.rows.length;
    plot(
      "dwell",
      run.pfr ? `Compartment index (PFR stages start at ${nTank + 1})` : "STR compartment ID",
      "Residence (s)",
      dwell.map((d, i) => ({
        name: `Cell ${ids[i]}`,
        dots: true,
        points: totals.map((t) => [(t.startsWith("PFR") ? nTank : 0) + Number(t.split(" ")[1]), d.get(t) || 0]),
      })),
      run.pfr ? nTank + 0.5 : null,
      235,
    );
    $("visitKey").onchange = (e) => {
      visitKey = e.target.value;
      exposure();
    };
    $("visitsCsv").onclick = () => downloadRows("visits", run.visits);
  }

  function compare() {
    const same = peers(run.reactor).filter((c) =>
      run.reactor === "Xcellerex 2000" ? c.family === run.family : c.day === run.day,
    );
    const items = scope === "family" ? same : scope === "reactor" ? peers(run.reactor) : db.cases;
    const other = items.filter((c) => c.id !== run.id);
    const b =
      other.find((c) => c.id === compareId) ||
      other.find((c) => c.id === run.id + "-ode") ||
      other.find((c) => c.id + "-ode" === run.id) ||
      other[0];
    const common = fields(run.rows).filter((k) => k !== "volume" && fields(b?.rows).includes(k));
    if (!common.includes(compareKey)) compareKey = "do";
    const k = compareKey;
    const summary = items.map((c) => {
      const s = stats(c.rows, k, threshold);
      return {
        reactor: c.reactor,
        case: c.label,
        compartments: c.rows.length,
        field: k,
        unit: names[k][1],
        min: s?.min,
        mean: s?.mean,
        max: s?.max,
        DO_cutoff_pct: threshold,
        volume_below_pct: stats(c.rows, "do", threshold).below,
        pfr_outlet_DO_pct: c.pfr?.at(-1).do,
      };
    });
    const buttons = select(
      "scope",
      "Comparison group",
      [
        ["family", "Same day or CFD snapshot"],
        ["reactor", "All runs for this reactor"],
        ["all", "All reactors"],
      ],
      scope,
    );
    const a = summary[items.indexOf(run)],
      z = b && summary[items.indexOf(b)];
    let graph = null,
      matched = false;
    const label = (c) => `${c.reactor} · ${c.label}`;
    if (b) {
      if (run.visits && b.visits && run.family === "38 s" && run.visits.length === b.visits.length && k === "do") {
        matched = run.visits.every((v, i) => ["cell", "id", "start", "end"].every((f) => b.visits[i][f] === v[f]));
        if (matched) graph = "Matched cell paths";
      }
      if (!graph && run.pfr && b.pfr && fields(run.pfr).includes(k) && fields(b.pfr).includes(k))
        graph = "PFR profiles";
      else if (!graph) graph = "Cumulative liquid volume";
    }
    const cells = matched ? distinct(run.visits.map((r) => r.cell)) : [];
    if (!cells.includes(overlayCell)) overlayCell = cells[0];
    view.innerHTML =
      card(
        "Compare saved runs",
        "Each row uses its own tank volume and CFD mesh.",
        (b
          ? `<div class="fieldrow"><label for="compareCase">Compare with</label>${select(
              "compareCase",
              "Compare with",
              other.map((c) => [c.id, label(c)]),
              b.id,
            )}</div>
      <div class="fieldrow"><label for="compareKey">Shared variable</label>${variable("compareKey", common, k)}</div>
      <div class="notice">The selected mean is <strong>${precise(a.mean)} ${names[k][1]}</strong>. The comparison mean is <strong>${precise(z.mean)} ${names[k][1]}</strong>. The difference is <strong>${precise(Math.abs(a.mean - z.mean) < 1e-10 ? 0 : a.mean - z.mean)} ${k === "do" || k === "gas" ? "pp" : names[k][1]}</strong>.</div>`
          : "<p>No other case matches this filter. Widen the comparison group to include more cases.</p>") +
          '<p class="gap">Check the operating conditions, time basis and model assumptions before interpreting differences. A dash indicates an unavailable field.</p>',
        buttons,
      ) +
      (graph
        ? card(
            graph,
            matched
              ? "The selected cell follows identical compartment visits and times in both cases."
              : graph === "PFR profiles"
                ? "Time is expressed as a fraction of the total loop residence."
                : "Volume fraction at or below each value in the saved STR.",
            '<div id="contrast"></div>',
            matched
              ? select(
                  "comparisonCell",
                  "Cell",
                  cells.map((i) => [i, `Cell ${i}`]),
                  overlayCell,
                )
              : "",
          )
        : "") +
      card(
        `Case summary · ${metricLabel(k)}`,
        `Low DO uses the current ${threshold}% cutoff. Select a row to inspect that case.`,
        '<div class="scroll"><table><thead><tr><th>Reactor and case</th><th>Min</th><th>Mean</th><th>Max</th><th>Low DO (vol %)</th><th>Outlet DO (%)</th></tr></thead><tbody>' +
          summary
            .map(
              (
                s,
                i,
              ) => `<tr class="${items[i] === run ? "selected" : ""}"><td><button data-case="${i}">${esc(label(items[i]))}</button></td>
          <td>${precise(s.min)}</td><td>${precise(s.mean)}</td><td>${precise(s.max)}</td><td>${fmt(s.volume_below_pct)}</td><td>${fmt(s.pfr_outlet_DO_pct)}</td></tr>`,
            )
            .join("") +
          "</tbody></table></div>",
        '<button id="summary">Summary CSV</button>',
      );
    $("scope").onchange = (e) => {
      scope = e.target.value;
      compareId = null;
      compare();
    };
    $("summary").onclick = () => downloadRows("comparison", summary);
    for (const btn of view.querySelectorAll("[data-case]"))
      btn.onclick = () => {
        choose(items[btn.dataset.case]);
        go("Overview");
      };
    if (!b) return;
    $("compareCase").onchange = (e) => {
      compareId = e.target.value;
      compare();
    };
    $("compareKey").onchange = (e) => {
      compareKey = e.target.value;
      compare();
    };
    if (matched) {
      plot(
        "contrast",
        "Elapsed time (s)",
        metricLabel(k),
        [run, b].map((c) => {
          const visits = c.visits.filter((v) => v.cell === overlayCell);
          return {
            name: c.label,
            step: true,
            points: [...visits.map((v) => [v.start, v.do]), [visits.at(-1).end, visits.at(-1).do]],
          };
        }),
      );
      $("comparisonCell").onchange = (e) => {
        overlayCell = +e.target.value;
        compare();
      };
    } else if (graph === "PFR profiles") {
      plot(
        "contrast",
        "Loop residence fraction",
        metricLabel(k),
        [run, b].map((c) => trace(label(c), c.pfr, "fraction", k)),
      );
    } else {
      plot(
        "contrast",
        metricLabel(k),
        "Cumulative volume (%)",
        [run, b].map((c) => {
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
      );
    }
  }
  function glyco() {
    const header = "time_hr,G0F_pct,G1F_pct,G2F_pct,Man5_pct,Other_pct";
    const current = assay?.caseId === run.id ? assay : null;
    view.innerHTML =
      card(
        "Glycosylation measurements",
        "No glycoform profile was supplied with this model case.",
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
    tau: "residence_time_s",
  };
  function downloadRows(kind, rows) {
    if (!rows?.length) return;
    const keys = Object.keys(rows[0]),
      day = ["fit", "observations", "calibration", "inferred-feed"].includes(kind);
    const unitNames = { ...exportKeys, time: day ? "culture_day" : "time_s" };
    if (kind === "history")
      Object.assign(unitNames, { mean: "mean_DO_pct", min: "min_DO_pct", max: "max_DO_pct" });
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
    download(`${run.id}-${kind}.csv`, csv + "\r\n", "text/csv;charset=utf-8");
  }
  const zoneRows = () => run.rows.map((r) => ({ ...r, DO_cutoff_pct: threshold, below_cutoff: r.do < threshold }));
  function exportsView() {
    const { rows, grid, pfr, sensors, visits, passes, history, ...meta } = run;
    const tables = [
      ["compartments", "STR compartments", rows],
      ["pfr", "PFR profile", pfr],
      ["sensors", "Predicted sensors", sensors],
      ["passes", "Particle passes", passes],
      ["visits", "Cell visits", visits],
      ["history", "Oxygen history", history],
      ["fit", "Fitted trajectory", refFor("profiles")],
      ["observations", "Figure 4 observations", refFor("observations")],
      ["calibration", "Figure 2 calibration", calibrationFor()],
      ["inferred-feed", "Inferred feed", run.condition && db.ref.fit?.feed],
      ["assay", "Measured glycoforms", assay?.caseId === run.id ? assay.rows : null],
    ].filter((t) => t[2]?.length);
    const unitList = Object.fromEntries(fields(rows).map((k) => [k, names[k][1]]));
    const metadata = {
      ...meta,
      units: unitList,
      compartments: rows.length,
      DO_cutoff_pct: threshold,
      summary: Object.fromEntries(
        fields(rows).map((k) => {
          const { min, mean, max } = stats(rows, k);
          return [k, { min, volume_weighted_mean: mean, max }];
        }),
      ),
      liquid_volume_L: stats(rows).total,
      volume_below_cutoff_pct: stats(rows, "do", threshold).below,
      reference_sources: run.condition ? db.ref.sources : [],
      sensitivity_sources: run.family === "38 s" ? db.network?.source : undefined,
      figure4_fitted_scales_g_L: run.condition ? db.ref.fit?.scales : undefined,
    };
    const paramLabels = {
      PFR_volume_L: "PFR volume (L)",
      circulation_L_min: "Loop circulation (L/min)",
      PFR_stages: "PFR stages",
      fresh_feed_L_h: "Fresh feed (L/h)",
      air_saturation_mg_L: "Air saturation (mg/L)",
      native_CFD_volume_L: "Native CFD liquid volume (L)",
      oxygen_control: "Oxygen control",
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
        "Download results",
        "Full precision CSVs for the selected case. The STR file includes the current oxygen cutoff.",
        `<div class="downloads">${tables.map(([kind, title]) => `<button data-save="${kind}">${dlIcon}${esc(title)}</button>`).join("")}</div>
       <div class="rule"></div><div class="flex"><button class="primary" id="metadata">Run summary · JSON</button>
       <button id="report">Print summary / PDF</button></div>`,
      ) +
      card(
        "Model and inputs",
        shared
          ? "The source filenames below document how these results were generated. The data are already loaded."
          : "Paths are relative to the research project’s Final folder.",
        `<p>${esc(run.description)}</p>${run.notes.map((n) => `<p>${esc(n)}</p>`).join("")}
        <div class="gap">${table(
          ["Recorded parameter", "Value"],
          Object.entries(run.settings || {})
            .filter(([, v]) => v != null)
            .map(([k, v]) => [paramLabels[k] ?? k, Number.isFinite(v) ? precise(v) : v]),
        )}</div>
        <h3 class="gap">CFD input</h3><pre>${esc(run.reactor === "UniVessel" ? "data/Univessel" : run.reactor === "Ambr 250" ? "data/AMBR250/Case1 · OpenFOAM time 5" : run.family === "38 s" ? "../data/XL2000/38SecondsSparging_XDR2000" : "../data/XL2000/VoFAfterSparging5Minutes")}</pre>
        ${run.command ? `<h3 class="gap">Reproduce the model case</h3><p>Run from Final with the model dependencies installed. Existing outputs at the model’s destination may be replaced.</p><pre>${esc(run.command)}</pre>` : ""}
        <h3 class="gap">Result files</h3>${sources(run.source)}
        ${run.condition ? `<details class="gap"><summary>Shared study references</summary>${sources(db.ref.sources)}</details>` : ""}
        ${run.family === "38 s" && db.network ? `<details class="gap"><summary>Oxygen sensitivity inputs</summary>${sources(db.network.source)}</details>` : ""}`,
      ) +
      card(
        "Summary statistics",
        "Tank means are weighted by modeled liquid volume.",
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
    $("metadata").onclick = () =>
      download(run.id + ".json", JSON.stringify(metadata, null, 2), "application/json");
    $("report").onclick = () => window.print();
    for (const button of view.querySelectorAll("[data-save]"))
      button.onclick = () => {
        const [kind, , data] = tables.find((t) => t[0] === button.dataset.save);
        downloadRows(kind, kind === "compartments" ? zoneRows() : data);
      };
  }
  function showData(result) {
    check(
      result.cases?.length,
      "No complete model cases found. Choose the Final folder containing outputs/. " +
        (result.warnings?.[0] || ""),
    );
    db = result;
    assay = null;
    tab = "Overview";
    $("start").hidden = true;
    $("workspace").hidden = false;
    $("status").textContent = caseStatus();
    $("message").hidden = !db.warnings.length;
    $("message").innerHTML = db.warnings.length
      ? `<details><summary>${db.warnings.length} import warnings</summary>${db.warnings.map((w) => `<div>${esc(w)}</div>`).join("")}</details>`
      : "";
    choose(initial(db.cases));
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
      showData(await ChoData.load(files));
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
    const index = await fetch("./data/manifest.json", { cache: "no-cache" });
    check(index.ok, "The results index could not be loaded.");
    const info = await index.json();
    check(info.schema === 1 && /^[0-9a-f]{64}$/.test(info.sha256) && info.bytes > 0, "Invalid results index.");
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

  function sensitivity() {
    const net = db.network;
    view.innerHTML =
      card(
        "Oxygen sensitivity",
        "New steady-state calculations on the 38 s CFD partition. The saved case stays unchanged.",
        `<div class="grid equal">${[
          ["density", "Cell density (10⁶ cells/mL)", 0, 20, run.rows[0].vcd],
          ["transfer", "Mean kLa (h⁻¹)", 2, net.mean, stats(run.rows, "kla").mean],
        ]
          .map(
            ([id, title, min, max, v]) =>
              `<div><div class="fieldrow"><label for="${id}">${title}</label><input type="number" id="${id}" min="${min}" max="${max}" step="any" value="${Math.min(max, Math.max(min, v))}"></div>
        <input aria-label="${title} slider" type="range" id="${id}Range" min="${min}" max="${max}" step="any" value="${Math.min(max, Math.max(min, v))}" style="width:100%">
        <div class="bounds"><span>${min}</span><span>${fmt(max)}</span></div></div>`,
          )
          .join("")}</div>
        <div class="notice">Only the oxygen balance is recalculated. The CFD flow network and calibrated specific uptake stay fixed. For zero cells, this view reports the equilibrium limit. The saved cell-free map is a 120 s transient.</div>`,
        '<button id="reset">Reset to case</button>',
      ) + '<div class="gap" id="scenario"></div>';
    function update() {
      const density = $("density").valueAsNumber,
        kla = $("transfer").valueAsNumber;
      try {
        const { rows, maxResidual } = ChoOxygen.solve(net, density, kla);
        const d = stats(rows, "do", threshold);
        const demand = density * 1e9 * net.q * 3600;
        const met = demand ? (100 * stats(rows, "our").mean) / demand : null;
        $("scenario").innerHTML =
          `<div class="metrics">
            ${metric("Steady mean DO", fmt(d.mean), "%", "Volume weighted")}
            ${metric("Lowest DO", fmt(d.min), "%", "Local minimum")}
            ${metric("Low DO volume", fmt(d.below), "%", `Below ${threshold}% air saturation`)}
            ${metric("Demand met", fmt(met), met === null ? "" : "%", met === null ? "Cell-free" : "Fraction of nominal uptake")}</div>` +
          card(
            "Calculated DO field",
            `${precise(density)} million cells/mL · Mean kLa ${precise(kla)} h⁻¹`,
            `<div id="newMap"></div><p id="localDO" class="picked">Select a compartment to inspect its calculated DO.</p>
             <p>Maximum balance residual ${maxResidual.toExponential(2)} mg/L/s. Reproduced ${net.checked} saved steady fields within ${net.error.toExponential(2)} percentage points. This checks numerical agreement with the model.</p>`,
            '<button id="scenarioDL">Scenario CSV</button>',
          );
        showSections($("newMap"), { rows, grid: run.grid }, "do", {
          label: "Calculated DO",
          unit: "% air sat.",
          onPick: (r) => {
            $("localDO").textContent =
              `STR ${r.id} · ${precise(r.do)}% air saturation · kLa ${precise(r.kla)} h⁻¹`;
          },
        });
        $("scenarioDL").onclick = () =>
          downloadRows(
            "calculated-steady",
            rows.map((r) => ({
              ...r,
              mean_kLa_per_h: kla,
              DO_cutoff_pct: threshold,
              below_cutoff: r.do < threshold,
            })),
          );
      } catch (e) {
        $("scenario").innerHTML = `<div class="notice warn">${esc(e.message)}</div>`;
      }
    }
    for (const id of ["density", "transfer"]) {
      const input = $(id),
        slider = $(id + "Range");
      input.oninput = () => {
        slider.value = input.value;
        update();
      };
      slider.oninput = () => {
        input.value = Math.min(Number(slider.max), Number(Number(slider.value).toFixed(3)));
        update();
      };
    }
    $("reset").onclick = sensitivity;
    update();
  }
  function prepare() {
    const uni = run.reactor === "UniVessel",
      ambr = run.reactor === "Ambr 250";
    const isTank = !uni && !ambr;
    const days = Array.from({ length: 14 }, (_, i) => [i + 1, `Day ${i + 1}`]);
    view.innerHTML = card(
      "Prepare a model run",
      "Choose a case to compute with the existing local solver.",
      `<div class="flex plan">
        ${control("Culture day", "planDay", days, run.day ?? 5)}
        ${
          isTank
            ? control(
                "Five-minute CFD field",
                "planCount",
                [[0, "Default grid"], ...[50, 500, 5000, 50000].map((n) => [n, `${n} regions`])],
                run.rows.length === 450 ? 0 : run.rows.length,
              )
            : control(
                "Loop residence",
                "planTime",
                [[12, "Bypass"], ...[70, 80, 90, 120].map((n) => [n, `${n} s`])],
                tauOf(run) || 12,
              )
        }
        ${
          uni
            ? control(
                "STR compartments",
                "planCount",
                distinct([50, 500, run.rows.length]).map((n) => [n, n]),
                run.rows.length,
              ) +
              control(
                "Partition",
                "planPartition",
                [
                  ["spatial", "Spatial"],
                  ["cfd-fields", "CFD fields"],
                ],
                run.id.includes("cfd-fields") ? "cfd-fields" : "spatial",
              )
            : ""
        }
      </div><div id="planOutput"></div>
      <div class="rule"></div><h3>Load the result</h3><p>Run the command in the local <code>Final</code> directory with the model dependencies and CFD inputs present. Then use <strong>Open folder</strong> to select <code>Final</code> again. A failed or partial solve is excluded.</p>
      <p>The application never launches a solver. Review the output location before running a command because the solver can replace earlier results.</p>
      ${isTank ? "<p>For the 38 s field, select a saved 38 s case and use Oxygen sensitivity to recalculate steady DO.</p>" : ""}`,
    );
    function refresh() {
      const day = Number($("planDay").value),
        count = Number($("planCount")?.value);
      const tau = Number($("planTime")?.value),
        part = $("planPartition")?.value;
      let command, existing, location;
      if (isTank) {
        const fine = count === 50000;
        const dir = `outputs/xcellerex2000/day_${day}${count ? "_count_sweep" : ""}${fine ? "_50000" : ""}`;
        command =
          `python3 run_xcellerex.py --snapshot-day ${day}` +
          (count ? ` --compartment-counts ${count}` : "") +
          (fine ? ` --source-refinement 2 3 2 --output-root ${dir}` : "");
        location = dir + (count ? `/n_${count}` : "");
      } else {
        command =
          `python3 run_day5.py --snapshot-day ${day} --residence-time ${tau} ` +
          (ambr ? "--cfd-case data/AMBR250/Case1" : `--str-compartments ${count} --str-partition ${part}`) +
          (tau === 12 ? "" : " --pfr-cells 50");
        location =
          "outputs/" +
          (ambr ? "constant_our_snapshots" : "univessel") +
          `/day_${day}/` +
          (uni ? `n_${count}${part === "cfd-fields" ? "_cfd_fields" : ""}/` : "") +
          (tau === 12 ? "pfr_ref" : `tau_${tau}_s`);
      }
      existing = peers(run.reactor).find(
        (c) => !c.id.endsWith("-ode") && c.source.includes(location + "/run_manifest.json"),
      );
      $("planOutput").innerHTML =
        `${existing ? '<div class="notice"><div class="fieldrow"><strong>A completed case is already available.</strong><button id="existing">Open saved case</button></div></div>' : ""}
        <h3 class="gap">Solver command</h3><pre>${esc(command)}</pre>
        <p>Expected result folder</p><code>${esc(location)}</code>`;
      if (existing)
        $("existing").onclick = () => {
          tab = "Overview";
          choose(existing);
        };
    }
    for (const s of view.querySelectorAll("select")) s.onchange = refresh;
    refresh();
  }
})();
