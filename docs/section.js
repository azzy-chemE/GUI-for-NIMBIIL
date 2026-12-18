// Orthogonal sections through the native wet-voxel map, or explicit point projections.
(() => {
  "use strict";
  const navy = "#152f40",
    muted = "#557080",
    gridline = "#e3ebee";
  const ramp = ["#192e54", "#225581", "#247d9b", "#3f9f9d", "#85bd99", "#c9d88f", "#ffdf72"];
  const channels = ramp.map((hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)));
  function color(t) {
    const index = t * (channels.length - 1),
      i = Math.min(channels.length - 2, Math.floor(index));
    return (
      "rgb(" + channels[i].map((c, j) => Math.round(c + (channels[i + 1][j] - c) * (index - i))).join(",") + ")"
    );
  }
  window.ChoScale = color;
  function el(parent, tag, style, text) {
    const node = document.createElement(tag);
    Object.assign(node.style, style);
    if (text != null) node.textContent = text;
    parent.append(node);
    return node;
  }
  const fmt = (x, digits = 5) => Number(x.toPrecision(digits)).toString();
  function ticks(start, end, pixels) {
    const raw = (end - start) / Math.max(3, Math.floor(pixels / 43));
    const base = 10 ** Math.floor(Math.log10(raw));
    const step = [1, 2, 2.5, 5, 10]
      .map((s) => s * base)
      .reduce((a, b) => (Math.abs(a - raw) < Math.abs(b - raw) ? a : b));
    const out = [];
    for (let i = Math.ceil(start / step - 1e-9); i * step <= end + step * 1e-9; i++) out.push(i * step);
    return out;
  }

  window.showSections = function (host, run, key, { label, unit = "", onPick }) {
    host.replaceChildren();
    const rows = run.rows.filter((r) => [r[key], r.x, r.y, r.z].every(Number.isFinite));
    if (!rows.length) {
      host.textContent = "No spatial values for this field.";
      return;
    }
    const byId = new Map(rows.map((r) => [r.id, r]));
    const grid = run.grid?.cells?.length ? run.grid : null;
    const axes = ["x", "y", "z"];
    const first = [Infinity, Infinity, Infinity],
      last = [-Infinity, -Infinity, -Infinity];
    if (grid)
      for (const cell of grid.cells) {
        for (let i = 0; i < 3; i++) {
          first[i] = Math.min(first[i], cell[i]);
          last[i] = Math.max(last[i], cell[i]);
        }
      }
    let min = Infinity,
      max = -Infinity;
    const xyzMin = [Infinity, Infinity, Infinity],
      xyzMax = [-Infinity, -Infinity, -Infinity];
    for (const row of rows) {
      min = Math.min(row[key], min);
      max = Math.max(row[key], max);
      axes.forEach((a, i) => {
        xyzMin[i] = Math.min(xyzMin[i], row[a]);
        xyzMax[i] = Math.max(xyzMax[i], row[a]);
      });
    }
    const span = max - min;
    const digits = span
      ? Math.min(15, Math.max(4, 3 + Math.ceil(Math.log10(Math.max(Math.abs(min), Math.abs(max)) / span))))
      : 7;
    const colors = new Map(rows.map((r) => [r.id, color(span ? (r[key] - min) / span : 0.5)]));
    const root = el(host, "div", {
      color: navy,
      background: "#fff",
      fontSize: "12px",
      fontVariantNumeric: "tabular-nums",
      fontWeight: "400",
      lineHeight: "1.4",
      breakInside: "avoid",
    });
    const pair = el(root, "div", {
      display: "grid",
      gap: "12px",
      gridTemplateColumns: "repeat(auto-fit,minmax(min(100%,210px),1fr))",
    });
    const panels = [];
    let picked;
    function choose(row) {
      picked = row.id;
      panels.forEach((p) => p.paint());
      onPick?.(row);
    }

    function section(title, v, depth) {
      const vertical = axes[v],
        normal = axes[depth].toUpperCase();
      const panel = el(pair, "div", { minWidth: "0" });
      const header = el(panel, "div", {
        display: "flex",
        alignItems: "baseline",
        justifyContent: "space-between",
        flexWrap: "wrap",
        gap: "2px 6px",
        margin: "0 4px 3px",
      });
      el(header, "span", { fontWeight: "600", fontSize: "13px" }, title);
      const position = el(header, "span", { color: muted, fontSize: "11px" });
      const box = el(panel, "div", { position: "relative" });
      const height = 284;
      const canvas = el(box, "canvas", {
        display: "block",
        width: "100%",
        height: height + "px",
        outlineOffset: "-2px",
      });
      canvas.tabIndex = 0;
      canvas.setAttribute("role", "group");
      canvas.setAttribute(
        "aria-label",
        title + " in metres. Use arrow keys to inspect compartments and Enter to select.",
      );
      const ctx = canvas.getContext("2d");
      const tip = el(box, "div", {
        display: "none",
        position: "absolute",
        pointerEvents: "none",
        zIndex: "2",
        color: navy,
        background: "#fffffff7",
        border: "1px solid #bed2da",
        borderRadius: "6px",
        padding: "6px 9px",
        fontSize: "12px",
        boxShadow: "0 2px 9px #152f4019",
        maxWidth: "calc(100% - 8px)",
        boxSizing: "border-box",
      });
      tip.setAttribute("aria-live", "polite");
      const tipId = el(tip, "div", { fontWeight: "650" });
      const tipValue = el(tip, "div", {});
      let slice,
        dots = [],
        ids = [],
        visible = new Map(),
        active,
        width = 0;
      let lookup;
      if (grid) {
        // Store only occupied planes. A gap in the liquid mask stays empty.
        const slices = new Map();
        for (const cell of grid.cells) {
          if (!byId.has(cell[3])) continue;
          const d = cell[depth];
          if (!slices.has(d)) slices.set(d, []);
          slices.get(d).push(cell);
        }
        const planes = [...slices.keys()].sort((a, b) => a - b);
        if (!planes.length) {
          position.textContent = "No matching voxels";
          return;
        }
        const control = el(
          panel,
          "label",
          {
            display: "flex",
            alignItems: "center",
            gap: "9px",
            margin: "3px 5px",
            fontSize: "11px",
            color: muted,
            whiteSpace: "nowrap",
          },
          normal + " depth",
        );
        const slider = el(control, "input", {
          accentColor: "#485968",
          minWidth: "0",
          flex: "1",
          height: "17px",
          padding: "0",
          margin: "0",
          cursor: "pointer",
        });
        slider.type = "range";
        slider.min = "0";
        slider.max = String(planes.length - 1);
        slider.step = "1";
        slider.disabled = planes.length === 1;
        slider.value = String(Math.floor((planes.length - 1) / 2));
        slider.oninput = () => {
          hide();
          const d = planes[+slider.value];
          slice = slices.get(d);
          const center = grid.origin[depth] + (d + 0.5) * grid.step[depth];
          position.textContent = normal + " = " + (Math.abs(center) < 1e-12 ? "0" : fmt(center, 4)) + " m";
          slider.setAttribute("aria-valuetext", position.textContent);
          paint();
        };
        slider.oninput();
      } else {
        position.textContent = "All depths";
        el(
          panel,
          "div",
          { color: muted, textAlign: "center", margin: "3px 0", fontSize: "11px" },
          "Projected compartment centroids",
        );
      }
      function bounds(i) {
        if (grid) return [grid.origin[i] + first[i] * grid.step[i], grid.origin[i] + (last[i] + 1) * grid.step[i]];
        const size = xyzMax[i] - xyzMin[i];
        const pad = size ? 0.045 * size : Math.max(0.001, (xyzMax[0] - xyzMin[0] || xyzMax[v] - xyzMin[v]) / 2);
        return [xyzMin[i] - pad, xyzMax[i] + pad];
      }
      function paint() {
        width = box.clientWidth;
        if (!width) return;
        const dpr = Math.max(2, Math.min(3, window.devicePixelRatio || 1));
        canvas.width = Math.round(width * dpr);
        canvas.height = Math.round(height * dpr);
        ctx.scale(dpr, dpr);
        const [x0, x1] = bounds(0),
          [y0, y1] = bounds(v);
        const ratio = Math.min((width - 66) / (x1 - x0), (height - 49) / (y1 - y0));
        if (!(ratio > 0 && Number.isFinite(ratio))) return;
        const dx = ratio * (x1 - x0),
          dy = ratio * (y1 - y0);
        const left = (width + 36 - dx) / 2,
          right = left + dx;
        const top = 9 + (height - 49 - dy) / 2,
          bottom = top + dy;
        const px = (x) => left + (x - x0) * ratio,
          py = (y) => bottom - (y - y0) * ratio;
        const stroke = (x, y, u, z, c) => {
          ctx.strokeStyle = c;
          ctx.beginPath();
          ctx.moveTo(x, y);
          ctx.lineTo(u, z);
          ctx.stroke();
        };
        ctx.font = "11px " + getComputedStyle(root).fontFamily;
        ctx.textAlign = "center";
        ctx.fillStyle = muted;
        for (const t of ticks(x0, x1, dx)) {
          stroke(px(t), top, px(t), bottom, gridline);
          ctx.fillText(fmt(t), px(t), bottom + 15);
        }
        ctx.fillText("X (m)", (left + right) / 2, bottom + 33);
        ctx.textAlign = "right";
        for (const t of ticks(y0, y1, dy)) {
          stroke(left, py(t), right, py(t), gridline);
          ctx.fillText(fmt(t), left - 6, py(t) + 3.5);
        }
        ctx.save();
        ctx.translate(left - 42, (bottom + top) / 2);
        ctx.rotate(-Math.PI / 2);
        ctx.textAlign = "center";
        ctx.fillText(vertical.toUpperCase() + " (m)", 0, 0);
        ctx.restore();
        visible = new Map();
        if (grid) {
          const w = grid.step[0] * ratio,
            h = grid.step[v] * ratio;
          const snap = (t) => Math.round(t * dpr) / dpr;
          const occupied = new Map();
          for (const cell of slice) {
            const i = cell[0],
              j = cell[v],
              id = cell[3];
            const x = snap(left + w * (i - first[0])),
              y = snap(bottom - h * (j + 1 - first[v]));
            ctx.fillStyle = colors.get(id);
            ctx.fillRect(x, y, snap(left + w * (i + 1 - first[0])) - x, snap(bottom - h * (j - first[v])) - y);
            occupied.set(i + j * grid.shape[0], id);
            if (!visible.has(id)) visible.set(id, [x + w / 2, y + h / 2]);
          }
          const at = (i, j) =>
            i >= 0 && i < grid.shape[0] && j >= 0 && j < grid.shape[v]
              ? occupied.get(i + j * grid.shape[0])
              : undefined;
          // Outline actual cell boundaries, never a fitted hull or an interpolated surface.
          for (const cell of slice) {
            const i = cell[0],
              j = cell[v],
              id = cell[3],
              isPicked = id === picked;
            if (!isPicked && Math.min(w, h) < 6) continue;
            const x = left + w * (i - first[0]),
              y = bottom - h * (j - first[v]);
            ctx.lineWidth = isPicked ? 1.8 : 0.55;
            const c = isPicked ? navy : "#ffffff70";
            if (at(i - 1, j) !== id) stroke(x, y, x, y - h, c);
            if (at(i, j - 1) !== id) stroke(x, y, x + w, y, c);
            if (isPicked && at(i + 1, j) !== id) stroke(x + w, y, x + w, y - h, c);
            if (isPicked && at(i, j + 1) !== id) stroke(x, y - h, x + w, y - h, c);
          }
          lookup = (x, y) => at(first[0] + Math.floor((x - left) / w), first[v] + Math.floor((bottom - y) / h));
        } else {
          const radius = Math.max(1.2, Math.min(7, 0.42 * Math.sqrt((dx * dy) / rows.length)));
          dots = rows.map((r) => [px(r.x), py(r[vertical]), r.id]);
          for (const [x, y, id] of dots) {
            visible.set(id, [x, y]);
            ctx.beginPath();
            ctx.arc(x, y, radius, 0, Math.PI * 2);
            ctx.fillStyle = colors.get(id);
            ctx.fill();
          }
          if (visible.has(picked)) {
            ctx.beginPath();
            ctx.arc(...visible.get(picked), radius + 1.5, 0, Math.PI * 2);
            ctx.lineWidth = 1.7;
            ctx.strokeStyle = navy;
            ctx.stroke();
          }
          lookup = (x, y) => {
            let best = (radius + 2) ** 2,
              result;
            for (const [cx, cy, id] of dots) {
              const d = (cx - x) ** 2 + (cy - y) ** 2;
              if (d <= best) {
                best = d;
                result = id;
              }
            }
            return result;
          };
        }
        ids = [...visible.keys()].sort((a, b) => a - b);
        ctx.lineWidth = 0.8;
        stroke(left, top, left, bottom, "#a7bdc8");
        stroke(left, bottom, right, bottom, "#a7bdc8");
      }

      function hide() {
        active = undefined;
        tip.style.display = "none";
        canvas.style.cursor = "default";
      }
      function inspect(id, x, y) {
        if (!visible.has(id)) return hide();
        active = id;
        canvas.style.cursor = "pointer";
        tipId.textContent = "Compartment " + id;
        tipValue.textContent = fmt(byId.get(id)[key], Math.max(7, digits)) + " " + unit;
        tip.style.display = "block";
        tip.style.left = Math.max(1, Math.min(x + 10, width - tip.offsetWidth - 2)) + "px";
        tip.style.top = (y < tip.offsetHeight + 11 ? y + 10 : y - tip.offsetHeight - 9) + "px";
      }
      canvas.onpointermove = canvas.onpointerdown = (e) =>
        inspect(lookup?.(e.offsetX, e.offsetY), e.offsetX, e.offsetY);
      canvas.onclick = (e) => {
        const row = byId.get(lookup?.(e.offsetX, e.offsetY));
        if (row) choose(row);
      };
      canvas.onpointerleave = canvas.onblur = hide;
      canvas.onkeydown = (e) => {
        if (!ids.length) return;
        if (e.key === "Escape") return hide();
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          if (visible.has(active)) choose(byId.get(active));
          return;
        }
        const i = ids.indexOf(active);
        const moves = {
          ArrowLeft: i - 1,
          ArrowDown: i - 1,
          ArrowRight: i + 1,
          ArrowUp: i + 1,
          Home: 0,
          End: ids.length - 1,
        };
        if (!Object.hasOwn(moves, e.key)) return;
        e.preventDefault();
        const id = ids[Math.max(0, Math.min(ids.length - 1, moves[e.key]))];
        inspect(id, ...visible.get(id));
      };
      panels.push({ paint });
      if (!grid) paint();
    }

    section("Elevation (XZ)", 2, 1);
    section("Plan (XY)", 1, 2);
    const legend = el(root, "div", { maxWidth: "510px", margin: "9px auto 0", padding: "0 8px" });
    el(
      legend,
      "div",
      { textAlign: "center", color: muted, fontWeight: "550", marginBottom: "4px", fontSize: "11px" },
      label + (unit ? " (" + unit + ")" : ""),
    );
    el(legend, "div", {
      height: "8px",
      borderRadius: "0",
      background: span ? "linear-gradient(90deg," + ramp.join(",") + ")" : color(0.5),
      printColorAdjust: "exact",
    });
    const values = el(legend, "div", {
      position: "relative",
      height: "18px",
      fontSize: "11px",
      color: muted,
      marginTop: "3px",
    });
    function update() {
      panels.forEach((p) => p.paint());
      values.replaceChildren();
      const count = !span ? 0 : values.clientWidth > 440 && digits < 9 ? 4 : values.clientWidth > 240 ? 2 : 1;
      for (let i = 0; i <= count; i++) {
        const f = count ? i / count : 0.5;
        el(
          values,
          "span",
          { position: "absolute", left: 100 * f + "%", transform: "translateX(" + -100 * f + "%)" },
          fmt(min + span * f, digits),
        );
      }
    }
    const observer = new ResizeObserver(() => {
      if (root.isConnected) update();
      else observer.disconnect();
    });
    observer.observe(root);
    update();
  };
})();
