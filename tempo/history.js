// Older summaries are pulled in bounded, contiguous batches. Raw files and
// GPS coordinates are excluded from the opt-in encrypted device cache.
let extras = new Map(),
  historyJob = null,
  scanJob = null,
  historyNote = "",
  scanNote = "",
  cacheNote = "",
  cacheKey = null,
  keepHistory = false;
const depth = () => Object.keys(db.days).length;
const storedFor = (a) => extras.get(a.id) || {};
const fitFor = (a) => storedFor(a).fit;
const weatherFor = (a) => storedFor(a).weather;
const longDate = (d) => fmt(d, { day: "numeric", month: "short", year: "numeric" });
function resetHistory() {
  historyJob = scanJob = cacheKey = null;
  keepHistory = false;
  historyNote = scanNote = cacheNote = "";
  extras.clear();
  plots = {};
  range = 28;
}
function deviceStore(cmd, payload) {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open("tempo-v3", 1);
    req.onupgradeneeded = () => req.result.createObjectStore("archive");
    req.onerror = () => reject(req.error);
    req.onsuccess = () => {
      const conn = req.result,
        tx = conn.transaction("archive", cmd === "get" ? "readonly" : "readwrite"),
        s = tx.objectStore("archive");
      const op = cmd === "put" ? s.put(payload, "v1") : cmd === "clear" ? s.clear() : s.get("v1");
      tx.oncomplete = () => {
        conn.close();
        resolve(op.result);
      };
      tx.onabort = () => {
        conn.close();
        reject(tx.error);
      };
    };
  });
}
async function recoverHistory(secret) {
  if (!secret || !globalThis.crypto?.subtle || !globalThis.indexedDB) return;
  try {
    const bytes = Uint8Array.from(atob(secret.replaceAll("-", "+").replaceAll("_", "/") + "="), (c) =>
      c.charCodeAt(0),
    );
    cacheKey = await crypto.subtle.importKey("raw", bytes, "AES-GCM", false, ["encrypt", "decrypt"]);
    const stored = await deviceStore("get");
    if (!stored) return;
    const raw = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: stored.iv },
      cacheKey,
      stored.body,
    );
    const v = JSON.parse(new TextDecoder().decode(raw));
    extras = new Map(v.extras);
    keepHistory = true;
    return v;
  } catch {
    cacheNote = "Saved history could not be opened. You can reload it from Garmin.";
  }
}
let writeQueue = Promise.resolve();
function saveHistory() {
  if (!keepHistory || !cacheKey || !db || demo) return;
  const g = generation;
  writeQueue = writeQueue
    .then(async () => {
      if (!keepHistory || g !== generation) return;
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const raw = new TextEncoder().encode(
        JSON.stringify({
          days: db.days,
          activities: db.activities,
          extras: [...extras],
          range,
          today: db.today,
          warnings: db.olderWarnings || [],
        }),
      );
      const body = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, cacheKey, raw);
      if (keepHistory && g === generation) await deviceStore("put", { iv, body });
    })
    .catch(() => {
      cacheNote = "Couldn’t save history on this device. This tab still has your data.";
      statusText();
    });
  return writeQueue;
}
function cacheControl() {
  if (!cacheKey || demo) return "";
  return `<label class="check archiveOption"><input type="checkbox" class="keepHistory" ${keepHistory ? "checked" : ""}> Keep encrypted history on this device</label><small>Includes summaries and analysis. Sign out or uncheck to erase it.</small>`;
}
async function eraseHistory() {
  keepHistory = false;
  try {
    await writeQueue;
    if (globalThis.indexedDB) await deviceStore("clear");
    cacheNote = "";
  } catch {
    cacheNote = "Couldn’t erase saved history. Clear site data in your browser.";
  }
}
document.addEventListener("change", async (e) => {
  if (!e.target.matches(".keepHistory")) return;
  keepHistory = e.target.checked;
  document.querySelectorAll(".keepHistory").forEach((el) => (el.checked = keepHistory));
  if (keepHistory) await saveHistory();
  else await eraseHistory();
  statusText();
});
function updateExtra(a, part) {
  extras.set(a.id, { ...storedFor(a), ...part, stamp: [a.duration, a.distance, a.time].join("|") });
  if (!scanJob) saveHistory();
}
async function applyLive(fresh) {
  const previous = db || (await recoverHistory(fresh.cacheKey));
  delete fresh.cacheKey;
  if (!connected) return;
  const start = add(fresh.today, -83);
  if (previous && previous.days[add(start, -1)]) {
    for (const d in previous.days) if (d < start) fresh.days[d] = previous.days[d];
    const ids = new Set(fresh.activities.map((a) => a.id));
    fresh.activities.push(...previous.activities.filter((a) => a.date < start && !ids.has(a.id)));
    fresh.olderWarnings = previous.olderWarnings || previous.warnings || [];
    if (!db) range = previous.range || 28;
  }
  range = Math.min(range, Object.keys(fresh.days).length);
  const valid = new Map(
    fresh.activities.map((a) => [a.id, [a.duration, a.distance, a.time].join("|")]),
  );
  for (const [id, x] of extras)
    if (valid.get(id) !== x.stamp) {
      extras.delete(id);
      streams.delete(id);
      analysis.delete(id);
    }
  use(fresh, false);
  saveHistory();
}
function statusText() {
  const el = $("#historyStatus");
  if (el) {
    const msg = historyJob
      ? `Loading older history · ${depth()} of ${historyJob.target} days`
      : historyNote;
    el.innerHTML =
      msg || cacheNote
        ? `<div class="historyLine"><span>${esc([msg, cacheNote].filter(Boolean).join(" "))}</span>${historyJob ? '<button class="link" id="stopHistory">Pause</button>' : ""}</div>`
        : "";
  }
  if ($("#progressFit")) $("#progressFit").textContent = scanNote;
}
function moreHistory() {
  const earliest = add(db.today, 1 - depth());
  dialog(`<div class="between"><h2>Training history</h2>${closeBtn}</div>
 <p>${depth().toLocaleString("en-GB")} days loaded since ${longDate(earliest)}. Choose how far back to go, through today.</p>
 <div class="row archiveChoices">${[
   [182, "6 months"],
   [365, "1 year"],
   [730, "2 years"],
   [1825, "5 years"],
   [3650, "10 years"],
   [depth(), "All loaded"],
 ]
   .map(([n, k]) => `<button class="btn" data-range="${n}">${k}</button>`)
   .join("")}</div>
 <div class="fields"><label>Start date<input type="date" id="historyDate" value="${earliest}" min="2000-01-01" max="${add(db.today, -6)}"></label><button class="btn primary" id="customRange">Load history</button></div>
 <p class="note">${demo ? "Sample data only." : "Garmin returns available records in batches. Keep this tab open. You can pause and choose the same range to resume."}</p>${cacheControl()}`);
}
async function changeRange(n) {
  if (!Number.isInteger(n) || n < 7 || !db) return;
  if (modal.open) modal.close();
  if (historyJob) {
    historyJob.target = n;
    historyJob.stopped = n <= depth();
    if (n > depth()) {
      statusText();
      return;
    }
  }
  chosenDay = historyNote = "";
  if (n <= depth()) {
    range = n;
    draw();
    saveHistory();
    return;
  }
  if (demo) {
    range = n;
    use(sample(n), true);
    return;
  }
  if (syncing) {
    historyNote = "Wait for the current sync, then choose the longer period again.";
    statusText();
    return;
  }
  const job = (historyJob = { target: n, stopped: false });
  range = depth();
  draw();
  try {
    while (historyJob === job && !job.stopped && depth() < job.target) {
      const through = add(db.today, -depth()),
        count = Math.min(84, job.target - depth());
      statusText();
      const batch = await post("history", { through, count });
      if (job !== historyJob) return;
      if (
        !batch.days ||
        batch.today !== through ||
        Object.keys(batch.days).length !== count ||
        !batch.days[add(through, 1 - count)]
      )
        throw Error("Incomplete history response. Refresh Tempo and try again.");
      const ids = new Set(db.activities.map((a) => a.id));
      db.activities.push(...batch.activities.filter((a) => !ids.has(a.id)));
      Object.assign(db.days, batch.days);
      db.olderWarnings = [...new Set([...(db.olderWarnings || []), ...batch.warnings])];
      if (!job.stopped) range = depth();
      use(db, false);
      saveHistory();
      if (depth() < job.target) await new Promise((r) => setTimeout(r, 450));
    }
    if (job === historyJob)
      historyNote = job.stopped ? "Paused. Choose the longer range again to continue." : "";
  } catch (e) {
    if (historyJob === job)
      historyNote = `${e.message} Kept ${depth()} days. Choose the range again to resume.`;
  } finally {
    if (historyJob === job) {
      historyJob = null;
      if (view === 5) draw();
      statusText();
      actions();
    }
  }
}
document.addEventListener("click", (e) => {
  const button = e.target.closest("button");
  if (!button) return;
  if (button.id === "moreHistory") moreHistory();
  if (button.id === "customRange") {
    const input = $("#historyDate");
    if (input.reportValidity() && input.value)
      changeRange(1 + Math.round((at(db.today) - at(input.value)) / 86400000));
  }
  if (button.id === "stopHistory" && historyJob) {
    historyJob.stopped = true;
    button.textContent = "Pausing…";
  }
});
