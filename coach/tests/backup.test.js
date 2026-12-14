// Unit tests for backup parsing, merging and exporting (pure functions in js/logic.js).
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const C = require("../js/logic.js");

const FIXTURE = fs.readFileSync(path.join(__dirname, "fixtures", "sample-backup.json"), "utf8");

test("parses the sample backup, skipping damaged entries and unknown keys", () => {
  const r = C.parseBackup(FIXTURE);
  assert.equal(r.ok, true);
  assert.equal(r.counts.sessions, 3);
  assert.equal(r.counts.sets, 9);
  assert.equal(r.counts.bodyweight, 3);
  assert.equal(r.counts.measurements, 1);
  assert.equal(r.counts.food, 2);
  assert.equal(r.counts.photos, 0);
  assert.equal(r.counts.profile, true);
  assert.equal(r.counts.targets, 1);
  assert.equal(r.skipped.sessions, 1);
  assert.equal(r.data.profile.unknownProfileKey, undefined);
  assert.equal(r.data.profile.stepLb, 5);
  assert.equal(r.data.food.find(f => f.date === "2026-10-19").protein, null);
  const s = r.data.sessions["2026-10-12_push-a"];
  assert.deepEqual(s.entries[0].sets[0], {w: 35, r: 8, t: 1791800000000});
  assert.equal(s.updatedAt, 1791900000000);
});

test("tolerates missing arrays and fields", () => {
  const r = C.parseBackup({app: "coach", format: 1, bodyweight: [{date: "2026-01-01", lb: 150}]});
  assert.equal(r.ok, true);
  assert.equal(r.counts.sessions, 0);
  assert.equal(r.data.profile, null);
  const r2 = C.parseBackup({app: "coach", profile: {mode: "cut"}});
  assert.equal(r2.ok, true);
  assert.equal(r2.data.profile.mode, "cut");
});

test("rejects anything that is not a Coach backup, with a clear message", () => {
  const cases = [
    ["not json", /isn’t valid JSON/],
    ["[1,2,3]", /isn’t a Coach backup/],
    [JSON.stringify({app: "other", format: 1}), /doesn’t say it came from Coach/],
    [JSON.stringify({format: 1, sessions: []}), /doesn’t say it came from Coach/],
    [JSON.stringify({app: "coach", format: 2}), /newer version/],
    [JSON.stringify({app: "coach", format: "x"}), /unknown format/],
    [JSON.stringify({app: "coach", format: 1, sessions: "nope"}), /isn’t a list/],
    [JSON.stringify({app: "coach", format: 1, profile: [1]}), /profile isn’t readable/],
    [JSON.stringify({app: "coach", format: 1}), /no data/],
  ];
  for (const [input, re] of cases){ const r = C.parseBackup(input); assert.equal(r.ok, false, input); assert.match(r.error, re, input); }
});

test("accepts photos only as image data URLs with an id", () => {
  const r = C.parseBackup({app: "coach", format: 1, photos: [
    {id: "p1", date: "2026-10-05", mime: "image/jpeg", dataUrl: "data:image/jpeg;base64,/9j/AA==", note: "front"},
    {id: "p2", date: "2026-10-05", mime: "image/jpeg", dataUrl: "https://example.com/x.jpg"},
    {date: "2026-10-05", mime: "image/jpeg", dataUrl: "data:image/jpeg;base64,/9j/AA=="},
  ]});
  assert.equal(r.ok, true);
  assert.equal(r.counts.photos, 1);
  assert.equal(r.skipped.photos, 2);
  assert.equal(r.data.photos[0].note, "front");
});

test("merge: union by id/date, newer updatedAt wins, profile fields only when present", () => {
  const cur = {
    profile: {startWeightLb: 150, heightCm: 172, mode: "bulk", targets: {"Dumbbell fly": {w: 12.5, why: "old", date: "2026-10-01"}, "Hammer curl": {w: 20, why: "mine", date: "2026-10-30"}}},
    sessions: {
      "2026-10-12_push-a": {date: "2026-10-12", workout: "Push A", entries: [{ex: "Dumbbell bench press", sets: [{w: 40, r: 8}]}], updatedAt: 1791999999999},
      "2026-10-05_push-a": {date: "2026-10-05", workout: "Push A", entries: [{ex: "Dumbbell bench press", sets: [{w: 25, r: 8}]}], updatedAt: 1},
      "2026-10-26_legs-a": {date: "2026-10-26", workout: "Legs A", entries: [{ex: "Goblet squat", sets: [{w: 30, r: 10}]}]},
    },
    bw: [{date: "2026-10-12", lb: 158, updatedAt: 1791999999999}, {date: "2026-10-26", lb: 162}],
    meas: [], food: [{date: "2026-10-18", kcal: 1000}],
  };
  const inc = C.parseBackup(FIXTURE).data;
  const m = C.mergeData(cur, inc);
  // sessions: phone copy newer for 10-12 kept; fixture 10-05 has no updatedAt but phone has 1 -> phone kept
  assert.equal(m.sessions["2026-10-12_push-a"].entries[0].sets[0].w, 40);
  assert.equal(m.sessions["2026-10-05_push-a"].entries[0].sets[0].w, 25);
  assert.ok(m.sessions["2026-10-07_pull-a"]);        // added from file
  assert.ok(m.sessions["2026-10-26_legs-a"]);        // kept from phone
  assert.deepEqual(m.bw.map(x => [x.date, x.lb]), [["2026-10-05", 160], ["2026-10-12", 158], ["2026-10-19", 161.2], ["2026-10-26", 162]]);
  assert.equal(m.food.find(f => f.date === "2026-10-18").kcal, 1000);   // tie (no updatedAt) keeps phone
  // profile: present fields override, null heightCm in file does not wipe the phone's value
  assert.equal(m.profile.startWeightLb, 160);
  assert.equal(m.profile.heightCm, 172);
  assert.equal(m.profile.mode, "maintain");
  assert.equal(m.profile.targets["Dumbbell fly"].w, 15);     // newer date wins
  assert.equal(m.profile.targets["Hammer curl"].w, 20);      // kept
});

test("merge: an incoming record with a newer updatedAt replaces the phone copy", () => {
  const cur = {profile: null, sessions: {"2026-10-12_push-a": {date: "2026-10-12", workout: "Push A", entries: [{ex: "Dumbbell bench press", sets: [{w: 40, r: 8}]}], updatedAt: 5}}, bw: [], meas: [], food: []};
  const m = C.mergeData(cur, C.parseBackup(FIXTURE).data);
  assert.equal(m.sessions["2026-10-12_push-a"].entries[0].sets[0].w, 35);
});

test("replace uses only the file's data", () => {
  const r = C.replaceData(C.parseBackup(FIXTURE).data);
  assert.equal(Object.keys(r.sessions).length, 3);
  assert.equal(r.bw.length, 3);
  assert.equal(r.profile.startWeightLb, 160);
});

test("export round-trips through import", () => {
  const d = {profile: {mode: "cut"}, sessions: C.parseBackup(FIXTURE).data.sessions, bw: [{date: "2026-10-05", lb: 160, updatedAt: 3}], meas: [], food: []};
  const out = C.buildBackup(d, [], new Date(Date.UTC(2026, 9, 20)));
  assert.equal(out.app, "coach");
  assert.equal(out.format, 1);
  assert.equal(out.exportedAt, "2026-10-20T00:00:00.000Z");
  assert.equal(out.profile.mode, "cut");
  assert.equal(out.profile.startWeightLb, 110);               // full profile, defaults filled in
  assert.deepEqual(out.sessions.map(s => s.date), ["2026-10-05", "2026-10-07", "2026-10-12"]);
  const back = C.parseBackup(JSON.stringify(out));
  assert.equal(back.ok, true);
  assert.equal(back.counts.sessions, 3);
  assert.equal(back.data.bodyweight[0].updatedAt, 3);
});

test("merge: measurements on the same date merge field by field (newer record wins per field)", () => {
  const cur = {profile: null, sessions: {}, bw: [], food: [],
    meas: [{date: "2026-12-14", chest: 99, waist: 80, updatedAt: 1000}, {date: "2026-12-01", waist: 79}]};
  const inc = C.parseBackup({app: "coach", format: 1, measurements: [
    {date: "2026-12-14", armFlexL: 33, waist: 81, updatedAt: 2000}, {date: "2026-12-01", waist: 78.5, chest: 98}]}, {today: "2026-12-14"}).data;
  const m = C.mergeData(cur, inc).meas;
  assert.deepEqual(m, [
    {date: "2026-12-01", waist: 79, chest: 98},                                   // tie (no updatedAt): the phone's waist stays
    {date: "2026-12-14", chest: 99, waist: 81, armFlexL: 33, updatedAt: 2000}]);   // the file is newer: its waist wins, chest kept
  // bodyweight and food still replace whole records (a single value per date)
  const m2 = C.mergeData({profile: null, sessions: {}, meas: [], bw: [{date: "2026-12-14", lb: 150, updatedAt: 1}], food: [{date: "2026-12-14", kcal: 2000, protein: 120, updatedAt: 1}]},
    C.parseBackup({app: "coach", format: 1, bodyweight: [{date: "2026-12-14", lb: 151, updatedAt: 2}], food: [{date: "2026-12-14", kcal: 2100, updatedAt: 2}]}, {today: "2026-12-14"}).data);
  assert.deepEqual(m2.bw, [{date: "2026-12-14", lb: 151, updatedAt: 2}]);
  assert.deepEqual(m2.food, [{date: "2026-12-14", kcal: 2100, protein: null, updatedAt: 2}]);
});

test("import skips impossible dates and dates more than a day ahead; exportedAt must be an ISO time", () => {
  const r = C.parseBackup(JSON.stringify({app: "coach", format: 1, exportedAt: "<img src=x>",
    sessions: [{date: "2026-12-07", workout: "Push A", entries: [{ex: "Dumbbell bench press", sets: [{w: 40, r: 8}, {w: 40, r: 8}]}]},
      {date: "2026-13-45", workout: "Push A", entries: [{ex: "Dumbbell bench press", sets: [{w: 5, r: 2}]}]},
      {date: "2026-02-30", workout: "Pull A", entries: [{ex: "Hammer curl", sets: [{w: 5, r: 2}]}]},
      {date: "2026-12-16", workout: "Legs A", entries: [{ex: "Goblet squat", sets: [{w: 5, r: 2}]}]}],
    bodyweight: [{date: "2026-12-01", lb: 150}, {date: "2099-01-01", lb: 300}, {date: "2026-12-15", lb: 151}],
    food: [{date: "2027-01-05", kcal: 2500}], measurements: [{date: "2026-11-31", waist: 80}],
    photos: [{id: "p1", date: "2030-01-01", mime: "image/jpeg", dataUrl: "data:image/jpeg;base64,/9j/AA=="}],
    profile: {startDate: "2026-02-30", fullStart: "2027-01-04", targets: {"Hammer curl": {w: 20, why: "x", date: "2099-01-01"}}}}), {today: "2026-12-14"});
  assert.equal(r.ok, true);
  assert.deepEqual(Object.keys(r.data.sessions), ["2026-12-07_push-a"]);
  assert.deepEqual(r.data.bodyweight.map(b => b.date), ["2026-12-01", "2026-12-15"]);      // tomorrow is fine (time zones)
  assert.deepEqual(r.skipped, {sessions: 3, bodyweight: 1, measurements: 1, food: 1, photos: 1});
  assert.equal(r.exportedAt, null);
  assert.equal(r.data.profile.startDate, undefined);
  assert.equal(r.data.profile.fullStart, "2027-01-04");                                      // a planned future start is fine
  assert.equal(r.data.profile.targets["Hammer curl"].date, "0000-00-00");                    // a far-future target can't pin itself
  const L = C.makeLogic(C.replaceData(r.data), {today: "2026-12-14"});
  assert.equal(L.currentBW(), 151);
  assert.equal(C.parseBackup({app: "coach", bodyweight: [{date: "2026-12-01", lb: 150}], exportedAt: "2026-12-13T08:00:00.000Z"}).exportedAt, "2026-12-13T08:00:00.000Z");
});

test("photos with damaged base64 are skipped as damaged, valid ones (padded or not) are kept", () => {
  const good = "data:image/jpeg;base64,/9j/4AAQSkZJRg==";
  const r = C.parseBackup({app: "coach", format: 1, photos: [
    {id: "ok1", date: "2026-12-01", mime: "image/jpeg", dataUrl: good},
    {id: "ok2", date: "2026-12-01", mime: "image/jpeg", dataUrl: "data:image/jpeg;base64,/9j/4AAQ\nSkZJRg"},
    {id: "bad1", date: "2026-12-01", mime: "image/jpeg", dataUrl: "data:image/jpeg;base64,@@@@not-base64@@@@"},
    {id: "bad2", date: "2026-12-01", mime: "image/jpeg", dataUrl: "data:image/jpeg;base64,"},
    {id: "bad3", date: "2026-12-01", mime: "image/jpeg", dataUrl: "data:image/jpeg;base64,abcde"}]}, {today: "2026-12-14"});
  assert.deepEqual(r.data.photos.map(p => p.id), ["ok1", "ok2"]);
  assert.equal(r.skipped.photos, 3);
  for (const [s, ok] of [["QQ==", true], ["QQ", true], ["QUJD", true], ["Q", false], ["QQ===", false], ["Q-Q=", false], ["", false]]) assert.equal(C.isBase64(s), ok, s);
  // whatever isBase64 accepts, atob accepts too
  for (const s of ["QQ", "QUI", "Q U J D", "QUJD\n"]) assert.ok(C.isBase64(s) && typeof atob(s) === "string");
});

// ---------------------------------------------------------------------------
// 1.1.0: neck in backups. Synthetic data only.
// ---------------------------------------------------------------------------
const TODAY = "2026-12-14";
const noNeck = arr => arr.map(m => { const x = {...m}; delete x.neck; return x; });

test("neck: export -> import keeps it (format stays 1), and Replace restores it exactly", () => {
  const meas = [{date: "2026-11-30", neck: 38.1, waist: 86.4, armFlexL: 33, updatedAt: 5}, {date: "2026-12-14", neck: 38.4, updatedAt: 6}, {date: "2026-12-07", chest: 99}];
  const out = C.buildBackup({profile: {heightCm: 177.8, sex: "male"}, sessions: {}, bw: [], meas, food: []}, [], new Date(Date.UTC(2026, 11, 14)));
  assert.equal(out.format, 1);
  assert.equal(out.version, "1.1.0");
  assert.deepEqual(out.measurements.map(m => [m.date, m.neck]), [["2026-11-30", 38.1], ["2026-12-07", undefined], ["2026-12-14", 38.4]]);
  const back = C.parseBackup(JSON.stringify(out), {today: TODAY});
  assert.equal(back.ok, true);
  assert.equal(back.counts.measurements, 3);
  assert.deepEqual(Object.values(back.skipped), [0, 0, 0, 0, 0]);
  const replaced = C.replaceData(back.data);
  assert.deepEqual(replaced.meas.slice().sort((a, b) => a.date < b.date ? -1 : 1), meas.slice().sort((a, b) => a.date < b.date ? -1 : 1));
  // and the map reads it back
  const bm = C.makeLogic(replaced, {today: TODAY}).bodyMap();
  assert.deepEqual([bm.sites[0].id, bm.sites[0].value, bm.sites[0].change], ["neck", 38.4, 0.3]);
  // a date with only neck on it is a valid measurement record
  assert.deepEqual(C.parseBackup({app: "coach", format: 1, measurements: [{date: "2026-12-01", neck: 37}]}, {today: TODAY}).data.measurements, [{date: "2026-12-01", neck: 37}]);
});

test("neck: Merge keeps it, field by field, and the newer record wins where both have neck", () => {
  const inc = C.parseBackup({app: "coach", format: 1, measurements: [
    {date: "2026-12-01", neck: 38, updatedAt: 2000},                          // phone has chest on this date
    {date: "2026-12-07", neck: 39, waist: 85, updatedAt: 1000},               // phone's neck is newer
    {date: "2026-12-10", neck: 38.6}]}, {today: TODAY}).data;               // new date
  const cur = {profile: null, sessions: {}, bw: [], food: [], meas: [{date: "2026-12-01", chest: 99, updatedAt: 1500}, {date: "2026-12-07", neck: 38.2, updatedAt: 3000}]};
  const m = C.mergeData(cur, inc).meas;
  assert.deepEqual(m, [
    {date: "2026-12-01", chest: 99, neck: 38, updatedAt: 2000},
    {date: "2026-12-07", neck: 38.2, waist: 85, updatedAt: 3000},
    {date: "2026-12-10", neck: 38.6}]);
  // merging into an empty phone, then exporting, gives the same neck values back
  const again = C.parseBackup(JSON.stringify(C.buildBackup(C.mergeData({profile: null, sessions: {}, bw: [], meas: [], food: []}, inc), [])), {today: TODAY});
  assert.deepEqual(again.data.measurements.map(x => [x.date, x.neck]), [["2026-12-01", 38], ["2026-12-07", 39], ["2026-12-10", 38.6]]);
});

test("neck: damaged neck values are dropped like any other measurement", () => {
  const r = C.parseBackup({app: "coach", format: 1, measurements: [
    {date: "2026-12-01", neck: 0, waist: 80}, {date: "2026-12-02", neck: -38, waist: 80}, {date: "2026-12-03", neck: "abc", waist: 80},
    {date: "2026-12-04", neck: 1000, waist: 80}, {date: "2026-12-05", neck: true, waist: 80}, {date: "2026-12-06", neck: null},
    {date: "2026-12-07", neck: "38.5"}]}, {today: TODAY});
  assert.deepEqual(r.data.measurements.map(m => [m.date, m.neck]), [["2026-12-01", undefined], ["2026-12-02", undefined], ["2026-12-03", undefined],
    ["2026-12-04", undefined], ["2026-12-05", undefined], ["2026-12-07", 38.5]]);
  assert.equal(r.skipped.measurements, 1, "a record with nothing but a bad neck is skipped");
});

test("an old backup without neck imports as before (sample fixture)", () => {
  const r = C.parseBackup(FIXTURE);
  assert.deepEqual(r.data.measurements, [{date: "2026-10-05", armFlexL: 33.5, armFlexR: 33.8, waist: 80, chest: 95}]);
  assert.ok(!("neck" in r.data.measurements[0]));
  const L = C.makeLogic(C.replaceData(r.data), {today: TODAY});
  assert.equal(L.bodyMap().sites.find(s => s.id === "neck").value, null);
  assert.equal(L.bodyEstimate().reason, "sex");
});

// The real 1.0.0 parser from git history (or COACH_V100_LOGIC), to check that backups import exactly as they did in 1.0.0.
function loadV100(){
  const vm = require("node:vm");
  let src = null;
  if (process.env.COACH_V100_LOGIC) src = fs.readFileSync(process.env.COACH_V100_LOGIC, "utf8");
  else {
    try {
      const {execFileSync} = require("node:child_process");
      const git = (...a) => execFileSync("git", a, {cwd: path.join(__dirname, ".."), encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], maxBuffer: 1 << 26});
      for (const h of git("log", "--format=%H", "--", "js/logic.js").split("\n").filter(Boolean)){
        const s = git("show", `${h}:./js/logic.js`);
        if (s.includes('const VERSION = "1.0.0"')){ src = s; break; }
      }
    } catch (_){}
  }
  if (!src) return null;
  const box = {module: {exports: {}}};
  vm.runInNewContext(src, box, {filename: "logic-1.0.0.js"});
  return box.module.exports;
}
const V100 = loadV100();
const v100Opts = {skip: V100 ? false : "needs git history with Coach 1.0.0 (or COACH_V100_LOGIC=path/to/1.0.0/logic.js)"};
const plain = v => structuredClone(v);   // a main-realm copy of a result from the 1.0.0 sandbox

function rngB(seed){ return () => { seed |= 0; seed = seed + 0x6D2B79F5 | 0; let t = Math.imul(seed ^ seed >>> 15, 1 | seed); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; }
/** A random old-style (1.0.0) backup: MEAS keys only, with duplicates, damaged values and unknown keys. */
function oldBackup(R){
  const pick = a => a[Math.floor(R() * a.length)], int = (a, b) => a + Math.floor(R() * (b - a + 1));
  const day = () => C.addDays("2026-09-01", int(0, 110));
  const val = () => pick([Math.round((20 + R() * 90) * 10) / 10, Math.round((20 + R() * 90) * 10) / 10, 0, -5, "33.5", "", null, true, 5000]);
  const measurements = Array.from({length: int(0, 8)}, () => { const m = {date: R() < 0.05 ? "2026-02-30" : day()};
    for (const [k] of C.MEAS) if (R() < 0.6) m[k] = val(); if (R() < 0.1) m.hips = 95; if (R() < 0.4) m.updatedAt = int(1, 9); return m; });
  const bodyweight = Array.from({length: int(0, 5)}, () => ({date: day(), lb: pick([150, 151.2, 0, "152"]), ...(R() < 0.5 ? {updatedAt: int(1, 9)} : {})}));
  const food = Array.from({length: int(0, 4)}, () => ({date: day(), kcal: pick([2400, 0, "2600"]), protein: pick([140, null, -1])}));
  const sessions = Array.from({length: int(0, 3)}, () => ({date: day(), workout: pick(C.WORKOUTS), entries: [{ex: "Hammer curl", sets: [{w: 15, r: int(0, 12)}]}], ...(R() < 0.5 ? {updatedAt: int(1, 9)} : {})}));
  const profile = R() < 0.7 ? {heightCm: pick([null, 175, "180", 0]), sex: pick([null, "male", "female", "x"]), startWeightLb: pick([150, 0]), targets: R() < 0.5 ? {"Hammer curl": {w: 20, date: day()}} : {}} : undefined;
  return {app: "coach", format: 1, exportedAt: "2026-12-13T08:00:00.000Z", profile, sessions, bodyweight, measurements, food};
}

test("old backups import exactly as in Coach 1.0.0 (parse, Merge, Replace, export)", v100Opts, (t) => {
  assert.equal(V100.VERSION, "1.0.0");
  const cases = [JSON.parse(FIXTURE)];
  const R = rngB(20261214);
  for (let i = 0; i < 300; i++) cases.push(oldBackup(R));
  let measured = 0;
  for (const [i, b] of cases.entries()){
    const text = JSON.stringify(b);
    const now = plain(V100.parseBackup(text, {today: TODAY})), mine = C.parseBackup(text, {today: TODAY});
    assert.deepEqual(mine, now, `backup ${i}: parse differs from 1.0.0`);
    if (!mine.ok) continue;
    measured += mine.counts.measurements;
    const cur = C.parseBackup(JSON.stringify(oldBackup(R)), {today: TODAY});
    const curData = cur.ok ? C.replaceData(cur.data) : {profile: null, sessions: {}, bw: [], meas: [], food: []};
    assert.deepEqual(C.mergeData(curData, mine.data), plain(V100.mergeData(curData, mine.data)), `backup ${i}: merge differs`);
    assert.deepEqual(C.replaceData(mine.data), plain(V100.replaceData(mine.data)), `backup ${i}: replace differs`);
    const at = new Date(Date.UTC(2026, 11, 14));
    const a = C.buildBackup(C.replaceData(mine.data), [], at), z = plain(V100.buildBackup(C.replaceData(mine.data), [], at));
    assert.deepEqual({...a, version: null}, {...z, version: null}, `backup ${i}: export differs`);
  }
  assert.ok(measured > 300, `only ${measured} measurement records compared`);
  // A 1.1.0 backup with neck differs from what 1.0.0 reads only by neck (1.0.0 drops it).
  const withNeck = {app: "coach", format: 1, measurements: [{date: "2026-12-01", neck: 38, waist: 80}, {date: "2026-12-02", neck: 38.2}, {date: "2026-12-03", chest: 99}]};
  const mine = C.parseBackup(withNeck, {today: TODAY}), old = plain(V100.parseBackup(withNeck, {today: TODAY}));
  assert.deepEqual(noNeck(mine.data.measurements.filter(m => Object.keys(m).some(k => k !== "date" && k !== "neck"))), old.data.measurements);
  assert.equal(mine.counts.measurements, 3); assert.equal(old.counts.measurements, 2);
  t.diagnostic(`${cases.length} old-style backups (${measured} measurement records) parse, merge, replace and export as in 1.0.0`);
});
