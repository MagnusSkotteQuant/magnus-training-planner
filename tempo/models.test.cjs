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
