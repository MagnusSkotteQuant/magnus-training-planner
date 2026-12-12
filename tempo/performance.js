// Pure calculations. A sample at t describes the interval ending at t.
// Keep missing readings distinct from zero watts and stopped running.
const durations = [
    5, 10, 15, 30, 60, 120, 180, 300, 600, 1200, 1800, 3600, 5400, 7200, 10800, 14400, 18000,
  ],
  milestones = [30, 60, 90, 120],
  targetsHR = [140, 150, 160];
function perSecond(pts, ride) {
  const n = Math.floor(pts.at(-1)?.[0] || 0);
  if (n < 1 || n > 86400) throw Error("Choose a FIT activity with up to 24 hours of elapsed time.");
  const out = new Float64Array(n).fill(NaN),
    hr = new Float64Array(n).fill(NaN),
    sparse = new Uint8Array(n);
  for (let i = 1; i < pts.length; i++) {
    const [t, d, h, w, , v] = pts[i],
      p = pts[i - 1],
      dt = t - p[0];
    if (dt < 1 || dt > 10 || !Number.isInteger(t) || !Number.isInteger(dt) || t > n) continue;
    const speed = d >= 0 && p[1] >= 0 ? (d - p[1]) / dt : v;
    const valid = ride ? w >= 0 && w <= 3000 : speed >= 0 && speed < 10;
    for (let j = t - dt; j < t; j++) {
      if (valid) out[j] = ride ? w : speed;
      if (h >= 35 && h <= 235 && p[2] >= 35 && p[2] <= 235)
        hr[j] = p[2] + ((h - p[2]) * (j + 0.5 - p[0])) / dt;
      if (dt > 1) sparse[j] = 1;
    }
  }
  return { out, hr, sparse, n };
}
function powerCurve({ out, sparse, n }) {
  const best = {};
  for (const d of durations) {
    if (d > n) break;
    let bad = 0,
      sum = 0;
    for (let i = 0; i < n; i++) {
      const valid = (j) => finite(out[j]) && !(d <= 30 && sparse[j]);
      if (valid(i)) sum += out[i];
      else bad++;
      if (i >= d) {
        if (valid(i - d)) sum -= out[i - d];
        else bad--;
      }
      if (i >= d - 1 && !bad && sum > 0 && (!best[d] || sum > best[d].watts * d))
        best[d] = { watts: sum / d, start: i - d + 1 };
    }
  }
  return best;
}
function meanBlock(data, start, end) {
  let o = 0,
    h = 0,
    n = 0,
    both = 0,
    sq = 0;
  for (let i = start; i < end; i++) {
    if (!finite(data.out[i])) continue;
    const x = data.out[i];
    o += x;
    sq += x * x;
    n++;
    if (finite(data.hr[i])) {
      h += data.hr[i];
      both++;
    }
  }
  if (!n || n < 0.95 * (end - start)) return null;
  const output = o / n,
    hr = both >= 0.9 * (end - start) ? h / both : null;
  return {
    start,
    end,
    output,
    hr,
    cv: output > 0 ? Math.sqrt(Math.max(0, sq / n - output * output)) / output : Infinity,
  };
}
function steadyStats(data, ride) {
  const blocks = [],
    near = [],
    floor = ride ? 40 : 1.75,
    limit = ride ? 0.25 : 0.14;
  for (let t = 600; t + 60 <= data.n; t += 60) {
    const b = meanBlock(data, t, t + 60);
    if (!b?.hr || b.output < floor || b.cv > limit) {
      blocks.push(null);
      continue;
    }
    blocks.push(b);
    if (!ride) near.push([Math.round(b.hr * 10) / 10, Math.round((1000 / b.output) * 10) / 10]);
  }
  // Longest steady section. Check both local variability and between-half output.
  let drift = null;
  for (let i = 0; i < blocks.length; i++) {
    if (!blocks[i] || blocks.length - i < 20) continue;
    let hi = 0,
      lo = Infinity;
    for (let j = i; j < blocks.length && blocks[j]; j++) {
      hi = Math.max(hi, blocks[j].output);
      lo = Math.min(lo, blocks[j].output);
      if (hi / lo > (ride ? 1.24 : 1.18)) break;
      const count = j - i + 1;
      if (count < 20 || count % 2 || count <= (drift?.minutes || 0)) continue;
      const a = blocks.slice(i, i + count / 2),
        b = blocks.slice(i + count / 2, j + 1);
      const mean = (part, k) => avg(part.map((x) => x[k]));
      const first = mean(a, "output"),
        second = mean(b, "output"),
        h1 = mean(a, "hr"),
        h2 = mean(b, "hr");
      if (Math.abs(second / first - 1) > 0.05) continue;
      drift = {
        start: blocks[i].start,
        minutes: count,
        h1,
        h2,
        first,
        second,
        loss: 100 * (1 - second / h2 / (first / h1)),
      };
    }
  }
  function epoch(m) {
    const b = blocks.slice(m - 10, m - 5);
    if (b.length !== 5 || b.some((x) => !x)) return null;
    const output = avg(b.map((x) => x.output)),
      hr = avg(b.map((x) => x.hr));
    if (b.some((x) => Math.abs(x.output / output - 1) > 0.1)) return null;
    return { output, hr, ef: output / hr };
  }
  const base = epoch(10),
    durability = {};
  for (const m of milestones) {
    const b = epoch(m);
    if (base && b && Math.abs(b.output / base.output - 1) <= 0.1)
      durability[m] = 100 * (b.ef / base.ef - 1);
  }
  return { near, drift, durability };
}
// Cluster 10 s output into easier and harder portions, then require repeated
// distinct hard efforts with a material trough between them.
function detectIntervals(data, ride) {
  const pieces = [];
  for (let i = 0; i + 10 <= data.n; i += 10) pieces.push(meanBlock(data, i, i + 10)?.output ?? null);
  const vals = pieces.filter(finite).sort((a, b) => a - b);
  if (vals.length < 8) return [];
  let lo = vals[Math.floor(vals.length * 0.25)],
    hi = vals[Math.floor(vals.length * 0.95)];
  for (let i = 0; i < 12; i++) {
    const mid = (lo + hi) / 2,
      l = vals.filter((x) => x <= mid),
      h = vals.filter((x) => x > mid);
    if (!l.length || !h.length) break;
    lo = avg(l);
    hi = avg(h);
  }
  const minGap = ride ? 30 : 0.42;
  if (hi - lo < Math.max(minGap, lo * (ride ? 0.19 : 0.115))) return [];
  // With walking recoveries, separate jogging from work if faster running exists.
  const high = vals.filter((x) => x > (lo + hi) / 2);
  let threshold = (lo + hi) / 2;
  if (high.length >= 8) {
    const p = high[Math.floor(high.length * 0.2)],
      q = high[Math.floor(high.length * 0.85)];
    if (q - p >= Math.max(minGap, p * (ride ? 0.22 : 0.14)))
      threshold = Math.max(threshold, (p + q) / 2);
  }
  const active = pieces.map((x) => x != null && x >= threshold);
  const reps = [];
  for (let i = 0; i < active.length; i++) {
    if (!active[i]) continue;
    const start = i;
    while (active[i + 1] || (pieces[i + 1] != null && active[i + 2])) i++;
    if (i - start + 1 < 3) continue;
    const r = meanBlock(data, 10 * start, 10 * (i + 1));
    if (r && r.output >= threshold && r.output >= (ride ? 60 : 2)) reps.push(r);
  }
  const groups = [];
  for (let i = 1; i < reps.length; i++) {
    const a = reps[i - 1],
      b = reps[i],
      gap = b.start - a.end;
    if (gap < 20 || gap > 900 || Math.max(a.output, b.output) / Math.min(a.output, b.output) > 1.35)
      continue;
    const rec = meanBlock(data, a.end, b.start);
    if (!rec || rec.output > Math.min(a.output, b.output) * (ride ? 0.84 : 0.9)) continue;
    if (groups.at(-1)?.start !== a.start) groups.push({ ...a, phase: "Work" });
    groups.push({ ...rec, phase: "Recovery" }, { ...b, phase: "Work" });
  }
  return groups;
}
function performanceOf(pts, kind) {
  const ride = kind === "Ride",
    data = perSecond(pts, ride);
  return {
    ...steadyStats(data, ride),
    curve: ride ? powerCurve(data) : {},
    intervals: detectIntervals(data, ride),
  };
}
function matches(a, all) {
  const ratio = (x, y) => (x > 0 && y > 0 ? Math.abs(Math.log(x / y)) : null);
  return all
    .filter((b) => b.kind === a.kind && b.time < a.time && b.duration > 0 && a.duration > 0)
    .map((b) => {
      const power = a.kind === "Ride" && a.avgPower > 0 && b.avgPower > 0;
      const effort = power
        ? ratio(a.avgPower, b.avgPower)
        : ratio(a.distance / a.duration, b.distance / b.duration);
      const hr = a.averageHR && b.averageHR ? Math.abs(a.averageHR - b.averageHR) / 30 : null;
      const zones = (x) => [1, 2, 3, 4, 5].map((i) => x["hrTimeInZone_" + i] || 0);
      const z = zones(a),
        w = zones(b),
        s = z.reduce((x, y) => x + y),
        t = w.reduce((x, y) => x + y);
      const diff = s && t ? z.reduce((v, k, i) => v + Math.abs(k / s - w[i] / t), 0) / 2 : null;
      const score =
        ratio(a.duration, b.duration) * 1.5 +
        (effort ?? 0.2) * 2 +
        (ratio(a.distance, b.distance) ?? 0.2) * 0.7 +
        (hr ?? 0.5) * 0.6 +
        (diff ?? 0.5) * 0.65 +
        (a.type === b.type ? 0 : 0.35);
      return { a: b, score };
    })
    .sort((x, y) => x.score - y.score)
    .slice(0, 5)
    .map((x) => x.a);
}
// Equal weight per run. Prefer steady minutes near the target, otherwise use
// session means. Never project past the observed heart rate domain.
function targetPace(inputs, target) {
  const local = inputs.filter(([hr]) => Math.abs(hr - target) <= 12);
  if (local.length < 3) return null;
  const x = avg(local.map((r) => r[0])),
    y = avg(local.map((r) => r[1]));
  const xx = local.reduce((v, [hr]) => v + (hr - x) ** 2, 0),
    xy = local.reduce((v, [hr, p]) => v + (hr - x) * (p - y), 0);
  const close = local.filter(([hr]) => Math.abs(hr - target) <= 2);
  if (
    xx > 0 &&
    local.some(([h]) => h <= target) &&
    local.some(([h]) => h >= target) &&
    xy / xx <= 0 &&
    xy / xx >= -8
  ) {
    return {
      pace: y + (xy / xx) * (target - x),
      n: local.length,
      ids: local.map((r) => r[2]),
      method: "Local fit",
    };
  }
  if (close.length >= 3)
    return {
      pace: median(close.map((r) => r[1])),
      n: close.length,
      ids: close.map((r) => r[2]),
      method: "Within 2 bpm",
    };
  return null;
}
function aerobicFit(list, target, read) {
  const samples = [],
    summary = [];
  for (const a of list) {
    if (a.kind !== "Run" || a.duration < 900) continue;
    const p = (1000 * a.duration) / a.distance;
    if (a.averageHR > 0 && p >= 140 && p <= 540) summary.push([a.averageHR, p, a.id]);
    const near = read(a)?.near?.filter(([hr]) => Math.abs(hr - target) <= 8);
    if (near?.length >= 3)
      samples.push([median(near.map((r) => r[0])), median(near.map((r) => r[1])), a.id]);
  }
  const result = targetPace(samples, target);
  if (result) return { ...result, source: "FIT" };
  const backup = targetPace(summary, target);
  return backup ? { ...backup, source: "Session averages" } : null;
}
// Within-athlete ridge regression on standardized inputs. Contrast the fitted
// weather terms with this sample's mean weather, keeping other columns fixed.
function weatherFit(list, weather) {
  const rows = [];
  for (const a of list) {
    const w = weather(a),
      pace = (1000 * a.duration) / a.distance;
    if (
      !w ||
      a.kind !== "Run" ||
      a.duration < 900 ||
      !(a.averageHR > 60 && a.averageHR < 225 && pace > 140 && pace < 540)
    )
      continue;
    const x = [
      w.temp,
      w.humidity,
      w.wind,
      a.averageHR,
      Math.log(a.duration),
      Date.parse(a.date) / 86400000,
    ];
    if (x.every(finite)) rows.push({ a, x, pace });
  }
  const n = rows.length;
  if (n < 20) return { n };
  const centre = rows[0].x.map((_, j) => avg(rows.map((r) => r.x[j])));
  const sd = centre.map((v, j) => Math.sqrt(avg(rows.map((r) => (r.x[j] - v) ** 2))));
  if (sd[0] < 2 || sd[1] < 4 || sd[2] < 0.5) return { n, lowSpread: true };
  const X = rows.map((r) => r.x.map((v, j) => (v - centre[j]) / (sd[j] || 1)));
  const ybar = avg(rows.map((r) => r.pace)),
    beta = centre.map(() => 0);
  const residuals = rows.map((r) => r.pace - ybar);
  for (let step = 0; step < 80; step++) {
    for (let j = 0; j < beta.length; j++) {
      let dot = 0;
      for (let i = 0; i < n; i++) dot += X[i][j] * residuals[i];
      const change = (dot - 5 * beta[j]) / (n + 5);
      beta[j] += change;
      for (let i = 0; i < n; i++) residuals[i] -= X[i][j] * change;
    }
  }
  const effects = new Map(
    rows.map(({ a }, i) => [a.id, X[i].slice(0, 3).reduce((s, v, j) => s + v * beta[j], 0)]),
  );
  return { n, centre, slopes: beta.slice(0, 3).map((b, j) => b / sd[j]), effects };
}
