// Flash-Fusion project page prototype.
// Replays plans recorded from the live demo and re-runs them in the browser
// on the same bus data. No model is called from this page.
(function () {
  "use strict";

  const FAMILIES = [
    { name: "Look up and filter", key: "direct", ops: ["SELECT_COLUMN", "FILTER_COMPARE", "FILTER_IN", "FILTER_NOT_EMPTY", "FILTER_EQ_AGGREGATE", "AGGREGATE_COLUMN", "COUNT_ROWS", "COUNT_DISTINCT"] },
    { name: "Group and rank", key: "group_rank", ops: ["GROUP_AGGREGATE", "AGGREGATE_GROUPS", "RANK_GROUPS", "RANK_ROWS"] },
    { name: "Split and compare", key: "partition_compare", ops: ["SPLIT_BY_THRESHOLD", "SPLIT_BY_VALUES", "AGGREGATE_PARTITIONS", "COMPARE_PARTITIONS", "COMPARE_VALUES"] },
    { name: "Derive new values", key: "derive", ops: ["DERIVE_BINARY", "DERIVE_VECTOR_MAGNITUDE", "DERIVE_BIN", "DERIVE_DURATION_SECONDS"] },
    { name: "Correlate", key: "correlation", ops: ["CORRELATE_COLUMNS"] },
    { name: "Several at once", key: "parallel", ops: ["PARALLEL_AGGREGATE"] },
    { name: "Predict", key: "predictive", ops: ["PREDICTIVE_PIPELINE"] },
  ];
  const ALL_OPS = new Set(FAMILIES.flatMap((f) => f.ops));
  const AGG_WORDS = { max: "highest value", min: "lowest value", mean: "average", median: "median", sum: "total", count: "count" };

  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
  const fmt = (x, d = 3) => (typeof x === "number" ? Number(x.toFixed(d)).toString() : String(x));
  const pretty = (label) => String(label).replace(/_/g, " ").replace("above median", "north half").replace("below median", "south half");

  let rows = [];
  let columns = [];
  let traces = {};
  let current = "max";
  let broken = false;

  // ---------- data ----------
  function parseCSV(text) {
    const lines = text.trim().split(/\r?\n/);
    const split = (l) => l.split(",").map((v) => v.replace(/^"|"$/g, ""));
    const head = split(lines[0]);
    return {
      columns: head,
      rows: lines.slice(1).map((l) => {
        const vals = split(l);
        const r = {};
        head.forEach((h, i) => {
          const n = Number(vals[i]);
          r[h] = vals[i] !== "" && !Number.isNaN(n) && h !== "timestamp" ? n : vals[i];
        });
        return r;
      }),
    };
  }
  const colValues = (data, c) => data.map((r) => r[c]).filter((v) => typeof v === "number");
  function median(xs) {
    const s = [...xs].sort((a, b) => a - b);
    const m = Math.floor(s.length / 2);
    return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
  }
  const mean = (xs) => xs.reduce((a, b) => a + b, 0) / xs.length;
  const AGG = { max: (xs) => Math.max(...xs), min: (xs) => Math.min(...xs), mean, median, sum: (xs) => xs.reduce((a, b) => a + b, 0), count: (xs) => xs.length };

  // ---------- operators (the subset used by the recorded plans) ----------
  function execute(plan) {
    const parts = {};
    let result = null;
    let usedRows = rows;
    for (const step of plan) {
      if (step.op === "AGGREGATE_COLUMN") {
        result = AGG[step.aggregate](colValues(usedRows, step.column));
      } else if (step.op === "SPLIT_BY_THRESHOLD") {
        const t = step.threshold === "median" ? median(colValues(rows, step.column)) : Number(step.threshold);
        const cmp = { gt: (v) => v > t, gte: (v) => v >= t, lt: (v) => v < t, lte: (v) => v <= t }[step.comparator];
        parts[step.label] = { rows: rows.filter((r) => cmp(r[step.column])), threshold: t, column: step.column };
      } else if (step.op === "AGGREGATE_PARTITIONS") {
        result = {};
        for (const p of step.partitions) result[p] = AGG[step.aggregate](colValues(parts[p].rows, step.column));
        result.__metric = step.aggregate + " " + step.column;
      } else if (step.op === "COMPARE_PARTITIONS") {
        const keys = Object.keys(result).filter((k) => k !== "__metric");
        const [a, b] = keys;
        const hi = result[a] >= result[b] ? a : b;
        const lo = hi === a ? b : a;
        result = { higher: hi, lower: lo, metric: result.__metric, [a]: result[a], [b]: result[b], difference: result[hi] - result[lo] };
      } else {
        throw new Error("This page does not replay " + step.op + " yet.");
      }
    }
    return { result, parts };
  }

  function editDistance(a, b) {
    const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
    for (let j = 1; j <= b.length; j++) d[0][j] = j;
    for (let i = 1; i <= a.length; i++)
      for (let j = 1; j <= b.length; j++)
        d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    return d[a.length][b.length];
  }

  function validate(plan) {
    const checks = [];
    const labels = new Set();
    plan.forEach((s, i) => {
      const n = i + 1;
      checks.push({ ok: ALL_OPS.has(s.op), text: `Step ${n} uses a known operation (${s.op})` });
      if (s.column) {
        const exists = columns.includes(s.column);
        let text = `Step ${n} names a real column (${s.column})`;
        if (!exists) {
          const near = columns.map((c) => [c, editDistance(c, s.column)]).sort((x, y) => x[1] - y[1])[0];
          text = `Step ${n}: there is no column named ${s.column}` + (near && near[1] <= 3 ? `. Did it mean ${near[0]}?` : ".");
        }
        checks.push({ ok: exists, text });
        if (exists && s.aggregate) checks.push({ ok: colValues(rows, s.column).length > 0, text: `Step ${n} works on a numeric column` });
      }
      if (s.partitions) {
        const ok = s.partitions.every((p) => labels.has(p));
        checks.push({ ok, text: `Step ${n} only uses groups made by earlier steps` });
      }
      if (s.label) labels.add(s.label);
    });
    return checks;
  }

  // ---------- words ----------
  function stepWords(s) {
    switch (s.op) {
      case "AGGREGATE_COLUMN":
        return `Take ${s.column} and find its ${AGG_WORDS[s.aggregate] || s.aggregate}.`;
      case "SPLIT_BY_THRESHOLD": {
        const side = { gt: "above", gte: "at or above", lt: "below", lte: "at or below" }[s.comparator];
        return `Keep the readings whose ${s.column} is ${side} its ${s.threshold}. Call them the ${pretty(s.label)}.`;
      }
      case "AGGREGATE_PARTITIONS":
        return `Find the ${AGG_WORDS[s.aggregate] || s.aggregate} ${s.column} in the ${s.partitions.map(pretty).join(" and the ")}.`;
      case "COMPARE_PARTITIONS":
        return "Compare the two groups and report the difference.";
      default:
        return s.op;
    }
  }

  function answerWords(key, res) {
    const t = traces[key];
    if (t.path === "rejected") return { big: "This data can't answer that.", sub: t.reason };
    if (key === "max" || key === "max_cached" || key === "max_reworded") {
      const top = rows.reduce((a, r) => (r.accel_variance > a.accel_variance ? r : a), rows[0]);
      const maxTime = top && top.timestamp ? top.timestamp.slice(11, 16) : "";
      return { big: `The roughest reading had an acceleration variance of ${fmt(res.result)}.`, sub: `It is circled on the map${maxTime ? ", recorded at " + maxTime : ""}.` };
    }
    if (key === "north_south") {
      const r = res.result;
      const ratio = r.above_median / r.below_median;
      return {
        big: `Yes. The north half averaged ${r.above_median.toFixed(2)}, about ${ratio.toFixed(1)} times the south half's ${r.below_median.toFixed(2)}.`,
        sub: "Average acceleration variance on each side of the route's median latitude.",
      };
    }
    return { big: fmt(res.result), sub: "" };
  }

  // ---------- map ----------
  function drawMap(highlight) {
    const svg = $("map");
    const W = 400, H = 260, pad = 18;
    const lats = rows.map((r) => r.latitude), lons = rows.map((r) => r.longitude);
    const minLat = Math.min(...lats), maxLat = Math.max(...lats), minLon = Math.min(...lons), maxLon = Math.max(...lons);
    const k = Math.cos((((minLat + maxLat) / 2) * Math.PI) / 180);
    const sx = (W - 2 * pad) / ((maxLon - minLon) * k || 1), sy = (H - 2 * pad) / (maxLat - minLat || 1);
    const s = Math.min(sx, sy);
    const ox = (W - (maxLon - minLon) * k * s) / 2, oy = (H - (maxLat - minLat) * s) / 2;
    const X = (lon) => ox + (lon - minLon) * k * s;
    const Y = (lat) => H - oy - (lat - minLat) * s;
    const vs = rows.map((r) => r.accel_variance).sort((a, b) => a - b);
    const q = (v) => {
      let lo = 0, hi = vs.length - 1;
      while (lo < hi) { const m = (lo + hi) >> 1; if (vs[m] < v) lo = m + 1; else hi = m; }
      return lo / (vs.length - 1);
    };
    const color = (v) => {
      const t = q(v);
      const stops = [[207, 232, 216], [242, 193, 78], [209, 73, 91]];
      const [a, b, u] = t < 0.5 ? [stops[0], stops[1], t * 2] : [stops[1], stops[2], (t - 0.5) * 2];
      return `rgb(${a.map((c, i) => Math.round(c + (b[i] - c) * u)).join(",")})`;
    };
    let html = "";
    let maxRow = rows[0];
    rows.forEach((r) => { if (r.accel_variance > maxRow.accel_variance) maxRow = r; });
    rows.forEach((r) => {
      html += `<circle cx="${X(r.longitude).toFixed(1)}" cy="${Y(r.latitude).toFixed(1)}" r="2.6" fill="${color(r.accel_variance)}"/>`;
    });
    if (highlight === "max") {
      const x = X(maxRow.longitude), y = Y(maxRow.latitude);
      html += `<circle class="hit" cx="${x}" cy="${y}" r="7" fill="${color(maxRow.accel_variance)}"/>`;
      html += `<text class="tag" x="${x + 10}" y="${y + 4}">roughest: ${fmt(maxRow.accel_variance)}</text>`;
    }
    if (highlight === "north_south") {
      const m = median(lats);
      const y = Y(m);
      html += `<line class="split" x1="${pad}" x2="${W - pad}" y1="${y}" y2="${y}"/>`;
      html += `<text class="tag" x="${pad}" y="${y - 6}">north half</text><text class="tag" x="${pad}" y="${y + 16}">south half</text>`;
    }
    svg.innerHTML = html;
  }

  // ---------- render ----------
  function render(key) {
    current = key;
    const t = traces[key];
    document.querySelectorAll("[data-trace]").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.trace === key)));
    let res = null, err = null;
    if (t.path !== "rejected") {
      try { res = execute(t.plan); } catch (e) { err = e; }
    }

    // hero answer
    const a = $("hero-answer");
    const w = res || t.path === "rejected" ? answerWords(key, res) : { big: "Could not replay this plan.", sub: err && err.message };
    a.className = "answer" + (t.path === "rejected" ? " rejected" : "");
    a.innerHTML = `<p class="big">${esc(w.big)}</p><p class="muted small">${esc(w.sub)}</p>` +
      (t.plan.length ? `<p class="plan-inline">${t.plan.map((s) => esc(s.op)).join(" &rarr; ")}</p>` : "");
    drawMap(t.path === "rejected" ? null : key === "north_south" ? "north_south" : "max");

    // stage bar
    const state = t.path === "rejected"
      ? { profile: "done", route: "done", plan: "stop", check: "", run: "" }
      : { profile: "done", route: "done", plan: "done", check: broken ? "stop" : "done", run: broken ? "" : "done" };
    document.querySelectorAll("#stages li").forEach((li) => { li.className = state[li.dataset.stage] || ""; });

    // profile: highlight columns the plan uses
    const used = new Set(t.plan.map((s) => s.column).filter(Boolean));
    document.querySelectorAll("#profile tbody tr").forEach((tr) => tr.classList.toggle("used", used.has(tr.dataset.col)));

    // palette
    const usedOps = new Set(t.plan.map((s) => s.op));
    const excluded = new Set((t.route && t.route.excluded) || []);
    $("palette").innerHTML = FAMILIES.map((f) =>
      `<div class="family${excluded.has(f.key) ? " out" : ""}"><h4>${esc(f.name)}</h4>` +
      f.ops.map((o) => `<span class="op${usedOps.has(o) ? " used" : ""}">${o}</span>`).join("") + "</div>").join("");

    // plan
    $("plan").innerHTML = t.path === "rejected"
      ? `<div class="refuse"><b>No plan.</b> ${esc(t.reason)}</div>`
      : "<ol>" + t.plan.map((s) => `<li><p class="words">${esc(stepWords(s))}</p><code>${esc(JSON.stringify(s))}</code></li>`).join("") + "</ol>";

    // check
    if (t.path === "rejected") {
      $("check").innerHTML = '<p class="muted">Nothing to check. The question was turned down at planning.</p>';
      $("break-plan").hidden = true;
    } else {
      $("break-plan").hidden = false;
      const plan = broken ? t.plan.map((s, i) => (i === 0 && s.column ? { ...s, column: s.column.replace("variance", "varience").replace("latitude", "latitdue") } : s)) : t.plan;
      const checks = validate(plan);
      const pass = checks.every((c) => c.ok);
      $("check").innerHTML = checks.map((c) => `<div class="row ${c.ok ? "ok" : "bad"}"><span class="mark">${c.ok ? "&#10003;" : "&#10007;"}</span><span>${esc(c.text)}</span></div>`).join("") +
        `<p class="verdict">${pass ? "The plan fits the table. It runs next." : "The plan doesn't fit the table. It goes back to the model and does not run."}</p>`;
    }

    // run
    if (t.path === "rejected") {
      $("run").innerHTML = '<p class="muted">Nothing ran, so no made-up answer was given.</p>';
    } else if (broken) {
      $("run").innerHTML = '<p class="muted">Nothing ran. The check stopped the broken plan first.</p>';
    } else if (res) {
      const recorded = t.result;
      const same = JSON.stringify(roundAll(stripMeta(res.result))) === JSON.stringify(roundAll(recorded));
      let body = "";
      if (typeof res.result === "number") {
        body = `<p class="value">${fmt(res.result)}</p><p class="muted small">${esc(stepWords(t.plan[t.plan.length - 1]))}</p>`;
      } else {
        const r = res.result;
        const max = Math.max(r.above_median, r.below_median);
        body = `<div class="bars">` + ["above_median", "below_median"].map((k) =>
          `<div class="bar"><span>${pretty(k)}</span><i style="width:${(100 * r[k]) / max}%"></i><span>${fmt(r[k])}</span></div>`).join("") + "</div>" +
          `<p class="muted small">Average acceleration variance. ${res.parts.above_median.rows.length} and ${res.parts.below_median.rows.length} readings.</p>`;
      }
      $("run").innerHTML = body + `<p class="match">${same ? "Matches the answer from the recorded run." : "Differs from the recorded run."}</p>`;
    }
  }
  const stripMeta = (r) => r;
  function roundAll(v) {
    if (typeof v === "number") return Number(v.toFixed(6));
    if (v && typeof v === "object") { const o = {}; Object.keys(v).sort().forEach((k) => (o[k] = roundAll(v[k]))); return o; }
    return v;
  }

  function renderProfile() {
    $("row-count").textContent = rows.length.toLocaleString();
    $("col-count").textContent = columns.length;
    const body = $("profile").querySelector("tbody");
    body.innerHTML = columns.map((c) => {
      const xs = colValues(rows, c);
      const type = xs.length ? "number" : "time";
      const range = xs.length ? `${fmt(Math.min(...xs))} to ${fmt(Math.max(...xs))}` : (() => { const ts = rows.map((r) => r[c]).sort(); return `${ts[0].slice(11, 16)} to ${ts[ts.length - 1].slice(11, 16)}`; })();
      return `<tr data-col="${esc(c)}"><td>${esc(c)}</td><td>${type}</td><td>${esc(range)}</td></tr>`;
    }).join("");
    const t = $("profile");
    const wrap = document.createElement("div");
    wrap.className = "profile-scroll";
    t.parentNode.insertBefore(wrap, t);
    wrap.appendChild(t);
  }

  function quiz(guess) {
    const hit = traces.max_cached, miss = traces.max_reworded;
    $("quiz-answer").innerHTML =
      `<p><b>${guess === "no" ? "Right" : "Not here"}: the live demo did not reuse it.</b> It looks up stored plans by exact wording, so this rewording was planned from scratch. The model wrote the same one-step plan and got ${fmt(miss.result)}.</p>` +
      `<p>The original wording did reuse the stored plan: a smaller model filled in the column, and the step was checked and run, giving ${fmt(hit.result)}.</p>` +
      `<p class="small muted">Matching by meaning rather than exact wording is in the research code but switched off in the hosted demo.</p>`;
    document.querySelectorAll("[data-guess]").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.guess === guess)));
  }

  // ---------- boot ----------
  Promise.all([fetch("data/bus.csv").then((r) => r.text()), fetch("traces/bus.json").then((r) => r.json())])
    .then(([csv, tr]) => {
      const d = parseCSV(csv);
      rows = d.rows; columns = d.columns; traces = tr.traces;
      $("recorded").textContent = tr.recorded + ". " + tr.source;
      renderProfile();
      render("max");
      document.querySelectorAll("[data-trace]").forEach((b) => b.addEventListener("click", () => { broken = false; $("break-plan").setAttribute("aria-pressed", "false"); $("break-plan").textContent = "Break the plan"; render(b.dataset.trace); }));
      document.querySelectorAll("[data-guess]").forEach((b) => b.addEventListener("click", () => quiz(b.dataset.guess)));
      $("break-plan").addEventListener("click", (e) => {
        broken = !broken;
        e.currentTarget.setAttribute("aria-pressed", String(broken));
        e.currentTarget.textContent = broken ? "Fix the plan" : "Break the plan";
        render(current);
      });
    })
    .catch((e) => { $("hero-answer").innerHTML = `<p class="muted">Could not load the demo data: ${esc(e.message)}</p>`; });

  $("copy-bib").addEventListener("click", (e) => {
    const btn = e.currentTarget;
    navigator.clipboard && navigator.clipboard.writeText($("bibtex").textContent).then(() => {
      btn.textContent = "Copied";
      setTimeout(() => (btn.textContent = "Copy BibTeX"), 1800);
    });
  });
})();
