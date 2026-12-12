// Models use the selected period. HR calibration uses the full available baseline.
const races = [
  [5000, "5K"],
  [10000, "10K"],
  [21097.5, "Half marathon"],
  [42195, "Marathon"],
];
const bestTargets = [400, 800, 1000, 1500, 3000, 5000, 10000, 21097.5, 42195];
const finite = Number.isFinite,
  clamp = (x, low, high) => Math.max(low, Math.min(x, high));
function median(values) {
  const a = values.filter(finite).sort((a, b) => a - b),
    mid = Math.floor(a.length / 2);
  return a.length ? (a.length % 2 ? a[mid] : (a[mid - 1] + a[mid]) / 2) : null;
}
let streams = new Map(),
  analysis = new Map(),
  trialID = "",
  raceChoice = "",
  manualRace = null,
  kValue = 1.07,
  hrUser = {},
  chosenStart = null,
  confirmed = false,
  scanning = false,
  currentDay = "",
  generation = 0;
function resetLab() {
  streams.clear();
  analysis.clear();
  trialID = raceChoice = currentDay = "";
  manualRace = chosenStart = null;
  confirmed = scanning = false;
  generation++;
  hrUser = {};
  kValue = 1.07;
}
function prepare() {
  const valid = new Set(acts.map((a) => a.id));
  for (const id of streams.keys())
    if (!valid.has(id)) {
      streams.delete(id);
      analysis.delete(id);
    }
  if (!preview)
    try {
      const stored = JSON.parse(localStorage.getItem("tempoCalibrationV2"));
      if (stored && typeof stored === "object") hrUser = stored;
    } catch {}
  for (const a of acts) {
    if (streams.get(a.id)?.laps?.length) lapCache[a.id] = streams.get(a.id).laps;
  }
}
function calibration() {
  const maxObs = Math.max(
    0,
    ...acts
      .filter((a) => ["Run", "Ride", "Swim"].includes(a.kind))
      .map((a) => a.maxHR)
      .filter((x) => x >= 110 && x <= 235),
  );
  const prof = (db.profiles || []).filter((p) => p.max > 100 && p.max <= 235),
    p =
      prof.find((x) => /run/i.test(x.sport)) ||
      prof.find((x) => /default|general/i.test(x.sport)) ||
      prof[0];
  const base = median(
    days(28)
      .map((d) => d.rhr)
      .filter((x) => x >= 28 && x <= 110),
  );
  const override = hrUser.max >= 100 && hrUser.max <= 235,
    restOverride = hrUser.rest >= 28 && hrUser.rest <= 110;
  return {
    max: override ? Number(hrUser.max) : p?.max || maxObs || null,
    rest: restOverride ? Number(hrUser.rest) : base || p?.rest || null,
    maxLabel: override ? "Manual" : p?.max ? "Garmin zones" : "Observed peak",
    restLabel: restOverride ? "Manual" : base ? "28-day median" : "Garmin zones",
    maxObs,
    lt:
      prof.find((x) => /run/i.test(x.sport))?.lt ||
      acts.find((a) => a.kind === "Run" && a.lactateThresholdBpm > 0)?.lactateThresholdBpm,
    curve: hrUser.curve === "F" ? "F" : "M",
  };
}
function impulse(seconds, hr, c) {
  if (!(c.max > c.rest && c.rest > 0 && seconds > 0 && hr >= c.rest && hr <= c.max + 3)) return null;
  const r = clamp((hr - c.rest) / (c.max - c.rest), 0, 1);
  return (
    (seconds / 60) * r * (c.curve === "F" ? 0.86 * Math.exp(1.67 * r) : 0.64 * Math.exp(1.92 * r))
  );
}
function loadOf(a, c = calibration()) {
  const basic = impulse(a.duration, a.averageHR, c),
    an = analysis.get(a.id);
  let covered = 0,
    total = 0;
  if (an)
    for (const [hr, sec] of an.hist) {
      const v = impulse(sec, hr, c);
      if (v != null) {
        covered += sec;
        total += v;
      }
    }
  const fraction = a.duration > 0 ? covered / a.duration : 0;
  // Avoid extrapolating over large sensor gaps or long pauses.
  const usable = an && fraction >= 0.95 && fraction <= 1.05 && an.span <= a.duration * 1.05;
  return {
    value: usable ? total : basic,
    method: usable ? "FIT samples" : basic != null ? "Session mean" : "Unavailable",
    basic,
    coverage: an ? fraction : null,
  };
}
function loadSeries(n = range) {
  const grouped = new Map();
  for (const a of acts) {
    if (!grouped.has(a.date)) grouped.set(a.date, []);
    grouped.get(a.date).push(a);
  }
  const cal = calibration(),
    all = days(depth()).map((d) => {
      const list = grouped.get(d.date) || [],
        scored = list.map((a) => ({ a, ...loadOf(a, cal) })).filter((x) => x.value != null);
      const x = {
        date: d.date,
        session_count: list.length,
        seconds: sum(list, "duration"),
        scored: scored.length,
        trimp: !list.length || scored.length ? sum(scored, "value") : null,
        fit_count: scored.filter((t) => t.method === "FIT samples").length,
      };
      sports.forEach((k) => {
        const sport = list.filter((a) => a.kind === k),
          measured = scored.filter((t) => t.a.kind === k);
        x[k + "_s"] = sum(sport, "duration");
        x[k + "_m"] = sum(sport, "distance");
        x[k + "_trimp"] = sport.length && !measured.length ? null : sum(measured, "value");
      });
      return x;
    });
  for (let i = 0; i < all.length; i++) {
    const w = all.slice(Math.max(0, i - 6), i + 1);
    all[i].rolling_7d =
      w.length === 7 && w.every((x) => x.scored === x.session_count) ? sum(w, "trimp") : null;
  }
  return all.slice(-n);
}
// FIT samples use wall-clock seconds. Blank or interrupted intervals are excluded.
function demoSeries(a) {
  if (a.name === "Threshold intervals") return sampleIntervals(a);
  const pts = [],
    n = Math.round(a.duration),
    step = Math.max(1, Math.ceil(n / 12000)),
    d = a.distance || 0;
  for (let t = 0; t < n + step; t += step) {
    let x = Math.min(t, n),
      q = x / n,
      v = 1 - 0.045 * Math.cos(2 * Math.PI * q);
    pts.push([
      x,
      d * (q - (0.045 * Math.sin(2 * Math.PI * q)) / (2 * Math.PI)),
      Math.round(a.averageHR - 9 + q * 18 + 3 * Math.sin(q * 15)),
      a.avgPower ? Math.round(v * a.avgPower) : -1,
      a.kind === "Run" ? 88 : 82,
      (v * d) / n,
    ]);
  }
  return { points: pts, laps: sampleLaps(a) };
}
function analyse(pts) {
  let hist = new Map(),
    span = pts.at(-1)[0] - pts[0][0],
    runs = [],
    run = [],
    best = {},
    windows = [];
  for (let i = 0; i < pts.length; i++) {
    let [t, d, h] = pts[i],
      pr = pts[i - 1];
    if (pr && t - pr[0] <= 15 && t > pr[0] && pr[2] > 0 && h > 0) {
      const hr = Math.round((h + pr[2]) / 2);
      hist.set(hr, (hist.get(hr) || 0) + t - pr[0]);
    }
    if (
      (pr && (t - pr[0] > 15 || t <= pr[0] || d < pr[1] || d - pr[1] > 10 * (t - pr[0]))) ||
      d < 0
    ) {
      if (run.length > 1) runs.push(run);
      run = [];
    }
    if (d >= 0) run.push([t, d, h]);
  }
  if (run.length > 1) runs.push(run);
  for (const seg of runs) {
    const times = [0],
      beats = [0];
    for (let i = 1; i < seg.length; i++) {
      const [t, , h] = seg[i],
        p = seg[i - 1],
        s = h > 0 && p[2] > 0 ? t - p[0] : 0;
      times.push(times[i - 1] + s);
      beats.push(beats[i - 1] + (s * (h + p[2])) / 2);
    }
    // Linear interpolation locates each crossing between consecutive observations.
    for (const dist of bestTargets) {
      if (seg.at(-1)[1] - seg[0][1] < dist) continue;
      for (let i = 0, j = 1; i < seg.length; i++) {
        const goal = seg[i][1] + dist;
        while (j < seg.length && seg[j][1] < goal) j++;
        if (j >= seg.length) break;
        const r = seg[j],
          l = seg[j - 1],
          s = l[0] + ((goal - l[1]) / (r[1] - l[1])) * (r[0] - l[0]) - seg[i][0];
        if (s > 0 && (!best[dist] || s < best[dist])) best[dist] = s;
      }
    }
    function atTime(t, j) {
      const l = seg[j - 1],
        r = seg[j],
        q = (t - l[0]) / (r[0] - l[0]);
      return [
        l[1] + q * (r[1] - l[1]),
        times[j - 1] + q * (times[j] - times[j - 1]),
        beats[j - 1] + q * (beats[j] - beats[j - 1]),
      ];
    }
    for (let i = 0, j = 1, k = 1; i < seg.length; i++) {
      const end = seg[i][0] + 1800;
      while (j < seg.length && seg[j][0] < end) j++;
      if (j === seg.length) break;
      while (seg[k][0] < end - 1200) k++;
      const [distance, seconds, weighted] = atTime(end, j),
        [, before, prior] = atTime(end - 1200, k);
      const covered = seconds - before,
        metres = distance - seg[i][1];
      if (metres > 1500 && metres < 13000)
        windows.push({
          start: seg[i][0],
          metres,
          pace: 1800000 / metres,
          hr: covered >= 1080 ? (weighted - prior) / covered : null,
          coverage: covered / 1200,
        });
    }
  }
  return {
    hist,
    span,
    best,
    windows,
    fast: windows.reduce((b, x) => (!b || b.metres < x.metres ? x : b), null),
  };
}
async function getStream(a) {
  if (streams.has(a.id)) return streams.get(a.id);
  const g = generation,
    pack = demo ? demoSeries(a) : await post("stream", { id: a.id, proof: a.proof });
  if (g !== generation) throw Error("Session changed.");
  if (!pack.points?.length) throw Error("No recorded samples available.");
  if (["Run", "Ride"].includes(a.kind)) updateExtra(a, { fit: performanceOf(pack.points, a.kind) });
  streams.set(a.id, pack);
  analysis.set(a.id, analyse(pack.points));
  if (pack.laps?.length) lapCache[a.id] = pack.laps;
  return pack;
}
function runSplits(list = inRange()) {
  const out = [];
  for (const a of list.filter((x) => x.kind === "Run")) {
    const an = analysis.get(a.id);
    for (const d of bestTargets) {
      const recorded = a["fastestSplit_" + Math.round(d)],
        fit = an?.best[d];
      let s = fit || recorded,
        source = fit ? "FIT distance" : "Garmin split";
      if (!s && Math.abs(a.distance - d) / d < 0.01) {
        s = ((a.elapsedDuration || a.duration) * d) / a.distance;
        source = "Scaled finish";
      }
      if (
        !s ||
        !(a.distance >= d * 0.99) ||
        d / s > 10 ||
        d / s < 1 ||
        s > (a.elapsedDuration || a.duration) * 1.03
      )
        continue;
      out.push({ id: a.id, a, d, s, source, pace: (1000 * s) / d });
    }
  }
  return out.sort((x, y) => x.s - y.s);
}
function bestSplits(splits = runSplits()) {
  return bestTargets.map((d) => splits.find((x) => x.d === d)).filter(Boolean);
}
function critical(points) {
  const p = points.filter((t) => t.d <= 5000 && t.s >= 45 && t.s <= 1800);
  const reason =
    "Need three distinct best splits, including a short effort and a longer one. Read a few faster runs below.";
  if (p.length < 3 || p.at(-1).s - p[0].s < 300 || p.at(-1).d < 3000 || p[0].d > 1500)
    return { p, reason };
  const x = avg(p.map((t) => t.s)),
    y = avg(p.map((t) => t.d)),
    sumP = (f) => p.reduce((s, t) => s + f(t), 0);
  const slope = sumP((t) => (t.s - x) * (t.d - y)) / sumP((t) => (t.s - x) ** 2),
    intercept = y - slope * x;
  const r2 = 1 - sumP((t) => (t.d - t.s * slope - intercept) ** 2) / sumP((t) => (t.d - y) ** 2);
  if (
    !(slope > 0 && intercept > 0 && intercept < 600 && r2 >= 0.98) ||
    p.some((t, i) => i > 0 && p[i - 1].s >= t.s)
  )
    return {
      p,
      reason: "The best splits are inconsistent. Look for GPS spikes, stops or missing hard efforts.",
    };
  return { p, slope, intercept, r2, pace: 1000 / slope };
}
function equivalent(t, d, d2, k) {
  return t * Math.pow(d2 / d, k);
}
function raceModel() {
  const eligible = runSplits().filter((x) => x.d >= 5000 && x.d / x.s < 7.2);
  const options = eligible
    .map((x) => ({ ...x, key: x.id + "-" + x.d, rank: equivalent(x.s, x.d, 10000, kValue) }))
    .sort((a, b) => a.rank - b.rank);
  const chosen = manualRace || options.find((x) => x.key === raceChoice) || options[0];
  const estimates = chosen
    ? races.map(([d, label]) => {
        const secs = equivalent(chosen.s, chosen.d, d, kValue),
          bounds = [1.06, 1.08]
            .map((k) => equivalent(chosen.s, chosen.d, d, k))
            .sort((a, b) => a - b);
        return { label, d, secs, pace: (secs * 1000) / d, low: bounds[0], high: bounds[1] };
      })
    : [];
  return { chosen, options, estimates };
}
const kmText = (d) => races.find((r) => r[0] === d)?.[1] || (d >= 1000 ? d / 1000 + " km" : d + " m");
function trialRuns() {
  return inRange()
    .filter((a) => a.kind === "Run" && a.duration >= 1800 && a.distance > 1500)
    .sort(
      (a, b) =>
        (a.fastestSplit_5000 || (5000 * a.duration) / a.distance) -
        (b.fastestSplit_5000 || (5000 * b.duration) / b.distance),
    );
}
function selectedTrial() {
  const a = trialRuns().find((a) => a.id === trialID);
  if (!a) return null;
  const an = analysis.get(a.id),
    w = an?.windows.find((x) => x.start === chosenStart) || an?.fast;
  return w ? { a, w, an } : null;
}
function racePanel() {
  const { chosen, options, estimates } = raceModel();
  return `<section class="card raceCard"><div class="between"><div><div class="eyebrow">Riegel model</div><h2>Race equivalents</h2></div><button class="btn" data-csv="races">CSV</button></div>
 <div class="fields"><label>Reference effort<select id="raceSelect"><option value="">Best 10K equivalent · automatic</option>${manualRace ? '<option value="manual" selected>Manual race result</option>' : ""}${options.map((o) => `<option value="${esc(o.key)}" ${!manualRace && raceChoice === o.key ? "selected" : ""}>${fmt(o.a.date)} · ${kmText(o.d)} · ${clock(o.s)} · ${esc(o.a.name)}</option>`).join("")}</select></label><button class="btn" id="manual">Enter race</button>
 <label>Exponent<select id="exp">${[1.06, 1.07, 1.08].map((v) => `<option ${v === kValue ? "selected" : ""}>${v}</option>`).join("")}</select></label></div>
 ${
   chosen
     ? `<div class="sourceLine">Using ${kmText(chosen.d)} in <strong>${clock(chosen.s)}</strong> · ${chosen.a ? `<button class="link" data-act="${chosen.a.index}">${fmt(chosen.a.date)} · ${chosen.source} →</button>` : "Entered result"}</div>
 <div class="raceGrid">${estimates.map((t) => `<button data-plan="${t.d}" class="raceItem"><span>${t.label} ${t.d === chosen.d ? "· reference" : "→"}</span><b>${clock(t.secs)}</b><strong>${clock(t.pace)} /km</strong><small>${t.d === chosen.d ? "Input time" : clock(t.low) + " – " + clock(t.high)}</small></button>`).join("")}</div>
 <p class="note">Select a distance for even splits. Ranges vary the exponent from 1.06 to 1.08 and show model sensitivity only. Training splits can understate race fitness. Marathon projections often assume more endurance than a runner has.</p>`
     : '<p class="note">No qualifying effort yet. Choose Enter race to use a result, or scan a run of 5 km or more.</p>'
 }</section>`;
}
function fitPanel() {
  const cs = critical(bestSplits()),
    p = cs.p;
  const last = p.at(-1),
    maxT = last?.s || 1,
    maxD = last?.d || 1;
  return `<section class="card"><div class="between"><h2>Critical speed</h2><button class="btn" data-csv="best">CSV</button></div>
 ${
   cs.slope
     ? `<div class="numline"><b>${clock(cs.pace)} <em>/km</em></b><small>${cs.slope.toFixed(2)} m/s · R² ${cs.r2.toFixed(3)}</small></div>
 <svg class="reg" role="img" aria-label="Best distance in metres versus elapsed seconds with fitted line" viewBox="0 0 400 126">
 ${[0, 0.5, 1].map((f) => `<path d="M37 ${104 - f * 90}H386" stroke="#dce4e1" stroke-dasharray="3 3"/><text x="0" y="${107 - f * 90}">${Math.round(maxD * f)}m</text>`).join("")}
 <path d="M37 ${104 - (cs.intercept / maxD) * 90} L386 ${104 - ((cs.slope * maxT + cs.intercept) / maxD) * 90}" stroke="#29898d" stroke-width="2.5"/>
 ${p.map((t) => `<circle cx="${37 + (349 * t.s) / maxT}" cy="${104 - (90 * t.d) / maxD}" r="5" fill="#fe6a3b" stroke="white"><title>${t.d} m · ${clock(t.s)}</title></circle>`).join("")}
 <text x="35" y="124">0 min</text><text x="384" y="124" text-anchor="end">${clock(maxT)}</text></svg>
 <p class="note">${p.length} best splits from ${new Set(p.map((x) => x.id)).size} recording${new Set(p.map((x) => x.id)).size === 1 ? "" : "s"} · D′ ${Math.round(cs.intercept)} m. Training estimate, sensitive to hills and non-maximal efforts. R² describes fit only.</p>`
     : `<p class="note">${cs.reason}</p>`
 }
 <div class="splitList">${p.map((t) => `<button data-act="${t.a.index}"><span>${kmText(t.d)}</span><b>${clock(t.s)}</b><small>${fmt(t.a.date)} →</small></button>`).join("")}</div></section>`;
}

function trialPanel() {
  const runs = trialRuns(),
    t = selectedTrial(),
    c = calibration(),
    selectedID = runs.find((a) => a.id === trialID)?.id || runs[0]?.id;
  return `<section class="card"><div class="between"><h2>Threshold field test</h2><button class="btn" data-csv="test" ${t ? "" : "disabled"}>CSV</button></div>
 <div class="fields"><label>Run of at least 30 minutes<select id="trial">${runs.length ? runs.map((a) => `<option value="${a.id}" ${a.id === selectedID ? "selected" : ""}>${fmt(a.date)} · ${(a.distance / 1000).toFixed(1)} km · ${esc(a.name)}</option>`).join("") : "<option>No eligible runs</option>"}</select></label>
 <button id="review" class="btn primary" ${!runs.length || scanning ? "disabled" : ""}>Analyse</button></div>
 <div id="reviewMsg" class="note" role="status"></div>
 ${
   t
     ? `<div class="eyebrow">${confirmed ? "Threshold estimate" : "30-minute benchmark · effort unconfirmed"}</div>
 <div class="detail two"><div><small>30 min pace</small><b>${clock(t.w.pace)} /km</b></div><div><small>Final 20 min HR</small><b>${t.w.hr ? Math.round(t.w.hr) + " bpm" : "—"}</b></div></div>
 <div class="between window"><small>Start · ${t.w.start ? clock(t.w.start) : "0:00"}${t.w.start === 0 ? " from start" : ""}</small><button class="link" id="fastest">Fastest 30 min</button></div>
 <input id="offset" type="range" min="0" max="${t.an.windows.length - 1}" value="${t.an.windows.indexOf(t.w)}" aria-label="Select start of 30-minute test">
 <p class="note">${(t.w.metres / 1000).toFixed(2)} km · ${Math.round(100 * t.w.coverage)}% HR coverage${c.lt ? " · Garmin running threshold " + Math.round(c.lt) + " bpm" : ""}. ${!t.w.hr ? "HR withheld below 90% coverage." : ""}</p>
 <label class="check"><input type="checkbox" id="confirmTT" ${confirmed ? "checked" : ""}> This was a hard, evenly paced 30-minute time trial.</label>`
     : `<p class="note">${selectedID === trialID && analysis.has(selectedID) ? "This file lacks 30 continuous minutes with valid distance samples. Try another run." : "Choose an effort to find its fastest continuous 30 minutes and see average HR over the final 20 minutes."}</p>`
 }
 <p class="note">Use the test only for a sustained maximal effort on a flat course. A progression or interval session is a benchmark. Published field-test errors were about 0.21 m/s and 8 bpm.</p>
 <button class="link" id="scan" ${scanning || !inRange().some((a) => a.kind === "Run") ? "disabled" : ""}>Scan up to 5 faster runs for splits →</button><div id="scanMsg" class="note" role="status"></div>
 </section>`;
}
function stressPanel() {
  const c = calibration(),
    series = loadSeries(),
    list = inRange(),
    scored = list.map((a) => ({ a, ...loadOf(a, c) })).filter((x) => x.value != null),
    total = sum(scored, "value");
  const n = sum(series, "fit_count"),
    ordered = scored.slice().sort((x, y) => y.value - x.value);
  const last = series.at(-1),
    prev = loadSeries(14)[6],
    diff =
      prev.rolling_7d && last.rolling_7d != null
        ? Math.round((last.rolling_7d / prev.rolling_7d - 1) * 100)
        : null;
  return `<section class="card stressPanel"><div class="between"><div><div class="eyebrow">Heart-rate load · Banister TRIMP</div><h2>Training stress</h2></div><div class="row"><button id="calibrate" class="btn">HR settings</button><button class="btn" data-csv="load">CSV</button></div></div>
 <div class="stressGrid"><div><div class="numline"><b>${scored.length ? Math.round(total).toLocaleString("en-GB") : "—"} <em>AU</em></b><small>${scored.length} of ${list.length} sessions scored</small></div>
 <p class="note">7 days · ${last.rolling_7d != null ? Math.round(last.rolling_7d) + " AU" : "Incomplete"}${diff != null ? " · " + (diff >= 0 ? "+" : "") + diff + "% vs prior week" : ""}</p>
 <div class="zone">${sports
   .map(
     (s) =>
       `<span style="background:${colors[s]};width:${
         total
           ? (100 *
               sum(
                 scored.filter((x) => x.a.kind === s),
                 "value",
               )) /
             total
           : 0
       }%"></span>`,
   )
   .join("")}</div>
 <div class="legend">${sports
   .map(
     (s) =>
       `<span><i class="dot" style="background:${colors[s]}"></i>${s} ${
         scored.some((x) => x.a.kind === s)
           ? Math.round(
               sum(
                 scored.filter((x) => x.a.kind === s),
                 "value",
               ),
             )
           : "—"
       }</span>`,
   )
   .join("")}</div>
 <p class="note">Max ${c.max || "—"} bpm · ${c.maxLabel}<br>Rest ${c.rest || "—"} bpm · ${c.restLabel}${c.maxObs > c.max ? " · Check max HR against peak of " + c.maxObs : ""}</p></div>
 <div><h3>Daily load</h3>${lineChart(
   "load",
   series.map((x) => x.trimp),
   "#de653c",
   "Daily load",
   true,
 )}<div class="between"><small>${fmt(series[0].date)}</small><small>Today</small></div></div></div>
 <p class="note">Higher heart rates get exponentially more weight. Time-weighted samples cover ${n} sessions. The remaining ${scored.length - n} scores use average HR. Missing readings are excluded. This measures cardiovascular demand and can miss muscle fatigue from lifting or short sprints.</p>
 <div class="between"><h3>Highest loads</h3><button class="link" id="refine" ${scanning || !list.length ? "disabled" : ""}>Use samples for up to 8 sessions →</button></div><div id="refineMsg" class="note" role="status"></div>
 <div class="splitList">${ordered
   .slice(0, 4)
   .map(
     (x) =>
       `<button data-act="${x.a.index}"><span>${fmt(x.a.date)} · ${x.a.kind}</span><b>${x.value.toFixed(1)} AU</b><small>${x.method} →</small></button>`,
   )
   .join("")}</div></section>`;
}
function metricsPage() {
  return `<div class="stack">${racePanel()}<div class="recGrid">${fitPanel()}${trialPanel()}</div>${stressPanel()}
 <details class="card methods"><summary>Methods, limitations & research</summary>
 <p><b>Race projections</b> · T₂ = T₁ × (D₂ / D₁)ᵏ. The default 1.07 and sensitivity values follow <a href="https://pmc.ncbi.nlm.nih.gov/articles/PMC5000509/" target="_blank" rel="noopener noreferrer">Vickers & Vertosick (2016)</a>. Automatic selects the lowest 10K-equivalent time from 5K, 10K, half and marathon splits. Near-distance finishes within 1% are scaled at constant speed when no split exists. Cohort results were weaker at marathon distance. Manual results remain active until changed or signed out.</p>
 <p><b>Critical speed</b> · Least-squares fit of distance = CS × seconds + D′, adapted from <a target="_blank" rel="noopener noreferrer" href="https://pubmed.ncbi.nlm.nih.gov/32472926/">Smyth & Muñiz-Pumares (2020)</a>. Fastest available 400, 800, 1,000, 1,500, 3,000 and 5,000 m, using FIT when analysed, then Garmin. No grade correction. Tempo checks for at least 3 points of 45–1,800 s spanning 5 minutes, short and long distances (≤1,500 and ≥3,000 m), positive slope, D′ between 0 and 600 m and R² ≥ 0.98. These checks are app heuristics. Critical speed and lactate threshold are distinct.</p>
 <p><b>Threshold</b> · <a href="https://pubmed.ncbi.nlm.nih.gov/16095403/" target="_blank" rel="noopener noreferrer">McGehee et al. (2005)</a> compared a 30-minute trial with a fixed blood-lactate criterion. Tempo interpolates cumulative FIT distance and weights HR by recorded time. Gaps over 15 s, distance reversals and implausible jumps split a run. Short stops can still affect the result. A test cannot establish blood lactate or demonstrate superiority to Garmin.</p>
 <p><b>Load</b> · For r = (HR − resting HR) / (max HR − resting HR), the <a href="https://journals.physiology.org/doi/full/10.1152/japplphysiol.00482.2003" target="_blank" rel="noopener noreferrer">Banister formula</a> uses minutes × r × A × exp(B × r). Coefficients are 0.64 and 1.92 (male) or 0.86 and 1.67 (female). Edit under HR settings. We use a single reference across sports. A measured maximum is preferable to a recorded training peak. Inputs more than 3 bpm above max or below rest are excluded, with r capped at 1. A manual setting overrides defaults.</p>
 <p>With suitable FIT samples, we sum partial impulses across intervals of ≤15 s, using midpoint HR, inspired by <a href="https://pubmed.ncbi.nlm.nih.gov/24942164/" target="_blank" rel="noopener noreferrer">cumulative TRIMP</a>. Tempo requires 95–105% coverage and a recording span ≤105% of timer time. Otherwise the session mean is used. Sample refinements last for this visit. A rolling week is omitted if any session lacks a score. These are arbitrary units and cannot be compared directly with <a target="_blank" rel="noopener noreferrer" href="https://help.trainingpeaks.com/hc/en-us/articles/204071804-Normalized-Power">cycling TSS</a>, which scales with duration × intensity factor squared.</p></details></div>`;
}
function refreshMetrics() {
  if (view !== 3) return;
  const y = scrollY;
  draw();
  scrollTo(0, y);
}
function updateTrial() {
  const panel = $("#trial")?.closest("section");
  if (!panel) return;
  const focus = document.activeElement?.id;
  panel.outerHTML = trialPanel();
  if (focus === "offset") $("#offset")?.focus({ preventScroll: true });
}
async function scan(mode, items) {
  if (scanning) return;
  const g = generation;
  scanning = true;
  document.querySelectorAll("#scan,#refine,#review,#trial").forEach((el) => (el.disabled = true));
  let done = 0,
    problems = [];
  let targets = items
    .filter((a) => mode === "review" || !streams.has(a.id))
    .slice(0, mode === "review" ? 1 : mode === "scan" ? 5 : 8);
  if (mode === "review") {
    trialID = targets[0]?.id || "";
    chosenStart = null;
    confirmed = false;
  }
  for (const a of targets) {
    const msg = $("#" + mode + "Msg");
    if (msg)
      msg.textContent =
        "Reading " + (done + problems.length + 1) + " / " + targets.length + " · " + fmt(a.date);
    try {
      await getStream(a);
      done++;
    } catch (e) {
      problems.push(e.message);
      if (/slow down|session expired/i.test(e.message)) break;
    }
    if (g !== generation) return;
  }
  scanning = false;
  if (view === 5) draw();
  if (mode === "scan" && !trialID) {
    const fastest = trialRuns()
      .filter((a) => analysis.get(a.id)?.fast)
      .sort((a, b) => analysis.get(b.id).fast.metres - analysis.get(a.id).fast.metres)[0];
    if (fastest) trialID = fastest.id;
  }
  refreshMetrics();
  const el = $("#" + mode + "Msg");
  if (el)
    el.textContent = targets.length
      ? done + " read. " + (problems.length ? problems.length + " skipped. " + problems[0] : "")
      : "All available sessions have already been read.";
}
function openPlan(d) {
  const { estimates } = raceModel(),
    t = estimates.find((x) => x.d === d);
  if (!t) return;
  const splits = planRows(t);
  dialog(`<div class="between"><h2>${t.label} · ${clock(t.secs)}</h2>${closeBtn}</div><p>Even splits at ${clock(t.pace)} /km · ${clock(t.pace * 1.609344)} /mi</p>
 <button class="btn" id="planCSV">Export splits · CSV</button><table><thead><tr><th>Distance</th><th>Split</th><th>Elapsed</th></tr></thead><tbody>${splits.map((r) => `<tr><td>${r.km} km</td><td>${clock(r.split_s)}</td><td>${clock(r.elapsed_s)}</td></tr>`).join("")}</tbody></table>`);
  $("#planCSV").onclick = () => saveCSV("pacing", splits);
}
function planRows(t) {
  const list = [];
  for (let i = 1; i <= Math.ceil(t.d / 1000); i++) {
    const km = Math.min(i, t.d / 1000);
    list.push({
      km,
      split_s: (km - i + 1) * t.pace,
      elapsed_s: km * t.pace,
      pace_s_km: t.pace,
      pace_s_mile: t.pace * 1.609344,
    });
  }
  return list;
}
function enterRace() {
  dialog(
    `<div class="between"><h2>Enter a race result</h2>${closeBtn}</div><p>Use a recent race or an all-out effort. This result is kept in this tab only.</p><div class="fields"><label>Distance<select id="manualD">${races.map(([d, label]) => `<option value="${d}" ${manualRace?.d === d ? "selected" : ""}>${label}</option>`).join("")}</select></label><label>Finish time<input id="manualT" placeholder="mm:ss or h:mm:ss" value="${manualRace ? clock(manualRace.s) : ""}"></label></div><div id="manualError" class="err"></div><button class="btn primary fill" id="applyRace">Use this result</button>`,
  );
  $("#applyRace").onclick = () => {
    const text = $("#manualT").value.trim(),
      d = Number($("#manualD").value),
      s = text.split(":").reduce((n, v) => 60 * n + Number(v), 0);
    if (
      !/^(?:\d{1,2}:)?\d{1,3}:[0-5]\d$/.test(text) ||
      (text.split(":").length === 3 && +text.split(":")[1] > 59) ||
      d / s < 0.8 ||
      d / s > 8
    ) {
      $("#manualError").textContent = "Check your time and distance. Use mm:ss or h:mm:ss.";
      return;
    }
    manualRace = { d, s, source: "Entered result" };
    raceChoice = "";
    modal.close();
    refreshMetrics();
  };
}
function calibrate() {
  const c = calibration();
  dialog(`<div class="between"><h2>Heart-rate settings</h2>${closeBtn}</div><p>Tempo found a peak of ${c.maxObs || "—"} bpm. Enter your measured max if known. Leave either input blank for automatic calibration.</p><div class="fields"><label>Maximum HR<input type="number" id="maxHR" min="100" max="235" placeholder="${c.max || "Auto"}" value="${+hrUser.max || ""}"></label><label>Resting HR<input type="number" id="restHR" min="28" max="110" placeholder="${c.rest || "Auto"}" value="${+hrUser.rest || ""}"></label></div>
 <div class="fields"><label>Banister coefficients<select id="curve"><option value="M">Male · 0.64 / 1.92</option><option value="F" ${c.curve === "F" ? "selected" : ""}>Female · 0.86 / 1.67</option></select></label></div><p class="subtle">These settings apply across sports. Saved only in this browser on your personal site.</p><div class="err" id="calErr"></div><button class="btn primary fill" id="applyCal">Update load</button>`);
  $("#applyCal").onclick = () => {
    const max = Number($("#maxHR").value),
      rest = Number($("#restHR").value);
    if (
      !$("#maxHR").checkValidity() ||
      !$("#restHR").checkValidity() ||
      (max || c.max) <= (rest || c.rest)
    ) {
      $("#calErr").textContent = "Check both heart rates. Maximum must exceed rest.";
      return;
    }
    hrUser = { max, rest, curve: $("#curve").value };
    if (!preview)
      try {
        localStorage.setItem("tempoCalibrationV2", JSON.stringify(hrUser));
      } catch {}
    modal.close();
    refreshMetrics();
  };
}
document.addEventListener("change", (e) => {
  switch (e.target.id) {
    case "raceSelect":
      raceChoice = e.target.value;
      manualRace = null;
      refreshMetrics();
      break;
    case "exp":
      kValue = Number(e.target.value);
      refreshMetrics();
      break;
    case "trial":
      trialID = e.target.value;
      confirmed = false;
      chosenStart = null;
      updateTrial();
      break;
    case "confirmTT":
      confirmed = e.target.checked;
      updateTrial();
      break;
    case "offset": {
      const t = selectedTrial();
      if (t) {
        chosenStart = t.an.windows[Number(e.target.value)].start;
        confirmed = false;
        updateTrial();
      }
      break;
    }
  }
});
document.addEventListener("click", (e) => {
  const b = e.target.closest("button");
  if (!b) return;
  if (b.dataset.plan) openPlan(+b.dataset.plan);
  switch (b.id) {
    case "manual":
      enterRace();
      break;
    case "calibrate":
      calibrate();
      break;
    case "fastest":
      chosenStart = null;
      confirmed = false;
      updateTrial();
      break;
    case "review":
      scan(
        "review",
        trialRuns().filter((a) => a.id === $("#trial").value),
      );
      break;
    case "scan":
      scan(
        "scan",
        inRange()
          .filter((a) => a.kind === "Run" && a.distance > 1000)
          .sort(
            (a, b) =>
              (a.fastestSplit_1000 || (a.duration * 1000) / a.distance) -
              (b.fastestSplit_1000 || (b.duration * 1000) / b.distance),
          ),
      );
      break;
    case "refine":
      scan(
        "refine",
        inRange()
          .filter((a) => ["Run", "Ride", "Swim"].includes(a.kind))
          .sort((a, b) => (loadOf(b).basic || 0) - (loadOf(a).basic || 0)),
      );
      break;
  }
});
