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
