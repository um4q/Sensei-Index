#!/usr/bin/env node
/* Coach end-to-end tests: a plain Node script (no test runner).   Run:  node tests/e2e.js
 *
 * Starts `python3 -m http.server` on COACH_E2E_PORT (default 8751) serving this folder, then drives Chromium through
 * Playwright as a phone (390x844, touch) and once at 320x568. Prints one PASS/FAIL line per check and exits 1 if
 * any check fails (exit 0 with a SKIP line when Playwright can't be loaded).
 *
 * The browser clock is fixed to Monday 14 Dec 2026, 18:30 in Pacific/Auckland (a Push A day, after the default
 * 17:00 reminder), so the checks are the same whatever day they run. Expected numbers are computed with
 * js/logic.js from the data the page itself stored.
 *
 * Environment:
 *   COACH_E2E_PORT       static server port (default 8751)
 *   COACH_BACKUP         optional path to a real backup file: imported with Replace, checked by counts only
 *   COACH_BACKUP_EXPECT  optional expected counts for COACH_BACKUP as "sessions,bodyweight,measurements,targets"
 *   COACH_E2E_OUT        folder for failure screenshots (default: <os tmp>/coach-e2e)
 *   PYTHON               Python executable for the server (default python3)
 */
"use strict";
const {spawn} = require("node:child_process");
const http = require("node:http");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const assert = require("node:assert/strict");
const C = require("../js/logic.js");

let chromium;
try { ({chromium} = require("playwright")); }
catch (_){ console.log("SKIP  e2e: the playwright package can't be loaded (npm i --no-save playwright && npx playwright install chromium)"); process.exit(0); }

const ROOT = path.resolve(__dirname, "..");
const PORT = Number(process.env.COACH_E2E_PORT || 8751);
const ORIGIN = `http://127.0.0.1:${PORT}`;
const BASE = ORIGIN + "/";
const OUT = process.env.COACH_E2E_OUT || path.join(os.tmpdir(), "coach-e2e");
const TZ = "Pacific/Auckland";
const NOW = Date.UTC(2026, 11, 14, 5, 30, 0);          // Mon 14 Dec 2026 18:30 NZDT (UTC+13)
const TODAY = "2026-12-14";
const FIXTURE = fs.readFileSync(path.join(__dirname, "fixtures", "sample-backup.json"), "utf8");
const SHELL = ["", "index.html", "manifest.webmanifest", "css/app.css", "js/logic.js", "js/store.js", "js/app.js",
  "fonts/barlow-400.woff2", "fonts/barlow-500.woff2", "fonts/barlow-600.woff2", "fonts/barlow-condensed-500.woff2",
  "fonts/barlow-condensed-600.woff2", "fonts/barlow-condensed-700.woff2", "icons/icon-192.png", "icons/icon-512.png",
  "icons/icon-maskable-512.png", "icons/apple-touch-icon.png", "icons/favicon-32.png", "icons/favicon-16.png"];

// ---------------------------------------------------------------------------- harness
const results = [];
const consoleErrors = [];        // [where, text]
const foreign = new Set();       // requests to other origins
let currentPage = null;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const norm = s => String(s || "").replace(/\s+/g, " ").trim();
const sq = s => String(s ?? "").replace(/\s+/g, "");          // compare text without caring about whitespace between elements
function has(text, ...parts){ for (const p of parts) assert.ok(sq(text).includes(sq(p)), `expected "${p}" in: ${norm(text).slice(0, 700)}`); }
function hasNot(text, ...parts){ for (const p of parts) assert.ok(!sq(text).includes(sq(p)), `did not expect "${p}" in: ${norm(text).slice(0, 700)}`); }

async function check(name, fn){
  const t0 = Date.now();
  try { await fn(); results.push({name, ok: true}); console.log(`PASS  ${name}  (${Date.now() - t0} ms)`); }
  catch (e){
    results.push({name, ok: false, error: e});
    console.log(`FAIL  ${name}\n      ${String(e && e.stack || e).split("\n").slice(0, 8).join("\n      ")}`);
    try { fs.mkdirSync(OUT, {recursive: true}); if (currentPage) await currentPage.screenshot({path: path.join(OUT, `fail-${results.length}.png`), fullPage: false}); } catch (_){}
  }
}
async function until(fn, what, timeout = 6000){
  const t0 = Date.now(); let last;
  while (Date.now() - t0 < timeout){
    try { last = await fn(); if (last) return last; } catch (e){ last = e; }
    await sleep(40);
  }
  throw new Error(`timed out waiting for ${what}${last instanceof Error ? ` (${last.message})` : ""}`);
}

// ---------------------------------------------------------------------------- static server
let server = null;
function startServer(){
  const py = process.env.PYTHON || "python3";
  server = spawn(py, ["-m", "http.server", String(PORT), "--bind", "127.0.0.1", "--directory", ROOT], {stdio: ["ignore", "pipe", "pipe"]});
  let log = ""; server.stdout.on("data", d => { log += d; }); server.stderr.on("data", d => { log += d; });
  server.on("exit", code => { if (code && code !== 0 && !stopping) console.log(`server exited with ${code}: ${log.slice(-500)}`); });
  return until(() => new Promise(res => {
    const req = http.get(BASE, r => { r.resume(); res(r.statusCode === 200); }); req.on("error", () => res(false)); req.setTimeout(500, () => { req.destroy(); res(false); });
  }), `the static server on port ${PORT}`, 10000);
}
let stopping = false;
function stopServer(){ stopping = true; if (server && server.exitCode == null) server.kill(); }
process.on("exit", stopServer);
for (const sig of ["SIGINT", "SIGTERM"]) process.on(sig, () => { stopServer(); process.exit(130); });

// ---------------------------------------------------------------------------- browser helpers
let browser;
async function phone({width = 390, height = 844, colorScheme = "light", label = "phone", serviceWorkers = "allow", time = NOW} = {}){
  const ctx = await browser.newContext({viewport: {width, height}, isMobile: true, hasTouch: true, deviceScaleFactor: 1, locale: "en-US",
    timezoneId: TZ, colorScheme, acceptDownloads: true, serviceWorkers});
  await ctx.clock.install({time});
  await ctx.addInitScript(() => {
    window.__vibrations = [];
    try { Object.defineProperty(Navigator.prototype, "vibrate", {configurable: true, value(p){ window.__vibrations.push(p); return true; }}); } catch (_){}
    window.__persistCalls = 0;
    try { const sm = StorageManager.prototype, orig = sm.persist;
      sm.persisted = function(){ return Promise.resolve(false); };
      sm.persist = function(){ window.__persistCalls++; return orig ? orig.call(this) : Promise.resolve(false); }; } catch (_){}
  });
  ctx.on("request", r => { const u = r.url(); if (!u.startsWith(ORIGIN + "/") && !/^(data|blob|about):/.test(u)) foreign.add(u); });
  const page = await ctx.newPage();
  watch(page, label);
  currentPage = page;
  return {ctx, page};
}
function watch(page, label){
  page.on("console", m => { if (m.type() === "error") consoleErrors.push([label, m.text()]); });
  page.on("pageerror", e => consoleErrors.push([label, "pageerror: " + e.message]));
  page.on("dialog", d => { consoleErrors.push([label, "unexpected dialog: " + d.message()]); d.dismiss().catch(() => {}); });
}
async function open(page, url = BASE){ await page.goto(url, {waitUntil: "load"}); await page.waitForSelector("#main .panel, #main .empty"); }
async function reload(page){ await page.reload({waitUntil: "load"}); await page.waitForSelector("#main .panel, #main .empty"); }
const TITLES = {today: "Today", train: "Workout", progress: "Progress", body: "Body", fuel: "Fuel"};
async function tab(page, t){
  await page.click(`#tab-${t}`);
  await until(async () => (await page.getAttribute(`#tab-${t}`, "aria-selected")) === "true" && (await page.textContent("#title")) === TITLES[t], `tab ${t}`);
  await page.waitForSelector("#main > *");
}
const mainText = async page => norm(await page.textContent("#main"));
/** Saves show their toast at once and re-render on the next frame: wait until #main shows every part. */
async function untilHas(page, ...parts){ await until(async () => { const t = sq(await page.textContent("#main")); return parts.every(p => t.includes(sq(p))); }, `#main to show ${parts.join(" / ")}`).catch(async e => { has(await mainText(page), ...parts); throw e; }); }
/** Wait for a toast, then for the re-render that follows it (saves toast at once and re-render on the next frame). */
async function toast(page, re){
  const hit = await until(async () => { const t = await page.$$eval(".toast", els => els.map(e => e.textContent)); return t.find(x => re.test(x)); }, `toast ${re}`);
  await settle(page);
  return hit;
}
const settle = page => page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
async function readLS(page){
  return page.evaluate(() => { const o = {}; for (const k of Object.keys(localStorage)) if (k.startsWith("coach.v1.")) o[k.slice(9)] = JSON.parse(localStorage.getItem(k)); return o; });
}
function stateOf(ls){ return {profile: ls.profile ?? null, sessions: ls.sessions || {}, bw: ls.bodyweight || [], meas: ls.measurements || [], food: ls.food || []}; }
const logicOf = ls => C.makeLogic(stateOf(ls), {today: TODAY});
async function photosIn(page){
  return page.evaluate(() => new Promise((res, rej) => {
    const r = indexedDB.open("coach"); r.onerror = () => rej(r.error);
    r.onupgradeneeded = () => { if (!r.result.objectStoreNames.contains("photos")) r.result.createObjectStore("photos", {keyPath: "id"}); };
    r.onsuccess = () => { const db = r.result; const g = db.transaction("photos").objectStore("photos").getAll();
      g.onsuccess = () => { res(g.result.map(p => ({id: p.id, date: p.date, pose: p.pose, note: p.note, type: p.blob && p.blob.type, size: p.blob && p.blob.size, w: p.w, h: p.h}))); db.close(); }; };
  }));
}
async function overflow(page){
  return page.evaluate(() => {
    const out = []; const vw = window.innerWidth;
    if (document.documentElement.scrollWidth > vw) out.push(`document ${document.documentElement.scrollWidth} > ${vw}`);
    for (const sel of ["#main", ".sheet", ".app", "#restSlot", "nav.tabs"]) for (const el of document.querySelectorAll(sel))
      if (el.scrollWidth > el.clientWidth + 1) out.push(`${sel} ${el.scrollWidth} > ${el.clientWidth}`);
    // anything sticking out of the viewport on the right (tables scroll inside .tbl-wrap, which is fine)
    for (const el of document.querySelectorAll("#main *, .sheet *, #restSlot *")){
      if (el.closest(".tbl-wrap") || el.closest("svg")) continue;
      const r = el.getBoundingClientRect(); if (r.width && r.right > vw + 1) { out.push(`${el.tagName.toLowerCase()}${el.id ? "#" + el.id : ""}.${el.className} right=${Math.round(r.right)}`); if (out.length > 6) break; }
    }
    return out;
  });
}
async function fileFromChooser(page, clickSel, file){
  const [fc] = await Promise.all([page.waitForEvent("filechooser"), page.click(clickSel)]);
  await fc.setFiles(file);
}
async function importBuffer(page, name, text){ await page.setInputFiles("#importFile", {name, mimeType: "application/json", buffer: Buffer.from(text)}); }
async function sheetKV(page){ return page.$$eval(".sheet dl.kv dt", dts => Object.fromEntries(dts.map(dt => [dt.textContent.trim(), dt.nextElementSibling ? dt.nextElementSibling.textContent.trim() : ""]))); }
async function openSettings(page){ await page.click("#settingsBtn"); await page.waitForSelector(".sheet #setForm"); }
async function closeSheet(page){ await page.click(".sheet [data-close]"); await page.waitForSelector(".sheet-back", {state: "detached"}); }
async function exportBackup(page, withPhotos){
  await openSettings(page);
  if (withPhotos) await page.check("#sPhotos"); else await page.uncheck("#sPhotos");
  const [dl] = await Promise.all([page.waitForEvent("download"), page.click("#sExport")]);
  const text = fs.readFileSync(await dl.path(), "utf8");
  await toast(page, /^Backup downloaded/);
  await closeSheet(page);
  return {name: dl.suggestedFilename(), text, json: JSON.parse(text)};
}
async function pngBuffer(page, w, h, hue){
  const b64 = await page.evaluate(([w, h, hue]) => { const c = document.createElement("canvas"); c.width = w; c.height = h; const x = c.getContext("2d");
    x.fillStyle = `hsl(${hue},60%,55%)`; x.fillRect(0, 0, w, h); x.fillStyle = "#fff"; x.fillRect(w / 4, h / 4, w / 2, h / 2);
    return c.toDataURL("image/png").split(",")[1]; }, [w, h, hue]);
  return Buffer.from(b64, "base64");
}
const exSel = name => `#ex-${C.slug(name)}`;
async function logSet(page, ex, w, r){
  const id = C.slug(ex);
  const before = await page.$$eval(`#ex-${id} .chip`, els => els.length);
  if (w != null) await page.fill(`#w-${id}`, String(w));
  await page.fill(`#r-${id}`, String(r));
  await page.click(`[data-add="${ex}"]`);
  await until(async () => (await page.$$eval(`#ex-${id} .chip`, els => els.length)) === before + 1, `a new set chip for ${ex}`);
}
async function setDateInput(page, sel, value){ await page.fill(sel, value); }
/** Replace the app's stored data (synthetic) and reload. */
async function seed(page, d){
  await page.evaluate(d => { for (const [k, v] of Object.entries(d)) localStorage.setItem("coach.v1." + k, JSON.stringify(v)); }, d);
  await reload(page);
}
const coachKeys = page => page.evaluate(() => Object.keys(localStorage).filter(k => k.startsWith("coach.v1.")).sort());
const oneSet = (date, workout, ex, w, r) => ({date, workout, entries: [{ex, sets: [{w, r, t: 1}]}], updatedAt: 1});

// ---------------------------------------------------------------------------- the run
(async () => {
  fs.mkdirSync(OUT, {recursive: true});
  try { await startServer(); }
  catch (e){ console.log(`FAIL  start the static server on port ${PORT}: ${e.message}`); process.exit(1); }
  browser = await chromium.launch();
  const shared = {};       // exports passed between flows

  // ======================================================================== A: main phone
  {
    const {ctx, page} = await phone({label: "A 390"});
    await open(page);

    await check("first run: Today shows the onboarding card with Import a backup and Start fresh", async () => {
      assert.ok(await page.isVisible("#obImport"), "Import a backup button");
      assert.ok(await page.isVisible("#obFresh"), "Start fresh button");
      assert.match(await mainText(page), /Welcome to Coach/);
      assert.equal(await page.textContent("#title"), "Today");
      const ls = await readLS(page);
      assert.deepEqual(Object.keys(ls), [], "nothing is written before the user does something");
      has(await mainText(page), "Bodyweight — Not logged yet Targets use your start weight, 110 lb");    // not a big "110 lb" nobody entered
      hasNot(await mainText(page), "Bodyweight 110 lb");
    });

    await check("reminder banner: not shown over the welcome card", async () => {
      assert.equal(await page.$(".banner"), null);
    });

    await check("Start fresh hides onboarding, and it stays hidden after a reload; then the reminder banner shows", async () => {
      await page.click("#obFresh");
      await page.waitForSelector("#obFresh", {state: "detached"});
      await toast(page, /All set/);
      await reload(page);
      assert.equal(await page.$("#obFresh"), null);
      assert.equal((await readLS(page)).settings.onboarded, true);
      has(await page.textContent(".banner"), "Time to train. Push A isn’t logged yet today.");     // planned day, after 17:00, nothing logged
    });

    await check("the first save asks for persistent storage (navigator.storage.persist)", async () => {
      await reload(page);
      assert.equal(await page.evaluate(() => window.__persistCalls), 0, "not on a plain load");
      await page.fill("#qbw", "150"); await page.click("#qbwForm button[type=submit]"); await toast(page, /Bodyweight saved/);
      assert.equal(await page.evaluate(() => window.__persistCalls), 1);
      await page.fill("#qbw", "150.5"); await page.click("#qbwForm button[type=submit]"); await toast(page, /Bodyweight saved/);
      assert.equal(await page.evaluate(() => window.__persistCalls), 1, "asked once");
      await tab(page, "body");
      await page.click(`[data-del="bodyweight"][data-id="${TODAY}"]`); await page.click("#cfOk"); await toast(page, /Deleted/);
      assert.deepEqual((await readLS(page)).bodyweight, []);
      await tab(page, "today");
    });

    await check("install: manifest, icons, iOS meta tags and service worker registration are in place", async () => {
      const m = await page.evaluate(async () => (await fetch(document.querySelector('link[rel=manifest]').href)).json());
      assert.equal(m.name, "Coach"); assert.equal(m.short_name, "Coach"); assert.equal(m.start_url, "./"); assert.equal(m.scope, "./");
      assert.equal(m.display, "standalone"); assert.equal(m.orientation, "portrait"); assert.match(m.theme_color, /^#[0-9A-Fa-f]{6}$/); assert.match(m.background_color, /^#[0-9A-Fa-f]{6}$/);
      const icons = m.icons.map(i => `${i.sizes} ${i.purpose}`).sort();
      assert.deepEqual(icons, ["192x192 any", "512x512 any", "512x512 maskable"]);
      const sizes = await page.evaluate(async urls => Promise.all(urls.map(u => new Promise(res => { const i = new Image(); i.onload = () => res(`${i.naturalWidth}x${i.naturalHeight}`); i.onerror = () => res("error " + u); i.src = u; }))),
        [...m.icons.map(i => i.src), "icons/apple-touch-icon.png", "icons/favicon-32.png", "icons/favicon-16.png"]);
      assert.deepEqual(sizes, ["192x192", "512x512", "512x512", "180x180", "32x32", "16x16"]);
      const meta = await page.evaluate(() => ({
        capable: document.querySelector('meta[name="apple-mobile-web-app-capable"]')?.content,
        status: document.querySelector('meta[name="apple-mobile-web-app-status-bar-style"]')?.content,
        title: document.querySelector('meta[name="apple-mobile-web-app-title"]')?.content,
        touch: document.querySelector('link[rel="apple-touch-icon"]')?.getAttribute("href"),
        icon: !!document.querySelector('link[rel="icon"]'),
        viewport: document.querySelector('meta[name="viewport"]')?.content }));
      assert.equal(meta.capable, "yes"); assert.ok(meta.status); assert.equal(meta.title, "Coach"); assert.equal(meta.touch, "icons/apple-touch-icon.png"); assert.ok(meta.icon);
      assert.match(meta.viewport, /viewport-fit=cover/);
      const reg = await page.evaluate(async () => { const r = await navigator.serviceWorker.ready; return {script: r.active.scriptURL, scope: r.scope}; });
      assert.deepEqual(reg, {script: BASE + "sw.js", scope: BASE});
    });

    await check("Today: date, planned workout, Start workout, suggested weights, fuel, week, tips", async () => {
      const L = logicOf(await readLS(page));
      const t = await mainText(page);
      assert.match(t, /Mon, Dec 14/);
      assert.equal(await page.textContent("#todayPlan"), "Push A");
      assert.equal(norm(await page.textContent("#todayChip")), "Today: Push A");
      assert.equal(norm(await page.textContent("#startWorkout")), "Start workout");
      assert.match(t, /Today’s weights/);
      const rows = await page.$$eval("#main ul.list li", lis => lis.map(li => li.textContent.replace(/\s+/g, " ").trim()));
      for (const e of C.PROGRAM["Push A"]){
        const row = rows.find(r => r.startsWith(e.n)); assert.ok(row, `weights row for ${e.n}`);
        assert.ok(row.includes(L.suggestion(e.n, e).why), `${e.n} shows its suggestion: ${row}`);
      }
      const n = L.nutrition();
      assert.deepEqual([n.target, n.protein], [2060, 99], "default profile targets");
      has(t, "Eat today · Bulk 2,060 kcal", "Protein 99 g", "No food logged today.", "0 of 6 planned sessions done", "Streak 0 in a row");
      assert.ok(!/Ease-in phase/.test(t), "no ease-in notice after the full split starts");
      assert.match(t, /No bodyweight logged yet/);
      assert.ok(!/wasn’t logged/.test(t), "no 'missed session' tip for a brand-new user");
    });

    await check("Start workout opens Workout with today's date and plan, and every exercise card", async () => {
      await page.click("#startWorkout");
      await until(async () => (await page.textContent("#title")) === "Workout", "Workout tab");
      assert.equal(await page.inputValue("#trainDate"), TODAY);
      assert.equal(await page.inputValue("#trainWorkout"), "Push A");
      const ids = await page.$$eval("#main section[id^=ex-]", s => s.map(x => x.id));
      assert.deepEqual(ids, C.PROGRAM["Push A"].map(e => "ex-" + C.slug(e.n)));
      const bench = norm(await page.textContent(exSel("Dumbbell bench press")));
      assert.match(bench, /4 sets of 6–10 reps, rest 2:30 min/);
      assert.match(bench, /Shoulder blades back, lower slowly to chest level\./);
      assert.match(bench, /First time: pick a weight that leaves 3–4 reps in the tank\./);
      assert.match(norm(await page.textContent(exSel("Overhead dumbbell triceps extension"))), /One dumbbell/);
      assert.equal(await page.getAttribute("#w-dumbbell-bench-press", "inputmode"), "decimal");
      assert.equal(await page.getAttribute("#r-dumbbell-bench-press", "inputmode"), "numeric");
      assert.equal(await page.$$eval("#main [data-add]", b => b.filter(x => x.textContent.trim() === "Log set").length), 6);
      assert.equal(await page.$$eval("#main [data-target]", b => b.filter(x => x.textContent.trim() === "Set next weight").length), 6);
      // Labels on another workout: per side, bodyweight
      await page.selectOption("#trainWorkout", "Pull A");
      await page.waitForSelector(exSel("Pull-ups"));
      assert.match(norm(await page.textContent(exSel("Single-arm dumbbell row"))), /3 sets of 8–12 reps per side, rest 1:30 min/);
      const pu = norm(await page.textContent(exSel("Pull-ups")));
      assert.match(pu, /Bodyweight/); assert.match(pu, /Weight \(added lb\)/); assert.match(pu, /BW/);
      await page.selectOption("#trainWorkout", "Push A");
      await page.waitForSelector(exSel("Dumbbell bench press"));
    });

    await check("weight and reps steppers", async () => {
      const w = "#w-lateral-raise", r = "#r-lateral-raise", plus = d => `[data-step="${d}"][data-ex="Lateral raise"][data-d="1"]`, minus = d => `[data-step="${d}"][data-ex="Lateral raise"][data-d="-1"]`;
      assert.equal(await page.inputValue(w), "");
      await page.click(plus("w")); assert.equal(await page.inputValue(w), "2.5");
      await page.click(plus("w")); assert.equal(await page.inputValue(w), "5");
      await page.click(minus("w")); assert.equal(await page.inputValue(w), "2.5");
      await page.click(plus("r")); assert.equal(await page.inputValue(r), "12", "empty reps start at the bottom of the range");
      await page.click(plus("r")); assert.equal(await page.inputValue(r), "13");
      await page.click(minus("r")); assert.equal(await page.inputValue(r), "12");
      await page.fill(w, ""); await page.fill(r, "");
    });

    await check("log sets for several exercises on an earlier date (Mon Dec 7)", async () => {
      await setDateInput(page, "#trainDate", "2026-12-07");
      await until(async () => /Editing Mon, Dec 7\./.test(await mainText(page)), "editing note");
      assert.equal(await page.inputValue("#trainWorkout"), "Push A");
      await logSet(page, "Dumbbell bench press", 25, 8);
      for (const r of [15, 15, 14]) await logSet(page, "Lateral raise", 10, r);
      assert.equal(await page.$$eval(`${exSel("Lateral raise")} .chip`, c => c.length), 3);
      await page.click("#restSkip");
      const s = (await readLS(page)).sessions["2026-12-07_push-a"];
      assert.ok(s, "session id is date + _ + slug(workout)");
      assert.deepEqual(s.entries.map(e => [e.ex, e.sets.map(x => [x.w, x.r])]), [["Dumbbell bench press", [[25, 8]]], ["Lateral raise", [[10, 15], [10, 15], [10, 14]]]]);
      for (const e of s.entries) for (const x of e.sets){ assert.deepEqual(Object.keys(x).sort(), ["r", "t", "w"]); assert.equal(typeof x.t, "number"); }
      await setDateInput(page, "#trainDate", TODAY);
      await until(async () => /Planned for today: Push A\./.test(await mainText(page)), "back on today");
    });

    await check("suggestions and 'last time' come from the logged history", async () => {
      const L = logicOf(await readLS(page));
      const bench = norm(await page.textContent(exSel("Dumbbell bench press")));
      assert.match(bench, /Last time \(Dec 7\): 25 lb × 8/);
      const sg = L.suggestion("Dumbbell bench press", C.PROGRAM["Push A"][0]);
      assert.equal(sg.why, "Stay at 25 lb and add a rep to each set.");
      assert.ok(bench.includes(sg.why));
      assert.equal(await page.inputValue("#w-dumbbell-bench-press"), "25", "weight input starts at the suggestion");
      const lat = norm(await page.textContent(exSel("Lateral raise")));
      assert.ok(lat.includes(L.suggestion("Lateral raise", C.PROGRAM["Push A"][4]).why));
      assert.match(lat, /Last time \(Dec 7\): 10 lb × 15, 15, 14/);
    });

    await check("log today: a better set gets the PR badge and a PR toast", async () => {
      await logSet(page, "Dumbbell bench press", 27.5, 8);
      await toast(page, /^PR! Best Dumbbell bench press yet\.$/);
      await page.waitForSelector(`${exSel("Dumbbell bench press")} .pr-badge`);
      await logSet(page, "Dumbbell bench press", 27.5, 6);
      assert.match(norm(await page.textContent(exSel("Dumbbell bench press"))), /2\/4/);
      assert.equal(await page.$(`${exSel("Lateral raise")} .pr-badge`), null);
      await page.click("#restSkip");
    });

    await check("delete a logged set", async () => {
      await page.click('[data-rm="Dumbbell bench press"][data-i="1"]');
      await until(async () => (await page.$$eval(`${exSel("Dumbbell bench press")} .chip`, c => c.length)) === 1, "one chip left");
      await toast(page, /Set removed/);
      const s = (await readLS(page)).sessions[`${TODAY}_push-a`];
      assert.deepEqual(s.entries.find(e => e.ex === "Dumbbell bench press").sets.map(x => [x.w, x.r]), [[27.5, 8]]);
      assert.match(norm(await page.textContent(exSel("Dumbbell bench press"))), /27\.5× 8/);
    });

    await check("rest timer: starts with the exercise's rest, +15 s, survives tab switches, Skip", async () => {
      await logSet(page, "Overhead dumbbell triceps extension", 20, 12);
      assert.match(await page.textContent("#restLeft"), /^1:1[45]$/, "75 s rest");
      await page.click("#restPlus");
      await until(async () => /^1:(29|30)$/.test(await page.textContent("#restLeft")), "+15 s");
      await tab(page, "fuel");
      assert.ok(await page.isVisible("#restLeft"), "timer visible on another tab");
      await tab(page, "train");
      assert.match(await page.textContent("#restLeft"), /^1:(2\d|30)$/);
      await page.click("#restSkip");
      await page.waitForSelector("#restLeft", {state: "detached"});
    });

    await check("rest timer: at zero it shows Go, vibrates, then closes; it survives a reload while running", async () => {
      await logSet(page, "Overhead dumbbell triceps extension", 20, 11);
      await reload(page);
      assert.ok(await page.isVisible("#restLeft"), "timer restored after reload");
      await page.clock.fastForward(76000);
      await until(async () => (await page.textContent("#restLeft")) === "Go", "Go");
      assert.match(norm(await page.textContent(".rest-bar")), /Rest over/);
      const vib = await page.evaluate(() => window.__vibrations);
      assert.deepEqual(vib, [[200, 100, 200]]);
      await page.clock.fastForward(5000);
      await page.waitForSelector("#restLeft", {state: "detached"});
      await tab(page, "train");
    });

    await check("Set next weight saves profile.targets and becomes the suggestion (Workout and Today)", async () => {
      await page.click('[data-target="Lateral raise"]');
      await page.waitForSelector("#tgtW");
      await page.fill("#tgtW", "10");
      await page.click('[data-tstep="1"]');
      assert.equal(await page.inputValue("#tgtW"), "12.5", "the sheet's stepper uses the 2.5 lb jump");
      await page.click("#tgtSave");
      await page.waitForSelector(".sheet-back", {state: "detached"});
      await toast(page, /Next Lateral raise: 12\.5 lb/);
      await until(async () => /Saved target/.test(norm(await page.textContent(exSel("Lateral raise")))), "Saved target tag");
      const card = norm(await page.textContent(exSel("Lateral raise")));
      assert.match(card, /12\.5 ?lb each/); assert.match(card, /Saved target Set manually/);
      assert.equal(await page.inputValue("#w-lateral-raise"), "12.5");
      const ls = await readLS(page);
      assert.deepEqual(ls.profile.targets["Lateral raise"], {w: 12.5, why: "Set manually", date: TODAY});
      assert.deepEqual(logicOf(ls).suggestion("Lateral raise", C.EX_INFO["Lateral raise"]), {w: 12.5, why: "Set manually", src: "coach"});
      await tab(page, "today");
      const row = (await page.$$eval("#main ul.list li", lis => lis.map(li => li.textContent.replace(/\s+/g, " ").trim()))).find(r => r.startsWith("Lateral raise"));
      assert.match(row, /12\.5/); assert.match(row, /Saved target Set manually/);
      await tab(page, "train");
    });

    await check("add an extra exercise and log it; it survives a reload", async () => {
      await page.selectOption("#extraEx", "Hammer curl");
      await page.click("#addExtra");
      await page.waitForSelector(exSel("Hammer curl"));
      assert.match(norm(await page.textContent(exSel("Hammer curl"))), /Extra exercise/);
      await logSet(page, "Hammer curl", 15, 10);
      await page.click("#restSkip");
      await reload(page); await tab(page, "train");
      assert.equal(await page.$$eval(`${exSel("Hammer curl")} .chip`, c => c.length), 1);
    });

    await check("reload keeps every logged set", async () => {
      await reload(page); await tab(page, "train");
      const chips = async ex => page.$$eval(`${exSel(ex)} .chip`, c => c.map(x => x.textContent.replace(/×/g, "x").replace(/\s+/g, "")));
      assert.deepEqual(await chips("Dumbbell bench press"), ["27.5x8x"]);
      assert.deepEqual(await chips("Overhead dumbbell triceps extension"), ["20x12x", "20x11x"]);
      assert.deepEqual(Object.keys((await readLS(page)).sessions).sort(), ["2026-12-07_push-a", `${TODAY}_push-a`]);
    });

    await check("Today after training: banner gone, Continue workout, week, streak, recent PR", async () => {
      await tab(page, "today");
      assert.equal(await page.$(".banner"), null);
      assert.equal(norm(await page.textContent("#startWorkout")), "Continue workout");
      const t = await mainText(page);
      const L = logicOf(await readLS(page));
      assert.equal(L.streak(), 1);
      has(t, "1 of 6 planned sessions done", "Streak 1 in a row", "Recent PRs Dumbbell bench press 27.5 lb × 8 · Dec 14", "Push A 6 exercises · 4 sets logged");
      assert.match(t, /Legs B on Sun, Dec 13 wasn’t logged\. If you trained, log it on the Workout tab with that date\./, "the missed-session tip appears once logging has started");
    });

    await check("Progress: lift chart, bests, history, all lifts and weekly sets match the logic", async () => {
      await tab(page, "progress");
      const ls = await readLS(page); const L = logicOf(ls);
      assert.equal(await page.inputValue("#progEx"), "Dumbbell bench press");
      const h = L.exHistory("Dumbbell bench press");
      const info = C.EX_INFO["Dumbbell bench press"];
      const expectChart = C.lineChart([{name: "Estimated 1-rep strength (lb)", color: C.railColor(info.group), points: h.map(x => ({x: x.date, y: C.round1(x.bestVal)}))},
        {name: "Heaviest dumbbell (lb)", color: "var(--steel)", dash: true, points: h.map(x => ({x: x.date, y: x.topW}))}], {label: "Dumbbell bench press progress"});
      const charts = await page.$$eval("#main .chart", els => els.map(e => e.outerHTML));
      assert.equal(charts.length, 2, "lift chart + weekly sets chart: " + charts.map(c => /aria-label="([^"]*)"/.exec(c)?.[1]).join(" | "));
      const norm2 = s => s.replace(/\s+/g, " ").replace(/="([^"]*)"/g, (m, v) => `="${v}"`);
      const domOf = html => page.evaluate(h => { const d = document.createElement("div"); d.innerHTML = h; return d.firstElementChild.outerHTML; }, html);
      assert.equal(norm2(charts[0]), norm2(await domOf(expectChart)), "lift chart");
      assert.equal(norm2(charts[1]), norm2(await domOf(C.lineChart([{name: "Sets", color: "var(--accent)", points: L.weeklySets()}], {zero: true, label: "Sets per week"}))), "weekly sets chart");
      assert.equal(await page.$$eval("#main .chart polyline", p => p.length), 3, "e1rm + heaviest dumbbell lines, and weekly sets over two weeks");
      const t = await mainText(page);
      has(t, "Best set 27.5 × 8", "Since first +10 %", "Sessions 2", "PRs 1");    // +10%: 27.5x8 vs 25x8
      const rowsOf = title => page.$$eval("#main h2", (hs, title) => { const h = hs.find(x => x.textContent === title); return [...h.nextElementSibling.querySelectorAll("tbody tr")].map(r => [...r.cells].map(c => c.textContent.replace(/\s+/g, " ").trim())); }, title);
      assert.deepEqual(await rowsOf("History"), [["Dec 14", "27.5 lb × 8PR", "34.8"], ["Dec 7", "25 lb × 8", "31.7"]]);
      assert.deepEqual((await rowsOf("All lifts")).map(r => r[0]), ["Dumbbell bench press", "Lateral raise", "Overhead dumbbell triceps extension", "Hammer curl"]);
      assert.deepEqual((await rowsOf("All lifts"))[0].slice(1), ["27.5 lb × 8", "+10%"]);
      await page.selectOption("#progEx", "Lateral raise");
      await until(async () => /One session so far/.test(await mainText(page)), "single-session message");
    });

    await check("Body: bodyweight log (Body and Today quick entry), trend chart and rate", async () => {
      await tab(page, "body");
      await page.fill("#bwVal", "150.2"); await setDateInput(page, "#bwDate", "2026-12-01");
      await page.click("#bwSave"); await toast(page, /Bodyweight saved/);
      await tab(page, "today");
      await page.fill("#qbw", "151"); await page.click("#qbwForm button[type=submit]");
      await toast(page, /Bodyweight saved/);
      await until(async () => /Last weigh-in Dec 14/.test(await mainText(page)), "today's weigh-in");
      await tab(page, "body");
      const ls = await readLS(page); const L = logicOf(ls);
      assert.deepEqual(ls.bodyweight.map(x => [x.date, x.lb]), [["2026-12-01", 150.2], [TODAY, 151]]);
      const r = L.bwRate(28); assert.ok(r, "rate needs >= 6 days");
      const t = await mainText(page);
      has(t, `Bodyweight 151 lb +${C.round1(r.perWeek)} lb/week goal 0.5 to 1`, "Dec 14 151", "Dec 1 150.2");
      assert.ok(await page.$("#main .chart polyline"), "trend line");
    });

    await check("Body: measurements entry, size signal, chart, history and delete", async () => {
      await page.fill("#m-armFlexL", "33"); await page.fill("#m-waist", "75"); await setDateInput(page, "#mDate", "2026-11-30");
      await page.click("#mSave"); await toast(page, /Measurements saved/);
      await until(async () => /Measure again in 2–4 weeks/.test(await mainText(page)), "first size signal");
      await page.fill("#m-armFlexL", "33.5"); await page.fill("#m-armFlexR", "33.4"); await page.fill("#m-waist", "75.2"); await setDateInput(page, "#mDate", TODAY);
      await page.click("#mSave"); await toast(page, /Measurements saved/);
      await until(async () => /Muscles are growing faster than your waist/.test(await mainText(page)), "growth signal");
      const ls = await readLS(page);
      assert.deepEqual(ls.measurements.map(m => [m.date, m.armFlexL, m.armFlexR, m.waist]), [["2026-11-30", 33, undefined, 75], [TODAY, 33.5, 33.4, 75.2]]);
      has(await mainText(page), "Arm flexed L 33 33.5 +0.5", "Arm flexed R — 33.4 —", "Waist 75 75.2 +0.2");
      assert.ok(await page.$("#main #measKey ~ div .chart polyline"), "measurement change chart");
      await page.selectOption("#measKey", "waist");
      await until(async () => /Waist change over time/.test(await page.$eval("#main #measKey ~ div .chart svg", s => s.getAttribute("aria-label"))), "waist chart");
      assert.match(await mainText(page), /History: Waist on each date \(2 dates\)/);
      // delete the earlier date from history, then put it back
      await page.click("#main details summary");
      await page.click('[data-del="measurements"][data-id="2026-11-30"]');
      await page.click("#cfOk");
      await until(async () => (await readLS(page)).measurements.length === 1, "measurement deleted");
      await page.fill("#m-armFlexL", "33"); await page.fill("#m-waist", "75"); await setDateInput(page, "#mDate", "2026-11-30");
      await page.click("#mSave"); await toast(page, /Measurements saved/);
      assert.equal((await readLS(page)).measurements.length, 2);
    });

    await check("Body: add two progress photos (downscaled JPEG in IndexedDB), grid and compare", async () => {
      const big = await pngBuffer(page, 1600, 1200, 210);
      await page.selectOption("#phPose", "Front"); await setDateInput(page, "#phDate", "2026-12-01");
      await page.setInputFiles("#phFile", {name: "front.png", mimeType: "image/png", buffer: big});
      await toast(page, /Photo saved/);
      await until(async () => (await page.$$("#main .photo-grid img")).length === 1, "one photo in the grid");
      const small = await pngBuffer(page, 600, 900, 30);
      await page.selectOption("#phPose", "Side"); await page.fill("#phNote", "Week 2"); await setDateInput(page, "#phDate", TODAY);
      await page.setInputFiles("#phFile", {name: "side.png", mimeType: "image/png", buffer: small});
      await until(async () => (await page.$$("#main .photo-grid img")).length === 2, "two photos");
      const ph = (await photosIn(page)).sort((a, b) => a.date < b.date ? -1 : 1);
      assert.deepEqual(ph.map(p => [p.date, p.pose, p.type, p.w, p.h]), [["2026-12-01", "Front", "image/jpeg", 1280, 960], [TODAY, "Side", "image/jpeg", 600, 900]]);
      assert.equal(ph[1].note, "Week 2");
      assert.ok(ph.every(p => p.size > 500));
      assert.deepEqual((await page.$$eval("#main .photo-grid figcaption .cap", c => c.map(x => x.textContent))).sort(), ["Front", "Side · Week 2"], "captions show the note, no dangling dot");
      assert.match(await mainText(page), /Compare/);
      assert.equal(await page.$$eval("#cmpA option", o => o.length), 2);
      await until(() => page.$$eval("#main .compare img", imgs => imgs.length === 2 && imgs.every(i => i.complete && i.naturalWidth > 0)), "compare images loaded");
      await page.selectOption("#cmpA", TODAY);
      await until(async () => (await page.$$eval("#main .compare figcaption", f => f.map(x => x.textContent))).join("|") === "Side · Dec 14|Side · Dec 14", "compare picks the chosen date");
    });

    await check("Body: bodyweight, measurements and photos persist after a reload", async () => {
      await reload(page); await tab(page, "body");
      await until(async () => (await page.$$("#main .photo-grid img")).length === 2, "photos after reload");
      await until(() => page.$$eval("#main .photo-grid img", imgs => imgs.every(i => i.complete && i.naturalWidth > 0)), "photos decode");
      has(await mainText(page), "Bodyweight 151 lb", "Arm flexed L 33 33.5", "on each date (2 dates)");
      assert.equal(await page.inputValue("#measKey"), "waist", "the chosen measurement chart is remembered");
    });

    await check("Body: open a photo, delete it (with confirmation)", async () => {
      await page.click(`[data-viewphoto^="${TODAY}_"]`);
      await page.waitForSelector(".sheet .viewer img");
      await until(() => page.$eval(".sheet .viewer img", i => i.complete && i.naturalWidth > 0), "viewer image");
      assert.match(norm(await page.textContent(".sheet")), /Side · Mon, Dec 14.*Week 2/);
      await page.click("#vDel");
      await page.waitForSelector("text=Delete this photo?");
      await page.click("#cfOk");
      await toast(page, /Photo deleted/);
      await until(async () => (await page.$$("#main .photo-grid img")).length === 1, "one photo left");
      assert.ok(!/Compare/.test(await mainText(page)), "compare needs two dates");
      assert.equal((await photosIn(page)).length, 1);
    });

    await check("Fuel: food log shows on Fuel and Today against the targets", async () => {
      await tab(page, "fuel");
      await page.fill("#fKcal", "2500"); await page.fill("#fProt", "140");
      await page.click("#fSave"); await toast(page, /Day saved/);
      await untilHas(page, "Dec 14 2500 140g");
      const ls = await readLS(page); const n = logicOf(ls).nutrition();
      assert.deepEqual(ls.food.map(f => [f.date, f.kcal, f.protein]), [[TODAY, 2500, 140]]);
      const t = await mainText(page);
      has(t, "Dec 14 2500 140g", "Last 7 days average: 2,500 kcal, 140 g protein (1 day logged).",
        `Daily target ${n.target.toLocaleString("en-US")} kcal Protein ${n.protein} g Maintenance ${n.maint.toLocaleString("en-US")} kcal`);
      await tab(page, "today");
      has(await mainText(page), `Eaten 2,500 of ${n.target.toLocaleString("en-US")} kcal`, `Protein 140 of ${n.protein} g`);
    });

    await check("Fuel: mode switch bulk / maintain / cut changes the targets", async () => {
      await tab(page, "fuel");
      const seen = {};
      for (const m of ["cut", "maintain", "bulk"]){
        await page.click(`[data-mode="${m}"]`);
        await toast(page, new RegExp(`^${m[0].toUpperCase() + m.slice(1)} mode on\\.$`));
        await until(async () => (await page.getAttribute(`[data-mode="${m}"]`, "aria-pressed")) === "true", `${m} pressed`);
        const ls = await readLS(page); assert.equal(ls.profile.mode, m);
        const n = logicOf(ls).nutrition(); seen[m] = n;
        const t = await mainText(page);
        has(t, `Daily target ${n.target.toLocaleString("en-US")} kcal Protein ${n.protein} g`, C.MODE_DESC[m]);
        hasNot(t, "most people grow faster on a bulk");          // the original shows that note only under 140 lb
      }
      assert.equal(seen.bulk.target - seen.maintain.target, 300);
      assert.ok(seen.cut.target < seen.maintain.target);
      assert.equal(seen.cut.protein, 151); assert.equal(seen.bulk.protein, 136);
    });

    await check("Settings: profile edits (height, age, sex, activity) change nutrition", async () => {
      await openSettings(page);
      assert.equal(await page.inputValue("#sStartW"), "110");
      await page.fill("#sHeight", "175"); await page.fill("#sAge", "30");
      await page.selectOption("#sSex", "male"); await page.selectOption("#sAct", "high");
      await page.fill("#sEquip", "Dumbbells and a bench"); await page.fill("#sNotes", "Synthetic test note");
      await page.click("#sSave"); await toast(page, /Settings saved/);
      await closeSheet(page);
      const ls = await readLS(page);
      assert.deepEqual([ls.profile.heightCm, ls.profile.age, ls.profile.sex, ls.profile.activity, ls.profile.equipment, ls.profile.history], [175, 30, "male", "high", "Dumbbells and a bench", "Synthetic test note"]);
      const n = logicOf(ls).nutrition();
      assert.equal(n.method, "Estimated from your height, age, weight and activity.");
      const kg = 151 / 2.2046; assert.equal(n.maint, Math.round((10 * kg + 6.25 * 175 - 5 * 30 + 5) * 1.75 / 10) * 10);
      await tab(page, "fuel");
      const t = await mainText(page);
      has(t, `Daily target ${n.target.toLocaleString("en-US")} kcal`);
      assert.match(t, /How maintenance was estimated: Estimated from your height, age, weight and activity\./);
      assert.equal(await page.inputValue("#dFt"), "5"); assert.equal(await page.inputValue("#dIn"), "8.9");
      // Fuel's own details form also saves
      await page.selectOption("#dAct", "moderate"); await page.click("#dSave"); await toast(page, /Details saved/);
      assert.equal((await readLS(page)).profile.activity, "moderate");
      assert.equal((await readLS(page)).profile.heightCm, 175, "ft/in round trip keeps 175 cm");
    });

    await check("Settings: program dates move Today into the ease-in phase and back", async () => {
      await openSettings(page);
      await setDateInput(page, "#sStart", "2026-12-10"); await setDateInput(page, "#sFull", "2026-12-21");
      await page.click("#sSave"); await toast(page, /Settings saved/); await closeSheet(page);
      const L = logicOf(await readLS(page));
      assert.equal(L.planFor(TODAY), "Pull A");     // Fri 12-11 Push A, Mon 12-14 Pull A
      await tab(page, "today");
      assert.equal(await page.textContent("#todayPlan"), "Pull A");
      assert.match(await mainText(page), /Ease-in phase: A workouts on Mon, Wed and Fri\. Leave 2–3 reps in the tank\. The full 6-day split starts Mon, Dec 21\./);
      await tab(page, "train");
      assert.match(await mainText(page), /Ease-in phase: leave 2–3 reps in the tank\./);
      await openSettings(page);
      await page.fill("#sFull", "2026-12-01"); await page.click("#sSave");
      await toast(page, /full split can’t start before the start date/);
      await setDateInput(page, "#sStart", "2026-11-04"); await setDateInput(page, "#sFull", "2026-11-16");
      await page.click("#sSave"); await toast(page, /Settings saved/); await closeSheet(page);
      await tab(page, "today");
      assert.equal(await page.textContent("#todayPlan"), "Push A");
      assert.ok(!/Ease-in phase/.test(await mainText(page)));
    });

    await check("Settings: smallest jump changes the steppers; reminder time is saved", async () => {
      await openSettings(page);
      await page.fill("#sStep", "5"); await page.click("#sSave"); await toast(page, /Settings saved/);
      await page.fill("#sTime", "19:00");
      await toast(page, /Reminder time saved/);
      await closeSheet(page);
      assert.equal((await readLS(page)).profile.reminderTime, "19:00");
      await tab(page, "train");
      await page.fill("#w-dumbbell-fly", "10");
      await page.click('[data-step="w"][data-ex="Dumbbell fly"][data-d="1"]');
      assert.equal(await page.inputValue("#w-dumbbell-fly"), "15");
      await openSettings(page); await page.fill("#sStep", "2.5"); await page.click("#sSave"); await toast(page, /Settings saved/); await closeSheet(page);
    });

    await check("Settings: app version, storage used, calendar file", async () => {
      await openSettings(page);
      has(await page.textContent(".sheet"), "Coach v1.0.0");
      await until(async () => /\d+(\.\d+)? (B|KB|MB|GB)( of .*)?$/.test(norm(await page.textContent("#sUsage"))), "storage estimate");
      const [dl] = await Promise.all([page.waitForEvent("download"), page.click("#sIcs")]);
      assert.equal(dl.suggestedFilename(), "coach-reminders.ics");
      const ics = fs.readFileSync(await dl.path(), "utf8");
      assert.match(ics, /^BEGIN:VCALENDAR\r\n/); assert.match(ics, /DTSTART:\d{8}T190000/, "uses the reminder time"); assert.match(ics, /END:VCALENDAR\r\n$/);
      await closeSheet(page);
    });

    await check("Settings: edits save when the sheet is closed without Save; an invalid edit asks once, then is discarded", async () => {
      await openSettings(page);
      await page.fill("#sHeight", "180");
      await page.click(".sheet [data-close]");
      await page.waitForSelector(".sheet-back", {state: "detached"});
      await toast(page, /^Settings saved\.$/);
      assert.equal((await readLS(page)).profile.heightCm, 180);
      await openSettings(page);
      assert.equal(await page.inputValue("#sHeight"), "180");
      await page.fill("#sAge", "5"); await page.keyboard.press("Escape");
      await toast(page, /^Enter your age in years\. Close again to discard your changes\.$/);
      assert.ok(await page.isVisible(".sheet #setForm"), "the sheet stays open");
      await page.keyboard.press("Escape");
      await page.waitForSelector(".sheet-back", {state: "detached"});
      assert.equal((await readLS(page)).profile.age, 30, "the invalid edit was discarded");
      await openSettings(page); await page.fill("#sHeight", "175"); await page.click("#sSave"); await toast(page, /Settings saved/); await closeSheet(page);
      assert.equal((await readLS(page)).profile.heightCm, 175);
    });

    await check("Back (Android gesture, browser button) closes an open sheet instead of leaving Coach", async () => {
      const len0 = await page.evaluate(() => history.length);
      const back = async () => { await page.evaluate(() => history.back()); await page.waitForSelector(".sheet-back", {state: "detached"}); };
      const settled = () => until(() => page.evaluate(() => history.state === null), "the sheet's history entry to go");
      await openSettings(page); await back(); await settled();
      assert.equal(page.url(), BASE); assert.ok(await page.isVisible("#tabs"));
      await openSettings(page); await closeSheet(page); await settled();               // closed from the UI: its entry is removed again
      await tab(page, "train");
      await page.click('[data-target="Dumbbell fly"]'); await page.waitForSelector("#tgtW"); await back(); await settled();
      assert.equal(page.url(), BASE); assert.equal(await page.textContent("#title"), "Workout");
      assert.ok(await page.evaluate(() => history.length) <= len0 + 1, "history doesn't keep growing");
      await tab(page, "today");
      // Close and at once open another sheet: the first sheet's history clean-up must not close the new one.
      for (let i = 0; i < 6; i++){
        await openSettings(page); await page.click(".sheet [data-close]");
        if (i % 2) await sleep(i);
        await page.click("#settingsBtn");
        await sleep(120);
        assert.ok(await page.isVisible(".sheet #setForm"), `the reopened sheet stays open (round ${i})`);
        await back(); await settled();
      }
      assert.equal(page.url(), BASE);
    });

    await check("theme: Dark / Light / System, saved and applied before first paint", async () => {
      const bg = () => page.evaluate(() => getComputedStyle(document.body).backgroundColor);
      const lum = c => { const [r, g, b] = c.match(/\d+/g).map(Number); return (r + g + b) / 3; };
      const light = await bg();
      await openSettings(page);
      await page.click('[data-theme-set="dark"]');
      assert.equal(await page.getAttribute("html", "data-theme"), "dark");
      assert.equal(await page.getAttribute('[data-theme-set="dark"]', "aria-pressed"), "true");
      await closeSheet(page);
      assert.ok(lum(await bg()) < 80 && lum(light) > 180, `dark ${await bg()} vs light ${light}`);
      await page.reload({waitUntil: "domcontentloaded"});
      assert.equal(await page.getAttribute("html", "data-theme"), "dark", "applied by the inline script");
      await page.waitForSelector("#main .panel");
      await openSettings(page);
      await page.click('[data-theme-set="light"]'); assert.equal(await page.getAttribute("html", "data-theme"), "light");
      await page.emulateMedia({colorScheme: "dark"});
      assert.ok(lum(await bg()) > 180, "manual Light wins over a dark system setting");
      await page.click('[data-theme-set="system"]'); assert.equal(await page.getAttribute("html", "data-theme"), null);
      assert.ok(lum(await bg()) < 80, "System follows prefers-color-scheme: dark");
      await page.emulateMedia({colorScheme: "light"});
      await closeSheet(page);
      assert.equal((await readLS(page)).settings.theme, "system");
    });

    await check("keyboard focus is visible", async () => {
      await tab(page, "today");
      await page.focus("#tab-today");
      await page.keyboard.press("ArrowRight");
      const f = await page.evaluate(() => { const a = document.activeElement; const s = getComputedStyle(a); return {id: a.id, outline: s.outlineStyle, w: s.outlineWidth}; });
      assert.equal(f.id, "tab-train");
      assert.ok(f.outline !== "none" && f.w !== "0px", `outline ${f.outline} ${f.w}`);
      await tab(page, "today");
    });

    await check("Export downloads coach-backup-YYYY-MM-DD.json in the backup format", async () => {
      const ex = await exportBackup(page, false);
      shared.exportA = ex;
      assert.equal(ex.name, `coach-backup-${TODAY}.json`, "local date in the file name");
      const o = ex.json, ls = await readLS(page);
      assert.equal(o.app, "coach"); assert.equal(o.format, 1);
      const t = Date.parse(o.exportedAt); assert.ok(o.exportedAt === new Date(t).toISOString() && t >= NOW && t < NOW + 3600e3, `exportedAt ${o.exportedAt}`);
      for (const k of Object.keys(C.DEFAULT_PROFILE)) assert.ok(k in o.profile, `profile.${k}`);
      assert.deepEqual(o.profile.targets, ls.profile.targets);
      assert.ok(Array.isArray(o.sessions) && o.sessions.length === 2);
      for (const s of o.sessions){
        assert.ok(C.isDate(s.date) && C.WORKOUTS.includes(s.workout) && Array.isArray(s.entries));
        assert.deepEqual(s, ls.sessions[C.sessionId(s.date, s.workout)]);
        for (const e of s.entries){ assert.equal(typeof e.ex, "string"); for (const x of e.sets) assert.ok(typeof x.w === "number" && typeof x.r === "number"); }
      }
      assert.deepEqual(o.bodyweight.map(b => [b.date, b.lb]), [["2026-12-01", 150.2], [TODAY, 151]]);
      assert.deepEqual(o.measurements.map(m => m.date), ["2026-11-30", TODAY]);
      for (const m of o.measurements) for (const k of Object.keys(m)) assert.ok(k === "date" || k === "updatedAt" || C.MEAS.some(x => x[0] === k), `measurement key ${k}`);
      assert.deepEqual(o.food.map(f => [f.date, f.kcal, f.protein]), [[TODAY, 2500, 140]]);
      assert.deepEqual(o.photos, []);
      const p = C.parseBackup(ex.text); assert.equal(p.ok, true); assert.equal(Object.values(p.skipped).reduce((a, b) => a + b, 0), 0);
      await openSettings(page);
      assert.match(norm(await page.textContent(".sheet")), /Last export: Mon, Dec 14\./);
      await closeSheet(page);
    });

    await check("Export with Include photos adds the photo as a JPEG data URL", async () => {
      const ex = await exportBackup(page, true);
      shared.exportAPhotos = ex;
      assert.equal(ex.json.photos.length, 1);
      const p = ex.json.photos[0];
      assert.equal(p.date, "2026-12-01"); assert.equal(p.mime, "image/jpeg"); assert.equal(typeof p.id, "string");
      assert.match(p.dataUrl, /^data:image\/jpeg;base64,/);
      const bytes = Buffer.from(p.dataUrl.split(",")[1], "base64");
      assert.deepEqual([...bytes.subarray(0, 3)], [0xFF, 0xD8, 0xFF], "JPEG data");
    });

    await check("no horizontal overflow at 390 px on any tab (with data)", async () => {
      for (const t of Object.keys(TITLES)){ await tab(page, t); assert.deepEqual(await overflow(page), [], `tab ${t}`); }
    });

    await check("service worker controls the page after a reload and precaches the whole shell", async () => {
      await page.evaluate(() => navigator.serviceWorker.ready);
      await reload(page);
      await until(() => page.evaluate(() => !!navigator.serviceWorker.controller), "a controlling service worker", 10000);
      const keys = await page.evaluate(async () => ({names: await caches.keys(), urls: (await (await caches.open("coach-v1.0.0")).keys()).map(r => r.url)}));
      assert.deepEqual(keys.names, ["coach-v1.0.0"]);
      for (const f of SHELL) assert.ok(keys.urls.includes(BASE + f), `precached ${f || "./"}`);
    });

    await check("offline: the app loads from the cache with data intact", async () => {
      await ctx.setOffline(true);
      try {
        await reload(page);
        await tab(page, "train");
        assert.equal(await page.$$eval(`${exSel("Dumbbell bench press")} .chip`, c => c.length), 1);
        await tab(page, "body");
        await until(() => page.$$eval("#main .photo-grid img", imgs => imgs.length === 1 && imgs[0].complete && imgs[0].naturalWidth > 0), "photo offline");
        for (const t of ["progress", "fuel", "today"]){ await tab(page, t); assert.ok((await mainText(page)).length > 50); }
        assert.match(await mainText(page), /Push A/);
        assert.equal(await page.evaluate(() => document.fonts.check("700 20px 'Barlow Condensed'") && document.fonts.check("400 16px Barlow")), true, "fonts offline");
      } finally { await ctx.setOffline(false); }
    });

    await ctx.close();
  }

  // ======================================================================== B: a second phone (import, merge, replace, reset)
  {
    const {ctx, page} = await phone({label: "B 390"});
    await open(page);

    await check("Import a backup from the onboarding card (export with photos)", async () => {
      assert.ok(shared.exportAPhotos, "needs the export from phone A");
      await fileFromChooser(page, "#obImport", {name: "a.json", mimeType: "application/json", buffer: Buffer.from(shared.exportAPhotos.text)});
      await page.waitForSelector("#imMerge");
      const c = C.parseBackup(shared.exportAPhotos.text).counts;
      const kv = await sheetKV(page);
      assert.deepEqual(kv, {Workouts: `${c.sessions} (${c.sets} sets)`, "Bodyweight entries": "2", "Measurement dates": "2", "Food days": "1", Photos: "1", Profile: "Yes, 1 saved target"});
      assert.equal(norm(await page.textContent("#imMerge")), "Import");
      assert.equal(await page.$("#imReplace"), null, "nothing to replace on an empty phone");
      await page.click("#imMerge");
      await toast(page, /^Backup imported: 2 workouts, 2 weigh-ins\./);
      await page.waitForSelector("#obFresh", {state: "detached"});
      assert.equal((await photosIn(page)).length, 1);
    });

    await check("round trip: exporting from the second phone gives back the same backup", async () => {
      const ex = await exportBackup(page, true);
      const strip = o => { const x = {...o}; delete x.exportedAt; return x; };
      assert.deepEqual(strip(ex.json), strip(shared.exportAPhotos.json));
    });

    await check("Import with Replace: the synthetic backup becomes the only data (photos kept, as the sheet says)", async () => {
      await tab(page, "body");
      await page.fill("#bwVal", "149"); await setDateInput(page, "#bwDate", "2026-12-10"); await page.click("#bwSave"); await toast(page, /Bodyweight saved/);
      await openSettings(page);
      await fileFromChooser(page, "#sImport", {name: "sample.json", mimeType: "application/json", buffer: Buffer.from(FIXTURE)});
      await page.waitForSelector("#imReplace");
      const s = norm(await page.textContent(".sheet"));
      assert.match(s, /1 damaged entry will be skipped/);
      assert.match(s, /This backup has no photos, so photos on this phone are kept\./);
      await page.click("#imReplace");
      await page.waitForSelector("text=Replace all data?");
      await page.click("#cfOk");
      await toast(page, /^Backup restored: 3 workouts, 3 weigh-ins\./);
      const ls = await readLS(page);
      const want = C.replaceData(C.parseBackup(FIXTURE).data);
      assert.deepEqual(ls.profile, want.profile); assert.deepEqual(ls.sessions, want.sessions);
      assert.deepEqual(ls.bodyweight, want.bw); assert.deepEqual(ls.measurements, want.meas); assert.deepEqual(ls.food, want.food);
      assert.ok(!ls.bodyweight.some(b => b.date === "2026-12-10"), "the phone's own entry is gone");
      assert.equal((await photosIn(page)).length, 1);
      await tab(page, "fuel");
      assert.equal(await page.getAttribute('[data-mode="maintain"]', "aria-pressed"), "true", "profile from the backup");
    });

    await check("Import with Merge: union by id/date, newer edit wins, profile fields override only when present", async () => {
      const before = stateOf(await readLS(page));
      await importBuffer(page, "a.json", shared.exportAPhotos.text);
      await page.waitForSelector("#imReplace");
      await page.click("#imMerge");
      await toast(page, /^Backup imported/);
      const ls = await readLS(page);
      const want = C.mergeData(before, C.parseBackup(shared.exportAPhotos.text).data);
      assert.deepEqual(ls.sessions, want.sessions); assert.deepEqual(ls.bodyweight, want.bw);
      assert.deepEqual(ls.measurements, want.meas); assert.deepEqual(ls.food, want.food); assert.deepEqual(ls.profile, want.profile);
      assert.equal(Object.keys(ls.sessions).length, 5, "3 from the synthetic backup + 2 from phone A");
      assert.equal(ls.profile.heightCm, 175); assert.equal(ls.profile.mode, "bulk");
      assert.deepEqual(Object.keys(ls.profile.targets).sort(), ["Dumbbell fly", "Lateral raise"]);
      assert.equal((await photosIn(page)).length, 1, "same photo id is not duplicated");
      await tab(page, "progress");
      assert.match(await mainText(page), /Dumbbell bench press/);
    });

    await check("storage full: a failed save or import shows a plain message and changes nothing", async () => {
      const before = await readLS(page);
      await page.evaluate(() => { const orig = Storage.prototype.setItem; window.__origSetItem = orig;
        Storage.prototype.setItem = function(k, v){ if (String(k).startsWith("coach.v1.")) throw new DOMException("The quota has been exceeded.", "QuotaExceededError"); return orig.call(this, k, v); }; });
      try {
        await tab(page, "today");
        await page.fill("#qbw", "166"); await page.click("#qbwForm button[type=submit]");
        const msg = await toast(page, /^Storage is full, so that wasn’t saved\./);
        assert.ok(!/photo/i.test(msg), "data storage is separate from photo storage, so the message doesn't point at photos: " + msg);
        assert.deepEqual(await readLS(page), before);
        await page.waitForTimeout(100);
        assert.ok(!/166/.test(await page.getAttribute("#qbw", "placeholder")), "the unsaved 166 lb doesn't show as today's weigh-in");
        assert.ok(!/(^|[^\d,.])166 ?lb/.test(await mainText(page)), "the unsaved weight isn't shown");
        await importBuffer(page, "sample.json", FIXTURE); await page.waitForSelector("#imMerge"); await page.click("#imMerge");
        await toast(page, /^Storage is full, so the backup wasn’t imported\. Nothing on this phone changed\.$/);
        assert.deepEqual(await readLS(page), before, "an import that can't be saved rolls back completely");
        await tab(page, "train");
        const chips = () => page.$$eval(`${exSel("Dumbbell bench press")} .chip`, c => c.length);
        const n0 = await chips();
        await page.fill("#w-dumbbell-bench-press", "30"); await page.fill("#r-dumbbell-bench-press", "5"); await page.click('[data-add="Dumbbell bench press"]');
        await toast(page, /^Storage is full/);
        await page.waitForTimeout(100);
        assert.equal(await chips(), n0, "no set appears");
        assert.equal(await page.$("#restLeft"), null, "no rest timer for a set that wasn't saved");
        assert.deepEqual(await readLS(page), before);
      } finally { await page.evaluate(() => { Storage.prototype.setItem = window.__origSetItem; }); }
      await reload(page);
      assert.deepEqual(await readLS(page), before, "still intact after a reload");
    });

    await check("malformed imports are rejected with a clear message and change nothing", async () => {
      const before = await readLS(page);
      const bad = [["not json {", /isn’t valid JSON/], ['{"app":"other","format":1}', /doesn’t say it came from Coach/], ['[1,2]', /isn’t a Coach backup/],
        ['{"app":"coach","format":1,"sessions":"nope"}', /“sessions” isn’t a list/], ['{"app":"coach","format":3}', /newer version of Coach/], ['{"app":"coach","format":1}', /no data Coach can read/]];
      for (const [text, re] of bad){
        await importBuffer(page, "bad.json", text);
        await page.waitForSelector("text=Can’t import this file");
        assert.match(norm(await page.textContent(".sheet")), re);
        await closeSheet(page);
      }
      assert.deepEqual(await readLS(page), before);
    });

    await check("Reset all data needs two confirmations; cancelling either keeps everything", async () => {
      const before = await readLS(page);
      for (const step of [1, 2]){
        await openSettings(page); await page.click("#sReset");
        await page.waitForSelector("text=Reset all data?");
        if (step === 2){ await page.click("#cfOk"); await page.waitForSelector("text=Delete everything?"); }
        await page.click(".sheet [data-close]"); await page.waitForSelector(".sheet-back", {state: "detached"});
        assert.deepEqual(await readLS(page), before, `cancel at step ${step}`);
      }
      await openSettings(page); await page.click("#sReset");
      await page.click("#cfOk"); await page.waitForSelector("text=Delete everything?"); await page.click("#cfOk");
      await toast(page, /All data deleted/);
      await page.waitForSelector("#obFresh");
      assert.deepEqual(await readLS(page), {});
      assert.equal((await photosIn(page)).length, 0);
      await reload(page);
      assert.ok(await page.isVisible("#obFresh"), "first run again after a reload");
      await tab(page, "progress"); assert.match(await mainText(page), /Log your first workout/);
    });

    await ctx.close();
  }

  // ======================================================================== C: small phone 320 x 568
  {
    const {ctx, page} = await phone({width: 320, height: 568, label: "C 320"});
    await open(page);

    await check("320x568: first run and every tab fit without horizontal scroll (empty)", async () => {
      for (const t of Object.keys(TITLES)){ await tab(page, t); assert.deepEqual(await overflow(page), [], `tab ${t}`); }
    });

    await check("320x568: with data, every tab, the rest bar and every sheet fit without horizontal scroll", async () => {
      await tab(page, "today");
      await importBuffer(page, "a.json", shared.exportAPhotos.text);
      await page.waitForSelector("#imMerge");
      assert.deepEqual(await overflow(page), [], "import sheet");
      await page.click("#imMerge"); await toast(page, /Backup imported/);
      for (const t of Object.keys(TITLES)){
        await tab(page, t);
        await page.$$eval("#main details", ds => ds.forEach(d => { d.open = true; }));
        assert.deepEqual(await overflow(page), [], `tab ${t}`);
      }
      await tab(page, "train");
      await logSet(page, "Lateral raise", 12.5, 13);
      assert.deepEqual(await overflow(page), [], "rest bar");
      await page.click("#restSkip");
      await page.click('[data-target="Dumbbell fly"]'); await page.waitForSelector("#tgtW");
      assert.deepEqual(await overflow(page), [], "Set next weight sheet"); await closeSheet(page);
      await openSettings(page); assert.deepEqual(await overflow(page), [], "Settings sheet");
      const tops = await page.$$eval("#sMax, #sStep", els => els.map(e => Math.round(e.getBoundingClientRect().top)));
      assert.equal(tops[0], tops[1], "the two Equipment inputs line up even when one label wraps");
      await closeSheet(page);
      await tab(page, "body");
      await page.click("[data-viewphoto]"); await page.waitForSelector(".sheet .viewer img");
      assert.deepEqual(await overflow(page), [], "photo viewer"); await page.click("#vDel");
      await page.waitForSelector("#cfOk"); assert.deepEqual(await overflow(page), [], "confirm sheet"); await closeSheet(page);
      for (const w of [375, 430]){
        await page.setViewportSize({width: w, height: 800});
        for (const t of Object.keys(TITLES)){ await tab(page, t); assert.deepEqual(await overflow(page), [], `${w} px tab ${t}`); }
      }
      await page.setViewportSize({width: 320, height: 568});
    });

    await check("320x568: touch targets are at least 44 px", async () => {
      const small = [];
      for (const t of Object.keys(TITLES)){
        await tab(page, t);
        await page.$$eval("#main details", ds => ds.forEach(d => { d.open = true; }));
        small.push(...await page.evaluate(t => {
          const out = [];
          const els = document.querySelectorAll("#main button, #main select, #main input:not([type=file]):not([type=checkbox]):not([type=hidden]), #main summary, #main label.file-btn, nav.tabs button, header button, #restSlot button");
          for (const el of els){
            const r = el.getBoundingClientRect(); if (!r.width || !r.height) continue;
            if (r.height < 44 - 0.5 || (el.tagName === "BUTTON" && r.width < 44 - 0.5)) out.push(`${t}: ${el.tagName.toLowerCase()}${el.id ? "#" + el.id : ""} "${(el.getAttribute("aria-label") || el.textContent || "").trim().slice(0, 30)}" ${Math.round(r.width)}x${Math.round(r.height)}`);
          }
          return out;
        }, t));
      }
      assert.deepEqual(small, []);
    });

    await check("landscape 568x320 (iOS ignores the manifest's portrait lock): no horizontal scroll, more room during a rest", async () => {
      await page.setViewportSize({width: 568, height: 320});
      try {
        for (const t of Object.keys(TITLES)){ await tab(page, t); assert.deepEqual(await overflow(page), [], `tab ${t}`); }
        await tab(page, "train");
        await logSet(page, "Lateral raise", 12.5, 12);
        const h = await page.evaluate(() => document.querySelector("#main").clientHeight);
        assert.ok(h >= 150, `content height during a rest: ${h} px`);
        assert.deepEqual(await overflow(page), [], "rest bar");
        await page.click("#restSkip");
      } finally { await page.setViewportSize({width: 320, height: 568}); }
    });

    await ctx.close();
  }

  // ======================================================================== U: update from an older installed version
  await check("update: with an older version installed, the new worker shows 'Update ready. Tap to reload.' and the tap switches to it", async () => {
    // Playwright can route the first registration of sw.js but not later update checks, so install a modified
    // older copy through a route, then drop the route: the update check then gets the real sw.js from the server.
    const {ctx, page} = await phone({label: "U update"});
    try {
      await ctx.route("**/sw.js", async route => { const r = await route.fetch(); await route.fulfill({response: r, body: (await r.text()).replace(/const VERSION = "[^"]+"/, 'const VERSION = "0.0.0-e2e-old"')}); });
      await open(page);
      await page.evaluate(() => navigator.serviceWorker.ready);
      await reload(page);
      assert.deepEqual(await page.evaluate(() => caches.keys()), ["coach-v0.0.0-e2e-old"]);
      assert.equal(await page.$("#updateToast"), null);
      await page.click("#obFresh");
      await page.fill("#qbw", "150"); await page.click("#qbwForm button[type=submit]"); await toast(page, /Bodyweight saved/);
      // Another copy of Coach on the same origin (e.g. another GitHub Pages project) with its own older cache,
      // which also holds a stale file of ours: the update must remove only our file and leave that copy's cache.
      await page.evaluate(async () => { const c = await caches.open("coach-v0.9.0");
        await c.put(location.origin + "/other/coach/index.html", new Response("another copy"));
        await c.put(location.origin + "/coach-test/js/app.js", new Response("a copy in a sub-folder"));
        await c.put(location.origin + "/index.html", new Response("ours, old")); });
      await ctx.unroute("**/sw.js");
      await page.evaluate(async () => { const reg = await navigator.serviceWorker.getRegistration(); await reg.update(); });
      await page.waitForSelector("#updateToast", {timeout: 15000});
      assert.equal(norm(await page.textContent("#updateToast")), "Update ready. Tap to reload.");
      await until(async () => /Update ready/.test(await page.textContent("#live")), "the update announced to screen readers");
      await Promise.all([page.waitForEvent("load", {timeout: 15000}), page.click("#updateToast")]);
      await page.waitForSelector("#main .panel");
      assert.deepEqual((await page.evaluate(() => caches.keys())).sort(), ["coach-v0.9.0", "coach-v1.0.0"], "our old cache removed, the other copy's kept");
      assert.deepEqual(await page.evaluate(async () => (await (await caches.open("coach-v0.9.0")).keys()).map(r => new URL(r.url).pathname).sort()),
        ["/coach-test/js/app.js", "/other/coach/index.html"]);
      assert.equal(await page.$("#updateToast"), null);
      assert.deepEqual((await readLS(page)).bodyweight.map(b => b.lb), [150], "data kept through the update");
    } finally { await ctx.close(); }
  });

  // ======================================================================== D: served from a sub-path
  await check("works from a sub-path: every request stays under /some/sub/path/coach/", async () => {
    const {ctx, page} = await phone({label: "D sub-path", serviceWorkers: "block"});
    const prefix = ORIGIN + "/some/sub/path/coach/";
    const seen = [];
    page.on("request", r => seen.push(r.url()));
    await ctx.route(prefix + "**", async route => { const u = new URL(route.request().url()); const r = await route.fetch({url: ORIGIN + "/" + u.pathname.slice("/some/sub/path/coach/".length)}); await route.fulfill({response: r}); });
    try {
      await open(page, prefix);
      assert.ok(await page.isVisible("#obFresh"));
      await page.click("#obFresh"); await tab(page, "train"); await tab(page, "body");
      assert.equal(await page.evaluate(() => document.fonts.check("700 20px 'Barlow Condensed'")), true);
      const outside = seen.filter(u => !u.startsWith(prefix) && !/^(data|blob):/.test(u));
      assert.deepEqual(outside, []);
      assert.ok(seen.some(u => u === prefix + "fonts/barlow-condensed-700.woff2") && seen.some(u => u === prefix + "js/app.js"));
      assert.equal(await page.evaluate(() => new URL(document.querySelector('link[rel=manifest]').href).pathname), "/some/sub/path/coach/manifest.webmanifest");
    } finally { await ctx.close(); }
  });

  // ======================================================================== R: regressions from review (synthetic data)
  await check("a workout that runs past midnight stays one session; the next day opens on its own plan, also after a reload", async () => {
    const {ctx, page} = await phone({label: "R midnight", time: Date.UTC(2026, 11, 14, 10, 59, 20)});      // Mon 14 Dec 23:59:20 NZDT
    try {
      await open(page); await page.click("#obFresh"); await toast(page, /All set/);
      await tab(page, "train");
      await logSet(page, "Dumbbell bench press", 30, 8); await page.click("#restSkip");
      await page.clock.fastForward("01:10");                                                             // Tue 00:00:30; the day check has run
      await until(async () => norm(await page.textContent("#todayChip")) === "Today: Pull A", "the header follows the new day");
      assert.equal(await page.inputValue("#trainDate"), TODAY, "a workout still going keeps its day");
      assert.equal(await page.inputValue("#trainWorkout"), "Push A");
      assert.match(await mainText(page), /Editing Mon, Dec 14\./);
      await logSet(page, "Dumbbell bench press", 30, 7); await page.click("#restSkip");
      assert.deepEqual(Object.entries((await readLS(page)).sessions).map(([id, x]) => [id, x.entries[0].sets.length]), [[`${TODAY}_push-a`, 2]]);
      await tab(page, "today");
      assert.equal(await page.textContent("#todayPlan"), "Pull A");
      assert.equal(norm(await page.textContent("#startWorkout")), "Start workout", "Tuesday's plan isn't shown as started");
      await page.click("#startWorkout");
      await until(async () => (await page.inputValue("#trainWorkout")) === "Pull A", "Start workout opens the new day's plan");
      assert.equal(await page.inputValue("#trainDate"), "2026-12-15");
      await logSet(page, "Hammer curl", 15, 10); await page.click("#restSkip");
      // Wednesday evening, reopened: yesterday's choice doesn't come back
      await page.clock.setSystemTime(Date.UTC(2026, 11, 16, 5, 30));
      await reload(page); await tab(page, "train");
      assert.deepEqual([await page.inputValue("#trainDate"), await page.inputValue("#trainWorkout")], ["2026-12-16", "Legs A"]);
      // Friday evening, app left open: the day check drops Wednesday's choice
      await logSet(page, "Goblet squat", 30, 10); await page.click("#restSkip");
      await page.clock.setSystemTime(Date.UTC(2026, 11, 18, 5, 30)); await page.clock.runFor(31000);
      await until(async () => (await page.inputValue("#trainWorkout")) === "Push B", "Friday's plan");
      assert.equal(await page.inputValue("#trainDate"), "2026-12-18");
      assert.match(await mainText(page), /Planned for today: Push B\./);
      assert.deepEqual(Object.keys((await readLS(page)).sessions).sort(), [`${TODAY}_push-a`, "2026-12-15_pull-a", "2026-12-16_legs-a"]);
    } finally { await ctx.close(); }
  });

  {
    // Sun 20 Dec: Mon-Fri logged except a missed Sat Pull B, plus an unplanned Push A on Thursday.
    const {ctx, page} = await phone({label: "R week", time: Date.UTC(2026, 11, 20, 5, 30)});
    await open(page);
    const legsB = oneSet("2026-12-13", "Legs B", "Goblet squat", 25, 11); legsB.entries[0].sets.push({w: 25, r: 10, t: 1});   // under Legs B's 12 reps
    await seed(page, {settings: {onboarded: true}, sessions: Object.fromEntries([legsB,
      oneSet("2026-12-14", "Push A", "Lateral raise", 10, 12), oneSet("2026-12-15", "Pull A", "Hammer curl", 15, 10), oneSet("2026-12-16", "Legs A", "Bulgarian split squat", 20, 10),
      oneSet("2026-12-17", "Push A", "Lateral raise", 10, 13), oneSet("2026-12-18", "Push B", "Lateral raise", 10, 14)].map(x => [C.sessionId(x.date, x.workout), x]))});

    await check("This week counts planned sessions only, notes an extra one, and marks a missed day", async () => {
      const t = await mainText(page);
      has(t, "4 of 6 planned sessions done · +1 extra session");
      hasNot(t, "5 of 6");
      const days = await page.$$eval("#main .week .d", ds => ds.map(d => [d.className.replace(/\s+/g, " ").trim(), d.querySelector(".sr-only").textContent]));
      assert.deepEqual(days.filter(d => /missed/.test(d[0])).map(d => d[1]), ["Sat, Dec 19: Pull B, missed"]);
      assert.match(days[6][0], /today/); assert.doesNotMatch(days[6][0], /missed/, "today isn't missed yet");
    });

    await check("Set next weight fills in the same weight as the card it was opened from (Legs B prescription)", async () => {
      await tab(page, "train");
      assert.equal(await page.inputValue("#trainWorkout"), "Legs B");
      const card = norm(await page.textContent(exSel("Goblet squat")));
      assert.match(card, /2 sets of 12–15 reps/); assert.match(card, /22\.5 ?lb/); assert.match(card, /25 lb was under 12 reps/);
      await page.click('[data-target="Goblet squat"]'); await page.waitForSelector("#tgtW");
      assert.equal(await page.inputValue("#tgtW"), "22.5", "not the Legs A rule's 25");
      assert.match(norm(await page.textContent(".sheet")), /Weight next time \(lb\)/, "one dumbbell: lb, not lb each");
      await page.click("#tgtSave"); await toast(page, /Next Goblet squat: 22\.5 lb/);
      assert.deepEqual((await readLS(page)).profile.targets["Goblet squat"], {w: 22.5, why: "Set manually", date: "2026-12-20"});
    });

    await check("the missed-session tip's Open Workout goes to that day and workout", async () => {
      await tab(page, "today");
      assert.match(await mainText(page), /Pull B on Sat, Dec 19 wasn’t logged/);
      await page.click('#main [data-go="train"][data-date="2026-12-19"]');
      await until(async () => (await page.textContent("#title")) === "Workout", "Workout tab");
      assert.deepEqual([await page.inputValue("#trainDate"), await page.inputValue("#trainWorkout")], ["2026-12-19", "Pull B"]);
      assert.match(await mainText(page), /Editing Sat, Dec 19\./);
    });

    await check("Body and Fuel refuse dates after today, even typed past the picker's limit", async () => {
      const before = await readLS(page);
      await tab(page, "body");
      await page.fill("#bwVal", "250"); await setDateInput(page, "#bwDate", "2027-12-20"); await page.click("#bwSave");
      await toast(page, /^Pick a date up to today\.$/);
      await page.fill("#m-waist", "80"); await setDateInput(page, "#mDate", "2026-12-21"); await page.click("#mSave");
      await toast(page, /^Pick a date up to today\.$/);
      await tab(page, "fuel");
      await page.fill("#fKcal", "2500"); await setDateInput(page, "#fDate", "2027-01-05"); await page.click("#fSave");
      await toast(page, /^Pick a date up to today\.$/);
      assert.deepEqual(await readLS(page), before);
      const code = await page.evaluate(() => { try { CoachStore.saveDated("bodyweight", "2026-12-21", {lb: 150}); return "saved"; } catch (e){ return e.code; } });
      assert.equal(code, "baddate", "the store refuses a future date too");
    });

    await check("names from a backup ('constructor', a workout outside the program) can be opened and charted", async () => {
      const names = {app: "coach", format: 1, sessions: [oneSet("2026-12-03", "Pull A", "constructor", 10, 12), oneSet("2026-12-07", "toString", "Hammer curl", 10, 12), oneSet("2026-12-09", "Mobility", "Hammer curl", 12, 12)]};
      await importBuffer(page, "names.json", JSON.stringify(names)); await page.waitForSelector("#imMerge"); await page.click("#imMerge");
      await toast(page, /^Backup imported: 3 workouts/);
      await tab(page, "train");
      await setDateInput(page, "#trainDate", "2026-12-03");
      await until(async () => /Editing Thu, Dec 3\./.test(await mainText(page)), "Dec 3");
      const card = norm(await page.textContent(exSel("constructor")));
      assert.match(card, /3 sets of 8–12 reps, rest 1:30 min\. Extra exercise/); assert.doesNotMatch(card, /undefined/);
      await setDateInput(page, "#trainDate", "2026-12-07");
      await until(async () => /Editing Mon, Dec 7\./.test(await mainText(page)), "Dec 7");
      assert.ok((await page.$$eval("#trainWorkout option", o => o.map(x => x.textContent))).includes("toString"), "a logged workout outside the program is in the picker");
      await page.selectOption("#trainWorkout", "toString");
      await until(async () => (await page.$$(`${exSel("Hammer curl")} .chip`)).length === 1, "its logged set");
      await tab(page, "progress");
      assert.ok((await page.$$eval("#progEx option", o => o.map(x => x.textContent))).includes("constructor"));
    });

    await check("one damaged photo in a backup is skipped; the good photos still import", async () => {
      assert.ok(shared.exportAPhotos, "needs the export from phone A");
      const good = shared.exportAPhotos.json.photos[0];
      const file = {app: "coach", format: 1, photos: [good, {id: "bad1", date: "2026-12-12", pose: "Back", mime: "image/jpeg", dataUrl: "data:image/jpeg;base64,@@@@not-base64@@@@"}]};
      await importBuffer(page, "photos.json", JSON.stringify(file)); await page.waitForSelector("#imMerge");
      assert.equal((await sheetKV(page)).Photos, "1");
      assert.match(norm(await page.textContent(".sheet")), /1 damaged entry will be skipped/);
      await page.click("#imMerge"); await toast(page, /^Backup imported/);
      assert.deepEqual((await photosIn(page)).map(x => x.id), [good.id]);
    });

    await check("text contrast is at least 4.5:1 for danger buttons, PR badges, the finished rest bar, green and warning text", async () => {
      const ratios = await page.evaluate(() => {
        const lum = c => { const v = c.match(/[\d.]+/g).slice(0, 3).map(Number).map(x => x / 255).map(x => x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4); return 0.2126 * v[0] + 0.7152 * v[1] + 0.0722 * v[2]; };
        const cr = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
        const box = document.createElement("div"); box.className = "panel";
        box.innerHTML = '<button class="btn danger">Delete</button><span class="pr-badge">PR</span><div class="rest-bar done"><span class="lbl">Rest over</span></div><span class="up">+0.5 lb/week</span><p class="status warn">Blocked</p>';
        document.body.appendChild(box); const out = {};
        for (const th of ["light", "dark"]){
          document.documentElement.setAttribute("data-theme", th);
          const cs = sel => getComputedStyle(box.querySelector(sel));
          const surface = getComputedStyle(box).backgroundColor, bg = getComputedStyle(document.body).backgroundColor;
          out[th] = {danger: cr(cs(".btn.danger").color, cs(".btn.danger").backgroundColor), pr: cr(cs(".pr-badge").color, cs(".pr-badge").backgroundColor),
            restDone: cr(cs(".rest-bar.done").color, cs(".rest-bar.done").backgroundColor), upOnSurface: cr(cs(".up").color, surface), upOnBg: cr(cs(".up").color, bg), warn: cr(cs(".status.warn").color, surface)};
        }
        document.documentElement.removeAttribute("data-theme"); box.remove();
        return out;
      });
      const low = Object.entries(ratios).flatMap(([th, r]) => Object.entries(r).filter(([, v]) => v < 4.5).map(([k, v]) => `${th} ${k} ${v.toFixed(2)}`));
      assert.deepEqual(low, []);
    });

    await ctx.close();
  }

  await check("an unreadable saved key is set aside once (not on every start) and goes into exported backups", async () => {
    const {ctx, page} = await phone({label: "R corrupt"});
    try {
      await open(page); await page.click("#obFresh"); await toast(page, /All set/);
      await page.evaluate(() => localStorage.setItem("coach.v1.food", "{broken"));
      await reload(page);
      assert.match(await mainText(page), /Some saved data couldn’t be read, so that part starts empty\./);
      await reload(page); await reload(page);
      const keys = await coachKeys(page);
      assert.equal(keys.filter(k => k.startsWith("coach.v1.corrupt.food.")).length, 1, keys.join(", "));
      assert.ok(!keys.includes("coach.v1.food"), "the bad text was moved, not copied again");
      await tab(page, "fuel"); await page.fill("#fKcal", "2000"); await page.click("#fSave"); await toast(page, /Day saved/);
      const ex = await exportBackup(page, false);
      assert.deepEqual(ex.json.unreadable.map(u => [u.key.replace(/\d+$/, "N"), u.text]), [["coach.v1.corrupt.food.N", "{broken"]]);
      assert.equal(C.parseBackup(ex.text).ok, true);
    } finally { await ctx.close(); }
  });

  await check("two tabs: a save re-reads storage first (no stale overwrite), and photos added in one tab show in the other", async () => {
    const {ctx, page: p1} = await phone({label: "R tab 1"});
    try {
      await open(p1); await p1.click("#obFresh"); await toast(p1, /All set/);
      const p2 = await ctx.newPage(); watch(p2, "R tab 2"); currentPage = p2;
      // Registered before the app's own listener, so it can hold back storage events in tab 2.
      await p2.addInitScript(() => { window.__holdStorage = false; window.addEventListener("storage", e => { if (window.__holdStorage) e.stopImmediatePropagation(); }); });
      await open(p2);
      // Tab 2 hasn't processed the storage event yet (a background tab): its memory is stale.
      await p2.evaluate(() => { window.__holdStorage = true; });
      await p1.evaluate(() => CoachStore.saveDated("bodyweight", "2026-12-10", {lb: 150}));
      await until(() => p2.evaluate(() => (localStorage.getItem("coach.v1.bodyweight") || "").includes("2026-12-10")), "the write to reach tab 2's storage");
      assert.equal(await p2.evaluate(() => CoachStore.data.bw.length), 0, "tab 2's memory is stale");
      await tab(p2, "body"); await p2.fill("#bwVal", "151"); await setDateInput(p2, "#bwDate", "2026-12-11"); await p2.click("#bwSave"); await toast(p2, /Bodyweight saved/);
      assert.deepEqual((await readLS(p2)).bodyweight.map(b => b.date), ["2026-12-10", "2026-12-11"]);
      await tab(p1, "body");
      await p1.setInputFiles("#phFile", {name: "front.png", mimeType: "image/png", buffer: await pngBuffer(p1, 300, 400, 120)});
      await toast(p1, /Photo saved/);
      await until(async () => (await p2.$$("#main .photo-grid img")).length === 1, "the photo in the other tab");
      currentPage = p1;
    } finally { await ctx.close(); }
  });

  await check("Reset when photos can't be removed says the data was deleted", async () => {
    const {ctx, page} = await phone({label: "R reset"});
    try {
      await open(page); await page.click("#obFresh"); await toast(page, /All set/);
      await page.fill("#qbw", "150"); await page.click("#qbwForm button[type=submit]"); await toast(page, /Bodyweight saved/);
      await page.evaluate(() => { const orig = IDBDatabase.prototype.transaction; window.__origTx = orig;
        IDBDatabase.prototype.transaction = function(){ throw new DOMException("blocked", "InvalidStateError"); }; });
      await openSettings(page); await page.click("#sReset"); await page.click("#cfOk");
      await page.waitForSelector("text=Delete everything?"); await page.click("#cfOk");
      await toast(page, /^Your data was deleted, but photos couldn’t be removed in this browser\.$/);
      assert.deepEqual(await coachKeys(page), []);
      await page.evaluate(() => { IDBDatabase.prototype.transaction = window.__origTx; });
    } finally { await ctx.close(); }
  });

  // ======================================================================== E: optional real backup
  if (process.env.COACH_BACKUP){
    await check("COACH_BACKUP: the real backup imports with Replace (counts only)", async () => {
      const text = fs.readFileSync(process.env.COACH_BACKUP, "utf8");
      const raw = JSON.parse(text);
      const rawCounts = [Array.isArray(raw.sessions) ? raw.sessions.length : 0, Array.isArray(raw.bodyweight) ? raw.bodyweight.length : 0,
        Array.isArray(raw.measurements) ? raw.measurements.length : 0, Object.keys((raw.profile || {}).targets || {}).length];
      const {ctx, page} = await phone({label: "E backup"});
      try {
        await open(page); await page.click("#obFresh");
        await page.fill("#qbw", "123"); await page.click("#qbwForm button[type=submit]"); await toast(page, /Bodyweight saved/);
        await importBuffer(page, path.basename(process.env.COACH_BACKUP), text);
        await page.waitForSelector("#imReplace");
        await page.click("#imReplace"); await page.click("#cfOk");
        await toast(page, /^Backup restored/);
        const ls = await readLS(page);
        const got = [Object.keys(ls.sessions || {}).length, (ls.bodyweight || []).length, (ls.measurements || []).length, Object.keys((ls.profile || {}).targets || {}).length];
        console.log(`      imported counts: sessions ${got[0]}, bodyweight ${got[1]}, measurements ${got[2]}, targets ${got[3]}`);
        assert.deepEqual(got, rawCounts, "same counts as the file");
        if (process.env.COACH_BACKUP_EXPECT) assert.deepEqual(got, process.env.COACH_BACKUP_EXPECT.split(",").map(Number), "COACH_BACKUP_EXPECT");
        for (const t of Object.keys(TITLES)) await tab(page, t);
        const back = await exportBackup(page, false);
        assert.equal(C.parseBackup(back.text).ok, true);
      } finally { await ctx.close(); }
    });
  }

  // ======================================================================== global
  await check("zero console errors and page errors in every page", async () => {
    assert.deepEqual(consoleErrors, []);
  });
  await check("no network requests to other origins", async () => {
    assert.deepEqual([...foreign], []);
  });

  await browser.close();
  stopServer();
  const failed = results.filter(r => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} checks passed${failed.length ? `; failed: ${failed.map(f => f.name).join(" | ")}` : ""}`);
  process.exit(failed.length ? 1 : 0);
})().catch(async e => {
  console.log("FAIL  e2e run crashed: " + (e && e.stack || e));
  try { if (browser) await browser.close(); } catch (_){}
  stopServer();
  process.exit(1);
});
