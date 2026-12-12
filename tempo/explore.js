// Charts share one date cursor. Missing observations remain gaps.
function displayValue(key, n) {
  if (n == null) return "No reading";
  if (key === "load") return n.toFixed(1) + " AU";
  if (key === "swim") return Math.round(n) + " m";
  if (key === "sleep") return time(n);
  return val(key, n);
}
function lineChart(key, values, color, label, zero = false) {
  const clean = values.filter(finite);
  if (!clean.length) return '<p class="empty">No readings in this period.</p>';
  const low = zero ? 0 : Math.min(...clean),
    high = Math.max(...clean),
    n = values.length;
  const Y = (v) => (high === low ? 48 : 90 - (80 * (v - low)) / (high - low));
  let line = "",
    dots = "",
    start = true;
  values.forEach((v, i) => {
    if (!finite(v)) {
      start = true;
      return;
    }
    const x = (i / (n - 1)) * 500,
      y = Y(v);
    line += (start ? "M" : "L") + x + " " + y;
    start = false;
    if (n <= 180 || (!finite(values[i - 1]) && !finite(values[i + 1])))
      dots += `<ellipse cx="${x}" cy="${y}" rx="${n > 28 ? 2 : 3.3}" ry="${n > 28 ? 1.7 : 2.6}" fill="${color}"/>`;
  });
  return `<div class="interactive" data-chart="${key}" data-values="${JSON.stringify(values)}" style="--accent:${color}" role="slider" tabindex="0" aria-label="${label}. Arrow keys change day. Enter opens day." aria-valuemin="1" aria-valuemax="${n}" aria-valuenow="${n}">
 <svg viewBox="0 0 500 100" preserveAspectRatio="none" aria-hidden="true">${[10, 50, 90].map((y) => `<path d="M0 ${y}H500" stroke="#dce4e1" stroke-dasharray="4 4"/>`).join("")}<path d="${line}" fill="none" stroke="${color}" stroke-width="2.1" stroke-linejoin="round" vector-effect="non-scaling-stroke"/>${dots}</svg>
 <div class="pointer"><i></i></div><div class="bubble"></div></div>`;
}
function cursor(chart, index) {
  const values = JSON.parse(chart.dataset.values),
    n = values.length;
  index = clamp(index, 0, n - 1);
  const v = values[index],
    day = add(db.today, index - n + 1),
    x = index / (n - 1),
    k = chart.dataset.chart;
  const good = values.filter(finite),
    lo = ["swim", "load"].includes(k) ? 0 : Math.min(...good),
    hi = Math.max(...good);
  chart.classList.add("scrub");
  chart.dataset.day = day;
  const label =
    fmt(day, {
      weekday: "short",
      day: "numeric",
      month: "short",
      ...(range > 365 ? { year: "2-digit" } : {}),
    }) +
    " · " +
    displayValue(k, v);
  chart.setAttribute("aria-valuenow", index + 1);
  chart.setAttribute("aria-valuetext", label);
  const bubble = chart.querySelector(".bubble"),
    bar = chart.querySelector(".pointer");
  bar.style.left = 100 * x + "%";
  bar.firstChild.hidden = v == null;
  if (v != null) bar.firstChild.style.top = (hi === lo ? 48 : 90 - (80 * (v - lo)) / (hi - lo)) + "%";
  bubble.textContent = label;
  bubble.style.left =
    clamp(
      x * chart.clientWidth - bubble.offsetWidth / 2,
      0,
      Math.max(0, chart.clientWidth - bubble.offsetWidth),
    ) + "px";
}
function wire() {
  const charts = Array.from(document.querySelectorAll(".interactive"));
  for (const chart of charts) {
    const n = +chart.getAttribute("aria-valuemax");
    const selectAt = (e) => {
      const box = chart.getBoundingClientRect();
      return Math.round(((e.clientX - box.left) / box.width) * (n - 1));
    };
    const move = (i) => {
      for (const panel of charts) cursor(panel, i);
    };
    const leave = () => charts.forEach((c) => c.classList.remove("scrub"));
    chart.onpointermove = (e) => move(selectAt(e));
    chart.onpointerdown = (e) => move(selectAt(e));
    chart.onpointerleave = leave;
    chart.onblur = leave;
    chart.onfocus = () => move(+chart.getAttribute("aria-valuenow") - 1);
    chart.onclick = (e) => {
      if (e.detail) move(selectAt(e));
      openDay(chart.dataset.day || db.today);
    };
    chart.onkeydown = (e) => {
      let idx = +chart.getAttribute("aria-valuenow") - 1;
      if (e.key === "ArrowRight") idx++;
      else if (e.key === "ArrowLeft") idx--;
      else if (e.key === "Home") idx = 0;
      else if (e.key === "End") idx = n - 1;
      else if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        openDay(chart.dataset.day || db.today);
        return;
      } else return;
      e.preventDefault();
      move(idx);
    };
  }
}
function readingTable() {
  const ks = Object.keys(meta);
  return `<section class="card"><div class="between sectionHead"><h2>Daily readings</h2><button class="btn" data-csv="health">${icon("download", 16)} CSV</button></div><div class="scroll"><table><thead><tr><th>Date</th>${ks.map((k) => "<th>" + meta[k][0] + "</th>").join("")}</tr></thead><tbody>${days()
    .reverse()
    .map(
      (d) =>
        `<tr><td><button class="link" data-day="${d.date}">${fmt(d.date)} →</button></td>${ks.map((k) => "<td>" + val(k, d[k]) + "</td>").join("")}</tr>`,
    )
    .join("")}</tbody></table></div></section>`;
}
function health() {
  const ks = Object.keys(meta);
  return `<p class="guide">Hover or drag to compare the same date across charts. Select a day to see its readings and sessions.</p><div class="recGrid">${ks
    .map((k) => {
      const values = stats(k),
        a = values.filter(finite),
        today = val(k, db.days[db.today][k]);
      return `<section class="card"><div class="between"><h3>${meta[k][0]}</h3><button class="link" data-one="${k}">CSV ↓</button></div><div class="numline"><b>${val(k, avg(a))}</b><small>${a.length} / ${range} days</small></div><small>Period average</small>
 ${lineChart(k, values, meta[k][2], meta[k][0])}<div class="between"><small>${fmt(add(db.today, 1 - range))}</small><small>Today &nbsp; ${today}</small></div></section>`;
    })
    .join(
      "",
    )}<section class="card"><div class="between"><h3>Cardiovascular load</h3><button class="link" data-csv="load">CSV ↓</button></div><div class="numline"><b>${loadSeries().some((d) => d.scored) ? sum(loadSeries(), "trimp").toFixed(0) : "—"} AU</b><button class="link" data-view="3">Metrics →</button></div><small>Period total · scored activities</small>${lineChart(
    "load",
    loadSeries().map((d) => d.trimp),
    "#de653c",
    "Daily load",
    true,
  )}<div class="between"><small>${fmt(add(db.today, 1 - range))}</small><small>Today</small></div></section></div>${readingTable()}`;
}
function openDay(day) {
  const d = db.days[day];
  if (!d) return;
  currentDay = day;
  const list = acts.filter((a) => a.date === day),
    load = loadSeries(depth()).find((x) => x.date === day),
    limit = add(db.today, 1 - range);
  dialog(
    `<div class="between"><div class="eyebrow">Daily detail</div>${closeBtn}</div><div class="between">
 <button class="btn" aria-label="Previous day" data-day="${add(day, -1)}" ${day <= limit ? "disabled" : ""}>‹</button><h2>${fmt(day, { weekday: "short", day: "numeric", month: "short", ...(range > 365 ? { year: "2-digit" } : {}) })}</h2><button class="btn" aria-label="Next day" data-day="${add(day, 1)}" ${day === db.today ? "disabled" : ""}>›</button></div>
 <div class="detail">${Object.keys(meta)
   .map((k) => `<div><small>${meta[k][0]}</small><b>${val(k, d[k])}</b></div>`)
   .join(
     "",
   )}<div><small>Training time</small><b>${time(load.seconds)}</b></div><div><small>Load · ${load.scored}/${list.length} scored</small><b>${displayValue("load", load.trimp)}</b></div></div>
 <h3>Sessions</h3>${rows(list)}<button id="exportDay" class="btn fill">Export this day · CSV</button>`,
    true,
  );
}
const swimPace = (a) =>
  a.distance > 0 ? clock(((a.movingDuration || a.duration) * 100) / a.distance) + " /100 m" : "—";
function swimPage(list) {
  const swims = list.filter((a) => a.kind === "Swim"),
    d = sum(swims, "distance"),
    valid = swims.filter((a) => a.distance > 0 && (a.movingDuration || a.duration) > 0);
  const total = valid.reduce((s, a) => s + (a.movingDuration || a.duration), 0);
  const v = days().map((day) =>
    sum(
      swims.filter((a) => a.date === day.date),
      "distance",
    ),
  );
  return `<div class="stack"><section class="pool"><div class="eyebrow">${swims.length} swims · ${range} days</div><div class="numline"><b>${Math.round(d).toLocaleString("en-GB")} <em>metres</em></b></div><div class="row"><span>${time(sum(swims, "duration"))} in the water</span><span>${valid.length ? clock((100 * total) / sum(valid, "distance")) + " /100 m" : "No pace yet"}</span></div></section>
 ${
   swims.length
     ? `<div class="recGrid"><section class="card"><h2>Distance per day</h2>${lineChart("swim", v, colors.Swim, "Swim distance", true)}<div class="between"><small>${fmt(add(db.today, 1 - range))}</small><small>Today</small></div></section>
 <section class="card"><h2>Pool & open water</h2><div class="detail two">${[
   ["Pool lengths", sum(swims, "activeLengths") || "—"],
   ["Longest swim", Math.round(Math.max(0, ...swims.map((a) => a.distance || 0))) + " m"],
   ["Strokes", sum(swims, "strokes") || "—"],
   ["Mean SWOLF", Math.round(avg(swims.map((a) => a.averageSwolf).filter((x) => x > 0))) || "—"],
 ]
   .map(([l, x]) => `<div><small>${l}</small><b>${x}</b></div>`)
   .join(
     "",
   )}</div><p class="note">Pace uses moving time when available, otherwise timer time. Compare SWOLF across the same pool length and stroke.</p></section></div>`
     : ""
 }
 <section class="card"><div class="between sectionHead"><h2>Swim sessions</h2><button class="btn" data-csv="swims">CSV</button></div>${swims.length ? rows(swims) : '<div class="empty"><h3>Ready for your first swim</h3><p>Pool and open-water swims will appear here after Garmin sync. Try a wider date range if you have swum before.</p></div>'}</section></div>`;
}
function detailExtras(a) {
  const load = loadOf(a),
    swim = a.kind === "Swim";
  const m = [
    ["HR load", load.value != null ? load.value.toFixed(1) + " AU" : "—"],
    ["Source", load.method],
    ["Garmin load", a.activityTrainingLoad?.toFixed(1) ?? "—"],
  ];
  if (swim)
    m.push(
      ["Pace", swimPace(a)],
      ["Pool length", a.poolLength ? a.poolLength / 100 + " m" : null],
      ["Lengths", a.activeLengths],
      ["Strokes", a.strokes],
      ["SWOLF", a.averageSwolf],
    );
  return `<div class="detail">${m
    .filter(([l, v]) => v)
    .map(([l, v]) => `<div><small>${l}</small><b>${v}</b></div>`)
    .join("")}</div>
 <div class="row miniTools"><button class="btn" id="exportAct">Session CSV</button><button class="btn" id="samples">Read sensor data</button></div><div id="sampleStatus" class="note">${streams.has(a.id) ? "Samples loaded · " + streams.get(a.id).points.length + " records." : ""}</div>
 <div class="row miniTools" id="streamTools" ${streams.has(a.id) ? "" : 'style="display:none"'}><button class="btn" id="rawCSV">Sensor CSV</button>${a.kind === "Run" && a.duration >= 1800 ? '<button class="btn" id="useRun">View 30 min test</button>' : ""}</div>${trace(a)}`;
}
document.addEventListener("click", async (e) => {
  const b = e.target.closest("button");
  if (!b) return;
  if (b.dataset.day) openDay(b.dataset.day);
  if (b.dataset.one) openExport("health", b.dataset.one);
  if (b.id === "samples") {
    const a = active,
      el = $("#sampleStatus");
    b.disabled = true;
    el.textContent = "Reading original FIT samples…";
    try {
      const pack = await getStream(a);
      if (!el.isConnected) return;
      details(a);
      const v = loadOf(a);
      $("#sampleStatus").textContent =
        pack.points.length +
        " records · " +
        Math.round((v.coverage || 0) * 100) +
        "% HR coverage · " +
        v.method;
      draw();
    } catch (err) {
      b.disabled = false;
      el.textContent = err.message;
    }
  }
  if (b.id === "useRun") {
    modal.close();
    trialID = active.id;
    confirmed = false;
    chosenStart = null;
    view = 3;
    draw();
    $("#review")?.closest("section").scrollIntoView({ block: "center" });
  }
});

// Render a bounded min/max envelope, but inspect the nearest original sample.
function trace(a) {
  const p = streams.get(a.id)?.points;
  if (!p || p.length < 2) return "";
  const duration = p.at(-1)[0],
    power = a.kind === "Ride" && p.some((x) => x[3] > 0);
  if (!duration) return "";
  const secondary = power ? 3 : 5;
  const path = (key, color) => {
    let min = Infinity,
      max = -Infinity;
    for (const row of p)
      if (row[key] >= 0) {
        min = Math.min(min, row[key]);
        max = Math.max(max, row[key]);
      }
    if (!finite(min)) return "";
    let d = "",
      prior = -1;
    for (let i = 0; i < p.length; ) {
      const bucket = Math.floor((p[i][0] / duration) * 520);
      let low = i,
        high = i,
        j = i + 1;
      if (p[i][key] < 0) {
        prior = -1;
        i++;
        continue;
      }
      while (
        j < p.length &&
        Math.floor((p[j][0] / duration) * 520) === bucket &&
        p[j][key] >= 0 &&
        p[j][0] - p[j - 1][0] <= 15
      ) {
        if (p[j][key] < p[low][key]) low = j;
        if (p[j][key] > p[high][key]) high = j;
        j++;
      }
      for (const idx of new Set([i, Math.min(low, high), Math.max(low, high), j - 1])) {
        const x = p[idx];
        d +=
          (prior < 0 || x[0] - prior > 15 ? "M" : "L") +
          ((520 * x[0]) / duration).toFixed(2) +
          " " +
          (max === min ? 50 : 93 - (86 * (x[key] - min)) / (max - min)).toFixed(2);
        prior = x[0];
      }
      i = j;
    }
    return `<path d="${d}" fill="none" stroke="${color}" stroke-width="1.5" vector-effect="non-scaling-stroke" stroke-linejoin="round"/>`;
  };
  return `<div class="traceBlock"><div class="legend"><span><i class="dot" style="background:#e96238"></i>Heart rate</span><span><i class="dot" style="background:#148788"></i>${power ? "Power" : "Speed"}</span><small>Independent scales</small></div>
 <div id="trace" role="slider" aria-label="Recorded samples, arrow keys move through the session" aria-valuemin="0" aria-valuemax="${p.length - 1}" aria-valuenow="0" tabindex="0">
 <svg viewBox="0 0 520 100" preserveAspectRatio="none" aria-hidden="true">${path(secondary, "#148788")}${path(2, "#e96238")}</svg><i></i></div>
 <div class="between"><small>0:00</small><small>${clock(duration)}</small></div><div id="sampleReadout" class="note"></div></div>`;
}
function wireTrace(a) {
  const graph = $("#trace"),
    p = streams.get(a.id)?.points;
  if (!graph || !p) return;
  function move(i) {
    const [s, m, hr, w, cd, v] = p[i],
      speed = !(v > 0)
        ? ""
        : a.kind === "Run"
          ? clock(1000 / v) + " /km"
          : (3.6 * v).toFixed(1) + " km/h";
    const text = [
      clock(s) === "—" ? "0:00" : clock(s),
      m >= 0 ? (m / 1000).toFixed(2) + " km" : "",
      hr > 0 ? hr + " bpm" : "HR unavailable",
      speed,
      w >= 0 ? w + " W" : "",
    ]
      .filter(Boolean)
      .join(" · ");
    $("#sampleReadout").textContent = text;
    graph.querySelector("i").style.left = (100 * s) / p.at(-1)[0] + "%";
    graph.setAttribute("aria-valuenow", i);
    graph.setAttribute("aria-valuetext", text);
  }
  graph.onpointermove = graph.onpointerdown = (e) => {
    const box = graph.getBoundingClientRect(),
      at = ((e.clientX - box.left) * p.at(-1)[0]) / box.width;
    let l = 0,
      r = p.length - 1;
    while (l < r) {
      const mid = (l + r) >> 1;
      if (p[mid][0] < at) l = mid + 1;
      else r = mid;
    }
    move(l > 0 && at - p[l - 1][0] < p[l][0] - at ? l - 1 : l);
  };
  graph.onkeydown = (e) => {
    if (["ArrowLeft", "ArrowRight"].includes(e.key)) {
      e.preventDefault();
      move(
        clamp(
          +graph.getAttribute("aria-valuenow") + (e.key === "ArrowRight" ? 1 : -1),
          0,
          p.length - 1,
        ),
      );
    }
  };
  move(0);
}
