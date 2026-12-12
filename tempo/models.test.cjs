// Run with node --test models.test.cjs. No Garmin credentials or packages needed.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const context = vm.createContext({
  document: { addEventListener() {} },
  avg: (a) => a.reduce((s, x) => s + x, 0) / a.length,
});
for (const f of ["lab.js", "exports.js"]) vm.runInContext(fs.readFileSync(f, "utf8"), context);
const { analyse, critical, impulse, loadOf, equivalent, csvCell } = context;
const cal = { max: 200, rest: 50, curve: "M" };
const record = (n = 1800) =>
  Array.from({ length: n + 1 }, (_, i) => [i, 4 * i, i < 600 ? 120 : 174, -1, -1, 4]);

test("time and heart rate use different windows", () => {
  const a = analyse(record());
  assert.equal(a.fast.pace, 250);
  assert.equal(a.fast.hr, 174);
  assert.equal(a.fast.coverage, 1);
  assert.equal(a.best[5000], 1250);
  assert.equal(a.windows.length, 1);
});
test("gaps, flat distance and absent HR are not fabricated", () => {
  assert.equal(analyse(record().filter((x) => x[0] < 400 || x[0] > 420)).fast, null);
  assert.equal(analyse(record().map((x) => [x[0], 0, x[2]])).fast, null);
  assert.equal(analyse(record().map((x) => [x[0], x[1], x[0] > 1300 ? -1 : x[2]])).fast.hr, null);
});
test("irregular timing has the same constant-pace result", () => {
  const a = analyse(record(1900).filter((x) => x[0] % 7 === 0));
  assert.ok(Math.abs(a.fast.pace - 250) < 1e-8);
  assert.ok(Math.abs(a.best[1500] - 375) < 1e-8);
});
test("critical speed requires varied distances with a positive intercept", () => {
  const pts = [400, 1000, 1500, 3000, 5000].map((d) => ({ d, s: (d - 100) / 4 }));
  assert.equal(critical(pts).slope, 4);
  assert.equal(critical(pts).intercept, 100);
  assert.ok(critical(pts.slice(0, 2)).reason);
  assert.ok(critical(pts.map((x) => ({ ...x, s: x.d / 4 }))).reason);
});
test("race projection reproduces a reference input and scales with exponent", () => {
  assert.equal(equivalent(1000, 5000, 5000, 1.07), 1000);
  assert.ok(Math.abs(equivalent(1000, 5000, 10000, 1.07) - 2099.43) < 0.1);
});
test("TRIMP weights variable intensity and respects missing data", () => {
  const a = { id: "1", duration: 3600, averageHR: 140 };
  const base = impulse(3600, 140, cal);
  assert.ok(Math.abs(base - 60 * 0.6 * 0.64 * Math.exp(1.92 * 0.6)) < 1e-8);
  assert.equal(impulse(300, null, cal), null);
  assert.equal(impulse(300, 215, cal), null);
  vm.runInContext("analysis.set('1',{hist:new Map([[110,1800],[170,1800]]),span:3600})", context);
  assert.ok(loadOf(a, cal).value > base);
  vm.runInContext("analysis.get('1').hist.delete(170)", context);
  assert.equal(loadOf(a, cal).method, "Session mean");
});
test("CSV preserves text, quotes and empty readings, and guards formula cells", () => {
  assert.equal(csvCell('A, "B"'), '"A, ""B"""');
  assert.equal(csvCell(" =2+2"), "' =2+2");
  assert.equal(csvCell(null), "");
  assert.equal(csvCell(0), "0");
});

vm.runInContext(fs.readFileSync("performance.js", "utf8"), context);
const { performanceOf, weatherFit, matches, targetPace } = context;
test("cardiac drift and durability compare like output after warm-up", () => {
  const pts = record(3000).map(([t, d]) => [t, d, t < 1800 ? 140 : 154, -1, 90, 4]);
  const f = performanceOf(pts, "Run");
  assert.equal(f.drift.minutes, 40);
  assert.ok(Math.abs(f.drift.loss - 100 * (1 - 140 / 154)) < 0.04);
  assert.ok(Math.abs(f.durability[30] - 100 * (140 / 154 - 1)) < 0.04);
  assert.equal(f.durability[60], undefined);
  assert.equal(f.intervals.length, 0);
  assert.equal(
    performanceOf(
      pts.map(([t, d]) => [t, d, -1]),
      "Run",
    ).drift,
    null,
  );
});
test("power windows include coasting and reject sensor gaps", () => {
  const pts = record(18000).map(([t]) => [t, -1, 145, t <= 5 ? 400 : t <= 10 ? 0 : 150]);
  const result = performanceOf(pts, "Ride");
  assert.equal(result.curve[5].watts, 400);
  assert.equal(result.curve[10].watts, 200);
  assert.equal(result.curve[18000].watts, (2000 + 17990 * 150) / 18000);
  const gaps = performanceOf(
    pts.slice(0, 61).filter(([t]) => t % 2 === 0),
    "Ride",
  );
  assert.equal(gaps.curve[5], undefined);
  assert.ok(gaps.curve[60]);
  pts[40][3] = -1;
  assert.equal(performanceOf(pts.slice(0, 61), "Ride").curve[60], undefined);
});
test("find work and recovery from power alone", () => {
  const pts = record(1200).map(([t]) => [t, -1, -1, t > 0 && (t - 1) % 300 < 180 ? 240 : 120]);
  const { intervals } = performanceOf(pts, "Ride");
  assert.equal(intervals.length, 7);
  assert.equal(intervals[1].phase, "Recovery");
  assert.equal(intervals[1].end - intervals[1].start, 120);
  assert.equal(intervals[2].output, 240);
});
test("target pace interpolates and declines sparse or unsupported HR", () => {
  const rows = [
    [140, 280],
    [148, 264],
    [160, 240],
  ];
  assert.equal(targetPace(rows, 150).pace, 260);
  assert.equal(targetPace(rows, 165), null);
  assert.equal(targetPace(rows.slice(0, 2), 142), null);
});
test("similarity only includes earlier workouts of the same sport", () => {
  const a = { kind: "Run", time: "2026-04-04", duration: 2000, distance: 7000 };
  const b = { ...a, time: "2026-04-03" };
  const others = [
    a,
    b,
    { ...b, kind: "Ride" },
    { ...b, time: "2026-04-05" },
    ...Array.from({ length: 7 }, (_, i) => ({ ...b, duration: 3500 + i })),
  ];
  const top = matches(a, others);
  assert.equal(top.length, 5);
  assert.equal(top[0], b);
  assert.ok(top.every((x) => x.kind === "Run" && x.time < a.time));
});
test("weather fit needs varied conditions and recovers direction of synthetic effect", () => {
  const sample = Array.from({ length: 60 }, (_, i) => {
    const temp = 10 + Math.sin(i) * 10,
      humidity = 60 + 20 * Math.sin(i / 5),
      wind = 4 + 3 * Math.cos(i);
    const duration = 3600 + (i % 5) * 60;
    return {
      id: i,
      kind: "Run",
      duration,
      averageHR: 140 + (i % 7),
      date: new Date(1600000000000 + i * 86400000).toISOString().slice(0, 10),
      distance: (duration * 1000) / (280 + 2 * temp),
      weather: { temp, humidity, wind },
    };
  });
  assert.equal(weatherFit(sample.slice(0, 15), (a) => a.weather).effects, undefined);
  assert.ok(weatherFit(sample, (a) => a.weather).slopes[0] > 1.7);
  assert.ok(weatherFit(sample, (a) => ({ ...a.weather, wind: 2 })).lowSpread);
});
