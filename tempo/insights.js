let focusHR = 150,
  focusSport = "Run";
const delay = (ms) => new Promise((r) => setTimeout(r, ms));
const pct = (x) => (finite(x) ? (x > 0 ? "+" : "") + x.toFixed(1) + "%" : "—");
const signSec = (x) => (finite(x) ? (x > 0 ? "+" : "") + x.toFixed(1) + " s/km" : "—");
const outputText = (a, v) =>
  a.kind === "Run" ? (v > 0 ? clock(1000 / v) + " /km" : "Stopped") : Math.round(v) + " W";
const linkAct = (a, label) =>
  `<button class="link" data-act="${a.index}">${esc(label || fmt(a.date))} →</button>`;
const headingCard = (title, set) =>
  `<div class="between"><h2>${title}</h2><button class="link" data-csv="${set}">CSV ↓</button></div>`;
const compactTable = (labels, rows) =>
  `<div class="scroll"><table><thead><tr>${labels.map((s) => `<th>${s}</th>`).join("")}</tr></thead><tbody>${rows.map((row) => `<tr>${row.map((s) => `<td>${s}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`;
const eligible = (a) => ["Run", "Ride"].includes(a.kind);
const outside = (a) => eligible(a) && !/indoor|virtual|treadmill|trainer/i.test(a.type);
const sourceLink =
  '<a target="_blank" rel="noreferrer" href="https://open-meteo.com/">Open-Meteo</a>';
const terrainCredit =
  sourceLink +
  ' · <a target="_blank" rel="noreferrer" href="https://doi.org/10.5270/ESA-c5d3d65">Copernicus DEM GLO-90</a>';
function sampleIntervals(a) {
  const points = [],
    n = Math.round(a.duration);
  let distance = 0;
  for (let t = 0; t <= n; t++) {
    const work = t >= 600 && t < 2400 && (t - 600) % 360 < 240,
      v = work ? 4.5 : 2.9;
    if (t) distance += v;
    points.push([t, distance, work ? 167 : 132, -1, 88, v]);
  }
  const k = a.distance / distance;
  for (const x of points) {
    x[1] *= k;
    x[5] *= k;
  }
  return { points, laps: sampleLaps(a) };
}
function exampleConditions(a, mode) {
  const i = +at(a.date) / 86400000;
  if (mode === "weather")
    return {
      temp: 12 + Math.sin(i) * 7,
      humidity: 74 + Math.cos(i * 0.32) * 15,
      wind: 4 + 2 * Math.cos(i * 0.71),
    };
  return {
    gain: 68,
    metres: a.distance,
    profile: Array.from({ length: 80 }, (_, i) => 28 + 10 * Math.sin(i / 4) + 5 * Math.cos(i / 6)),
  };
}
async function lookupSession(a, mode) {
  const g = generation;
  if (mode === "fit") {
    const pts =
      streams.get(a.id)?.points ||
      (demo ? demoSeries(a) : await post("stream", { id: a.id, proof: a.proof })).points;
    if (g !== generation) return;
    updateExtra(a, { fit: performanceOf(pts, a.kind) });
  } else {
    const result = demo
      ? exampleConditions(a, mode)
      : await post(mode, { id: a.id, proof: a.proof, consent: true });
    if (g === generation) updateExtra(a, { [mode]: result });
  }
}
function confirmLookup(mode, count) {
  if (demo) return true;
  return window.confirm(
    mode === "terrain"
      ? "Send up to 300 route points rounded to 0.001° to Open-Meteo for terrain elevation? These points can reveal your route and home. No name, date, HR or Garmin key is sent."
      : `Send one approximate midpoint (rounded to 0.01°) and the UTC date per run to Open-Meteo for ${count} session${count === 1 ? "" : "s"}? This may identify where you train. No route, name, HR or Garmin key is sent.`,
  );
}
function priorList() {
  const end = add(db.today, -range),
    start = add(end, 1 - range);
  return acts.filter((a) => a.date >= start && a.date <= end && a.kind === "Ride");
}
function needScan(mode) {
  const list = inRange();
  if (mode === "weather")
    return list.filter(
      (a) => outside(a) && a.kind === "Run" && a.duration >= 900 && a.averageHR && !weatherFor(a),
    );
  return [...list.filter(eligible), ...priorList()].filter((a) => !fitFor(a));
}
async function bulk(mode) {
  if (scanJob || historyJob || scanning) return;
  const queue = needScan(mode);
  if (!queue.length || (mode === "weather" && !confirmLookup(mode, queue.length))) return;
  const job = (scanJob = { mode, stopped: false });
  scanNote = "";
  let read = 0,
    skip = 0,
    last = "",
    consecutive = 0;
  draw();
  for (const a of queue) {
    if (job !== scanJob || job.stopped) break;
    scanNote = `${mode === "fit" ? "Reading FIT" : "Weather"} · ${read + skip + 1} / ${queue.length} · ${longDate(a.date)} · ${skip} skipped`;
    statusText();
    try {
      await lookupSession(a, mode);
      read++;
      consecutive = 0;
    } catch (e) {
      last = e.message;
      skip++;
      consecutive++;
      if (/slow down|session expired|declined access/i.test(last) || consecutive >= 5) break;
    }
    if (job !== scanJob) return;
    if ((read + skip) % 10 === 0) {
      saveHistory();
      if (view === 5 && !modal.open && !demo) draw();
    }
    await delay(demo ? 0 : 450);
  }
  if (job !== scanJob) return;
  scanJob = null;
  scanNote = `${job.stopped ? "Paused · " : ""}${read} analysed. ${skip ? skip + " skipped. " + last : ""}${queue.length > read + skip ? " Resume by starting the scan again." : ""}`;
  saveHistory();
  draw();
}
function fitnessHistory(list = inRange()) {
  const span = Math.min(42, range),
    step = Math.max(1, Math.ceil(range / 48)),
    history = [];
  for (let offset = Math.floor((range - 1) / step) * step; offset >= 0; offset -= step) {
    const end = add(db.today, -offset),
      start = add(end, 1 - Math.min(range - offset, span));
    const part = list.filter((a) => a.kind === "Run" && a.date >= start && a.date <= end);
    history.push({ end, start, points: targetsHR.map((h) => aerobicFit(part, h, fitFor)) });
  }
  return history;
}
function powerHistory() {
  const now = inRange().filter((a) => a.kind === "Ride"),
    prior = priorList();
  return durations.map((d) => {
    function best(list) {
      let pick = null;
      for (const a of list) {
        const rec = fitFor(a)?.curve[d];
        if (rec && (!pick || rec.watts > pick.watts)) pick = { ...rec, a };
      }
      return pick;
    }
    return { d, now: best(now), prior: best(prior) };
  });
}
const durationText = (d) => (d < 60 ? d + "s" : d < 3600 ? d / 60 + "m" : d / 3600 + "h");
let plots = {};
function insightPlot(id, points, desc, reverse = false) {
  plots[id] = points;
  const values = points.flatMap((p) => [p.y, p.y2]).filter(finite);
  if (!values.length) return `<p class="note plotEmpty">${desc}</p>`;
  const lo = Math.min(...values),
    hi = Math.max(...values),
    width = 560;
  const Y = (v) => (hi === lo ? 65 : 12 + (105 * (reverse ? v - lo : hi - v)) / (hi - lo));
  function traceLine(key, color) {
    let d = "",
      dots = "",
      first = true;
    for (const [i, p] of points.entries()) {
      const v = p[key],
        x = (width * i) / (points.length - 1);
      if (!finite(v)) {
        first = true;
        continue;
      }
      const y = Y(v);
      d += (first || (reverse && points[i - 1]?.source !== p.source) ? "M" : "L") + x + " " + y;
      dots += `<circle cx="${x}" cy="${y}" r="3.3" stroke="white" fill="${color}"/>`;
      first = false;
    }
    return `<path d="${d}" fill="none" stroke="${color}" stroke-width="2.4" vector-effect="non-scaling-stroke"/>${dots}`;
  }
  const ticks = hi === lo ? [hi] : [lo, (lo + hi) / 2, hi];
  const labels = ticks
    .map(
      (v) =>
        `<span class="units" style="top:${Y(v) / 1.3}%">${reverse ? clock(v) : Math.round(v) + " W"}</span>`,
    )
    .join("");
  return `<div class="iPlot" data-plot="${id}" role="slider" aria-label="${id} · use arrows to inspect, Enter for details" tabindex="0" aria-valuemin="1" aria-valuemax="${points.length}">${labels}<svg viewBox="0 0 560 130" preserveAspectRatio="none" aria-hidden="true">${[12, 64, 117].map((y) => `<path d="M0 ${y}H560" stroke="#dbe4e0" stroke-dasharray="4 5"/>`).join("")}${traceLine("y2", "#a4b5c3")}${traceLine("y", reverse ? "#f36c3d" : "#148481")}</svg><i></i></div><div class="between"><small>${points[0].label}</small><small>${points.at(-1).label}</small></div><button class="iRead"></button>`;
}
function wireInsights() {
  for (const el of document.querySelectorAll("[data-plot]")) {
    const points = plots[el.dataset.plot],
      read = el.parentNode.querySelector(".iRead"),
      line = el.querySelector("i");
    let at = points.findLastIndex((p) => finite(p.y) || finite(p.y2));
    function select(i) {
      at = clamp(i, 0, points.length - 1);
      line.style.left = (100 * at) / (points.length - 1) + "%";
      read.textContent = points[at].text + (points[at].open ? " →" : "");
      read.disabled = !points[at].open;
      el.setAttribute("aria-valuenow", at + 1);
      el.setAttribute("aria-valuetext", points[at].text);
    }
    const move = (e) => {
      const b = el.getBoundingClientRect();
      select(Math.round(((e.clientX - b.left) / b.width) * (points.length - 1)));
    };
    el.onpointermove = el.onpointerdown = move;
    read.onclick = () => points[at].open?.();
    el.onclick = (e) => {
      if (e.detail) move(e);
      read.click();
    };
    el.onkeydown = (e) => {
      if (e.key === "ArrowLeft") select(at - 1);
      else if (e.key === "ArrowRight") select(at + 1);
      else if (e.key === "Enter" || e.key === " ") read.click();
      else return;
      e.preventDefault();
    };
    select(at);
  }
}
function aerobicPanel(list) {
  const series = fitnessHistory(list),
    idx = targetsHR.indexOf(focusHR);
  const points = series.map(({ start, end, points }) => {
    const f = points[idx];
    return {
      label: fmt(end),
      y: f?.pace,
      source: f?.source,
      text:
        fmt(end) +
        " · " +
        (f ? `${clock(f.pace)} /km · ${f.n} runs · ${f.source}` : "Insufficient HR coverage"),
      open: () =>
        dialog(
          `<div class="between"><h2>${focusHR} bpm</h2>${closeBtn}</div><p>${longDate(start)} – ${longDate(end)} · ${f ? f.method + " · " + f.source + " · " + f.n + " runs" : "No estimate"}</p><h3>${f ? "Contributing runs" : "Runs in this window"}</h3>${rows(list.filter((a) => (f ? f.ids.includes(a.id) : a.kind === "Run" && a.date >= start && a.date <= end)))}`,
          true,
        ),
    };
  });
  return `<section class="card">${headingCard("Aerobic efficiency", "efficiency")}<div class="targetRow">${targetsHR
    .map((hr, i) => {
      const f = series.at(-1).points[i];
      return `<button data-hr="${hr}" aria-pressed="${hr === focusHR}"><small>${hr} bpm</small><b>${f ? clock(f.pace) : "—"}</b><small>${f ? "min/km · " + f.n + " runs" : "Need data"}</small></button>`;
    })
    .join(
      "",
    )}</div>${insightPlot("Pace", points, "Need three runs near this heart rate. Try another target or a longer window.", true)}
 <p class="note">Select a heart rate to track estimated pace. Faster is higher. Each point uses up to 42 days inside the selection. Open a point to see contributing runs. A break can indicate a change of source.</p></section>`;
}
function powerPanel() {
  const series = powerHistory(),
    actual = series.filter((r) => r.now || r.prior);
  const points = series.map(({ d, now, prior }) => ({
    label: durationText(d),
    y: now?.watts,
    y2: prior?.watts,
    text:
      durationText(d) +
      " · " +
      (now ? Math.round(now.watts) + " W · " + fmt(now.a.date) : "No record") +
      (prior ? " · Prior " + Math.round(prior.watts) + " W" : ""),
    open: now || prior ? () => details((now || prior).a) : null,
  }));
  const count = (list) =>
    list.filter((a) => a.kind === "Ride" && Object.keys(fitFor(a)?.curve || {}).length).length;
  return `<section class="card">${headingCard("Power–duration curve", "power")}<div class="legend"><span><i class="dot" style="background:#148481"></i>Selected · ${count(inRange())} rides</span><span><i class="dot" style="background:#a4b5c3"></i>Prior · ${count(priorList())} rides</span></div>
 ${insightPlot("Power", points, "Scan a ride with recorded watts to see peak mean power from 5 seconds to 5 hours.")}
 <p class="note">Best continuous mean watts for each duration. Select a record to open the ride. ${depth() < 2 * range ? "Only " + Math.max(0, depth() - range) + " earlier days loaded. Load a longer range, then switch back to compare." : "Compared with the preceding " + range + " days."}</p>
 ${
   actual.length
     ? `<details><summary>All power records</summary>${compactTable(
         ["Time", "Watts", "Ride", "Prior W", "Prior ride"],
         actual.map((r) => [
           durationText(r.d),
           r.now ? Math.round(r.now.watts) : "—",
           r.now ? linkAct(r.now.a) : "—",
           r.prior ? Math.round(r.prior.watts) : "—",
           r.prior ? linkAct(r.prior.a) : "—",
         ]),
       )}</details>`
     : ""
 }</section>`;
}
function driftPanel(list) {
  const sport = list.filter((a) => a.kind === focusSport && fitFor(a)),
    steady = sport.filter((a) => fitFor(a).drift),
    drift = median(steady.map((a) => fitFor(a).drift.loss));
  return `<section class="card">${headingCard("Drift & durability", "insights")}
 <div class="seg sportTab">${["Run", "Ride"].map((k) => `<button data-focus="${k}" class="${k === focusSport ? "on" : ""}">${k}</button>`).join("")}</div>
 <div class="numline"><b>${pct(drift)}</b><small>Median cardiac drift · ${steady.length} steady efforts</small></div>
 <p class="note">Positive drift means less ${focusSport === "Run" ? "speed" : "power"} per heartbeat in the second half. We look for 20 steady minutes after a 10-minute warm-up.</p>
 ${
   steady.length
     ? compactTable(
         ["Session", "Window", "First HR", "Last HR", "Drift"],
         steady.slice(0, 4).map((a) => {
           const d = fitFor(a).drift;
           return [linkAct(a), d.minutes + "m", Math.round(d.h1), Math.round(d.h2), pct(d.loss)];
         }),
       )
     : ""
 }
 <h3>Efficiency change by elapsed time</h3><div class="durability">${milestones
   .map((m) => {
     const samples = sport.map((a) => fitFor(a).durability[m]).filter(finite);
     return `<div><small>${m} min</small><b>${pct(median(samples))}</b><small>${samples.length} efforts</small></div>`;
   })
   .join(
     "",
   )}</div><p class="note">Median change in output per beat for the next five minutes versus minutes 10–15. Negative means a decline. Blank values need more comparable data.</p></section>`;
}
function conditionsPanel(list) {
  const w = weatherFit(list, weatherFor),
    left = needScan("weather").length;
  const corrected = list.filter((a) => storedFor(a).terrain);
  return `<section class="card">${headingCard("Weather & terrain", "conditions")}
 <div class="numline"><b>${w.n}</b><small>Outdoor runs with weather & HR</small></div>
 ${
   w.effects
     ? `<p class="note">Estimated pace difference holding heart rate, duration and date trend fixed. A positive value means slower.</p>
 ${compactTable(
   ["Change", "Estimated effect"],
   ["+1 °C", "+10 points humidity", "+1 m/s wind"].map((k, i) => [
     k,
     signSec(w.slopes[i] * (i === 1 ? 10 : 1)),
   ]),
 )}
 <p class="note">Typical conditions · ${w.centre[0].toFixed(1)} °C · ${Math.round(w.centre[1])}% humidity · ${w.centre[2].toFixed(1)} m/s. Open a run for adjusted pace.</p>`
     : `<p class="note">${w.lowSpread ? "Need more variation in weather." : "At least 20 outdoor runs of 15+ minutes with heart rate and varied conditions are needed for a personal pace model."}</p>`
 }
 <button class="btn" id="weatherScan" ${!left || scanJob || historyJob ? "disabled" : ""}>${left ? "Add weather · " + left + " runs" : "No pending weather lookups"}</button>
 <p class="note">With permission, each lookup sends a rounded midpoint and date to ${sourceLink}. Wind direction, hills and workout type can bias the estimate.</p>
 <h3>Terrain ascent</h3><p class="note">Open an outdoor session and choose <strong>Rebuild ascent</strong> to check Garmin against terrain data. ${terrainCredit}.</p>
 ${
   corrected.length
     ? compactTable(
         ["Session", "Garmin", "Terrain"],
         corrected
           .slice(0, 5)
           .map((a) => [
             linkAct(a),
             finite(a.elevationGain) ? Math.round(a.elevationGain) + " m" : "—",
             storedFor(a).terrain.gain + " m",
           ]),
       )
     : ""
 }</section>`;
}
function intervalPanel(list) {
  const hits = list.filter((a) => fitFor(a)?.intervals.length);
  return `<section class="card">${headingCard("Detected intervals", "intervals")}<p class="note">Tempo looks for repeated changes in running speed or cycling power, independently of manual laps.</p>
 ${
   hits.length
     ? `<div class="splitList">${hits
         .slice(0, 6)
         .map((a) => {
           const work = fitFor(a).intervals.filter((r) => r.phase === "Work");
           return `<button data-act="${a.index}"><span>${fmt(a.date)} · ${a.kind}</span><b>${work.length} reps</b><small>${outputText(a, avg(work.map((r) => r.output)))} →</small></button>`;
         })
         .join("")}</div>`
     : '<p class="note">No repeated efforts detected in scanned sessions.</p>'
 }</section>`;
}
function similarityPanel(a) {
  if (!a) return "";
  const close = matches(a, acts);
  return `<h3>Similar workouts</h3><p class="note">Closest earlier sessions in ${depth()} loaded days by sport, duration, distance, intensity and HR zones where available.</p>
 ${close.length ? rows(close) : '<p class="note">Load more history to look for earlier workouts.</p>'}`;
}
function insightsPage(list) {
  plots = {};
  if (demo && extras.size === 0) {
    for (const a of [...list.slice(0, 55), ...priorList().slice(0, 12)].filter(eligible)) {
      const part = { fit: performanceOf(demoSeries(a).points, a.kind) };
      if (a.kind === "Run") part.weather = exampleConditions(a, "weather");
      updateExtra(a, part);
    }
  }
  const count = list.filter(eligible).length,
    done = list.filter(fitFor).length,
    left = needScan("fit").length;
  const latest = list[0];
  return `<div class="stack insightStack">
 <section class="scanIntro"><div><div class="eyebrow">${demo ? "Sample · " : ""}Sensor data</div><h2>${done} of ${count} runs & rides analysed</h2>
 <p>${historyJob ? "Loading history. Start the scan when it finishes." : "Scan this period and earlier comparison rides for drift, intervals and power records. You can pause and resume."}</p>${cacheControl()}</div>
 <div><button class="btn hot" id="scanFit" ${scanJob ? "" : !left || historyJob || scanning ? "disabled" : ""}>${scanJob ? "Pause scan" : left ? "Scan " + left + " sessions" : "Scan complete"}</button><div id="progressFit" role="status"></div></div></section>
 <div class="recGrid">${aerobicPanel(list)}${powerPanel()}${driftPanel(list)}${conditionsPanel(list)}${intervalPanel(list)}
 <section class="card">${headingCard("Latest workout", "similar")}${latest ? rows([latest]) + similarityPanel(latest) : '<p class="note">No workouts in this period.</p>'}</section></div>
 <section class="card methods"><details><summary>How the estimates work</summary>
 <p>Aerobic pace uses one observation per run of 15 minutes or more. We fit seconds per kilometre against heart rate using steady one-minute readings after warm-up, summarised within 8 bpm of the target. Where needed we fall back to whole-run averages within 12 bpm. At least three runs must bracket the target with a plausible slope, or three within 2 bpm allow a local median. The model never treats a race projection as an observation. Mixed terrain and workouts affect the fit.</p>
 <p>Cardiac drift is 100 × (1 − late efficiency / early efficiency), where efficiency is mean output divided by mean HR. We use the longest qualifying steady section with halves within 5% of each other. Durability uses 100 × (later efficiency / baseline − 1), with output within 10% of baseline. These are Tempo’s time-based adaptations of <a target="_blank" rel="noreferrer" href="https://pubmed.ncbi.nlm.nih.gov/35511416/">work on decoupling by Smyth et al.</a> They describe individual sessions and can be affected by hills, heat and sensor errors.</p>
 <p>Power records include zero watts. Records through 30 seconds need one-second sampling. Longer efforts hold recorded watts over gaps up to 10 seconds. Gaps beyond that break a window. Intervals use 10-second output clusters with at least two efforts of 30 seconds or more and at least 20 seconds of recovery. Terrain and stoplights can mimic repetitions.</p>
 <p>Weather uses a ridge regression with standardised temperature, humidity, wind speed, HR, log duration and a linear date trend. The penalty is 5 on the summed squared error scale. Adjusted pace removes the fitted difference from this sample’s average weather. This is an exploratory association. Hourly estimates come from ${sourceLink}. Terrain uses smoothed elevations, with a 3 m rise threshold. Small hills, bridges and tunnels can be missed.</p></details></section></div>`;
}
function contextDetail(a) {
  if (!outside(a)) return "";
  const { weather: w, terrain: t } = storedFor(a),
    model = w ? weatherFit(inRange(), weatherFor) : null;
  const effect = model?.effects?.get(a.id);
  let profile = "";
  if (t) {
    const low = Math.min(...t.profile),
      high = Math.max(...t.profile);
    const points = t.profile
      .map(
        (h, i) =>
          `${(i * 600) / (t.profile.length - 1)},${86 - (78 * (h - low)) / Math.max(1, high - low)}`,
      )
      .join(" ");
    profile = `<div class="numline"><b>${t.gain} m</b><small>Terrain ascent · ${(t.metres / 1000).toFixed(2)} km of GPS</small></div>
    <svg class="profilePlot" viewBox="0 0 600 90" preserveAspectRatio="none" role="img" aria-label="Estimated terrain elevation from ${Math.round(low)} to ${Math.round(high)} m"><polygon points="0,90 ${points} 600,90" fill="#e1efec"/><polyline points="${points}" stroke="#148481" fill="none" stroke-width="2"/></svg><small>${Math.round(low)}–${Math.round(high)} m altitude · ${terrainCredit}. Approximate, Garmin remains unchanged.</small>`;
  }
  return `<h3>Outdoor conditions</h3>${profile}
 ${w ? `<p class="note">${sourceLink} · ${w.temp.toFixed(1)} °C · ${w.humidity}% humidity · ${w.wind.toFixed(1)} m/s wind</p><p>${finite(effect) ? `${clock((1000 * a.duration) / a.distance - effect)} /km at typical weather · modelled effect ${signSec(effect)}` : "Open Insights and load weather for more runs to estimate the pace effect."}</p>` : ""}
 <div class="row miniTools">${!t ? '<button class="btn" data-lookup="terrain">Rebuild ascent</button>' : ""}${!w && a.kind === "Run" ? '<button class="btn" data-lookup="weather">Get weather</button>' : ""}</div><div id="lookupMsg" class="note"></div>`;
}
function insightDetail(a) {
  const f = fitFor(a),
    d = f?.drift;
  return `<div id="extraDetail">${
    eligible(a)
      ? `<h3>Session analysis</h3>${
          !f
            ? '<p class="note">Read sensor data above to check drift, durability and repetitions.</p>'
            : `
 ${
   d
     ? `<p><b>${pct(d.loss)} cardiac drift</b> · ${d.minutes} min from ${clock(d.start)}</p>${compactTable(
         ["Half", "Output", "Avg HR"],
         [
           ["First", outputText(a, d.first), Math.round(d.h1)],
           ["Second", outputText(a, d.second), Math.round(d.h2)],
         ],
       )}`
     : '<p class="note">No qualifying steady section for cardiac drift.</p>'
 }
 <div class="durability">${milestones.map((m) => `<div><small>${m} min</small><b>${pct(f.durability[m])}</b></div>`).join("")}</div><small>Efficiency change from minutes 10–15</small>
 ${
   f.intervals.length
     ? `<h3>Detected efforts</h3><p class="note">Estimated from the recording in 10-second steps.</p>${compactTable(
         ["Type", "Start", "Time", "Output", "HR"],
         f.intervals.map((r) => [
           r.phase,
           r.start ? clock(r.start) : "0:00",
           clock(r.end - r.start),
           outputText(a, r.output),
           r.hr ? Math.round(r.hr) : "—",
         ]),
       )}<button class="btn" id="repCSV">Intervals CSV</button>`
     : '<p class="note">No repeated intervals detected.</p>'
 }`
        }${contextDetail(a)}`
      : ""
  }
 <details><summary>Similar workouts · up to five matches</summary>${similarityPanel(a)}</details></div>`;
}
document.addEventListener("click", async (e) => {
  const b = e.target.closest("button");
  if (!b) return;
  if (b.dataset.hr) {
    focusHR = +b.dataset.hr;
    draw();
  }
  if (b.dataset.focus) {
    focusSport = b.dataset.focus;
    draw();
  }
  if (b.id === "scanFit") {
    if (scanJob) {
      scanJob.stopped = true;
      b.textContent = "Pausing…";
    } else bulk("fit");
  }
  if (b.id === "weatherScan") bulk("weather");
  if (b.id === "repCSV") saveCSV("intervals", intervalRows(active));
  if (b.dataset.lookup) {
    const a = active,
      mode = b.dataset.lookup,
      el = $("#lookupMsg");
    if (!confirmLookup(mode, 1)) return;
    b.disabled = true;
    el.textContent = "Looking up " + mode + "…";
    try {
      await lookupSession(a, mode);
      if (!el.isConnected) return;
      $("#extraDetail").outerHTML = insightDetail(a);
      draw();
    } catch (err) {
      b.disabled = false;
      el.textContent = err.message;
    }
  }
});
function basicInfo(a) {
  return { date: a.date, sport: a.kind, name: a.name, local_start: a.time };
}
function intervalRows(a) {
  return (fitFor(a)?.intervals || []).map((r) => ({
    ...basicInfo(a),
    phase: r.phase,
    start_s: r.start,
    duration_s: r.end - r.start,
    avg_hr: r.hr,
    power_w: a.kind === "Ride" ? r.output : null,
    pace_s_km: a.kind === "Run" && r.output > 0 ? 1000 / r.output : null,
  }));
}
function insightSets() {
  return {
    insights: [
      "Drift & durability",
      () =>
        acts.filter(fitFor).map((a) => {
          const f = fitFor(a),
            d = f.drift;
          return {
            ...basicInfo(a),
            drift_pct: d?.loss,
            steady_start_s: d?.start,
            steady_min: d?.minutes,
            first_hr: d?.h1,
            second_hr: d?.h2,
            output_unit: a.kind === "Run" ? "m/s" : "W",
            first_output: d?.first,
            second_output: d?.second,
            ...Object.fromEntries(
              milestones.map((m) => ["efficiency_change_" + m + "min_pct", f.durability[m]]),
            ),
            reps: f.intervals.filter((x) => x.phase === "Work").length,
          };
        }),
    ],
    intervals: ["Detected intervals", () => acts.flatMap(intervalRows)],
    efficiency: [
      "Aerobic efficiency",
      () =>
        fitnessHistory().flatMap((r) =>
          r.points.map((f, i) => ({
            from: r.start,
            through: r.end,
            target_bpm: targetsHR[i],
            pace_s_km: f?.pace,
            runs: f?.n,
            source: f?.source,
            method: f?.method,
          })),
        ),
    ],
    power: [
      "Power records",
      () =>
        powerHistory()
          .filter((r) => r.now || r.prior)
          .map(({ d, now, prior }) => ({
            duration_s: d,
            watts: now?.watts,
            date: now?.a.date,
            session: now?.a.name,
            start_s: now?.start,
            prior_watts: prior?.watts,
            prior_date: prior?.a.date,
            prior_session: prior?.a.name,
            prior_start_s: prior?.start,
          })),
    ],
    conditions: [
      "Weather & terrain",
      () => {
        const w = weatherFit(inRange(), weatherFor);
        return acts
          .filter((a) => weatherFor(a) || storedFor(a).terrain)
          .map((a) => {
            const { weather: v, terrain: t } = storedFor(a),
              diff = w.effects?.get(a.id);
            return {
              ...basicInfo(a),
              temperature_c: v?.temp,
              humidity_pct: v?.humidity,
              wind_m_s: v?.wind,
              garmin_ascent_m: a.elevationGain,
              terrain_ascent_m: t?.gain,
              weather_effect_s_km: diff,
              typical_weather_s_km: finite(diff) ? (1000 * a.duration) / a.distance - diff : null,
            };
          });
      },
    ],
    similar: [
      "Similar sessions · latest workout",
      () => {
        const a = inRange()[0];
        return a
          ? matches(a, acts).map((b, i) => ({
              ...basicInfo(b),
              rank: i + 1,
              compared_to: a.name,
              reference_date: a.date,
              distance_m: b.distance,
              duration_s: b.duration,
              avg_hr: b.averageHR,
              avg_power_w: b.avgPower,
            }))
          : [];
      },
    ],
  };
}
