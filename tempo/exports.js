// Explicit mappings keep authentication material and raw Garmin payloads out of files.
const healthHeaders = {
  hrv: "hrv_ms",
  rhr: "resting_hr_bpm",
  sleep: "sleep_s",
  score: "sleep_score",
  stress: "stress",
  battery: "body_battery",
  steps: "steps",
};
function healthRow(d) {
  return {
    date: d.date,
    ...Object.fromEntries(
      Object.keys(meta).map((k) => [healthHeaders[k], val(k, d[k]) === "—" ? null : d[k]]),
    ),
  };
}
function dailyRow(d) {
  return { ...healthRow(db.days[d.date]), ...d };
}
function sessionRow(a, c = calibration()) {
  const l = loadOf(a, c);
  const out = {
    date: a.date,
    sport: a.kind,
    name: a.name,
    local_start: a.time,
    type: a.type,
    event: a.event,
    distance_m: a.distance,
    duration_s: a.duration,
    elapsed_s: a.elapsedDuration,
    moving_s: a.movingDuration,
    pace_s_km: a.distance && a.kind === "Run" ? (1000 * a.duration) / a.distance : null,
    pace_s_mile: a.distance && a.kind === "Run" ? (1609.344 * a.duration) / a.distance : null,
    avg_hr_bpm: a.averageHR,
    max_hr_bpm: a.maxHR,
    avg_power_w: a.avgPower,
    normalized_power_w: a.normPower,
    ascent_m: a.elevationGain,
    terrain_ascent_m: storedFor(a).terrain?.gain,
    calories: a.calories,
    trimp: l.value,
    trimp_method: l.method,
    mean_hr_trimp: l.basic,
    hr_coverage: l.coverage,
    reference_max_bpm: c.max,
    reference_rest_bpm: c.rest,
    curve: c.curve,
    garmin_load: a.activityTrainingLoad,
    reported_tss: a.trainingStressScore,
    aerobic_effect: a.aerobicTrainingEffect,
    anaerobic_effect: a.anaerobicTrainingEffect,
    run_cadence_spm: a.averageRunningCadenceInStepsPerMinute,
    ride_cadence_rpm: a.averageBikingCadenceInRevPerMinute,
    swim_pace_s_100m:
      a.kind === "Swim" && a.distance ? (100 * (a.movingDuration || a.duration)) / a.distance : null,
    swolf: a.averageSwolf,
    strokes: a.strokes,
    lengths: a.activeLengths,
    pool_length_cm: a.poolLength,
    stroke_rate_spm: a.averageSwimCadenceInStrokesPerMinute,
    garmin_threshold_hr: a.lactateThresholdBpm,
  };
  for (let i = 1; i <= 5; i++) out["hr_zone_" + i + "_s"] = a["hrTimeInZone_" + i];
  for (const d of [400, 1000, 1500, 1609, 5000, 10000, 21098, 42195])
    out["best_" + d + "m_s"] = a["fastestSplit_" + d];
  return out;
}
function lapRow(a, l, i) {
  return {
    date: a.date,
    sport: a.kind,
    name: a.name,
    lap: i + 1,
    distance_m: l.distance,
    duration_s: l.duration,
    pace_s_km: l.distance > 0 ? (l.duration * 1000) / l.distance : null,
    pace_s_mile: l.distance > 0 ? (l.duration * 1609.344) / l.distance : null,
    swim_s_100m: a.kind === "Swim" && l.distance ? (l.duration * 100) / l.distance : null,
    avg_hr: l.averageHR || null,
    max_hr: l.maxHR || null,
    avg_power_w: l.avgPower || null,
  };
}
function dataSets() {
  const { estimates, chosen } = raceModel(),
    t = selectedTrial(),
    cs = critical(bestSplits()),
    cal = calibration();
  return {
    ...insightSets(),
    daily: ["Daily training + recovery", () => loadSeries(depth()).map(dailyRow)],
    sessions: ["Sessions", () => acts.map((a) => sessionRow(a, cal))],
    health: ["Recovery readings", () => days(depth()).map(healthRow)],
    load: [
      "Training load by day",
      () =>
        loadSeries(depth()).map((r) => ({
          ...r,
          hr_reference_max: cal.max,
          hr_reference_rest: cal.rest,
          curve: cal.curve,
        })),
    ],
    swims: ["Swimming", () => acts.filter((a) => a.kind === "Swim").map((a) => sessionRow(a, cal))],
    laps: [
      "Loaded laps",
      () => acts.flatMap((a) => (lapCache[a.id] || []).map((l, i) => lapRow(a, l, i))),
    ],
    races: [
      "Race estimates",
      () =>
        estimates.map((t) => ({
          reference: chosen.source,
          reference_date: chosen.a?.date,
          reference_m: chosen.d,
          reference_s: chosen.s,
          exponent: kValue,
          distance_m: t.d,
          race: t.label,
          prediction_s: t.secs,
          clock: clock(t.secs),
          pace_s_km: t.pace,
          pace_s_mile: t.pace * 1.609344,
          k_sensitivity_low_s: t.low,
          k_sensitivity_high_s: t.high,
        })),
    ],
    best: [
      "Best splits + critical speed",
      () =>
        bestSplits().map((p) => ({
          date: p.a.date,
          name: p.a.name,
          distance_m: p.d,
          time_s: p.s,
          source: p.source,
          pace_s_km: p.pace,
          in_cs_fit: !!cs.slope && cs.p.some((x) => x.d === p.d),
          cs_m_s: cs.slope,
          cs_pace_s_km: cs.pace,
          d_prime_m: cs.intercept,
          r_squared: cs.r2,
        })),
    ],
    test: [
      "30-minute window",
      () =>
        t
          ? [
              {
                date: t.a.date,
                name: t.a.name,
                effort_confirmed: confirmed,
                offset_s: t.w.start,
                distance_m: t.w.metres,
                pace_s_km: t.w.pace,
                last20_hr_bpm: t.w.hr,
                hr_coverage: t.w.coverage,
                garmin_lt_bpm: cal.lt,
              },
            ]
          : [],
    ],
  };
}
function csvCell(value) {
  if (value == null || (typeof value === "number" && !finite(value))) return "";
  if (typeof value === "number") return String(Math.round(value * 1e6) / 1e6);
  let s = String(value);
  if (/^[\s\u0000-\u001f]*[=+\-@]/.test(s)) s = "'" + s;
  return /[",\r\n]/.test(s) ? '"' + s.replaceAll('"', '""') + '"' : s;
}
function saveCSV(name, records, fields) {
  if (!records.length) return;
  const keys = fields || Object.keys(records[0]);
  if (!keys.length) return;
  const blob = new Blob(
    [
      "\ufeff",
      keys.join(",") + "\r\n",
      ...records.map((r) => keys.map((k) => csvCell(r[k])).join(",") + "\r\n"),
    ],
    { type: "text/csv;charset=utf-8" },
  );
  const url = URL.createObjectURL(blob),
    a = document.createElement("a");
  a.href = url;
  a.download = "Tempo-" + (demo ? "sample-" : "") + name + "-" + db.today + ".csv";
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}
function openExport(type, one) {
  const def = type || ["daily", "sessions", "health", "races", "swims", "insights"][view],
    sets = dataSets();
  dialog(
    `<div class="between"><h2>Export CSV</h2>${closeBtn}</div>
 <div class="fields"><label>Dataset<select id="dataset">${Object.entries(sets)
   .map(([v, [title]]) => `<option value="${v}" ${v === def ? "selected" : ""}>${title}</option>`)
   .join("")}</select></label></div>
 <div id="exportBody"></div>`,
    true,
  );
  function render() {
    const k = $("#dataset").value,
      records = sets[k][1](),
      fields = Object.keys(records[0] || {}),
      dated = !["races", "best", "test", "power", "efficiency", "similar"].includes(k),
      bySport = ["sessions", "laps", "insights", "intervals", "conditions"].includes(k);
    const from = add(db.today, 1 - range),
      earliest = add(db.today, 1 - depth()),
      to = db.today;
    const scoped = view === 1 && k === "sessions";
    const dateField = (label, id, date) =>
      `<label>${label}<input type="date" min="${earliest}" max="${to}" id="${id}" value="${date}"></label>`;
    $("#exportBody").innerHTML =
      `${dated ? `<div class="fields">${dateField("From", "from", scoped && chosenDay ? chosenDay[0] : from)}${dateField("Through", "until", scoped && chosenDay ? chosenDay.at(-1) : to)}${bySport ? `<label>Sport<select id="xSport"><option value="">All sports</option>${sports.map((s) => `<option ${scoped && filter === s ? "selected" : ""}>${s}</option>`).join("")}</select></label>` : ""}</div>${bySport ? `<div class="fields"><label>Session name<input id="xSearch" type="search" value="${esc(scoped ? query : "")}" placeholder="All names"></label></div>` : ""}` : `<p>${k === "similar" ? "Closest earlier matches across loaded history." : "Uses your current " + range + "-day model and settings."}</p>`}
  ${records.length ? `<div class="between"><h3>Columns</h3><div class="row"><button id="allCols" class="link">All</button><button id="noCols" class="link">None</button></div></div><div class="fieldList">${fields.map((f) => `<label class="check"><input type="checkbox" class="xcol" value="${f}" ${one && k === "health" && !["date", healthHeaders[one]].includes(f) ? "" : "checked"}>${f.replaceAll("_", " ")}</label>`).join("")}</div>` : '<p class="note">' + (k === "laps" ? "Load laps from a session first." : k === "test" ? "Analyse a qualifying run in Metrics first." : "No records available for this dataset.") + "</p>"}
  <p class="note">For drift, intervals and power, scan sessions in Insights. For sensor samples, open a session and select Read sensor data. Exports can contain private training details.</p>
  <button class="btn primary fill" id="downloadCSV"></button>`;
    const button = $("#downloadCSV");
    function update() {
      const filtered = records.filter(
        (r) =>
          (!dated || (r.date >= $("#from").value && r.date <= $("#until").value)) &&
          (!bySport ||
            ((!$("#xSport").value || r.sport === $("#xSport").value) &&
              String(r.name || r.sport)
                .toLowerCase()
                .includes($("#xSearch").value.toLowerCase()))),
      );
      const cols = Array.from(document.querySelectorAll(".xcol:checked"), (x) => x.value);
      button.textContent = `Download ${filtered.length} rows · ${cols.length} columns`;
      button.disabled = !filtered.length || !cols.length;
      button.onclick = () => saveCSV(k, filtered, cols);
    }
    $("#exportBody").oninput = update;
    if (fields.length) {
      for (const id of ["allCols", "noCols"])
        $("#" + id).onclick = () => {
          document.querySelectorAll(".xcol").forEach((x) => (x.checked = id === "allCols"));
          update();
        };
    }
    update();
  }
  $("#dataset").onchange = render;
  render();
}
document.addEventListener("click", (e) => {
  const b = e.target.closest("button");
  if (!b) return;
  switch (b.id) {
    case "exportDay":
      saveCSV(currentDay, [dailyRow(loadSeries(depth()).find((d) => d.date === currentDay))]);
      break;
    case "exportAct":
      saveCSV("session", [sessionRow(active)]);
      break;
    case "exportLaps":
      saveCSV(
        "laps",
        lapData.map((l, i) => lapRow(active, l, i)).filter((l, i) => selected.has(i)),
      );
      break;
    case "rawCSV":
      saveCSV(
        "samples",
        streams.get(active.id).points.map((p) => ({
          date: active.date,
          elapsed_s: p[0],
          distance_m: p[1] >= 0 ? p[1] : null,
          heart_rate_bpm: p[2] > 0 ? p[2] : null,
          power_w: p[3] >= 0 ? p[3] : null,
          fit_cadence: p[4] >= 0 ? p[4] : null,
          speed_m_s: p[5] >= 0 ? p[5] : null,
        })),
      );
      break;
  }
});
