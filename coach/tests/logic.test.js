// Unit tests for js/logic.js. Run: node --test tests/logic.test.js   (Node 18+, no dependencies)
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const C = require("../js/logic.js");

const empty = () => ({profile: null, sessions: {}, bw: [], meas: [], food: []});
const sess = (date, workout, entries, updatedAt) => ({date, workout, entries, ...(updatedAt ? {updatedAt} : {})});
const withSessions = (list, profile) => { const st = empty(); st.profile = profile || null; for (const s of list) st.sessions[C.sessionId(s.date, s.workout)] = s; return st; };

test("exports for browser and Node", () => {
  assert.equal(typeof globalThis.CoachLogic, "object");
  assert.equal(C.VERSION, "1.0.0");
  assert.deepEqual(C.WORKOUTS, ["Push A", "Pull A", "Legs A", "Push B", "Pull B", "Legs B"]);
  assert.equal(C.MEAS.length, 12);
  assert.equal(C.DEFAULT_PROFILE.startWeightLb, 110);
  assert.equal(C.ACT.moderate.f, 1.6);
  assert.equal(C.EX_INFO["Pull-ups"].bw, true);
  assert.equal(C.EX_INFO["Goblet squat"].one, true);
  assert.equal(C.EX_INFO["Goblet squat"].group, "legs");
});

test("default profile with no data: 1760 maintenance, 2060 target, 99 g protein", () => {
  const n = C.makeLogic(empty(), {today: "2026-12-13"}).nutrition();
  assert.equal(n.maint, 1760);
  assert.equal(n.target, 2060);
  assert.equal(n.protein, 99);
  assert.equal(n.mode, "bulk");
  assert.deepEqual(n.goalRate, [0.5, 1.0]);
  assert.equal(n.rate, null);
  assert.equal(n.adjust, null);
  assert.match(n.method, /^Rough estimate from bodyweight/);
});

test("planFor: ease-in Mon/Wed/Fri rotation, then the weekly plan", () => {
  const L = C.makeLogic(empty(), {today: "2026-12-13"});
  assert.equal(L.planFor("2026-11-03"), null);           // before startDate
  assert.equal(L.planFor("2026-11-04"), "Push A");       // Wed
  assert.equal(L.planFor("2026-11-05"), null);           // Thu
  assert.equal(L.planFor("2026-11-06"), "Pull A");       // Fri
  assert.equal(L.planFor("2026-11-07"), null);           // Sat
  assert.equal(L.planFor("2026-11-09"), "Legs A");       // Mon
  assert.equal(L.planFor("2026-11-11"), "Push A");
  assert.equal(L.planFor("2026-11-13"), "Pull A");
  const week = ["2026-11-16", "2026-11-17", "2026-11-18", "2026-11-19", "2026-11-20", "2026-11-21", "2026-11-22"].map(L.planFor);
  assert.deepEqual(week, ["Push A", "Pull A", "Legs A", null, "Push B", "Pull B", "Legs B"]);
  assert.deepEqual(L.nextPlanned("2026-11-18"), {date: "2026-11-20", workout: "Push B"});
  assert.deepEqual(L.nextPlanned("2026-11-04"), {date: "2026-11-06", workout: "Pull A"});
});

test("planFor follows custom program dates", () => {
  const L = C.makeLogic({...empty(), profile: {startDate: "2027-01-04", fullStart: "2027-01-18"}}, {today: "2027-01-01"});
  assert.equal(L.planFor("2027-01-03"), null);
  assert.equal(L.planFor("2027-01-04"), "Push A");   // Mon
  assert.equal(L.planFor("2027-01-06"), "Pull A");   // Wed
  assert.equal(L.planFor("2027-01-08"), "Legs A");   // Fri
  assert.equal(L.planFor("2027-01-11"), "Push A");
  assert.equal(L.planFor("2027-01-18"), "Push A");   // full plan Monday
  assert.equal(L.planFor("2027-01-21"), null);       // Thursday rest
});

test("slug, sessionId, e1rm, setsText, fmtRest", () => {
  assert.equal(C.slug("Push A"), "push-a");
  assert.equal(C.slug("Overhead dumbbell triceps extension"), "overhead-dumbbell-triceps-extension");
  assert.equal(C.sessionId("2026-11-20", "Push B"), "2026-11-20_push-b");
  assert.ok(Math.abs(C.e1rm(30, 10) - 40) < 1e-9);
  assert.equal(C.setsText([{w: 20, r: 10}, {w: 20, r: 9}, {w: 22.5, r: 8}, {w: 0, r: 12}]), "20 lb × 10, 9; 22.5 lb × 8; BW × 12");
  assert.equal(C.fmtRest(150), "2:30 min");
  assert.equal(C.fmtRest(60), "1 min");
  assert.equal(C.fmtRest(45), "45 sec");
});

test("exHistory and isPR", () => {
  const st = withSessions([
    sess("2026-11-16", "Push A", [{ex: "Dumbbell bench press", sets: [{w: 20, r: 10}, {w: 20, r: 8}]}]),
    sess("2026-11-23", "Push A", [{ex: "Dumbbell bench press", sets: [{w: 20, r: 9}]}]),
    sess("2026-11-30", "Push A", [{ex: "Dumbbell bench press", sets: [{w: 22.5, r: 10}, {w: 0, r: 0}]}]),
  ]);
  const L = C.makeLogic(st, {today: "2026-12-01"});
  const h = L.exHistory("Dumbbell bench press");
  assert.equal(h.length, 3);
  assert.equal(h[0].topW, 20);
  assert.ok(Math.abs(h[0].bestVal - C.e1rm(20, 10)) < 1e-9);
  assert.equal(h[2].sets.length, 1);                   // 0-rep set dropped
  assert.equal(L.isPR("Dumbbell bench press", "2026-11-16"), false);   // first session never a PR
  assert.equal(L.isPR("Dumbbell bench press", "2026-11-23"), false);
  assert.equal(L.isPR("Dumbbell bench press", "2026-11-30"), true);
  const prs = L.recentPRs(30, "2026-12-01");
  assert.equal(prs.length, 1);
  assert.equal(prs[0].date, "2026-11-30");
});

test("suggestion: first time, up, down, stay", () => {
  const ex = "Dumbbell bench press";   // 4 x 6-10
  const L0 = C.makeLogic(empty(), {today: "2026-12-01"});
  assert.deepEqual(L0.suggestion(ex, C.EX_INFO[ex]), {w: null, why: "First time: pick a weight that leaves 3–4 reps in the tank.", src: "start"});
  const up = C.makeLogic(withSessions([sess("2026-11-30", "Push A", [{ex, sets: [{w: 25, r: 10}, {w: 25, r: 10}, {w: 25, r: 11}, {w: 25, r: 10}]}])]), {today: "2026-12-01"});
  assert.deepEqual(up.suggestion(ex, C.EX_INFO[ex]), {w: 27.5, why: "Hit 10+ on every set at 25 lb. Go up.", src: "calc", up: true});
  const down = C.makeLogic(withSessions([sess("2026-11-30", "Push A", [{ex, sets: [{w: 25, r: 5}, {w: 25, r: 4}, {w: 25, r: 7}]}])]), {today: "2026-12-01"});
  assert.deepEqual(down.suggestion(ex, C.EX_INFO[ex]), {w: 22.5, why: "25 lb was under 6 reps. Drop a little and own the range.", src: "calc", down: true});
  const stay = C.makeLogic(withSessions([sess("2026-11-30", "Push A", [{ex, sets: [{w: 25, r: 9}, {w: 25, r: 8}]}])]), {today: "2026-12-01"});
  assert.deepEqual(stay.suggestion(ex, C.EX_INFO[ex]), {w: 25, why: "Stay at 25 lb and add a rep to each set.", src: "calc"});
  // custom step and the drop floor of one step
  const tiny = C.makeLogic(withSessions([sess("2026-11-30", "Push A", [{ex, sets: [{w: 5, r: 3}, {w: 5, r: 3}]}])], {stepLb: 5}), {today: "2026-12-01"});
  assert.equal(tiny.suggestion(ex, C.EX_INFO[ex]).w, 5);
  // going up needs at least min(planned sets, logged sets) sets at the top weight, all at the top of the range
  const mixed = C.makeLogic(withSessions([sess("2026-11-30", "Push A", [{ex, sets: [{w: 20, r: 4}, {w: 25, r: 10}, {w: 25, r: 10}]}])]), {today: "2026-12-01"});
  assert.equal(mixed.suggestion(ex, C.EX_INFO[ex]).w, 25);
  const enough = C.makeLogic(withSessions([sess("2026-11-30", "Push A", [{ex, sets: [{w: 20, r: 4}, {w: 25, r: 10}, {w: 25, r: 10}, {w: 25, r: 10}, {w: 25, r: 10}]}])]), {today: "2026-12-01"});
  assert.equal(enough.suggestion(ex, C.EX_INFO[ex]).w, 27.5);
});

test("suggestion: bodyweight rules", () => {
  const ex = "Pull-ups";   // 4 x 3-10
  const L0 = C.makeLogic(empty(), {today: "2026-12-01"});
  assert.deepEqual(L0.suggestion(ex, C.EX_INFO[ex]), {w: 0, why: "Bodyweight. Aim for 3–10 reps per set.", src: "start", bw: true});
  const top = C.makeLogic(withSessions([sess("2026-11-30", "Pull A", [{ex, sets: [{w: 0, r: 10}, {w: 0, r: 11}]}])]), {today: "2026-12-01"});
  assert.deepEqual(top.suggestion(ex, C.EX_INFO[ex]), {w: 0, why: "You hit 10+ on every set. Slow the lowering to 4 seconds or hold a dumbbell.", src: "calc", bw: true});
  const beat = C.makeLogic(withSessions([sess("2026-11-30", "Pull A", [{ex, sets: [{w: 0, r: 5}, {w: 0, r: 4}]}])]), {today: "2026-12-01"});
  assert.deepEqual(beat.suggestion(ex, C.EX_INFO[ex]), {w: 0, why: "Last time best set was 5. Beat it by 1 rep.", src: "calc", bw: true});
});

test("suggestion: a saved target wins while its date >= last session date", () => {
  const ex = "Lateral raise";
  const sessions = [sess("2026-11-30", "Push A", [{ex, sets: [{w: 10, r: 12}]}])];
  const fresh = C.makeLogic(withSessions(sessions, {targets: {[ex]: {w: 12.5, why: "Set manually", date: "2026-11-30"}}}), {today: "2026-12-01"});
  assert.deepEqual(fresh.suggestion(ex, C.EX_INFO[ex]), {w: 12.5, why: "Set manually", src: "coach"});
  const stale = C.makeLogic(withSessions(sessions, {targets: {[ex]: {w: 12.5, why: "Set manually", date: "2026-11-29"}}}), {today: "2026-12-01"});
  assert.equal(stale.suggestion(ex, C.EX_INFO[ex]).src, "calc");
  const noWhy = C.makeLogic(withSessions([], {targets: {[ex]: {w: 8, date: "2026-11-01"}}}), {today: "2026-12-01"});
  assert.deepEqual(noWhy.suggestion(ex, C.EX_INFO[ex]), {w: 8, why: "Coach’s target", src: "coach"});
});

test("bwSorted, currentBW and bwRate (least squares, span >= 6 days)", () => {
  const st = empty();
  st.bw = [{date: "2026-11-10", lb: 150}, {date: "2026-11-05", lb: 149}];
  let L = C.makeLogic(st, {today: "2026-11-10"});
  assert.equal(L.currentBW(), 150);
  assert.equal(L.bwRate(), null);                      // span 5 days
  st.bw = [];
  for (let i = 0; i <= 14; i++) st.bw.push({date: C.addDays("2026-11-01", i), lb: 150 + i * 0.1});
  L = C.makeLogic(st, {today: "2026-11-15"});
  const r = L.bwRate(28);
  assert.ok(Math.abs(r.perWeek - 0.7) < 1e-9);
  assert.ok(Math.abs(r.perDay - 0.1) < 1e-9);
  assert.equal(r.span, 14);
  assert.equal(r.n, 15);
});

test("bwRate returns null for a short window", () => {
  const st = empty();
  for (let i = 0; i <= 14; i++) st.bw.push({date: C.addDays("2026-11-01", i), lb: 150});
  const L = C.makeLogic(st, {today: "2026-11-15"});
  assert.equal(L.bwRate(3), null);
  assert.equal(L.bwRate(28).perWeek, 0);
});

test("nutrition: Mifflin-St Jeor when height, age and sex are set", () => {
  const st = empty(); st.profile = {heightCm: 175, age: 30, sex: "male", activity: "moderate"}; st.bw = [{date: "2026-11-01", lb: 150}];
  const n = C.makeLogic(st, {today: "2026-11-02"}).nutrition();
  const kg = 150 / 2.2046; const maint = Math.round((10 * kg + 6.25 * 175 - 5 * 30 + 5) * 1.6 / 10) * 10;
  assert.equal(n.maint, maint);
  assert.equal(n.target, maint + 300);
  assert.equal(n.protein, 135);
  assert.equal(n.method, "Estimated from your height, age, weight and activity.");
  st.profile = {...st.profile, sex: "female", mode: "maintain", activity: "high"};
  const f = C.makeLogic(st, {today: "2026-11-02"}).nutrition();
  assert.equal(f.maint, Math.round((10 * kg + 6.25 * 175 - 5 * 30 - 161) * 1.75 / 10) * 10);
  assert.equal(f.target, f.maint);
  assert.deepEqual(f.goalRate, [-0.25, 0.25]);
});

test("nutrition: bodyweight multipliers, cut floor and protein", () => {
  const st = empty(); st.profile = {activity: "low", mode: "cut"};
  const n = C.makeLogic(st, {today: "2026-11-02"}).nutrition();
  assert.equal(n.maint, 1650);                          // 110 x 15
  assert.equal(n.target, 1320);                         // 1200 raised to the 12 kcal/lb floor
  assert.equal(n.protein, 110);                         // 1.0 g/lb on a cut
  assert.deepEqual(n.goalRate, [-1.0, -0.5]);
  st.profile = {activity: "high"};
  assert.equal(C.makeLogic(st, {today: "2026-11-02"}).nutrition().maint, 1870);   // 110 x 17
});

test("nutrition: adaptive maintenance from food logs and weight trend", () => {
  const st = empty();
  for (let i = 0; i <= 14; i++) st.bw.push({date: C.addDays("2026-11-01", i), lb: 150 + i * 0.1});
  for (let i = 0; i < 12; i++) st.food.push({date: C.addDays("2026-11-04", i), kcal: 2500, protein: 140});
  const n = C.makeLogic(st, {today: "2026-11-15"}).nutrition();
  assert.equal(n.maint, 2150);                          // 2500 - 0.1 * 3500
  assert.equal(n.target, 2450);
  assert.equal(n.method, "Learned from your last 12 days of food logs and your weight trend.");
  assert.equal(n.adjust, null);                         // +0.7 lb/week is inside the bulk goal
  // fewer than 10 logs: no adaptive estimate
  st.food = st.food.slice(0, 9);
  assert.match(C.makeLogic(st, {today: "2026-11-15"}).nutrition().method, /^Rough estimate/);
  // outside 1200..5000: rejected
  st.food = []; for (let i = 0; i < 12; i++) st.food.push({date: C.addDays("2026-11-04", i), kcal: 900});
  assert.match(C.makeLogic(st, {today: "2026-11-15"}).nutrition().method, /^Rough estimate/);
});

test("nutrition: adjust messages need a 14-day trend", () => {
  const mk = (slope, mode) => { const st = empty(); st.profile = {mode};
    for (let i = 0; i <= 14; i++) st.bw.push({date: C.addDays("2026-11-01", i), lb: 150 + i * slope});
    return C.makeLogic(st, {today: "2026-11-15"}).nutrition().adjust; };
  assert.equal(mk(0, "bulk"), "Gaining slower than planned. Add about 150 calories a day.");
  assert.equal(mk(0.3, "bulk"), "Gaining faster than planned. Take off about 150 calories a day to limit fat gain.");
  assert.equal(mk(0, "cut"), "Not losing yet. Take off about 150 calories a day.");
  assert.equal(mk(-0.3, "cut"), "Losing faster than planned. Add about 150 calories a day.");
  assert.equal(mk(0, "maintain"), null);
});

test("explicit: sizeSignal branches", () => {
  const sig = meas => C.makeLogic({...empty(), meas}, {today: "2026-12-02"}).sizeSignal();
  assert.equal(sig([]), null);
  assert.equal(sig([{date: "2026-11-01", armFlexL: 30}]), "Measure again in 2–4 weeks to see your first changes.");
  // arms +1, waist +1: average growth 1 > 0.2 and waist change <= growth
  assert.equal(sig([{date: "2026-11-01", armFlexL: 30, waist: 70}, {date: "2026-12-01", armFlexL: 31, waist: 71}]), "Muscles are growing faster than your waist. That’s what you want.");
  // growth exactly 0.2 is not "> 0.2"; waist +0.4 is not > 0.5
  assert.equal(sig([{date: "2026-11-01", armFlexL: 30, waist: 70}, {date: "2026-12-01", armFlexL: 30.2, waist: 70.4}]), "Changes are small so far. Keep training hard and eating to target.");
  // waist +0.55 (just over 0.5) beats arms +0.1
  assert.equal(sig([{date: "2026-11-01", armFlexL: 30, waist: 70}, {date: "2026-12-01", armFlexL: 30.1, waist: 70.55}]), "Waist is growing faster than your muscles. Ease calories back slightly.");
  // waist +1 beats arms +0.1
  assert.equal(sig([{date: "2026-11-01", armFlexL: 30, waist: 70}, {date: "2026-12-01", armFlexL: 30.1, waist: 71}]), "Waist is growing faster than your muscles. Ease calories back slightly.");
  // only first and latest count; non-growth sites (nipple, waist) are not in the growth average
  assert.equal(sig([{date: "2026-12-01", nipple: 30, chest: 90}, {date: "2026-11-01", nipple: 20, chest: 89}, {date: "2026-11-15", chest: 80}]), "Muscles are growing faster than your waist. That’s what you want.");
});

test("measSorted and sizeSignal", () => {
  const st = empty();
  st.meas = [{date: "2026-12-01", armFlexL: 31, waist: 70}, {date: "2026-11-01", armFlexL: 30, waist: 70}];
  const L = C.makeLogic(st, {today: "2026-12-02"});
  assert.deepEqual(L.measSorted().map(m => m.date), ["2026-11-01", "2026-12-01"]);
  assert.equal(L.sizeSignal(), "Muscles are growing faster than your waist. That’s what you want.");
});

test("lineChart output", () => {
  assert.equal(C.lineChart([{name: "a", color: "red", points: []}]), '<div class="empty">No data yet.</div>');
  assert.equal(C.lineChart([{points: []}], {empty: "Nothing <here>"}), '<div class="empty">Nothing &lt;here&gt;</div>');
  const svg = C.lineChart([{name: "W", color: "var(--body)", points: [{x: "2026-11-01", y: 150}, {x: "2026-11-08", y: 151}]}], {label: "Bodyweight"});
  assert.match(svg, /^<div class="chart"><svg viewBox="0 0 340 170" role="img" aria-label="Bodyweight">/);
  assert.equal((svg.match(/<circle /g) || []).length, 2);
  assert.equal((svg.match(/<polyline /g) || []).length, 1);
  assert.match(svg, />Nov 1</);
  assert.match(svg, />Nov 8</);
  const two = C.lineChart([{name: "A", color: "red", points: [{x: "2026-11-01", y: 1}]}, {name: "B", color: "blue", dash: true, points: [{x: "2026-11-01", y: 2}]}]);
  assert.match(two, /class="legend"/);
});

test("week summary, streak and last planned day", () => {
  // Week of Mon 2026-11-30 (full plan). Logged Mon, Tue, Wed; today Fri 12-04.
  const st = withSessions(["2026-11-30", "2026-12-01", "2026-12-02"].map((d, i) => sess(d, ["Push A", "Pull A", "Legs A"][i], [{ex: "Hammer curl", sets: [{w: 10, r: 10}]}])));
  const L = C.makeLogic(st, {today: "2026-12-04"});
  const w = L.weekSummary();
  assert.equal(w.start, "2026-11-30");
  assert.equal(w.planned, 6);
  assert.equal(w.done, 3);
  assert.equal(L.streak(), 3);                 // today (Fri) not logged yet does not break it; Thu is rest
  assert.deepEqual(L.lastPlannedBefore("2026-12-04"), {date: "2026-12-02", workout: "Legs A", logged: true});
  assert.equal(L.streak("2026-12-05"), 0);     // Fri 12-04 missed
});

test("reminderDue and tips use real data only", () => {
  const st = empty();
  const L = C.makeLogic(st, {today: "2026-12-04"});   // Friday: Push B planned
  assert.equal(L.reminderDue("16:59"), false);
  assert.equal(L.reminderDue("17:00"), true);
  st.sessions["2026-12-04_push-b"] = sess("2026-12-04", "Push B", [{ex: "Push-ups", sets: [{w: 0, r: 10}]}]);
  assert.equal(L.reminderDue("18:00"), false);
  const ids = L.tips({}).map(t => t.id);
  assert.ok(ids.includes("bw-none"));
  assert.ok(ids.includes("missed"));                  // Thu rest, Wed 12-02 Legs A not logged
  st.bw = [{date: "2026-11-20", lb: 150}];
  const t2 = L.tips({});
  assert.ok(t2.find(t => t.id === "bw-old").text.startsWith("Last bodyweight was 14 days ago"));
  st.bw = [{date: "2026-12-03", lb: 150}];
  assert.ok(!L.tips({}).some(t => t.id.startsWith("bw")));
  assert.ok(L.tips({now: Date.UTC(2026, 11, 4), lastBackupAt: null}).some(t => t.id === "backup-none"));
});

test("buildICS makes a calendar", () => {
  const ics = C.makeLogic(empty(), {today: "2026-12-04"}).buildICS("18:30", new Date(Date.UTC(2026, 11, 4)));
  assert.match(ics, /^BEGIN:VCALENDAR\r\n/);
  assert.match(ics, /SUMMARY:Push A workout/);
  assert.match(ics, /DTSTART:\d{8}T183000/);
  assert.match(ics, /RRULE:FREQ=WEEKLY;BYDAY=MO/);
  assert.match(ics, /END:VCALENDAR\r\n$/);
});

// ---------------------------------------------------------------------------
// More explicit values from the spec
// ---------------------------------------------------------------------------
test("explicit: Mifflin-St Jeor numbers (150 lb, 175 cm, 30 y, male, moderate)", () => {
  const st = empty(); st.profile = {heightCm: 175, age: 30, sex: "male", activity: "moderate"}; st.bw = [{date: "2026-11-01", lb: 150}];
  const n = C.makeLogic(st, {today: "2026-11-02"}).nutrition();
  // 10 x 68.04 kg + 6.25 x 175 - 5 x 30 + 5 = 1629.1, x 1.6 = 2606.6
  assert.deepEqual([n.maint, n.target, n.protein, n.lb], [2610, 2910, 135, 150]);
});

test("explicit: the 12 kcal/lb floor also applies to maintain and cut", () => {
  const st = empty(); st.profile = {mode: "maintain"};
  for (let i = 0; i <= 14; i++) st.bw.push({date: C.addDays("2026-11-01", i), lb: 150});
  for (let i = 0; i < 12; i++) st.food.push({date: C.addDays("2026-11-04", i), kcal: 1300});
  let n = C.makeLogic(st, {today: "2026-11-15"}).nutrition();
  assert.deepEqual([n.maint, n.target, n.protein], [1300, 1800, 135]);       // adaptive 1300 accepted (> 1200), floor 150 x 12
  st.profile.mode = "cut";
  n = C.makeLogic(st, {today: "2026-11-15"}).nutrition();
  assert.deepEqual([n.maint, n.target, n.protein], [1300, 1800, 150]);
  assert.equal(n.adjust, "Not losing yet. Take off about 150 calories a day.");
  // adaptive estimate at or below 1200 is rejected: back to 150 x 16
  st.food = st.food.map(f => ({...f, kcal: 1200}));
  n = C.makeLogic(st, {today: "2026-11-15"}).nutrition();
  assert.equal(n.maint, 2400);
  // food logs older than 21 days don't count
  st.food = []; for (let i = 0; i < 12; i++) st.food.push({date: C.addDays("2026-10-01", i), kcal: 2500});
  assert.equal(C.makeLogic(st, {today: "2026-11-15"}).nutrition().maint, 2400);
});

test("explicit: default profile in maintain and cut", () => {
  const n = mode => C.makeLogic({...empty(), profile: {mode}}, {today: "2026-12-13"}).nutrition();
  assert.deepEqual([n("maintain").maint, n("maintain").target, n("maintain").protein], [1760, 1760, 99]);
  assert.deepEqual([n("cut").maint, n("cut").target, n("cut").protein], [1760, 1320, 110]);   // 1310 raised to 110 x 12
});

test("explicit: planFor across weeks, including the ease-in rotation crossing weeks", () => {
  const L = C.makeLogic(empty(), {today: "2026-12-13"});
  const days = [];
  for (let d = "2026-11-02"; d <= "2026-11-29"; d = C.addDays(d, 1)) days.push(L.planFor(d) || "-");
  assert.deepEqual(days, [
    "-", "-", "Push A", "-", "Pull A", "-", "-",                               // Mon 11-02 .. Sun 11-08 (start Wed 11-04)
    "Legs A", "-", "Push A", "-", "Pull A", "-", "-",                          // ease-in week 2
    "Push A", "Pull A", "Legs A", "-", "Push B", "Pull B", "Legs B",           // full split from Mon 11-16
    "Push A", "Pull A", "Legs A", "-", "Push B", "Pull B", "Legs B"]);
  assert.deepEqual(L.nextPlanned("2026-11-13"), {date: "2026-11-16", workout: "Push A"});
  assert.deepEqual(L.nextPlanned("2026-11-19"), {date: "2026-11-20", workout: "Push B"});
  assert.equal(L.nextPlanned("2026-11-01").date, "2026-11-04");
});

test("explicit: e1rm, isPR with bodyweight reps", () => {
  assert.equal(C.e1rm(30, 0), 30);
  assert.equal(C.e1rm(0, 12), 0);
  assert.ok(Math.abs(C.e1rm(25, 8) - 31.666666666666668) < 1e-12);
  const ex = "Pull-ups";
  const st = withSessions([
    sess("2026-11-17", "Pull A", [{ex, sets: [{w: 0, r: 5}, {w: 0, r: 4}]}]),
    sess("2026-11-24", "Pull A", [{ex, sets: [{w: 0, r: 5}]}]),
    sess("2026-12-01", "Pull A", [{ex, sets: [{w: 0, r: 6}]}])]);
  const L = C.makeLogic(st, {today: "2026-12-02"});
  assert.deepEqual(L.exHistory(ex).map(h => [h.bw, h.bestVal]), [[true, 5], [true, 5], [true, 6]]);
  assert.deepEqual(["2026-11-17", "2026-11-24", "2026-12-01", "2026-12-02"].map(d => L.isPR(ex, d)), [false, false, true, false]);
});

test("explicit: setsText groups consecutive equal weights only", () => {
  assert.equal(C.setsText([{w: 20, r: 10}, {w: 22.5, r: 8}, {w: 20, r: 9}]), "20 lb × 10; 22.5 lb × 8; 20 lb × 9");
  assert.equal(C.setsText([{w: 0, r: 8}, {w: "", r: 7}, {w: null, r: 6}]), "BW × 8, 7, 6");
  assert.equal(C.setsText([{w: 12.25, r: 10}]), "12.3 lb × 10");
  assert.equal(C.setsText([]), "");
});

test("explicit: stale vs fresh target, and a target for a lift with no history", () => {
  const ex = "Dumbbell bench press";
  const hist = [sess("2026-11-30", "Push A", [{ex, sets: [{w: 25, r: 10}, {w: 25, r: 10}, {w: 25, r: 10}, {w: 25, r: 10}]}])];
  const at = date => C.makeLogic(withSessions(hist, {targets: {[ex]: {w: 30, why: "Set manually", date}}}), {today: "2026-12-07"}).suggestion(ex, C.PROGRAM["Push A"][0]);
  assert.deepEqual(at("2026-11-30"), {w: 30, why: "Set manually", src: "coach"});        // same day as the last session: target wins
  assert.deepEqual(at("2026-12-07"), {w: 30, why: "Set manually", src: "coach"});
  assert.deepEqual(at("2026-11-29"), {w: 27.5, why: "Hit 10+ on every set at 25 lb. Go up.", src: "calc", up: true});
  const none = C.makeLogic(withSessions([], {targets: {"Pull-ups": {w: 5, why: "Hold a dumbbell", date: "2026-11-01"}}}), {today: "2026-12-07"});
  assert.deepEqual(none.suggestion("Pull-ups", C.EX_INFO["Pull-ups"]), {w: 5, why: "Hold a dumbbell", src: "coach"});
});

test("tips: no 'missed session' tip before anything has been logged", () => {
  const st = empty();
  const L = C.makeLogic(st, {today: "2026-12-04"});                                  // Fri; Wed 12-02 Legs A planned
  assert.ok(!L.tips({}).some(t => t.id === "missed"), "a brand-new user hasn't missed anything");
  st.sessions["2026-11-30_push-a"] = sess("2026-11-30", "Push A", [{ex: "Lateral raise", sets: [{w: 10, r: 12}]}]);
  assert.ok(L.tips({}).some(t => t.id === "missed"), "after logging starts, a missed planned day is flagged");
});

// ---------------------------------------------------------------------------
// PARITY with the original artifact (runs only when COACH_ORIG points to its HTML file)
// ---------------------------------------------------------------------------
const ORIG = process.env.COACH_ORIG;
const parityOpts = {skip: ORIG ? false : "set COACH_ORIG to the original Coach HTML to run the parity test", timeout: 600000};

/** Evaluate the original's pure code in a vm sandbox and return its functions and state. */
function loadOriginal(file){
  const vm = require("node:vm");
  const html = require("node:fs").readFileSync(file, "utf8");
  const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m => m[1]);
  const src = scripts.find(s => s.includes("function suggestion(")) || "";
  if (!src) throw new Error("couldn't find the original's script");
  const cut = src.indexOf("// ---------- db ----------");
  if (cut < 0) throw new Error("couldn't find the end of the original's pure section");
  const pure = src.slice(0, cut);
  // Top-level functions from later in the script that only read S and call pure helpers.
  const lines = src.split("\n");
  const fn = name => {
    const i = lines.findIndex(l => l.startsWith(`function ${name}(`)); if (i < 0) throw new Error("missing " + name);
    if (/}\s*$/.test(lines[i]) && (lines[i].match(/{/g) || []).length === (lines[i].match(/}/g) || []).length) return lines[i];
    const j = lines.findIndex((l, k) => k > i && l === "}"); return lines.slice(i, j + 1).join("\n");
  };
  const later = ["getSession", "progressHTML", "bodyHTML", "fuelHTML", "buildICS"].map(fn).join("\n");
  const ctx = vm.createContext({console, localSess: {}, __NOW: 0});
  // A fixed "today": new Date() with no arguments (and Date.now) returns __NOW.
  vm.runInContext(`(() => { const R = Date; class FakeDate extends R { constructor(...a){ if (a.length) super(...a); else super(globalThis.__NOW); } static now(){ return globalThis.__NOW; } }
    globalThis.Date = FakeDate; })();`, ctx);
  vm.runInContext(pure + "\n" + later + `
    globalThis.__api = {S, P, planFor, nextPlanned, sessionsSorted, exHistory, suggestion, isPR, bwSorted, currentBW, bwRate, nutrition, measSorted,
      lineChart, setsText, e1rm, slug, sessionId, fmtRest, fmtW, fmtDate, fmtDay, round1, esc, addDays, daysBetween, todayStr, getSession,
      progressHTML, bodyHTML, fuelHTML, buildICS, GROUP, PROGRAM, WORKOUTS, EX_INFO, ALL_EX, WEEKDAY_PLAN, MEAS, DEFAULT_PROFILE, ACT};
    globalThis.__load = json => { const d = JSON.parse(json); S.profile = d.profile; S.sessions = d.sessions; S.bw = d.bw; S.meas = d.meas; S.food = d.food;
      S.progressEx = null; S.measKey = "armFlexL"; globalThis.__NOW = d.now; };`, ctx, {filename: "original.html"});
  return {api: ctx.__api, load: json => ctx.__load(json)};
}

/** Plain, realm-independent copy for comparison (keeps NaN, Infinity, -0 and undefined visible). */
function canon(v){
  if (typeof v === "number"){ if (Number.isNaN(v)) return "#NaN"; if (!Number.isFinite(v)) return v > 0 ? "#Inf" : "#-Inf"; if (Object.is(v, -0)) return "#-0"; return v; }
  if (v === undefined) return "#undefined";
  if (v === null || typeof v !== "object") return v;
  if (Array.isArray(v)) return Array.from(v, x => canon(x));   // Array.from: a main-realm array, even for sandbox arrays
  const o = {}; for (const k of Object.keys(v).sort()) o[k] = canon(v[k]); return o;
}

function rng(seed){ return () => { seed |= 0; seed = seed + 0x6D2B79F5 | 0; let t = Math.imul(seed ^ seed >>> 15, 1 | seed); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; }

/** One random but realistic dataset (JSON-safe), plus the "today" it is evaluated on. */
function makeFixture(R){
  const int = (a, b) => a + Math.floor(R() * (b - a + 1));
  const pick = a => a[Math.floor(R() * a.length)];
  const chance = p => R() < p;
  const r1 = x => Math.round(x * 10) / 10;
  const startDate = C.addDays("2026-03-01", int(0, 600));
  const fullStart = C.addDays(startDate, pick([0, 5, 7, 12, 14, 14, 21, 28, -4]));
  const today = C.addDays(startDate, pick([int(-10, 0), int(0, 14), int(0, 30), int(14, 120)]));
  let profile = null;
  if (!chance(0.12)){
    profile = {startDate, fullStart};
    if (chance(0.8)) profile.startWeightLb = pick([110, int(90, 260), r1(100 + R() * 120), "150"]);
    if (chance(0.85)) profile.mode = pick(["bulk", "maintain", "cut", "cut", "maintain", "bulky"]);
    if (chance(0.5)){ profile.heightCm = pick([int(140, 200), r1(150 + R() * 40), null]); profile.age = pick([int(16, 70), null, 0]); profile.sex = pick(["male", "female", null]); }
    if (chance(0.8)) profile.activity = pick(["low", "moderate", "high", "extreme"]);
    if (chance(0.7)) profile.stepLb = pick([2.5, 5, 1.25, 0, "2.5", 10]);
    if (chance(0.1)) profile.reminderTime = "06:45";
  }
  const exNames = [...C.ALL_EX, "Farmer carry"];
  const dense = chance(0.35);
  const sessions = {};
  const nS = dense ? int(8, 30) : int(0, 12);
  for (let i = 0; i < nS; i++){
    const date = chance(0.04) ? pick(["2026-13-01", "", "yesterday"]) : C.addDays(today, -int(-2, 90));
    const workout = chance(0.06) ? "Extra" : pick(C.WORKOUTS);
    const pool = C.PROGRAM[workout] ? C.PROGRAM[workout].map(e => e.n) : exNames;
    const entries = [];
    for (const ex of pool) if (chance(0.6)) entries.push({ex, sets: []});
    if (chance(0.15)) entries.push({ex: pick(exNames), sets: []});
    for (const en of entries){
      const info = C.EX_INFO[en.ex] || {lo: 8, hi: 12, s: 3};
      const base = info.bw ? (chance(0.8) ? 0 : pick([5, 10])) : pick([5, 7.5, 10, 12.5, 15, 20, 22.5, 25, 30, 35, 40, 50]);
      const nSets = int(0, 5);
      for (let k = 0; k < nSets; k++){
        let w = chance(0.15) ? base + pick([-2.5, 2.5, 5]) : base; if (w < 0) w = 0;
        let r = int(Math.max(0, info.lo - 4), info.hi + 3);
        const s = {w, r};
        if (chance(0.03)) s.w = pick([null, "", String(w)]);
        if (chance(0.03)) s.r = pick([0, String(r), null]);
        if (chance(0.5)) s.t = 1790000000000 + int(0, 1e9);
        en.sets.push(s);
      }
    }
    const s = {date, workout, entries}; if (chance(0.6)) s.updatedAt = 1790000000000 + int(0, 1e9);
    sessions[C.sessionId(date, workout)] = s;
  }
  const bwMap = new Map();
  const nB = dense ? int(10, 30) : int(0, 8);
  const lb0 = 100 + R() * 120, slope = (R() - 0.5) * 0.4;
  for (let i = 0; i < nB; i++){
    const back = dense ? int(0, 30) : int(0, 70);
    const date = C.addDays(today, -back);
    let lb = r1(lb0 + slope * (90 - back) + (R() - 0.5) * 2);
    if (chance(0.03)) lb = pick([0, "abc", null, String(lb)]);
    bwMap.set(date, {date, lb});
  }
  const foodMap = new Map();
  const nF = dense ? int(8, 24) : int(0, 6);
  const kc = 1400 + R() * 2400;
  for (let i = 0; i < nF; i++){
    const date = C.addDays(today, -int(dense ? 0 : -1, dense ? 25 : 40));
    let kcal = Math.round(kc + (R() - 0.5) * 600); if (chance(0.04)) kcal = pick([0, null, "2200"]);
    foodMap.set(date, {date, kcal, protein: chance(0.8) ? int(60, 200) : null});
  }
  // measurements: a start value per site, then small realistic drifts (so the size-signal thresholds are exercised)
  const meas = [];
  const nM = int(0, 6);
  const measDates = [...new Set(Array.from({length: nM}, () => C.addDays(today, -int(0, 80))))].sort();
  const baseM = Object.fromEntries(C.MEAS.map(([k]) => [k, r1(20 + R() * 80)]));
  const drift = Object.fromEntries(C.MEAS.map(([k]) => [k, (R() - 0.4) * 0.8]));
  measDates.forEach((date, j) => {
    const m = {date};
    for (const [k] of C.MEAS) if (chance(0.85)) m[k] = r1(baseM[k] + drift[k] * j + (R() - 0.5) * 0.3);
    meas.push(m);
  });
  if (chance(0.5)) meas.reverse();
  if (chance(0.05)) meas.push({date: "bad", waist: 70});
  // targets: some before, on, or after the last session of that lift
  if (profile && chance(0.5)){
    profile.targets = {};
    const n = int(1, 6);
    for (let i = 0; i < n; i++){
      const ex = pick(exNames);
      const t = {w: pick([0, 5, 12.5, 20, 27.5, 40]), date: C.addDays(today, -int(-1, 60))};
      if (chance(0.7)) t.why = pick(["Set manually", "Coach says go up", ""]);
      profile.targets[ex] = t;
    }
  }
  const [y, m, d] = today.split("-").map(Number);
  const now = new Date(y, m - 1, d, int(5, 22), int(0, 59)).getTime();
  return {today, now, data: {profile, sessions, bw: [...bwMap.values()], meas, food: [...foodMap.values()], now}};
}

/** Every comparison for one fixture; `api` is the original's sandbox API or the port's, called the same way. */
function parityCalls(api, fx, R){
  const out = [];
  const add = (label, f) => { let v; try { v = canon(f()); } catch (e){ v = "#throws " + e.message; } out.push([label, v]); };
  const p = api.P();
  for (let d = C.addDays(p.startDate, -3), i = 0; i < 50; d = C.addDays(d, 1), i++) add(`planFor(${d})`, () => api.planFor(d));
  for (const d of [fx.today, C.addDays(fx.today, -1), C.addDays(fx.today, 1), p.startDate, p.fullStart]) { add(`planFor(${d})`, () => api.planFor(d)); add(`nextPlanned(${d})`, () => api.nextPlanned(d)); }
  add("sessionsSorted", () => api.sessionsSorted());
  const names = [...new Set([...api.ALL_EX, "Farmer carry", ...api.sessionsSorted().flatMap(s => s.entries.map(e => e.ex))])];
  const dates = [...new Set([fx.today, ...api.sessionsSorted().map(s => s.date)])];
  for (const n of names){
    add(`exHistory(${n})`, () => api.exHistory(n));
    add(`suggestion(${n})`, () => api.suggestion(n));
    add(`suggestion(${n}, extra-def)`, () => api.suggestion(n, {n, s: 3, lo: 8, hi: 12, rest: 90}));
    for (const d of dates) add(`isPR(${n}, ${d})`, () => api.isPR(n, d));
    for (const h of api.exHistory(n)) add(`setsText(${n} ${h.date})`, () => api.setsText(h.sets));
  }
  for (const w of api.WORKOUTS) api.PROGRAM[w].forEach((e, i) => add(`suggestion(${w}#${i})`, () => api.suggestion(e.n, api.PROGRAM[w][i])));
  for (const w of api.WORKOUTS) for (const d of dates.slice(0, 4)) add(`getSession(${d}, ${w})`, () => api.getSession(d, w));
  add("bwSorted", () => api.bwSorted());
  add("currentBW", () => api.currentBW());
  for (const days of [undefined, 3, 7, 14, 21, 28, 60]) add(`bwRate(${days})`, () => api.bwRate(days));
  add("nutrition", () => api.nutrition());
  add("measSorted", () => api.measSorted());
  const bwPts = api.bwSorted().map(x => ({x: x.date, y: Number(x.lb)}));
  add("lineChart(bw)", () => api.lineChart([{name: "Bodyweight", color: "var(--body)", points: bwPts}], {label: "Bodyweight"}));
  add("lineChart(bw, zero, h)", () => api.lineChart([{name: "Bodyweight", color: "var(--body)", points: bwPts.slice(0, 3)}, {name: "Flat", color: "red", dash: true, points: bwPts.slice(-1)}], {zero: true, h: 120, label: "x<y>&\"'"}));
  add("lineChart(empty)", () => api.lineChart([{name: "a", color: "b", points: []}], {empty: "Nothing <yet>"}));
  for (const n of names.slice(0, 40)){
    const h = api.exHistory(n); if (!h.length) continue;
    add(`lineChart(${n})`, () => api.lineChart([{name: "e1rm", color: "var(--push)", points: h.map(x => ({x: x.date, y: api.round1(x.bestVal)}))},
      {name: "top", color: "var(--steel)", dash: true, points: h.map(x => ({x: x.date, y: x.topW}))}], {label: `${n} progress`}));
  }
  const times = ["17:00", "06:05", "23:59", "", undefined];
  const time = times[Math.floor(R() * times.length)];
  add(`buildICS(${time})`, () => api.buildICS(time));
  for (const s of [30, 45, 60, 75, 90, 105, 150, 61]) add(`fmtRest(${s})`, () => api.fmtRest(s));
  return out;
}

test("PARITY: CoachLogic matches the original's calculations on generated fixtures", parityOpts, (t) => {
  const O = loadOriginal(ORIG);
  const N = Number(process.env.COACH_PARITY_N || 400);
  const seed = Number(process.env.COACH_SEED || 20261213);
  // constants first
  for (const k of ["GROUP", "PROGRAM", "WORKOUTS", "EX_INFO", "ALL_EX", "WEEKDAY_PLAN", "MEAS", "DEFAULT_PROFILE", "ACT"]) assert.deepEqual(canon(C[k]), canon(O.api[k]), `constant ${k} differs from the original`);
  let compared = 0, adaptive = 0, easeIn = 0, targetsWon = 0;
  for (let i = 0; i < N; i++){
    const R = rng(seed + i);
    const fx = makeFixture(R);
    const json = JSON.stringify(fx.data);
    O.load(json);
    const st = JSON.parse(json);
    const L = C.makeLogic(st, {today: fx.today});
    const port = {...C, ...L, ALL_EX: C.ALL_EX, buildICS: time => L.buildICS(time, new Date(fx.now))};
    assert.equal(O.api.todayStr(), fx.today);
    const a = parityCalls(O.api, fx, rng(seed * 7 + i)), b = parityCalls(port, fx, rng(seed * 7 + i));   // same call list for both
    assert.equal(a.length, b.length, `fixture ${i}: different number of calls`);
    for (let k = 0; k < a.length; k++){
      assert.equal(b[k][0], a[k][0]);
      assert.deepEqual(b[k][1], a[k][1], `fixture ${i} (seed ${seed + i}, today ${fx.today}): ${a[k][0]} differs\nfixture: ${json.slice(0, 2000)}`);
      compared++;
    }
    // Screens of the original that are pure functions of state: size signal (Body) and weekly sets chart (Progress).
    const body = O.api.bodyHTML();
    const sig = /<strong>Size signal:<\/strong> (.*?)<\/p>/.exec(body);
    const mySig = L.sizeSignal();
    assert.equal(mySig == null ? null : C.esc(mySig), sig ? sig[1] : null, `fixture ${i}: size signal differs`);
    const prog = O.api.progressHTML();
    const wk = /<h2>Weekly hard sets<\/h2><div class="panel">([\s\S]*?)<p class="note">/.exec(prog);
    if (wk) assert.equal(C.lineChart([{name: "Sets", color: "var(--accent)", points: L.weeklySets()}], {zero: true, label: "Sets per week"}), wk[1], `fixture ${i}: weekly sets chart differs`);
    const fuel = O.api.fuelHTML(); const n = L.nutrition();
    assert.ok(fuel.includes(`<span class="big">${n.target.toLocaleString()}</span>`), `fixture ${i}: Fuel target differs`);
    if (n.method.startsWith("Learned")) adaptive++;
    if (fx.today >= L.P().startDate && fx.today < L.P().fullStart) easeIn++;
    if (C.ALL_EX.some(x => L.suggestion(x).src === "coach")) targetsWon++;
  }
  // The generator must actually reach the interesting branches.
  assert.ok(adaptive >= 10, `only ${adaptive} fixtures used adaptive maintenance`);
  assert.ok(easeIn >= 20, `only ${easeIn} fixtures had today in the ease-in phase`);
  assert.ok(targetsWon >= 20, `only ${targetsWon} fixtures had a saved target win`);
  assert.ok(compared > 10000, `only ${compared} comparisons`);
  t.diagnostic(`parity: ${N} fixtures (seed ${seed}), ${compared} calls compared; ${adaptive} adaptive-maintenance, ${easeIn} ease-in, ${targetsWon} with a saved target`);
});

test("isRealDate rejects dates that don't exist", () => {
  for (const d of ["2026-12-14", "2024-02-29", "2026-01-31"]) assert.equal(C.isRealDate(d), true, d);
  for (const d of ["2026-13-45", "2026-02-30", "2025-02-29", "2026-00-10", "0000-00-00", "2026-1-1", "", null]) assert.equal(C.isRealDate(d), false, String(d));
});

test("tips: the 'missed session' tip carries its date and workout (Open Workout goes there)", () => {
  const st = empty();
  st.sessions["2026-11-30_push-a"] = sess("2026-11-30", "Push A", [{ex: "Lateral raise", sets: [{w: 10, r: 12}]}]);
  const tip = C.makeLogic(st, {today: "2026-12-04"}).tips({}).find(t => t.id === "missed");
  assert.deepEqual({tab: tip.tab, date: tip.date, workout: tip.workout}, {tab: "train", date: "2026-12-02", workout: "Legs A"});
});
