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
 *
 * The update check from the real Coach 1.0.0 takes that release from git history (git archive into a temp folder),
 * serves it from a second, in-process server on a free port, then swaps in this folder. Without git or that commit
 * it prints a SKIP line instead.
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
async function phone({width = 390, height = 844, colorScheme = "light", label = "phone", serviceWorkers = "allow", time = NOW, origin = ORIGIN} = {}){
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
  ctx.on("request", r => { const u = r.url(); if (!u.startsWith(origin + "/") && !/^(data|blob|about):/.test(u)) foreign.add(u); });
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
/** Close the open sheet and wait until its history entry is gone too (the app drops it with history.back() on the next
 *  tick; a reload or navigation issued before that lands would be aborted). */
async function closeSheet(page){
  await page.click(".sheet [data-close]"); await page.waitForSelector(".sheet-back", {state: "detached"});
  await until(() => page.evaluate(() => !document.querySelector(".sheet-back") && !(history.state && history.state.coachSheet)), "the sheet's history entry to go");
}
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

// ---------------------------------------------------------------------------- body diagram ("Measurement map", 1.1.0)
const MAP_IDS = ["neck", "shoulders", "chest", "armFlex", "armRel", "waist", "thigh", "calf"];
const MAP_LEFT = ["shoulders", "armFlex", "waist", "thigh", "calf"], MAP_RIGHT = ["neck", "chest", "armRel"];
const MAP_SIZES = [[320, 568], [360, 740], [375, 667], [390, 844], [414, 896], [430, 932], [568, 320]];
/** A site's accessible name as the spec words it, e.g. "Arm flexed, 29.4 cm, up 1.2 since start" (from a bodyMap() site). */
function mapLabel(s){
  if (s.value == null) return `${s.label}, not measured yet`;
  const c = s.change == null ? "" : s.change > 0 ? `, up ${C.fmt1(s.change)} since start` : s.change < 0 ? `, down ${C.fmt1(-s.change)} since start` : ", no change since start";
  return `${s.label}, ${C.fmt1(s.value)} cm${c}`;
}
/** What each site button shows: [id, tag, name, big value, change or null, small line or null, aria-label, aria-pressed]. */
const mapSites = page => page.$$eval(".bm .bm-site", bs => bs.map(b => {
  const t = sel => { const e = b.querySelector(sel); return e ? e.textContent.replace(/\s+/g, " ").trim() : null; };
  return [b.id.replace(/^bm-/, ""), `${b.tagName.toLowerCase()} ${b.type}`, t(".bm-name"), t(".bm-val b"), t(".bm-val .bm-chg"), t(".bm-sub"), b.getAttribute("aria-label"), b.getAttribute("aria-pressed")];
}));
const mapEst = page => page.$$eval(".bm .bm-est dl > div", ds => ds.map(d => [d.querySelector("dt").textContent.trim(), d.querySelector("dd b").textContent.trim(), d.querySelector(".bm-chg") ? d.querySelector(".bm-chg").textContent.trim() : null]));
const pressedSites = page => page.$$eval(".bm .bm-site[aria-pressed=true]", bs => bs.map(b => b.id.replace(/^bm-/, "")));
const setTheme = (page, th) => page.evaluate(th => { if (th) document.documentElement.setAttribute("data-theme", th); else document.documentElement.removeAttribute("data-theme"); }, th);
/** Layout problems of the map at the current size: overlaps, labels outside the panel, text spilling, small targets, small
 *  text, a small line's first word apart from its value, stacked rows out of line. spaced: the reader's text spacing is
 *  on, so a small line may break inside when it can't fit on one line. */
function mapLayout(page, {spaced = false} = {}){
  return page.evaluate(spaced => {
    const out = [];
    const R = el => el.getBoundingClientRect();
    const inter = (a, b) => a.left < b.right - 0.5 && b.left < a.right - 0.5 && a.top < b.bottom - 0.5 && b.top < a.bottom - 0.5;
    const inside = (a, b) => a.left >= b.left - 0.5 && a.right <= b.right + 0.5 && a.top >= b.top - 0.5 && a.bottom <= b.bottom + 0.5;
    const bm = document.querySelector(".bm"), panel = bm.closest(".panel"), ps = getComputedStyle(panel), pr = R(panel);
    const P = {left: pr.left + parseFloat(ps.borderLeftWidth) + parseFloat(ps.paddingLeft), right: pr.right - parseFloat(ps.borderRightWidth) - parseFloat(ps.paddingRight), top: pr.top, bottom: pr.bottom};
    const fig = bm.querySelector(".bm-fig"), F = R(fig);
    const stacked = getComputedStyle(fig).position === "static";
    const head = R(bm.querySelector(".bm-head")), note = R(bm.querySelector("#bmNote"));
    const bands = [...bm.querySelectorAll(".bm-band")].map(R);
    const labels = [...bm.querySelectorAll(".bm-site, .bm-est")];
    const name = el => el.id || el.className;
    // across: the text's own glyph boxes (a block is as wide as its label whatever the text does); down: its line boxes
    // (a fallback glyph such as "—" can be a little taller than the line it sits in)
    const glyphs = el => { const r = document.createRange(); r.selectNodeContents(el); return [...r.getClientRects()].filter(x => x.width && x.height); };
    const textBox = el => { const els = [...el.querySelectorAll(".bm-name, .bm-val b, .bm-chg, .bm-sub, dt, dd b")], gs = els.flatMap(glyphs), rs = els.map(R).filter(r => r.width && r.height);
      return {left: Math.min(...gs.map(r => r.left)), right: Math.max(...gs.map(r => r.right)), top: Math.min(...rs.map(r => r.top)), bottom: Math.max(...rs.map(r => r.bottom))}; };
    const words = el => { const out = [], tw = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      for (let n; (n = tw.nextNode());) for (const m of n.data.matchAll(/\S+/g)){ const r = document.createRange(); r.setStart(n, m.index); r.setEnd(n, m.index + m[0].length);
        const c = r.getClientRects()[0]; if (c) out.push({w: m[0], top: Math.round(c.top)}); }
      return out; };
    if (!(F.width > 100 && F.height > 200)) out.push(`figure is ${Math.round(F.width)}x${Math.round(F.height)}`);
    if (!inside(F, P)) out.push("figure leaves the panel");
    labels.forEach((a, i) => {
      const ra = R(a), ta = textBox(a);
      if (!inside(ra, P)) out.push(`${name(a)} leaves the panel`);
      if (!inside(ta, ra)) out.push(`${name(a)} text spills out of its box`);
      if (inter(ra, head) || inter(ra, note)) out.push(`${name(a)} overlaps the header or the note`);
      if (inter(stacked ? ra : ta, F)) out.push(`${name(a)} overlaps the figure`);
      if (bands.some(b => inter(ta, b))) out.push(`${name(a)} text overlaps a tape band`);
      labels.forEach((b, j) => { if (j > i && inter(ra, R(b))) out.push(`${name(a)} overlaps ${name(b)}`); });
      if (a.matches(".bm-site") && (ra.height < 44 - 0.5 || ra.width < 44 - 0.5)) out.push(`${name(a)} is ${Math.round(ra.width)}x${Math.round(ra.height)} px`);
      // "Nipples 20.3 +0.2", "L 33.9 · R —": the first word stays on the line of its value (a wrap may move what follows)
      const sub = a.querySelector(".bm-sub"), ws = sub ? words(sub) : [];
      if (!spaced && ws.length > 1 && ws[0].top !== ws[1].top) out.push(`${name(a)}: "${ws[0].w}" is on a line of its own, apart from "${ws[1].w}"`);
    });
    for (const el of bm.querySelectorAll("*")){
      if (el.closest("svg") || el.closest(".sr-only")) continue;
      if (![...el.childNodes].some(n => n.nodeType === 3 && n.textContent.trim())) continue;
      const fs = parseFloat(getComputedStyle(el).fontSize); if (fs < 11) out.push(`${fs}px text "${el.textContent.trim().slice(0, 20)}"`);
    }
    // columns: left sites left of the figure, right sites and the estimates right of it, each column top to bottom
    if (!stacked){
      const col = (ids, left) => { let y = -Infinity; for (const id of ids){ const r = R(document.getElementById("bm-" + id));
        if (left ? r.right > F.left + 0.5 : r.left < F.right - 0.5) out.push(`${id} is on the wrong side`);
        if (r.top < y - 0.5) out.push(`${id} is out of order`); y = r.bottom; } return y; };
      col(["shoulders", "armFlex", "waist", "thigh", "calf"], true);
      const below = col(["neck", "chest", "armRel"], false);
      const est = R(bm.querySelector(".bm-est")); if (est.top < below - 0.5 || est.left < F.right - 0.5) out.push("the estimates aren't below the right column");
    } else {
      const lefts = new Set([...bm.querySelectorAll(".bm-site")].map(b => Math.round(R(b).left)));
      if (lefts.size !== 2) out.push(`stacked list has ${lefts.size} columns`);
      if ([...bm.querySelectorAll(".bm-site")].some(b => R(b).top < F.bottom - 0.5)) out.push("stacked list starts above the figure's bottom");
      // each row reads as a row: the two names on one line, whichever site has a small line under it
      const rows = new Map();
      for (const b of bm.querySelectorAll(".bm-site")){ const k = Math.round(R(b).top); rows.set(k, [...(rows.get(k) || []), b]); }
      for (const row of rows.values()){ const tops = row.map(b => R(b.querySelector(".bm-name")).top);
        if (Math.max(...tops) - Math.min(...tops) > 0.5) out.push(`stacked row ${row.map(name).join(" / ")}: names ${(Math.max(...tops) - Math.min(...tops)).toFixed(1)} px apart`); }
    }
    return {stacked, issues: out};
  }, spaced);
}
/** Select two sites in turn: no text in the map may move (the selected look must not shift the layout). */
async function mapShift(page){
  const pos = () => page.evaluate(() => { const M = document.querySelector(".bmap").getBoundingClientRect(), out = {};
    for (const el of document.querySelectorAll(".bm .bm-name, .bm .bm-val b, .bm .bm-sub, .bm-est dd b")){ const r = el.getBoundingClientRect();
      out[`${el.closest("[id]").id} ${el.className || el.tagName}`] = `${(r.left - M.left).toFixed(1)},${(r.top - M.top).toFixed(1)}`; }
    return out; });
  const out = [];
  for (const id of ["thigh", "chest", "armFlex"]){
    const a = await pos();
    await page.click(`#bm-${id}`); await until(async () => (await page.getAttribute(`#bm-${id}`, "aria-pressed")) === "true", `${id} selected`);
    const b = await pos();
    for (const k of Object.keys(a)) if (a[k] !== b[k]) out.push(`selecting ${id} moves ${k} from ${a[k]} to ${b[k]}`);
  }
  return out;
}
/** WCAG 2.1 text spacing (1.4.12): what a reader's override sets, all at once. */
const TEXT_SPACING = "*{line-height:1.5!important;letter-spacing:.12em!important;word-spacing:.16em!important} p{margin-bottom:2em!important}";
/** Select each site and check its leader line: it starts at the figure's edge level with the label and ends on a dot on that site's band. */
async function mapLeads(page){
  const out = [];
  for (const id of MAP_IDS){
    await page.click(`#bm-${id}`);
    await until(async () => (await page.getAttribute(`#bm-${id}`, "aria-pressed")) === "true", `${id} selected`);
    out.push(...await page.evaluate(id => {
      const issues = [];
      const btn = document.getElementById("bm-" + id), B = btn.getBoundingClientRect(), F = document.querySelector(".bm-fig").getBoundingClientRect();
      const leads = [...document.querySelectorAll(".bm-lead.on")], dots = [...document.querySelectorAll(".bm-dot.on")], bands = [...document.querySelectorAll(".bm-band.on")];
      if (leads.length !== 1 || dots.length !== 1 || !bands.length) return [`${id}: ${leads.length} lines, ${dots.length} dots and ${bands.length} bands marked selected`];
      const scr = (el, x, y) => new DOMPoint(x, y).matrixTransform(el.getScreenCTM());
      const L = leads[0], D = dots[0];
      const a = scr(L, L.x1.baseVal.value, L.y1.baseVal.value), z = scr(L, L.x2.baseVal.value, L.y2.baseVal.value), d = scr(D, D.cx.baseVal.value, D.cy.baseVal.value);
      if (Math.hypot(z.x - d.x, z.y - d.y) > 0.5) issues.push(`${id}: the line doesn't end on its dot`);
      if (d.x < F.left || d.x > F.right || d.y < F.top || d.y > F.bottom) issues.push(`${id}: the dot is outside the figure`);
      let best = Infinity;
      for (const b of bands){ const len = b.getTotalLength(); for (let i = 0; i <= 100; i++){ const p = b.getPointAtLength(len * i / 100), q = scr(b, p.x, p.y); best = Math.min(best, Math.hypot(q.x - d.x, q.y - d.y)); } }
      if (best > 2) issues.push(`${id}: the dot is ${best.toFixed(1)} px from its own band`);
      const left = btn.classList.contains("l"), edge = left ? F.left : F.right;
      if (Math.abs((left ? B.right : B.left) - edge) > 2) issues.push(`${id}: the label isn't next to the figure`);
      const t = Math.max(0, Math.min(1, (edge - a.x) / (z.x - a.x))), y = a.y + (z.y - a.y) * t;
      if (y < B.top || y > B.bottom) issues.push(`${id}: the line enters the figure at y ${y.toFixed(0)}, beside but not level with its label (${B.top.toFixed(0)}-${B.bottom.toFixed(0)})`);
      if (left ? d.x <= edge : d.x >= edge) issues.push(`${id}: the line runs away from the figure`);
      return issues;
    }, id));
  }
  return out;
}
/** Contrast of every piece of text in the map against what is behind it (WCAG ratio), and of the tape bands against the figure. */
function mapContrast(page){
  return page.evaluate(() => {
    const lum = c => { const v = c.match(/[\d.]+/g).slice(0, 3).map(Number).map(x => x / 255).map(x => x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4); return 0.2126 * v[0] + 0.7152 * v[1] + 0.0722 * v[2]; };
    const cr = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
    const solid = c => c && !/^rgba\(.*,\s*0\)$/.test(c) && c !== "transparent";
    const bgOf = el => { for (let e = el; e; e = e.parentElement){ const c = getComputedStyle(e).backgroundColor; if (solid(c)) return c; } return getComputedStyle(document.body).backgroundColor; };
    const out = [];
    for (const el of document.querySelectorAll(".bm *")){
      if (el.closest("svg") || el.closest(".sr-only")) continue;
      if (![...el.childNodes].some(n => n.nodeType === 3 && n.textContent.trim())) continue;
      const cs = getComputedStyle(el), fs = parseFloat(cs.fontSize), bold = Number(cs.fontWeight) >= 700;
      const need = fs >= 24 || (bold && fs >= 18.66) ? 3 : 4.5, r = cr(cs.color, bgOf(el));
      out.push({text: el.textContent.trim().slice(0, 24), cls: el.className || el.tagName, r, need});
    }
    const body = getComputedStyle(document.querySelector(".bm-body")).fill;
    for (const b of document.querySelectorAll(".bm-band")) out.push({text: "tape band", cls: b.getAttribute("class"), r: cr(getComputedStyle(b).stroke, body), need: 3});
    return out;
  });
}
/** Synthetic measurements over four dates (keys missing on some dates), neck and waist on two of them. */
const MAP_PROFILE = {startDate: "2026-11-02", fullStart: "2026-11-16", startWeightLb: 150, mode: "bulk", heightCm: 177.8, age: 30, sex: "male", activity: "moderate", stepLb: 2.5, dumbbellMaxLb: null, reminderTime: "17:00", targets: {}};
const MAP_MEAS = [
  {date: "2026-11-02", armFlexL: 33.0, armFlexR: 33.2, armRelL: 30.1, armRelR: 30.3, chest: 95.0, nipple: 20.1, shoulders: 112.0, waist: 88.9, neck: 38.1, thighR: 55.4, calfL: 36.0, calfR: 36.2, updatedAt: 1},
  {date: "2026-11-16", armFlexL: 33.4, armFlexR: 33.5, waist: 87.6, chest: 95.8, updatedAt: 1},
  {date: "2026-11-30", armFlexL: 33.9, thighL: 55.9, calfR: 36.6, updatedAt: 1},
  {date: "2026-12-07", armRelL: 30.6, armRelR: 30.9, waist: 86.36, neck: 38.1, chest: 96.6, nipple: 20.3, calfL: 35.9, calfR: 36.1, updatedAt: 1}];
const MAP_BW = [{date: "2026-11-01", lb: 158, updatedAt: 1}, {date: "2026-11-20", lb: 160, updatedAt: 1}, {date: "2026-12-12", lb: 161, updatedAt: 1}];
/** Long numbers and big changes everywhere, to stress the label widths. */
const MAP_WIDE = [
  {date: "2026-09-01", armFlexL: 30.1, armFlexR: 30.4, armRelL: 28.0, armRelR: 28.3, chest: 100.2, nipple: 20.1, shoulders: 112.8, waist: 122.3, neck: 36.1, thighL: 50.2, thighR: 50.9, calfL: 33.3, calfR: 33.9, updatedAt: 1},
  {date: "2026-12-07", armFlexL: 47.9, armFlexR: 48.8, armRelL: 44.4, armRelR: 45.7, chest: 131.4, nipple: 27.7, shoulders: 131.4, waist: 109.9, neck: 44.4, thighL: 71.3, thighR: 72.8, calfL: 44.1, calfR: 44.9, updatedAt: 1}];
const mapSeed = (over = {}) => ({settings: {onboarded: true}, profile: MAP_PROFILE, bodyweight: MAP_BW, measurements: MAP_MEAS, sessions: {}, food: [], ...over});

// ---------------------------------------------------------------------------- an older release, served from its own origin
/** Coach `version`'s files from git history in a new temp folder, or null (no git, or no such version in the history). */
function releaseFromGit(version){
  const {execFileSync} = require("node:child_process");
  try {
    const git = (...a) => execFileSync("git", a, {cwd: ROOT, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"]});
    const prefix = git("rev-parse", "--show-prefix").trim(), top = git("rev-parse", "--show-toplevel").trim();
    const hit = git("log", "--format=%H", "--", "sw.js").split("\n").filter(Boolean).find(h => git("show", `${h}:./sw.js`).includes(`const VERSION = "${version}";`));
    if (!hit) return null;
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), `coach-${version}-`));
    // from the top level: in a sub-folder, git archive would only take that sub-folder of the given tree
    execFileSync("git", ["archive", "--format=tar", "-o", path.join(dir, "release.tar"), prefix ? `${hit}:${prefix}` : hit], {cwd: top, stdio: "ignore"});
    fs.mkdirSync(path.join(dir, "site"));
    execFileSync("tar", ["-xf", path.join(dir, "release.tar"), "-C", path.join(dir, "site")], {stdio: "ignore"});
    return {dir, site: path.join(dir, "site"), commit: hit.slice(0, 7)};
  } catch (_){ return null; }
}
/** A static server on a free port whose folder can be swapped (an "update" published to the same origin). It sends
 *  Cache-Control: max-age=600 like GitHub Pages, so the update must not depend on files being uncached. */
function swappableServer(root){
  const types = {".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".json": "application/json",
    ".webmanifest": "application/manifest+json", ".woff2": "font/woff2", ".png": "image/png", ".svg": "image/svg+xml", ".txt": "text/plain; charset=utf-8"};
  const s = {root, server: null, origin: null};
  s.server = http.createServer((req, res) => {
    let rel; try { rel = decodeURIComponent(new URL(req.url, "http://x").pathname); } catch (_){ res.writeHead(400); res.end(); return; }
    const base = path.resolve(s.root); let file = path.resolve(base, "." + rel);
    if (file !== base && !file.startsWith(base + path.sep)){ res.writeHead(403); res.end(); return; }
    if (rel.endsWith("/")) file = path.join(file, "index.html");
    fs.readFile(file, (err, buf) => {
      if (err){ res.writeHead(404, {"Content-Type": "text/plain"}); res.end("not found"); return; }
      res.writeHead(200, {"Content-Type": types[path.extname(file)] || "application/octet-stream", "Cache-Control": "max-age=600"}); res.end(buf);
    });
  });
  return new Promise((resolve, reject) => { s.server.once("error", reject); s.server.listen(0, "127.0.0.1", () => { s.origin = `http://127.0.0.1:${s.server.address().port}`; resolve(s); }); });
}
const rawLS = page => page.evaluate(() => Object.fromEntries(Object.keys(localStorage).sort().map(k => [k, localStorage.getItem(k)])));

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

    await check("Body: neck in Add measurements shows on the map, in the chart picker, the table and history", async () => {
      assert.equal(norm(await page.textContent('label[for="m-neck"]')), "Neck");
      assert.equal(await page.getAttribute("#m-neck", "inputmode"), "decimal");
      await page.fill("#m-neck", "38.2"); await setDateInput(page, "#mDate", "2026-11-30");
      await page.click("#mSave"); await toast(page, /Measurements saved/);
      await until(async () => (await page.getAttribute("#bm-neck", "aria-label")) === "Neck, 38.2 cm", "one neck value: no change yet");
      await page.fill("#m-neck", "38.6"); await setDateInput(page, "#mDate", TODAY);
      await page.click("#mSave"); await toast(page, /Measurements saved/);
      const ls = await readLS(page);
      assert.deepEqual(ls.measurements.map(m => [m.date, m.armFlexL, m.armFlexR, m.waist, m.neck]), [["2026-11-30", 33, undefined, 75, 38.2], [TODAY, 33.5, 33.4, 75.2, 38.6]], "neck added to the dates' other values");
      await until(async () => (await page.getAttribute("#bm-neck", "aria-label")) === "Neck, 38.6 cm, up 0.4 since start", "the neck site on the map");
      const neck = (await mapSites(page)).find(s => s[0] === "neck");
      assert.deepEqual(neck.slice(2, 6), ["Neck", "38.6", "+0.4", null]);
      has(await mainText(page), "Neck 38.2 38.6 +0.4");                                         // Start / Latest / Change table
      assert.deepEqual((await page.$$eval("#measKey option", o => o.map(x => [x.value, x.textContent]))).slice(-1), [["neck", "Neck"]]);
      await page.selectOption("#measKey", "neck");
      await until(async () => (await page.$eval("#main #measKey ~ div .chart svg", s => s.getAttribute("aria-label"))) === "Neck change over time", "neck chart");
      assert.deepEqual(await pressedSites(page), ["neck"]);
      assert.match(await mainText(page), /History: Neck on each date \(2 dates\)/);
      await page.$$eval("#main details", ds => ds.forEach(d => { d.open = true; }));
      const hist = await page.$$eval("#main details table", ts => { const t = ts.find(x => /Neck \(cm\)/.test(x.textContent)); return [...t.querySelectorAll("tbody tr")].map(r => [...r.cells].slice(0, 3).map(c => c.textContent.trim())); });
      assert.deepEqual(hist, [["Mon, Dec 14", "38.6", "4"], ["Mon, Nov 30", "38.2", "3"]], "history: neck and the number of values (neck counted)");
      assert.equal(await page.getAttribute("#m-neck", "placeholder"), "38.6", "the form shows the latest neck");
      await page.selectOption("#measKey", "waist");                                              // the checks below expect the waist chart
      await until(async () => (await page.inputValue("#measKey")) === "waist", "waist chart again");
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
      has(await page.textContent(".sheet"), "Coach v1.1.0");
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

    await check("Body: with height and sex from Settings, the map shows body fat, lean mass and FFMI and the footnote", async () => {
      await tab(page, "body");
      const ls = await readLS(page); const e = logicOf(ls).bodyEstimate();
      assert.deepEqual([ls.profile.heightCm, ls.profile.sex], [175, "male"]);
      assert.equal(e.ok, true, JSON.stringify(e));
      // independent of the app's code: US Navy men's formula on the stored tape (neck 38.6, waist 75.2 today; 38.2 / 75 on Nov 30)
      const navy = (w, n, h) => 86.010 * Math.log10(w / 2.54 - n / 2.54) - 70.041 * Math.log10(h / 2.54) + 36.76;
      const bf = navy(75.2, 38.6, 175), bf0 = navy(75, 38.2, 175);
      const lean = 151 * (1 - bf / 100), lean0 = 150.2 * (1 - bf0 / 100);               // today's weigh-in; Nov 30 has none before it, so the next one (Dec 1)
      const ffmi = x => x * 0.45359237 / (1.75 * 1.75);
      const r1 = x => Math.round(x * 10) / 10;
      assert.deepEqual([e.bf, e.leanLb, e.ffmi], [r1(bf), r1(lean), r1(ffmi(lean))]);
      assert.deepEqual([e.bwLb, e.bwDate], [151, TODAY]);
      assert.deepEqual(e.change, {bf: r1(r1(bf) - r1(bf0)), leanLb: r1(r1(lean) - r1(lean0)), ffmi: r1(r1(ffmi(lean)) - r1(ffmi(lean0)))});
      assert.deepEqual(await mapEst(page), [["Body fat, est.", `${r1(bf).toFixed(1)}%`, C.fmtChange(e.change.bf)], ["Lean mass, lb", r1(lean).toFixed(1), C.fmtChange(e.change.leanLb)],
        ["FFMI", r1(ffmi(lean)).toFixed(1), C.fmtChange(e.change.ffmi)]]);
      assert.equal(norm(await page.textContent("#bmNote")), "Body fat, lean mass and FFMI are tape estimates (US Navy method, from neck, waist and your 5′9″). Trust the trend more than one reading.");
      // a female profile gets the men's-formula note instead of numbers
      await openSettings(page); await page.selectOption("#sSex", "female"); await page.click("#sSave"); await toast(page, /Settings saved/); await closeSheet(page);
      await until(async () => /^The tape estimate here uses the men’s formula\. For women it also needs hips, which Coach doesn’t track yet\.$/.test(norm(await page.textContent("#bmNote"))), "the women's note");
      assert.deepEqual((await mapEst(page)).map(r => r.slice(1)), [["—", null], ["—", null], ["—", null]]);
      await openSettings(page); await page.selectOption("#sSex", "male"); await page.click("#sSave"); await toast(page, /Settings saved/); await closeSheet(page);
      await until(async () => /^Body fat, lean mass and FFMI are tape estimates/.test(norm(await page.textContent("#bmNote"))), "the estimate back");
      assert.equal((await readLS(page)).profile.sex, "male");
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
      for (const m of o.measurements) for (const k of Object.keys(m)) assert.ok(k === "date" || k === "updatedAt" || C.ALL_MEAS.some(x => x[0] === k), `measurement key ${k}`);
      assert.deepEqual(o.measurements.map(m => m.neck), [38.2, 38.6], "neck is exported");
      assert.equal(o.version, "1.1.0");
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
      const keys = await page.evaluate(async () => ({names: await caches.keys(), urls: (await (await caches.open("coach-v1.1.0")).keys()).map(r => r.url)}));
      assert.deepEqual(keys.names, ["coach-v1.1.0"]);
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

    await check("offline: a reload still renders the measurement map, and tapping a site still charts it", async () => {
      await ctx.setOffline(true);
      try {
        await reload(page); await tab(page, "body");
        await page.waitForSelector(".bm .bm-fig");
        const L = logicOf(await readLS(page));
        assert.deepEqual((await mapSites(page)).map(s => s[6]), L.bodyMap().sites.map(mapLabel));
        assert.equal(await page.getAttribute("#bm-neck", "aria-label"), "Neck, 38.6 cm, up 0.4 since start");
        const box = await page.$eval(".bm-fig", f => { const r = f.getBoundingClientRect(); return [r.width, r.height]; });
        assert.ok(box[0] > 100 && box[1] > 300, `figure ${box}`);
        assert.match(norm(await page.textContent("#bmNote")), /^Body fat, lean mass and FFMI are tape estimates/);
        assert.equal(await page.evaluate(() => document.fonts.check("600 20px 'Barlow Condensed'") && document.fonts.check("500 12px Barlow")), true, "the map's fonts offline");
        await page.click("#bm-neck");
        await until(async () => (await page.inputValue("#measKey")) === "neck", "the neck chart offline");
        await page.selectOption("#measKey", "waist");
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

    await check("neck survives export -> import -> export, and the second phone's map shows it", async () => {
      const ls = await readLS(page);
      assert.deepEqual(ls.measurements.map(m => [m.date, m.neck]), [["2026-11-30", 38.2], [TODAY, 38.6]], "imported");
      const ex = await exportBackup(page, false);
      assert.equal(ex.json.format, 1);
      assert.deepEqual(ex.json.measurements.map(m => [m.date, m.neck]), [["2026-11-30", 38.2], [TODAY, 38.6]], "exported again");
      await tab(page, "body");
      assert.equal(await page.getAttribute("#bm-neck", "aria-label"), "Neck, 38.6 cm, up 0.4 since start");
      assert.deepEqual((await mapSites(page)).map(s => s[6]), logicOf(ls).bodyMap().sites.map(mapLabel));
      await tab(page, "today");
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

    await check("Merge kept neck from the file next to the old backup's tape; Replace with a file that has neck restores it exactly", async () => {
      let ls = await readLS(page);
      assert.deepEqual(ls.measurements.map(m => [m.date, m.neck, m.chest]), [["2026-10-05", undefined, 95], ["2026-11-30", 38.2, undefined], [TODAY, 38.6, undefined]], "the old backup's date has no neck");
      await tab(page, "body");
      assert.equal(await page.getAttribute("#bm-neck", "aria-label"), "Neck, 38.6 cm, up 0.4 since start");
      assert.equal(await page.getAttribute("#bm-chest", "aria-label"), "Chest, 95.0 cm", "chest only in the old backup");
      await importBuffer(page, "a.json", shared.exportA.text); await page.waitForSelector("#imReplace");
      await page.click("#imReplace"); await page.waitForSelector("text=Replace all data?"); await page.click("#cfOk");
      await toast(page, /^Backup restored/);
      ls = await readLS(page);
      assert.deepEqual(ls.measurements, C.replaceData(C.parseBackup(shared.exportA.text).data).meas);
      assert.deepEqual(ls.measurements.map(m => [m.date, m.neck]), [["2026-11-30", 38.2], [TODAY, 38.6]]);
      await until(async () => (await page.getAttribute("#bm-chest", "aria-label")) === "Chest, not measured yet", "the map after Replace");
      assert.equal(await page.getAttribute("#bm-neck", "aria-label"), "Neck, 38.6 cm, up 0.4 since start");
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

  // ======================================================================== M: the measurement map (body diagram), synthetic data
  {
    const {ctx, page} = await phone({label: "M map"});
    await open(page);
    await seed(page, mapSeed());
    await tab(page, "body");

    await check("map: in the measurements panel after the size signal and before the chart, with its header", async () => {
      await page.waitForSelector(".bm");
      const order = await page.evaluate(() => {
        const bm = document.querySelector(".bm"), panel = bm.closest(".panel");
        const sig = [...panel.querySelectorAll("p")].find(p => /^Size signal:/.test(p.textContent.trim()));
        const lbl = panel.querySelector('label[for="measKey"]'), chart = panel.querySelector("#measKey ~ div .chart");
        const before = (a, b) => !!(a && b) && !!(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
        return {inPanel: !!sig && !!lbl && !!chart, sigBefore: before(sig, bm), beforePicker: before(bm, lbl), beforeChart: before(bm, chart), label: bm.getAttribute("aria-label"), count: document.querySelectorAll(".bm").length};
      });
      assert.deepEqual(order, {inPanel: true, sigBefore: true, beforePicker: true, beforeChart: true, label: "Measurement map", count: 1});
      const head = await page.$$eval(".bm-head > *", els => els.map(e => { const r = e.getBoundingClientRect(); return [e.textContent.trim(), Math.round(r.left), Math.round(r.right)]; }));
      assert.deepEqual(head.map(h => h[0]), ["Latest, cm", "+ change since start"]);
      const map = await page.$eval(".bmap", e => { const r = e.getBoundingClientRect(); return [Math.round(r.left), Math.round(r.right)]; });
      assert.ok(head[0][1] <= map[0] + 1 && head[1][2] >= map[1] - 1, `header spans the map: ${JSON.stringify(head)} vs ${map}`);
    });

    await check("map: latest values, changes since start, L/R lines, nipples and estimates from seeded data", async () => {
      const want = [
        // id, element, name, big number, change, small line, accessible name, pressed (Arm flexed is the default chart)
        ["neck", "button button", "Neck", "38.1", "±0.0", null, "Neck, 38.1 cm, no change since start", "false"],
        ["shoulders", "button button", "Shoulders", "112.0", null, null, "Shoulders, 112.0 cm", "false"],
        ["chest", "button button", "Chest", "96.6", "+1.6", "Nipples 20.3 +0.2", "Chest, 96.6 cm, up 1.6 since start", "false"],
        ["armFlex", "button button", "Arm flexed", "33.9", "+0.8", "L 33.9 · R —", "Arm flexed, 33.9 cm, up 0.8 since start", "true"],
        ["armRel", "button button", "Arm relaxed", "30.8", "+0.6", "L 30.6 · R 30.9", "Arm relaxed, 30.8 cm, up 0.6 since start", "false"],
        ["waist", "button button", "Waist", "86.4", "−2.5", null, "Waist, 86.4 cm, down 2.5 since start", "false"],
        ["thigh", "button button", "Thigh", "55.9", "+0.5", "L 55.9 · R —", "Thigh, 55.9 cm, up 0.5 since start", "false"],
        ["calf", "button button", "Calf", "36.0", "−0.1", "L 35.9 · R 36.1", "Calf, 36.0 cm, down 0.1 since start", "false"]];
      assert.deepEqual(await mapSites(page), want);
      // the same as the logic says for what the page stored
      const L = logicOf(await readLS(page)), bm = L.bodyMap();
      assert.deepEqual(want.map(w => w[6]), bm.sites.map(mapLabel));
      // body fat 17.5 % (86.36 / 38.1 / 177.8), lean mass from Nov 20's 160 lb (the closest weigh-in on or before Dec 7), FFMI;
      // changes against Nov 2 (19.4 %, 158 lb)
      assert.deepEqual(await mapEst(page), [["Body fat, est.", "17.5%", "−1.9"], ["Lean mass, lb", "132.0", "+4.7"], ["FFMI", "18.9", "+0.6"]]);
      assert.equal(norm(await page.textContent("#bmNote")), "Body fat, lean mass and FFMI are tape estimates (US Navy method, from neck, waist and your 5′10″). Trust the trend more than one reading.");
      // growth sites' changes in the accent colour, neutral ones (neck, waist, nipples, body fat) muted
      const colours = await page.evaluate(() => {
        const probe = v => { const s = document.createElement("span"); s.style.color = `var(${v})`; document.querySelector(".bm").appendChild(s); const c = getComputedStyle(s).color; s.remove(); return c; };
        const accent = probe("--accent"), steel = probe("--steel");
        const of = sel => { const c = getComputedStyle(document.querySelector(sel)).color; return c === accent ? "accent" : c === steel ? "muted" : c; };
        return {neck: of("#bm-neck .bm-val .bm-chg"), chest: of("#bm-chest .bm-val .bm-chg"), nipples: of("#bm-chest .bm-sub .bm-chg"), armFlex: of("#bm-armFlex .bm-chg"), armRel: of("#bm-armRel .bm-chg"),
          waist: of("#bm-waist .bm-chg"), thigh: of("#bm-thigh .bm-chg"), calf: of("#bm-calf .bm-chg"), bf: of(".bm-est div:nth-child(1) .bm-chg"), lean: of(".bm-est div:nth-child(2) .bm-chg"), ffmi: of(".bm-est div:nth-child(3) .bm-chg"), legend: of(".bm-legend")};
      });
      assert.deepEqual(colours, {neck: "muted", chest: "accent", nipples: "muted", armFlex: "accent", armRel: "accent", waist: "muted", thigh: "accent", calf: "accent", bf: "muted", lean: "accent", ffmi: "accent", legend: "accent"});
      // the app's fonts: Barlow for words, Barlow Condensed for the big numbers (both loaded, not a fallback)
      const fonts = await page.evaluate(() => { const f = sel => { const c = getComputedStyle(document.querySelector(sel)); return [c.fontFamily.split(",")[0].replace(/"/g, "").trim(), c.fontWeight]; };
        return {name: f("#bm-neck .bm-name"), value: f("#bm-neck .bm-val b"), change: f("#bm-neck .bm-chg"), est: f(".bm-est dd b"), note: f("#bmNote"),
          loaded: document.fonts.check("600 20px 'Barlow Condensed'") && document.fonts.check("500 12px Barlow") && document.fonts.check("600 12px Barlow")}; });
      assert.deepEqual(fonts, {name: ["Barlow", "500"], value: ["Barlow Condensed", "600"], change: ["Barlow", "600"], est: ["Barlow Condensed", "600"], note: ["Barlow", "400"], loaded: true});
    });

    await check("map: figure is an image with a summary; bands per site (neutral ones dashed), nipple markers, decorative leader lines", async () => {
      const fig = await page.evaluate(() => {
        const svg = document.querySelector(".bm .bm-fig"), cs = el => getComputedStyle(el);
        const bands = [...svg.querySelectorAll(".bm-band")];
        const probe = document.createElement("span"); probe.style.color = "var(--accent)"; document.body.appendChild(probe); const accent = getComputedStyle(probe).color; probe.remove();
        return {tag: svg.tagName.toLowerCase(), role: svg.getAttribute("role"), label: svg.getAttribute("aria-label"), body: svg.querySelectorAll("path.bm-body, ellipse.bm-body").length,
          bands: bands.length, dashed: bands.filter(b => cs(b).strokeDasharray !== "none").length, accent: bands.filter(b => cs(b).stroke === accent).length,
          nipples: svg.querySelectorAll(".bm-nip").length, leads: svg.querySelectorAll(".bm-lead").length, dots: svg.querySelectorAll(".bm-dot").length,
          hiddenLeads: [...svg.querySelectorAll(".bm-lead, .bm-dot")].every(l => l.closest('[aria-hidden="true"]')),
          transform: svg.querySelector(".bm-body").parentElement.getAttribute("transform")};
      });
      assert.deepEqual(fig, {tag: "svg", role: "img", label: "Front view of the body with 8 tape sites, 8 measured. Arm flexed is selected.", body: 2,
        bands: 10, dashed: 2, accent: 8, nipples: 2, leads: 8, dots: 8, hiddenLeads: true, transform: "translate(91 16) scale(0.88)"});
      // the accessibility tree: one image and one button per site with the spec's names, no stray graphics
      assert.equal(await page.getByRole("img", {name: /^Front view of the body/}).count(), 1);
      for (const name of ["Neck, 38.1 cm, no change since start", "Arm flexed, 33.9 cm, up 0.8 since start", "Waist, 86.4 cm, down 2.5 since start", "Shoulders, 112.0 cm"])
        assert.equal(await page.getByRole("button", {name, exact: true}).count(), 1, name);
      const tree = await page.locator(".bm").ariaSnapshot();
      assert.equal((tree.match(/- button "/g) || []).length, 8, tree);
      assert.doesNotMatch(tree, /line|circle|path/i);
      // pairs and chest describe the small line for screen readers
      const desc = await page.$$eval(".bm-site[aria-describedby]", bs => bs.map(b => [b.id, document.getElementById(b.getAttribute("aria-describedby")).textContent]));
      assert.deepEqual(desc, [["bm-chest", "Nipple to nipple 20.3 cm, up 0.2 since start."], ["bm-armFlex", "Left 33.9 cm, right not measured."], ["bm-armRel", "Left 30.6 cm, right 30.9 cm."],
        ["bm-thigh", "Left 55.9 cm, right not measured."], ["bm-calf", "Left 35.9 cm, right 36.1 cm."]]);
      // no hard-coded colours that would break dark mode: not in the map's markup, not in its CSS rules
      const literal = /#[0-9a-f]{3,8}\b|\b(rgba?|hsla?)\(/i;
      const hard = await page.evaluate(src => {
        const re = new RegExp(src, "i"), out = [];
        for (const el of document.querySelectorAll(".bm, .bm *")) for (const a of ["fill", "stroke", "color", "style", "stop-color"]){ const v = el.getAttribute(a); if (v && re.test(v)) out.push(`${el.tagName} ${a}="${v}"`); }
        const walk = rules => { for (const r of rules){ if (r.cssRules) walk(r.cssRules); if (r.selectorText && /\.bm|#bm/.test(r.selectorText) && re.test(r.style.cssText)) out.push(`${r.selectorText} { ${r.style.cssText} }`); } };
        for (const s of document.styleSheets){ try { walk(s.cssRules); } catch (_){} }
        return out;
      }, literal.source);
      assert.deepEqual(hard, []);
    });

    await check("map: tapping a site selects it in the chart picker and re-charts (pairs chart the left side); keyboard works too", async () => {
      const chartLabel = () => page.$eval("#main #measKey ~ div .chart svg", s => s.getAttribute("aria-label"));
      for (const [id, key, label] of [["thigh", "thighL", "Thigh L"], ["neck", "neck", "Neck"], ["chest", "chest", "Chest"], ["armRel", "armRelL", "Arm relaxed L"], ["shoulders", "shoulders", "Shoulders"], ["calf", "calfL", "Calf L"], ["waist", "waist", "Waist"], ["armFlex", "armFlexL", "Arm flexed L"]]){
        await page.click(`#bm-${id}`);
        await until(async () => (await page.inputValue("#measKey")) === key, `${id} charts ${key}`);
        await until(async () => (await chartLabel()) === `${label} change over time`, `${label} chart`);
        assert.deepEqual(await pressedSites(page), [id]);
        assert.equal(await page.getAttribute(`#bm-${id}`, "data-meas"), key);
        assert.match(await mainText(page), new RegExp(`History: ${label} on each date \\(4 dates\\)`));
        assert.equal(await page.evaluate(() => document.activeElement && document.activeElement.id), `bm-${id}`, "focus stays on the tapped site");
        assert.match(await page.getAttribute(".bm-fig", "aria-label"), new RegExp(`${label.replace(/ L$/, "")} is selected\\.$`));
      }
      // the selected site looks different (tinted, accent bar), and its band, line and dot are drawn heavier
      const look = await page.evaluate(() => { const s = id => { const c = getComputedStyle(document.getElementById("bm-" + id)); return [c.backgroundColor, c.boxShadow]; };
        return {on: s("armFlex"), off: s("waist"), bands: document.querySelectorAll(".bm-band.on").length, leads: document.querySelectorAll(".bm-lead.on").length}; });
      assert.notEqual(look.on[0], look.off[0], "selected background");
      assert.ok(look.on[1] !== "none" && look.off[1] === "none", `selected bar: ${look.on[1]}`);
      assert.deepEqual([look.bands, look.leads], [1, 1]);
      // picking in the chart picker selects the site: the other side of a pair, and nipples under Chest
      for (const [key, id] of [["calfR", "calf"], ["nipple", "chest"], ["armFlexR", "armFlex"], ["neck", "neck"]]){
        await page.selectOption("#measKey", key);
        await until(async () => JSON.stringify(await pressedSites(page)) === JSON.stringify([id]), `${key} selects ${id}`);
      }
      // keyboard: Tab to a site, Enter and Space select it, and the focus ring shows
      await page.focus("#bm-shoulders"); await page.keyboard.press("Shift+Tab"); await page.keyboard.press("Tab");
      assert.equal(await page.evaluate(() => document.activeElement.id), "bm-shoulders");
      const ring = await page.$eval("#bm-shoulders", b => { const c = getComputedStyle(b); return [b.matches(":focus-visible"), c.outlineStyle, parseFloat(c.outlineWidth)]; });
      assert.ok(ring[0] && ring[1] !== "none" && ring[2] >= 2, `focus ring ${ring}`);
      await page.keyboard.press("Enter");
      await until(async () => (await page.inputValue("#measKey")) === "shoulders", "Enter selects");
      assert.equal(await page.evaluate(() => document.activeElement.id), "bm-shoulders");
      await page.focus("#bm-waist"); await page.keyboard.press("Space");
      await until(async () => (await page.inputValue("#measKey")) === "waist", "Space selects");
      // the choice is remembered over a reload, like the picker's
      await reload(page); await tab(page, "body");
      assert.deepEqual([await page.inputValue("#measKey"), await pressedSites(page)], ["waist", ["waist"]]);
      await page.click("#bm-armFlex"); await until(async () => (await page.inputValue("#measKey")) === "armFlexL", "back to arm flexed");
    });

    await check("map: text contrast at least 4.5:1 and tape bands at least 3:1, in light and dark, selected site included", async () => {
      const low = [];
      for (const th of ["light", "dark"]){
        await setTheme(page, th);
        for (const sel of ["armFlex", "neck"]){                        // a growth site and a neutral site selected
          await page.click(`#bm-${sel}`); await until(async () => JSON.stringify(await pressedSites(page)) === JSON.stringify([sel]), `${sel} selected`);
          for (const r of await mapContrast(page)) if (r.r < r.need) low.push(`${th}, ${sel} selected: ${r.cls} "${r.text}" ${r.r.toFixed(2)} < ${r.need}`);
        }
      }
      // the system dark theme too (no manual choice)
      await setTheme(page, null); await page.emulateMedia({colorScheme: "dark"});
      for (const r of await mapContrast(page)) if (r.r < r.need) low.push(`system dark: ${r.cls} "${r.text}" ${r.r.toFixed(2)} < ${r.need}`);
      const dark = await page.evaluate(() => getComputedStyle(document.querySelector(".bm-body")).fill);
      await page.emulateMedia({colorScheme: "light"});
      const light = await page.evaluate(() => getComputedStyle(document.querySelector(".bm-body")).fill);
      assert.notEqual(dark, light, "the figure follows the theme (no hard-coded colour)");
      await page.click("#bm-armFlex"); await until(async () => (await page.inputValue("#measKey")) === "armFlexL", "arm flexed");
      assert.deepEqual(low, []);
    });

    await check("map: estimate messages instead of numbers (sex not set, female, no height, no neck, neck not under waist)", async () => {
      const cases = [
        ["sex not set", {profile: {...MAP_PROFILE, sex: null}}, "Set your sex in Settings for a body-fat estimate."],
        ["female", {profile: {...MAP_PROFILE, sex: "female"}}, "The tape estimate here uses the men's formula. For women it also needs hips, which Coach doesn't track yet."],
        ["no height", {profile: {...MAP_PROFILE, heightCm: null}}, "Add your height in Settings for a body-fat estimate."],
        ["no neck", {measurements: MAP_MEAS.map(m => { const x = {...m}; delete x.neck; return x; })}, "Add neck and waist for a body-fat estimate."],
        ["neck and waist on different dates", {measurements: [{date: "2026-12-01", neck: 38.1, updatedAt: 1}, {date: "2026-12-07", waist: 86.4, updatedAt: 1}]}, "Add neck and waist for a body-fat estimate."],
        ["waist not bigger than neck", {measurements: [...MAP_MEAS, {date: "2026-12-10", neck: 40, waist: 39.5, updatedAt: 1}]}, "Check neck and waist."],
        ["below 2 %", {measurements: [{date: "2026-12-10", neck: 40, waist: 70, updatedAt: 1}]}, "Check neck and waist."]];
      for (const [what, over, msg] of cases){
        await seed(page, mapSeed(over)); await tab(page, "body"); await page.waitForSelector(".bm");
        assert.equal(norm(await page.textContent("#bmNote")).replace(/[’‘]/g, "'"), msg, what);
        assert.deepEqual((await mapEst(page)).map(r => r.slice(1)), [["—", null], ["—", null], ["—", null]], what);
        hasNot(await page.textContent(".bm"), "tape estimates (US Navy");
      }
      await seed(page, mapSeed()); await tab(page, "body");
      assert.deepEqual((await mapEst(page)).map(r => r[1]), ["17.5%", "132.0", "18.9"]);
    });

    await check("map: with no measurements the figure still shows, every site reads '—', and one line says what to do", async () => {
      await seed(page, mapSeed({measurements: []}));
      await tab(page, "body");
      await page.waitForSelector(".bm");
      const sites = await mapSites(page);
      assert.deepEqual(sites.map(s => [s[0], s[3], s[4], s[5], s[6]]), C.MAP_SITES.map(s => [s.id, "—", null, null, `${s.label}, not measured yet`]));
      assert.equal(norm(await page.textContent("#bmNote")), "Add your first measurements below to fill in the map.");
      assert.deepEqual((await mapEst(page)).map(r => r.slice(1)), [["—", null], ["—", null], ["—", null]]);
      assert.equal(await page.$$eval(".bm .bm-chg", c => c.length), 0);
      const box = await page.$eval(".bm-fig", f => { const r = f.getBoundingClientRect(); return [r.width, r.height]; });
      assert.ok(box[0] > 100 && box[1] > 300 && await page.isVisible(".bm-fig"), `figure ${box}`);
      assert.match(await page.getAttribute(".bm-fig", "aria-label"), /none measured yet/);
      assert.equal(await page.$("#measKey"), null, "no chart picker yet");
      hasNot(await mainText(page), "Size signal");
      assert.equal(await page.$$eval(".panel .bm", b => b.length), 1, "the map has its own panel");
      // the only text in the map besides the labels is that line (no estimate message as well)
      assert.equal(await page.$$eval(".bm p", ps => ps.length), 1);
      // no chart to pick for yet: no site is a pressed toggle or drawn as selected, and tapping one goes to its field in the form
      assert.deepEqual(await page.$$eval(".bm .bm-site", bs => bs.filter(b => b.hasAttribute("aria-pressed")).map(b => b.id)), []);
      assert.equal(await page.$$eval(".bm .on", els => els.length), 0, "no band, line or dot drawn as selected");
      assert.doesNotMatch(await page.getAttribute(".bm-fig", "aria-label"), /selected/);
      assert.doesNotMatch(await page.locator(".bm").ariaSnapshot(), /pressed/);
      for (const [id, field] of [["thigh", "m-thighL"], ["chest", "m-chest"], ["neck", "m-neck"]]){
        await page.click(`#bm-${id}`);
        await until(async () => (await page.evaluate(() => document.activeElement && document.activeElement.id)) === field, `${id} goes to ${field}`);
        assert.equal(await page.$eval(`#${field}`, el => { const r = el.getBoundingClientRect(); return r.top >= 0 && r.bottom <= innerHeight; }), true, `${field} is in view`);
        assert.deepEqual(await pressedSites(page), [], "still nothing pressed");
      }
      // the first measurements fill it in
      await page.fill("#m-neck", "38.1"); await page.fill("#m-waist", "86.4"); await page.fill("#m-chest", "99"); await page.click("#mSave"); await toast(page, /Measurements saved/);
      await until(async () => (await page.getAttribute("#bm-neck", "aria-label")) === "Neck, 38.1 cm", "neck on the map");
      assert.equal(await page.inputValue("#measKey"), "neck", "the site picked before is charted");
      assert.equal(await page.getAttribute("#bm-chest", "aria-label"), "Chest, 99.0 cm");
      // 86.4 / 38.1 / 177.8 cm: 17.55 %; Dec 12's 161 lb is the closest weigh-in on or before today: 132.75 lb lean, FFMI 19.05
      assert.deepEqual((await mapEst(page)).map(r => r[1]), ["17.5%", "132.8", "19.0"]);
      assert.match(norm(await page.textContent("#bmNote")), /^Body fat, lean mass and FFMI are tape estimates/);
    });

    await check("map layout: no overlaps, inside the panel, 44 px targets, 11 px text, leader lines on their bands, no horizontal scroll at 320, 360, 375, 390, 414, 430 and 568x320, light and dark", async () => {
      const problems = []; let stackedAt = [];
      for (const [name, over] of [["data", {}], ["wide", {measurements: MAP_WIDE, bodyweight: [{date: "2026-09-01", lb: 199.8, updatedAt: 1}, {date: "2026-12-07", lb: 245.6, updatedAt: 1}]}], ["empty", {measurements: []}]]){
        await page.setViewportSize({width: 390, height: 844});
        await seed(page, mapSeed(over)); await tab(page, "body"); await page.waitForSelector(".bm");
        for (const th of ["light", "dark"]){
          await setTheme(page, th);
          for (const [w, h] of MAP_SIZES){
            await page.setViewportSize({width: w, height: h}); await settle(page);
            const where = `${name} ${th} ${w}x${h}`;
            const r = await mapLayout(page);
            if (r.stacked) stackedAt.push(w);
            problems.push(...r.issues.map(x => `${where}: ${x}`));
            problems.push(...(await overflow(page)).map(x => `${where}: horizontal overflow ${x}`));
            if (!r.stacked && th === "light" && name !== "empty") problems.push(...(await mapLeads(page)).map(x => `${where}: ${x}`));
            if (th === "light" && name !== "empty") problems.push(...(await mapShift(page)).map(x => `${where}: ${x}`));
          }
        }
      }
      await setTheme(page, null); await page.setViewportSize({width: 390, height: 844});
      assert.deepEqual(problems, []);
      assert.deepEqual([...new Set(stackedAt)], [320], "only 320 px is too narrow for the side columns");
    });

    await check("map with a reader's text spacing (WCAG 1.4.12): labels move down instead of overlapping, nothing spills or leaves the panel, leader lines still reach their labels", async () => {
      const problems = []; const grew = [];
      for (const [name, over] of [["data", {}], ["wide", {measurements: MAP_WIDE}]]){
        await page.setViewportSize({width: 390, height: 844});
        await seed(page, mapSeed(over)); await tab(page, "body"); await page.waitForSelector(".bm");
        // without the override the map keeps the design's size and the figure its canvas
        assert.deepEqual(await page.evaluate(() => [document.querySelector(".bmap").getBoundingClientRect().height, document.querySelector(".bm-fig").getAttribute("viewBox")]), [372, "102 0 156 372"], name);
        await page.addStyleTag({content: TEXT_SPACING});
        for (const [w, h] of MAP_SIZES){
          await page.setViewportSize({width: w, height: h}); await settle(page);
          const where = `${name} spaced ${w}x${h}`;
          const r = await mapLayout(page, {spaced: true});
          problems.push(...r.issues.map(x => `${where}: ${x}`));
          problems.push(...(await overflow(page)).map(x => `${where}: horizontal overflow ${x}`));
          if (!r.stacked){
            problems.push(...(await mapLeads(page)).map(x => `${where}: ${x}`));
            if (await page.$eval(".bmap", m => m.getBoundingClientRect().height) > 372) grew.push(w);
          }
        }
      }
      await page.setViewportSize({width: 390, height: 844}); await seed(page, mapSeed()); await tab(page, "body");
      assert.deepEqual(problems, []);
      assert.ok(grew.length, "the map grows to fit the bigger text");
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
      assert.deepEqual((await page.evaluate(() => caches.keys())).sort(), ["coach-v0.9.0", "coach-v1.1.0"], "our old cache removed, the other copy's kept");
      assert.deepEqual(await page.evaluate(async () => (await (await caches.open("coach-v0.9.0")).keys()).map(r => new URL(r.url).pathname).sort()),
        ["/coach-test/js/app.js", "/other/coach/index.html"]);
      assert.equal(await page.$("#updateToast"), null);
      assert.deepEqual((await readLS(page)).bodyweight.map(b => b.lb), [150], "data kept through the update");
    } finally { await ctx.close(); }
  });

  // The real thing: Coach 1.0.0 from git history installed on its own origin, then 1.1.0 published to the same origin.
  const v100 = releaseFromGit("1.0.0");
  if (!v100) console.log("SKIP  update from the real 1.0.0: needs git and the 1.0.0 commit in the history");
  else await check(`update: an installed 1.0.0 (git ${v100.commit}) shows 'Update ready', moves to 1.1.0 and keeps every piece of data`, async () => {
    const srv = await swappableServer(v100.site);
    const {ctx, page} = await phone({label: "U 1.0.0", origin: srv.origin});
    try {
      const base = srv.origin + "/";
      await open(page, base);
      await page.evaluate(() => navigator.serviceWorker.ready);
      await reload(page);
      await until(() => page.evaluate(() => !!navigator.serviceWorker.controller), "1.0.0's service worker in control", 10000);
      assert.deepEqual(await page.evaluate(() => caches.keys()), ["coach-v1.0.0"]);
      assert.equal(await page.evaluate(() => window.CoachLogic.VERSION), "1.0.0");
      // data made with 1.0.0 itself: profile, a weigh-in, two measurement dates, a workout, a photo
      await page.click("#obFresh"); await toast(page, /All set/);
      await page.fill("#qbw", "160"); await page.click("#qbwForm button[type=submit]"); await toast(page, /Bodyweight saved/);
      await openSettings(page);
      has(await page.textContent(".sheet"), "Coach v1.0.0");
      await page.fill("#sHeight", "177.8"); await page.selectOption("#sSex", "male"); await page.click("#sSave"); await toast(page, /Settings saved/); await closeSheet(page);
      await tab(page, "body");
      assert.equal(await page.$(".bm"), null, "1.0.0 has no map");
      assert.equal(await page.$("#m-neck"), null, "1.0.0 has no neck");
      await page.fill("#m-armFlexL", "33"); await page.fill("#m-waist", "86.4"); await setDateInput(page, "#mDate", "2026-11-30"); await page.click("#mSave"); await toast(page, /Measurements saved/);
      await page.fill("#m-armFlexL", "33.6"); await page.fill("#m-armFlexR", "33.4"); await page.fill("#m-waist", "86.8"); await setDateInput(page, "#mDate", TODAY); await page.click("#mSave"); await toast(page, /Measurements saved/);
      await page.setInputFiles("#phFile", {name: "front.png", mimeType: "image/png", buffer: await pngBuffer(page, 300, 400, 200)}); await toast(page, /Photo saved/);
      await tab(page, "train"); await logSet(page, "Dumbbell bench press", 30, 8); await page.click("#restSkip");
      const before = await rawLS(page), photos = await photosIn(page);
      assert.ok(Object.keys(before).filter(k => k.startsWith("coach.v1.")).length >= 5, Object.keys(before).join(", "));
      assert.equal(photos.length, 1);
      // publish 1.1.0 to the same origin; the open 1.0.0 page finds the new worker
      srv.root = ROOT;
      await page.evaluate(async () => { const reg = await navigator.serviceWorker.getRegistration(); await reg.update(); });
      await page.waitForSelector("#updateToast", {timeout: 15000});
      assert.equal(norm(await page.textContent("#updateToast")), "Update ready. Tap to reload.");
      await Promise.all([page.waitForEvent("load", {timeout: 15000}), page.click("#updateToast")]);
      await page.waitForSelector("#main .panel");
      assert.equal(await page.evaluate(() => window.CoachLogic.VERSION), "1.1.0");
      assert.deepEqual(await page.evaluate(() => caches.keys()), ["coach-v1.1.0"], "1.0.0's cache removed");
      assert.equal(await page.evaluate(async () => (await (await caches.open("coach-v1.1.0")).match("js/logic.js")).text()).then(t => /const VERSION = "1\.1\.0"/.test(t)), true, "the new cache holds the new files, not HTTP-cached old ones");
      assert.deepEqual(await rawLS(page), before, "every stored byte kept");
      assert.deepEqual(await photosIn(page), photos, "photos kept");
      await openSettings(page); has(await page.textContent(".sheet"), "Coach v1.1.0"); await closeSheet(page);
      await tab(page, "body");
      assert.deepEqual((await mapSites(page)).map(s => s[6]), ["Neck, not measured yet", "Shoulders, not measured yet", "Chest, not measured yet", "Arm flexed, 33.5 cm, up 0.5 since start",
        "Arm relaxed, not measured yet", "Waist, 86.8 cm, up 0.4 since start", "Thigh, not measured yet", "Calf, not measured yet"]);
      assert.equal(norm(await page.textContent("#bmNote")), "Add neck and waist for a body-fat estimate.");
      assert.ok(await page.$("#m-neck"), "neck in the form now");
      // offline after the update
      await ctx.setOffline(true);
      try {
        await reload(page); await tab(page, "body");
        assert.equal(await page.evaluate(() => window.CoachLogic.VERSION), "1.1.0");
        assert.equal(await page.getAttribute("#bm-armFlex", "aria-label"), "Arm flexed, 33.5 cm, up 0.5 since start");
        await until(() => page.$$eval("#main .photo-grid img", imgs => imgs.length === 1 && imgs[0].complete && imgs[0].naturalWidth > 0), "photo offline");
      } finally { await ctx.setOffline(false); }
    } finally {
      await ctx.close();
      await new Promise(r => srv.server.close(r));
      fs.rmSync(v100.dir, {recursive: true, force: true});
    }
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
        // the map renders and agrees with the logic (compared here, never printed)
        await tab(page, "body"); await page.waitForSelector(".bm .bm-fig");
        const bm = logicOf(ls).bodyMap();
        const labels = (await mapSites(page)).map(s => s[6]);
        assert.equal(labels.length, 8, "8 sites on the map");
        assert.ok(labels.every((l, i) => l === mapLabel(bm.sites[i])), "the map's labels match the logic (values not printed)");
        assert.deepEqual(await mapLayout(page).then(r => r.issues.length), 0, "map layout problems (count only)");
        console.log(`      map: ${bm.measured} of 8 sites measured`);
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
