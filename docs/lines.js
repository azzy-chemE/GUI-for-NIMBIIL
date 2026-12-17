// Shared SVG plots for continuous profiles, observations and piecewise-constant visits.
(() => {
  const palette = ["#145882", "#c04d29", "#018174", "#8c3b73", "#8a6619"];
  const ink = "#152f40",
    muted = "#557080",
    grid = "#e3ebee";
  const finite = Number.isFinite;

  function element(parent, tag, style, text) {
    const node = document.createElement(tag);
    Object.assign(node.style, style);
    if (text != null) node.textContent = text;
    parent.append(node);
    return node;
  }

  function svg(parent, tag, attributes, text) {
    const node = document.createElementNS("http://www.w3.org/2000/svg", tag);
    for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, value);
    if (text != null) node.textContent = text;
    parent.append(node);
    return node;
  }

  function format(value, digits = 10) {
    const rounded = Number(value.toPrecision(digits));
    return Math.abs(rounded) >= 1e6 || (rounded && Math.abs(rounded) < 1e-4)
      ? rounded.toExponential().replace("e+", "e")
      : String(rounded);
  }

  function scale(min, max, count) {
    if (min === max) {
      const margin = Math.abs(min) * 0.05 || 1;
      min -= margin;
      max += margin;
    }
    const raw = (max - min) / count;
    const base = 10 ** Math.floor(Math.log10(raw));
    const step = ([1, 2, 2.5, 5, 10].find((v) => v * base >= raw) || 10) * base;
    // On nearly flat profiles, use a labelled offset so the varying digits stay legible.
    const offset = Math.abs(min) > step * 1e7 ? min : 0;
    const lo = min - offset,
      hi = max - offset;
    const ticks = [];
    const start = Math.ceil(lo / step - 1e-9);
    for (let n = 0; n <= count + 1; n++) {
      const value = (start + n) * step;
      if (value > hi + step * 1e-9) break;
      ticks.push({ position: (value - lo) / (hi - lo), label: format(value) });
    }
    return {
      ticks,
      min,
      max,
      label: (name) => (offset ? name + " (difference from " + offset + ")" : name),
      ratio: (value) => (value - min) / (max - min),
    };
  }

  // Rightmost match handles the two values at a step boundary.
  function locate(values, x, getX, step = false) {
    let lo = 0,
      hi = values.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (getX(values[mid]) <= x) lo = mid + 1;
      else hi = mid;
    }
    if (!lo) return 0;
    return step || lo === values.length || x - getX(values[lo - 1]) <= getX(values[lo]) - x ? lo - 1 : lo;
  }

  window.lineChart = function (host, { series, xLabel = "", yLabel = "", height = 300, vertical = null }) {
    host.replaceChildren();
    const root = element(host, "div", {
      color: ink,
      fontSize: "12px",
      minWidth: "0",
      lineHeight: "1.45",
      fontVariantNumeric: "tabular-nums",
      breakInside: "avoid",
      overflowWrap: "anywhere",
    });
    const traces = series
      .map((s, index) => ({
        ...s,
        color: s.color || palette[index % palette.length],
        points: s.points.filter((p) => p && finite(p[0]) && finite(p[1])).sort((a, b) => a[0] - b[0]),
      }))
      .filter((s) => s.points.length);
    if (!traces.length) {
      root.textContent = "No numeric points are available for this selection.";
      return;
    }

    const xs = new Set();
    let low = Infinity,
      high = -Infinity;
    for (const { points } of traces) {
      for (const [x, y] of points) {
        xs.add(x);
        low = Math.min(low, y);
        high = Math.max(high, y);
      }
    }
    const times = [...xs].sort((a, b) => a - b);
    const yPad = (high - low) * 0.045;
    const yScale = scale(low - yPad, high + yPad, Math.max(3, Math.floor(height / 42)));
    const header = element(root, "div", {
      display: "flex",
      alignItems: "center",
      flexWrap: "wrap",
      justifyContent: "space-between",
      gap: "5px 18px",
      marginBottom: "2px",
    });
    element(header, "div", { fontWeight: "600" }, yScale.label(yLabel));
    const legend = element(header, "div", {
      display: "flex",
      flexWrap: "wrap",
      gap: "4px 14px",
      minWidth: "0",
    });
    for (const s of traces) {
      const item = element(legend, "span", {
        display: "inline-flex",
        gap: "6px",
        alignItems: "center",
        minWidth: "0",
      });
      const sample = svg(item, "svg", { width: 17, height: 12, "aria-hidden": true, style: "flex-shrink:0" });
      if (s.dots || s.points.length === 1) svg(sample, "circle", { cx: 8, cy: 6, r: 3.5, fill: s.color });
      else
        svg(sample, "path", {
          d: s.step ? "M0,9H8V3H17" : "M0,6H17",
          fill: "none",
          stroke: s.color,
          "stroke-width": 2.4,
        });
      element(item, "span", { color: muted }, s.name);
    }
    const box = element(root, "div", { position: "relative", width: "100%", overflowX: "clip" });
    const chart = svg(box, "svg", {
      tabindex: 0,
      role: "group",
      "aria-label":
        yLabel + " by " + xLabel + ". Use left and right arrow keys to inspect values, Home or End to jump.",
      style:
        "display:block;width:100%;height:auto;font-family:inherit;font-size:11px;cursor:crosshair;outline-offset:-2px",
    });
    const caption = element(root, "div", { textAlign: "center", color: muted, marginTop: "1px" });
    const tip = element(box, "div", {
      position: "absolute",
      display: "none",
      pointerEvents: "none",
      zIndex: "2",
      maxWidth: "calc(100% - 8px)",
      background: "rgba(255,255,255,.98)",
      border: "1px solid #c9d9df",
      borderRadius: "7px",
      padding: "8px 10px",
      boxSizing: "border-box",
      boxShadow: "0 3px 12px #152f4014",
    });
    tip.setAttribute("aria-live", "polite");
    let active = -1,
      width = 0,
      xScale,
      px,
      py,
      cursor,
      left,
      right;
    const top = 13,
      bottom = Math.max(115, height - 26);
    function hide() {
      active = -1;
      cursor?.setAttribute("visibility", "hidden");
      tip.style.display = "none";
    }

    function draw() {
      const w = Math.floor(box.getBoundingClientRect().width);
      if (!w || w === width) return;
      width = w;
      hide();
      chart.replaceChildren();
      chart.setAttribute("viewBox", "0 0 " + width + " " + (bottom + 26));
      const tickWidth = (ticks) => Math.max(1, ...ticks.map((t) => t.label.length)) * 7;
      xScale = scale(times[0], times.at(-1), Math.max(2, Math.floor(width / 80)));
      left = Math.ceil(Math.max(30, tickWidth(yScale.ticks) + 11, tickWidth(xScale.ticks) / 2 + 4));
      right = width - Math.max(10, Math.ceil(tickWidth(xScale.ticks) / 2) + 4);
      const span = right - left;
      px = (x) => left + span * xScale.ratio(x);
      py = (y) => bottom - (bottom - top) * yScale.ratio(y);
      caption.textContent = xScale.label(xLabel);
      for (const tick of yScale.ticks) {
        const y = bottom - tick.position * (bottom - top);
        svg(chart, "line", { x1: left, x2: right, y1: y, y2: y, stroke: grid });
        svg(chart, "text", { x: left - 8, y: y + 4, fill: muted, "text-anchor": "end" }, tick.label);
      }
      svg(chart, "path", {
        d: "M" + left + "," + top + "V" + bottom + "H" + right,
        fill: "none",
        stroke: "#b8cbd3",
      });
      let edge = -Infinity;
      for (const tick of xScale.ticks) {
        const x = left + span * tick.position,
          half = tick.label.length * 3.5;
        if (x - half < edge + 9) continue;
        svg(chart, "text", { x, y: bottom + 18, fill: muted, "text-anchor": "middle" }, tick.label);
        edge = x + half;
      }
      if (finite(vertical) && vertical >= xScale.min && vertical <= xScale.max) {
        svg(chart, "line", {
          x1: px(vertical),
          x2: px(vertical),
          y1: top,
          y2: bottom,
          stroke: muted,
          "stroke-width": 1.3,
          "stroke-dasharray": "4 4",
        });
      }
      // Draw markers last so observations stay visible when they coincide with a fit.
      for (const s of [...traces].sort((a, b) => Number(!!a.dots) - Number(!!b.dots))) {
        if (s.dots || s.points.length === 1) {
          const r = s.points.length > 400 ? 2.3 : 3.7;
          const d = s.points
            .map(
              ([x, y]) =>
                "M" +
                (px(x) - r).toFixed(2) +
                "," +
                py(y).toFixed(2) +
                "a" +
                r +
                "," +
                r +
                " 0 1,0 " +
                2 * r +
                ",0a" +
                r +
                "," +
                r +
                " 0 1,0 " +
                -2 * r +
                ",0Z",
            )
            .join("");
          svg(chart, "path", { d, fill: s.color, stroke: "white", "stroke-width": 1.1 });
        } else {
          const d = s.points
            .map(([x, y], i) => {
              const a = px(x).toFixed(2),
                b = py(y).toFixed(2);
              return !i ? "M" + a + "," + b : s.step ? "H" + a + "V" + b : "L" + a + "," + b;
            })
            .join("");
          svg(chart, "path", {
            d,
            fill: "none",
            stroke: s.color,
            "stroke-width": 2.2,
            "stroke-linecap": "round",
            "stroke-linejoin": "round",
          });
        }
      }
      cursor = svg(chart, "g", { visibility: "hidden", "pointer-events": "none" });
    }

    const unit = yLabel.match(/\(([^()]*)\)$/)?.[1];
    function inspect(index) {
      if (!cursor || active === index) return;
      active = index;
      const x = times[index],
        pos = px(x);
      cursor.replaceChildren();
      cursor.setAttribute("visibility", "visible");
      svg(cursor, "line", {
        x1: pos,
        x2: pos,
        y1: top,
        y2: bottom,
        stroke: muted,
        "stroke-dasharray": "2 3",
      });
      tip.replaceChildren();
      element(tip, "div", { fontWeight: "600", marginBottom: "2px" }, xLabel + "  " + format(x, 7));
      for (const s of traces) {
        if (x < s.points[0][0] || x > s.points.at(-1)[0]) continue;
        const [at, value] = s.points[locate(s.points, x, (p) => p[0], s.step)];
        const shown = s.step ? x : at;
        svg(cursor, "circle", {
          cx: px(shown),
          cy: py(value),
          r: 4.2,
          fill: s.color,
          stroke: "white",
          "stroke-width": 1.5,
        });
        const row = element(tip, "div", {
          display: "flex",
          justifyContent: "space-between",
          gap: "12px",
          paddingLeft: "6px",
          marginTop: "3px",
          borderLeft: "3px solid " + s.color,
        });
        element(row, "span", {}, s.name + (shown === x ? "" : " at " + format(shown, 7)));
        element(row, "strong", {}, format(value, 8) + (unit ? " " + unit : ""));
      }
      tip.style.display = "block";
      const xPos = pos + tip.offsetWidth + 16 > width ? pos - tip.offsetWidth - 12 : pos + 12;
      tip.style.left = Math.max(4, Math.min(width - tip.offsetWidth - 4, xPos)) + "px";
      tip.style.top = "6px";
    }

    chart.onpointerdown = chart.onpointermove = (event) => {
      if (!cursor) return;
      const x = event.clientX - chart.getBoundingClientRect().left;
      const value = xScale.min + ((x - left) / (right - left)) * (xScale.max - xScale.min);
      inspect(locate(times, value, (t) => t));
    };
    chart.onpointerleave = chart.onblur = hide;
    chart.onkeydown = (event) => {
      if (event.key === "Escape") return hide();
      const keys = {
        Home: 0,
        End: times.length - 1,
        ArrowLeft: Math.max(0, active - 1),
        ArrowRight: Math.min(times.length - 1, active + 1),
      };
      if (Object.hasOwn(keys, event.key)) {
        event.preventDefault();
        inspect(keys[event.key]);
      }
    };
    const observer = new ResizeObserver(() => {
      if (!root.isConnected) observer.disconnect();
      else draw();
    });
    observer.observe(box);
    draw();
  };
})();
