/* Coach v1.1.0 - pure training logic (no DOM). Runs in the browser and in Node.
 *
 * Browser: exposes globalThis.CoachLogic.
 * Node:    const CoachLogic = require("./js/logic.js");
 *
 * Usage:
 *   const L = CoachLogic.makeLogic(state, { today: "2026-12-13" });   // or today: () => "YYYY-MM-DD"
 *   state = { profile, sessions, bw, meas, food }   (read live on every call, so it may be mutated)
 *     profile  : object or null (merged over DEFAULT_PROFILE)
 *     sessions : { [id]: {date, workout, entries:[{ex, sets:[{w,r,t}]}], updatedAt} }  (an array also works)
 *     bw       : [{date, lb}]           meas: [{date, <ALL_MEAS key>: cm}]    food: [{date, kcal, protein}]
 *
 * The constants and calculations are ported unchanged from the original Coach artifact.
 */
(function (root) {
  "use strict";

  const VERSION = "1.1.0";

  // ---------- program (unchanged) ----------
  const GROUP = {"Push A":"push","Push B":"push","Pull A":"pull","Pull B":"pull","Legs A":"legs","Legs B":"legs"};
  const PROGRAM = {
    "Push A":[
      {n:"Dumbbell bench press",s:4,lo:6,hi:10,rest:150,cue:"Shoulder blades back, lower slowly to chest level."},
      {n:"Incline dumbbell press",s:3,lo:8,hi:12,rest:105,cue:"Bench at 30–45°. Press up and slightly in."},
      {n:"Seated dumbbell shoulder press",s:3,lo:8,hi:12,rest:105,cue:"Back on the bench, stop around ear level."},
      {n:"Dumbbell fly",s:3,lo:10,hi:15,rest:75,cue:"Soft elbows, deep stretch, squeeze together."},
      {n:"Lateral raise",s:3,lo:12,hi:15,rest:75,cue:"Lead with elbows, stop at shoulder height."},
      {n:"Overhead dumbbell triceps extension",s:3,lo:10,hi:12,rest:75,one:true,cue:"One dumbbell, both hands, elbows up."}],
    "Pull A":[
      {n:"Pull-ups",s:4,lo:3,hi:10,rest:150,bw:true,cue:"Can’t do 3 yet? Jump up, lower for 3–5 seconds, 4–6 reps."},
      {n:"Single-arm dumbbell row",s:3,lo:8,hi:12,rest:90,side:true,cue:"Knee on bench, pull elbow to hip."},
      {n:"Dumbbell pullover",s:3,lo:10,hi:12,rest:75,one:true,cue:"Across the bench, arms slightly bent, big stretch."},
      {n:"Rear delt fly",s:3,lo:12,hi:15,rest:75,cue:"Bent over, flat back, light weight."},
      {n:"Incline dumbbell curl",s:3,lo:10,hi:12,rest:75,cue:"Arms hang behind you, no swinging."},
      {n:"Hammer curl",s:2,lo:10,hi:12,rest:75,cue:"Palms facing in, elbows pinned."}],
    "Legs A":[
      {n:"Goblet squat",s:4,lo:8,hi:12,rest:150,one:true,cue:"3-second lowering, chest up."},
      {n:"Bulgarian split squat",s:3,lo:8,hi:12,rest:105,side:true,cue:"Back foot on bench, front knee tracks toes."},
      {n:"Dumbbell Romanian deadlift",s:3,lo:10,hi:12,rest:105,cue:"Hips back, soft knees, feel the hamstrings."},
      {n:"Towel slide leg curl",s:3,lo:8,hi:12,rest:75,bw:true,cue:"Hips up, slide heels in slowly."},
      {n:"Single-leg calf raise",s:4,lo:10,hi:15,rest:60,side:true,cue:"On a step, full stretch at the bottom."},
      {n:"Hanging knee raise",s:3,lo:10,hi:15,rest:60,bw:true,cue:"No swinging, curl the hips up."}],
    "Push B":[
      {n:"Seated dumbbell shoulder press",s:4,lo:6,hi:10,rest:150,cue:"Back on the bench, stop around ear level."},
      {n:"Close-grip dumbbell press",s:3,lo:8,hi:12,rest:105,cue:"Palms facing, dumbbells touching."},
      {n:"Push-ups",s:3,lo:8,hi:25,rest:75,bw:true,cue:"Feet on bench to make it harder."},
      {n:"Lateral raise",s:3,lo:12,hi:15,rest:75,cue:"Lead with elbows, stop at shoulder height."},
      {n:"Dumbbell skull crusher",s:3,lo:10,hi:12,rest:75,cue:"Elbows still, lower beside the head."},
      {n:"Bench dips",s:2,lo:10,hi:15,rest:75,bw:true,cue:"Shoulders down, elbows straight back."}],
    "Pull B":[
      {n:"Chin-ups",s:4,lo:3,hi:10,rest:150,bw:true,cue:"Palms facing you, chest to the bar."},
      {n:"Chest-supported dumbbell row",s:3,lo:8,hi:12,rest:105,cue:"Face down on incline bench, squeeze shoulder blades."},
      {n:"Dumbbell shrug",s:3,lo:10,hi:15,rest:75,cue:"Straight up, pause at the top."},
      {n:"Rear delt fly",s:3,lo:12,hi:15,rest:75,cue:"Bent over, flat back, light weight."},
      {n:"Standing dumbbell curl",s:3,lo:8,hi:12,rest:75,cue:"Full range, no swinging."},
      {n:"Concentration curl",s:2,lo:10,hi:12,rest:75,cue:"Elbow on inner thigh, squeeze hard."}],
    "Legs B":[
      {n:"Dumbbell Romanian deadlift",s:4,lo:8,hi:10,rest:150,cue:"Hips back, soft knees, feel the hamstrings."},
      {n:"Dumbbell step-ups",s:3,lo:8,hi:10,rest:105,side:true,cue:"Drive through the top foot, no push-off."},
      {n:"Single-leg hip thrust",s:3,lo:10,hi:12,rest:90,side:true,bw:true,cue:"Shoulders on bench, squeeze at the top."},
      {n:"Towel slide leg curl",s:3,lo:8,hi:12,rest:75,bw:true,cue:"Hips up, slide heels in slowly."},
      {n:"Goblet squat",s:2,lo:12,hi:15,rest:90,one:true,cue:"Pause 2 seconds at the bottom."},
      {n:"Single-leg calf raise",s:4,lo:12,hi:15,rest:60,side:true,cue:"On a step, full stretch at the bottom."}]
  };
  const WORKOUTS = Object.keys(PROGRAM);
  const EX_INFO = {};
  for (const w of WORKOUTS) for (const e of PROGRAM[w]) if (!EX_INFO[e.n]) EX_INFO[e.n] = {...e, group: GROUP[w]};
  const ALL_EX = Object.keys(EX_INFO);
  const WEEKDAY_PLAN = {1:"Push A",2:"Pull A",3:"Legs A",4:null,5:"Push B",6:"Pull B",0:"Legs B"};
  const MEAS = [
    ["armFlexL","Arm flexed L",true],["armFlexR","Arm flexed R",true],["armRelL","Arm relaxed L",true],["armRelR","Arm relaxed R",true],
    ["chest","Chest",true],["nipple","Nipple to nipple",false],["shoulders","Shoulders",true],["waist","Waist",false],
    ["thighL","Thigh L",true],["thighR","Thigh R",true],["calfL","Calf L",true],["calfR","Calf R",true]];
  const DEFAULT_PROFILE = { startDate:"2026-11-04", fullStart:"2026-11-16", startWeightLb:110, mode:"bulk",
    heightCm:null, age:null, sex:null, activity:"moderate", stepLb:2.5, dumbbellMaxLb:null, reminderTime:"17:00",
    equipment:"Home: adjustable bench, dumbbells, pull-up bar", history:"", targets:{} };
  const ACT = {low:{f:1.45,label:"Mostly sitting + training"}, moderate:{f:1.6,label:"On your feet some + training"}, high:{f:1.75,label:"Active job + training"}};
  const MODES = ["bulk","maintain","cut"];
  const MODE_DESC = {bulk:"Eat about 300 calories above maintenance to build muscle with minimal fat.", maintain:"Eat at maintenance. Good for recomposition while you learn the lifts.", cut:"Eat about 450 calories below maintenance to lose fat while keeping muscle."};

  // ---------- new in 1.1.0: neck, the body diagram and tape estimates ----------
  // MEAS above stays exactly as in the original. The app lists, saves, cleans, merges and exports ALL_MEAS;
  // everything ported from the original (sizeSignal) keeps using MEAS.
  const MEAS_EXTRA = [["neck","Neck",false]];
  const ALL_MEAS = MEAS.concat(MEAS_EXTRA);
  /** Sites on the body diagram, top to bottom. keys: one key, or [left, right] for a pair. The first key is the one
   *  the chart picker selects. sub: a second value shown under the site (chest: nipple to nipple). */
  const MAP_SITES = [
    {id:"neck", label:"Neck", keys:["neck"]},
    {id:"shoulders", label:"Shoulders", keys:["shoulders"]},
    {id:"chest", label:"Chest", keys:["chest"], sub:{key:"nipple", label:"Nipples"}},
    {id:"armFlex", label:"Arm flexed", keys:["armFlexL","armFlexR"]},
    {id:"armRel", label:"Arm relaxed", keys:["armRelL","armRelR"]},
    {id:"waist", label:"Waist", keys:["waist"]},
    {id:"thigh", label:"Thigh", keys:["thighL","thighR"]},
    {id:"calf", label:"Calf", keys:["calfL","calfR"]}];
  const EST_MSG = {
    sex: "Set your sex in Settings for a body-fat estimate",
    female: "The tape estimate here uses the men’s formula. For women it also needs hips, which Coach doesn’t track yet.",
    height: "Add your height in Settings for a body-fat estimate",
    tape: "Add neck and waist for a body-fat estimate",
    check: "Check neck and waist"};
  const LB_KG = 0.45359237;

  // ---------- helpers (unchanged) ----------
  const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
  const pad = n => String(n).padStart(2,"0");
  const ymd = d => `${d.getFullYear()}-${pad(d.getMonth()+1)}-${pad(d.getDate())}`;
  const parseYmd = s => { const [y,m,d] = String(s).split("-").map(Number); return new Date(y, m-1, d); };
  const addDays = (s, n) => { const d = parseYmd(s); d.setDate(d.getDate()+n); return ymd(d); };
  const daysBetween = (a, b) => Math.round((parseYmd(b) - parseYmd(a)) / 86400000);
  const MONTHS = ["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"];
  const DAYS = ["Sun","Mon","Tue","Wed","Thu","Fri","Sat"];
  const fmtDate = s => { const d = parseYmd(s); return `${MONTHS[d.getMonth()]} ${d.getDate()}`; };
  const fmtDay = s => { const d = parseYmd(s); return `${DAYS[d.getDay()]}, ${MONTHS[d.getMonth()]} ${d.getDate()}`; };
  const round1 = x => Math.round(x*10)/10;
  const fmtW = w => (Math.round(w*10)/10).toString();
  const slug = s => String(s).toLowerCase().replace(/[^a-z0-9]+/g,"-").replace(/^-|-$/g,"");
  const isDate = s => /^\d{4}-\d{2}-\d{2}$/.test(String(s||""));
  /** A calendar date that really exists (isDate alone lets "2026-13-45" or "2026-02-30" through). */
  const isRealDate = s => isDate(s) && ymd(parseYmd(s)) === s;
  const fmtRest = s => s >= 60 ? `${Math.floor(s/60)}${s%60?":"+pad(s%60):""} min` : `${s} sec`;
  const railColor = g => `var(--${g||"body"})`;
  const sessionId = (date, workout) => `${date}_${slug(workout)}`;
  const e1rm = (w, r) => w * (1 + r/30);
  const P0 = profile => ({...DEFAULT_PROFILE, ...(profile||{})});

  // ---------- body diagram helpers (new in 1.1.0) ----------
  /** One decimal, or "—" when there is no value. */
  const fmt1 = v => v == null || !isFinite(Number(v)) ? "—" : round1(Number(v)).toFixed(1);
  /** A change with one decimal: "+1.2", "−0.4" (a real minus sign) or "±0.0". */
  const fmtChange = v => { const r = round1(Number(v)) || 0; return r > 0 ? "+" + r.toFixed(1) : r < 0 ? "−" + (-r).toFixed(1) : "±0.0"; };
  /** Height in cm as feet and inches, e.g. 177.8 -> "5′10″". */
  const fmtFtIn = cm => { const t = Math.round(Number(cm) / 2.54); return `${Math.floor(t / 12)}′${t % 12}″`; };
  /** US Navy tape method, men's formula, in inches: 86.010·log10(waist − neck) − 70.041·log10(height) + 36.76.
   *  Takes cm. Returns body fat in % (not rounded), or null when it can't be worked out: sex isn't "male",
   *  a value is missing, or the waist isn't bigger than the neck. */
  function navyBodyFat({waistCm, neckCm, heightCm, sex} = {}){
    if (sex !== "male") return null;
    const w = Number(waistCm) / 2.54, n = Number(neckCm) / 2.54, h = Number(heightCm) / 2.54;
    if (!(w > 0 && n > 0 && h > 0) || !(w > n)) return null;
    return 86.010 * Math.log10(w - n) - 70.041 * Math.log10(h) + 36.76;
  }
  /** Fat-free mass index: lean mass in kg / (height in m)². */
  const ffmiOf = (leanLb, heightCm) => Number(leanLb) * LB_KG / Math.pow(Number(heightCm) / 100, 2);

  function setsText(sets){
    const groups = [];
    for (const x of sets){ const w = Number(x.w)||0; const g = groups[groups.length-1]; if (g && g.w===w) g.r.push(x.r); else groups.push({w, r:[x.r]}); }
    return groups.map(g => (g.w ? `${fmtW(g.w)} lb × ` : "BW × ") + g.r.join(", ")).join("; ");
  }

  // ---------- chart (unchanged output) ----------
  function lineChart(series, opts={}){
    const W = 340, H = opts.h || 170, L = 38, R = 10, T = 12, B = 26;
    const pts = series.flatMap(s => s.points);
    if (!pts.length) return `<div class="empty">${esc(opts.empty || "No data yet.")}</div>`;
    const xs = pts.map(p => parseYmd(p.x).getTime());
    let x0 = Math.min(...xs), x1 = Math.max(...xs); if (x0 === x1){ x0 -= 3*86400000; x1 += 3*86400000; }
    let y0 = Math.min(...pts.map(p=>p.y)), y1 = Math.max(...pts.map(p=>p.y));
    const padY = (y1 - y0) * 0.15 || Math.max(1, Math.abs(y1)*0.05);
    y0 -= padY; y1 += padY; if (opts.zero && y0 > 0) y0 = 0;
    const sx = t => L + (t - x0) / (x1 - x0) * (W - L - R);
    const sy = v => T + (1 - (v - y0) / (y1 - y0)) * (H - T - B);
    let g = "";
    for (let i=0;i<=3;i++){ const v = y0 + (y1-y0)*i/3; const y = sy(v);
      g += `<line x1="${L}" x2="${W-R}" y1="${y}" y2="${y}" stroke="var(--line)" stroke-width="1"/>`;
      g += `<text x="${L-6}" y="${y+4}" text-anchor="end" font-size="11" fill="var(--steel)" font-family="Barlow, sans-serif">${round1(v)}</text>`; }
    const fd = t => { const d = new Date(t); return `${MONTHS[d.getMonth()]} ${d.getDate()}`; };
    g += `<text x="${L}" y="${H-6}" font-size="11" fill="var(--steel)" font-family="Barlow, sans-serif">${fd(x0)}</text>`;
    g += `<text x="${W-R}" y="${H-6}" text-anchor="end" font-size="11" fill="var(--steel)" font-family="Barlow, sans-serif">${fd(x1)}</text>`;
    for (const s of series){
      const ps = s.points.slice().sort((a,b)=>a.x<b.x?-1:1);
      if (ps.length > 1) g += `<polyline fill="none" stroke="${s.color}" stroke-width="2.5" stroke-linejoin="round" stroke-linecap="round" ${s.dash?'stroke-dasharray="5 4"':''} points="${ps.map(p=>`${sx(parseYmd(p.x).getTime()).toFixed(1)},${sy(p.y).toFixed(1)}`).join(" ")}"/>`;
      for (const p of ps) g += `<circle cx="${sx(parseYmd(p.x).getTime()).toFixed(1)}" cy="${sy(p.y).toFixed(1)}" r="3.5" fill="${s.color}"><title>${esc(fmtDate(p.x))}: ${round1(p.y)}</title></circle>`;
    }
    const legend = series.length > 1 ? `<div class="legend">${series.map(s=>`<span><span class="dot" style="background:${s.color}"></span> ${esc(s.name)}</span>`).join("")}</div>` : "";
    return `<div class="chart"><svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(opts.label||"Chart")}">${g}</svg>${legend}</div>`;
  }

  // ---------- logic bound to a state object ----------
  function makeLogic(state, opts={}){
    const st = state || {};
    const todayStr = typeof opts.today === "function" ? opts.today
      : typeof opts.today === "string" ? () => opts.today
      : () => ymd(new Date());
    const P = () => P0(st.profile);
    const sessList = () => { const s = st.sessions || {}; return Array.isArray(s) ? s : Object.values(s); };
    const bwList = () => Array.isArray(st.bw) ? st.bw : [];
    const measList = () => Array.isArray(st.meas) ? st.meas : [];
    const foodList = () => Array.isArray(st.food) ? st.food : [];

    // ----- schedule -----
    function planFor(date){
      const p = P();
      if (date < p.startDate) return null;
      if (date < p.fullStart){
        const d = parseYmd(date).getDay();
        if (![1,3,5].includes(d)) return null;
        let idx = 0;
        for (let x = p.startDate; x < date; x = addDays(x,1)) if ([1,3,5].includes(parseYmd(x).getDay())) idx++;
        return ["Push A","Pull A","Legs A"][idx % 3];
      }
      return WEEKDAY_PLAN[parseYmd(date).getDay()];
    }
    function nextPlanned(from){ for (let i=1;i<10;i++){ const d=addDays(from,i); const w=planFor(d); if (w) return {date:d, workout:w}; } return null; }

    // ----- sessions & calculations -----
    function sessionsSorted(){ return sessList().filter(s=>s && isDate(s.date) && (s.entries||[]).length).sort((a,b)=> a.date<b.date?-1:a.date>b.date?1:0); }
    function getSession(date, workout){ const s = st.sessions || {}; const id = sessionId(date, workout);
      return Array.isArray(s) ? (s.find(x => x && sessionId(x.date, x.workout) === id) || null) : (s[id] || null); }
    function exHistory(name){
      const out = [];
      for (const s of sessionsSorted()){
        const en = (s.entries||[]).find(e => e.ex === name);
        if (!en || !en.sets || !en.sets.length) continue;
        const sets = en.sets.filter(x => Number(x.r) > 0);
        if (!sets.length) continue;
        const bw = !!EX_INFO[name]?.bw && sets.every(x => !Number(x.w));
        const topW = Math.max(...sets.map(x => Number(x.w)||0));
        const best = sets.reduce((a,x)=>{ const v = bw ? Number(x.r) : e1rm(Number(x.w)||0, Number(x.r)); return v>a.v?{v,x}:a; }, {v:-1,x:null});
        out.push({date:s.date, workout:s.workout, sets, topW, bw, bestVal:best.v, bestSet:best.x,
          reps:sets.reduce((a,x)=>a+Number(x.r),0), volume:sets.reduce((a,x)=>a+(Number(x.w)||0)*Number(x.r),0)});
      }
      return out;
    }
    function suggestion(name, def){
      const p = P(); const hist = exHistory(name); const last = hist[hist.length-1];
      const tgt = (p.targets||{})[name];
      const step = Number(p.stepLb) || 2.5;
      const lo = def?.lo ?? EX_INFO[name]?.lo ?? 8, hi = def?.hi ?? EX_INFO[name]?.hi ?? 12, n = def?.s ?? EX_INFO[name]?.s ?? 3;
      if (tgt && (!last || tgt.date >= last.date)) return {w: tgt.w, why: tgt.why || "Coach’s target", src:"coach"};
      if (EX_INFO[name]?.bw){
        if (!last) return {w:0, why:`Bodyweight. Aim for ${lo}–${hi} reps per set.`, src:"start", bw:true};
        const best = Math.max(...last.sets.map(x=>Number(x.r)));
        if (last.sets.every(x=>Number(x.r)>=hi)) return {w:0, why:`You hit ${hi}+ on every set. Slow the lowering to 4 seconds or hold a dumbbell.`, src:"calc", bw:true};
        return {w:0, why:`Last time best set was ${best}. Beat it by 1 rep.`, src:"calc", bw:true};
      }
      if (!last) return {w:null, why:"First time: pick a weight that leaves 3–4 reps in the tank.", src:"start"};
      const work = last.sets.filter(x => (Number(x.w)||0) === last.topW);
      const allTop = work.length >= Math.min(n, last.sets.length) && work.every(x => Number(x.r) >= hi);
      const mostlyLow = work.filter(x => Number(x.r) < lo).length > work.length/2;
      if (allTop) return {w: last.topW + step, why:`Hit ${hi}+ on every set at ${fmtW(last.topW)} lb. Go up.`, src:"calc", up:true};
      if (mostlyLow) return {w: Math.max(step, last.topW - step), why:`${fmtW(last.topW)} lb was under ${lo} reps. Drop a little and own the range.`, src:"calc", down:true};
      return {w: last.topW, why:`Stay at ${fmtW(last.topW)} lb and add a rep to each set.`, src:"calc"};
    }
    function isPR(name, date){
      const h = exHistory(name); const i = h.findIndex(x=>x.date===date);
      if (i <= 0) return false;
      const prev = Math.max(...h.slice(0,i).map(x=>x.bestVal));
      return h[i].bestVal > prev + 1e-9;
    }

    // ----- bodyweight & nutrition -----
    function bwSorted(){ return bwList().filter(x=>isDate(x.date) && Number(x.lb)>0).sort((a,b)=>a.date<b.date?-1:1); }
    function currentBW(){ const b = bwSorted(); return b.length ? Number(b[b.length-1].lb) : P().startWeightLb; }
    function bwRate(days=28){
      const b = bwSorted(); if (b.length < 2) return null;
      const end = b[b.length-1].date; const pts = b.filter(x => daysBetween(x.date, end) <= days);
      if (pts.length < 2) return null;
      const span = daysBetween(pts[0].date, end); if (span < 6) return null;
      const xs = pts.map(x => daysBetween(pts[0].date, x.date)), ys = pts.map(x => Number(x.lb));
      const mx = xs.reduce((a,b)=>a+b,0)/xs.length, my = ys.reduce((a,b)=>a+b,0)/ys.length;
      let num=0, den=0; xs.forEach((x,i)=>{ num += (x-mx)*(ys[i]-my); den += (x-mx)**2; });
      if (!den) return null;
      return {perWeek: num/den*7, perDay: num/den, span, n: pts.length};
    }
    function nutrition(){
      const p = P(); const lb = currentBW(); const kg = lb/2.2046;
      const act = ACT[p.activity] || ACT.moderate;
      let maint, method;
      if (p.heightCm && p.age && p.sex){
        const bmr = 10*kg + 6.25*Number(p.heightCm) - 5*Number(p.age) + (p.sex === "female" ? -161 : 5);
        maint = bmr * act.f; method = "Estimated from your height, age, weight and activity.";
      } else { maint = lb * (act.f >= 1.7 ? 17 : act.f >= 1.55 ? 16 : 15); method = "Rough estimate from bodyweight. Add height and age in your details for a better number."; }
      const rate = bwRate(21);
      const recent = foodList().filter(f => isDate(f.date) && Number(f.kcal) > 0 && daysBetween(f.date, todayStr()) <= 21);
      if (rate && recent.length >= 10 && rate.span >= 10){
        const avg = recent.reduce((a,f)=>a+Number(f.kcal),0)/recent.length;
        const adaptive = avg - rate.perDay*3500;
        if (adaptive > 1200 && adaptive < 5000){ maint = adaptive; method = `Learned from your last ${recent.length} days of food logs and your weight trend.`; }
      }
      maint = Math.round(maint/10)*10;
      const mode = p.mode || "bulk";
      const delta = mode === "bulk" ? 300 : mode === "cut" ? -450 : 0;
      let target = Math.round((maint + delta)/10)*10;
      const floor = Math.round(lb*12/10)*10;
      if (target < floor) target = floor;
      const protein = Math.round(lb * (mode === "cut" ? 1.0 : 0.9));
      const goalRate = mode === "bulk" ? [0.5, 1.0] : mode === "cut" ? [-1.0, -0.5] : [-0.25, 0.25];
      let adjust = null;
      if (rate && rate.span >= 14){
        if (rate.perWeek < goalRate[0]) adjust = mode === "cut" ? "Losing faster than planned. Add about 150 calories a day." : "Gaining slower than planned. Add about 150 calories a day.";
        else if (rate.perWeek > goalRate[1]) adjust = mode === "cut" ? "Not losing yet. Take off about 150 calories a day." : "Gaining faster than planned. Take off about 150 calories a day to limit fat gain.";
      }
      return {maint, target, protein, method, mode, goalRate, rate, adjust, lb};
    }
    function measSorted(){ return measList().filter(m=>isDate(m.date)).sort((a,b)=>a.date<b.date?-1:1); }
    function foodSorted(){ return foodList().filter(x=>isDate(x.date)).sort((a,b)=>a.date<b.date?-1:1); }
    function foodOn(date){ return foodList().find(x => x && x.date === date) || null; }

    // ----- measurement size signal (Body tab, unchanged) -----
    function sizeSignal(){
      const m = measSorted(); if (!m.length) return null;
      const fm = m[0], lm = m[m.length-1];
      const growth = MEAS.filter(x=>x[2]).map(([k])=> (lm[k]!=null&&fm[k]!=null) ? lm[k]-fm[k] : null).filter(v=>v!=null);
      const gAvg = growth.length ? growth.reduce((a,v)=>a+v,0)/growth.length : 0; const wch = (lm.waist!=null&&fm.waist!=null) ? lm.waist-fm.waist : 0;
      return m.length < 2 ? "Measure again in 2–4 weeks to see your first changes." :
        gAvg > 0.2 && wch <= gAvg ? "Muscles are growing faster than your waist. That’s what you want." :
        wch > gAvg && wch > 0.5 ? "Waist is growing faster than your muscles. Ease calories back slightly." : "Changes are small so far. Keep training hard and eating to target.";
    }

    // ----- body diagram and tape estimates (Body tab, new in 1.1.0) -----
    const cmOf = v => { if (v == null || v === "" || typeof v === "boolean") return null; const n = Number(v); return n > 0 && n < 1000 ? n : null; };
    // One decimal as shown, with halves rounded up despite float noise ((33.4 + 33.5) / 2 shows 33.5, not 33.4).
    // Changes are worked out from the shown values, so the numbers on screen always add up.
    const shown = v => v == null ? null : Math.round(v * 10 + 1e-7) / 10;
    const diff = (a, b) => a == null || b == null ? null : round1(shown(a) - shown(b));
    /** A site's value on one date: its key, or for a pair the mean of L and R (whichever exists when only one does). */
    function siteAt(rec, keys){
      if (keys.length === 1) return cmOf(rec[keys[0]]);
      const l = cmOf(rec[keys[0]]), r = cmOf(rec[keys[1]]);
      return l != null && r != null ? (l + r) / 2 : l != null ? l : r;
    }
    /** Dates (oldest first) on which a site has a value. */
    function siteSeries(keys){ return measSorted().map(m => ({m, v: siteAt(m, keys)})).filter(x => x.v != null); }
    /** Bodyweight for a date: the closest entry on or before it, else the nearest after it, else the start weight. */
    function bwNear(date){
      const b = bwSorted(); let before = null, after = null;
      for (const x of b){ if (x.date <= date) before = x; else if (!after) after = x; }
      const e = before || after;
      if (e) return {lb: Number(e.lb), date: e.date};
      const s = Number(P().startWeightLb); return {lb: s > 0 ? s : null, date: null};
    }
    /** Tape estimate from one measurement date, or null when the result is out of range (below 2% or above 60%). */
    function estimateAt(m, heightCm, sex){
      const bf = navyBodyFat({waistCm: cmOf(m.waist), neckCm: cmOf(m.neck), heightCm, sex});
      if (bf == null || !(bf >= 2 && bf <= 60)) return null;
      const bw = bwNear(m.date); const leanLb = bw.lb > 0 ? bw.lb * (1 - bf / 100) : null;
      return {date: m.date, bf, leanLb, ffmi: leanLb != null ? ffmiOf(leanLb, heightCm) : null, bwLb: bw.lb, bwDate: bw.date, neckCm: cmOf(m.neck), waistCm: cmOf(m.waist)};
    }
    /** Body fat %, lean mass (lb) and FFMI from the latest date that has both neck and waist (men's formula only).
     *  {ok:true, date, bf, leanLb, ffmi, change:{bf, leanLb, ffmi}|null, ...} or {ok:false, reason, message}. */
    function bodyEstimate(){
      const p = P(); const sex = p.sex; const h = cmOf(p.heightCm);
      const no = reason => ({ok: false, reason, message: EST_MSG[reason]});
      if (sex == null || sex === "") return no("sex");
      if (sex !== "male") return no("female");
      if (h == null) return no("height");
      const both = measSorted().filter(m => cmOf(m.neck) != null && cmOf(m.waist) != null);
      if (!both.length) return no("tape");
      const z = estimateAt(both[both.length - 1], h, sex);
      if (!z) return no("check");
      const a = both.length >= 2 ? estimateAt(both[0], h, sex) : null;
      return {ok: true, date: z.date, startDate: a ? a.date : null, heightCm: h, neckCm: z.neckCm, waistCm: z.waistCm, bwLb: z.bwLb, bwDate: z.bwDate,
        bf: shown(z.bf), leanLb: shown(z.leanLb), ffmi: shown(z.ffmi),
        change: a ? {bf: diff(z.bf, a.bf), leanLb: diff(z.leanLb, a.leanLb), ffmi: diff(z.ffmi, a.ffmi)} : null};
    }
    /** Everything the body diagram shows. Per site: the latest value (the most recent date that has it; a pair shows
     *  the mean of L and R on that date) and the change since the earliest date that has it (null with one value).
     *  Values are rounded to one decimal and changes are the difference of the rounded values; null means not measured yet. */
    function bodyMap(){
      const growthOf = k => !!(ALL_MEAS.find(x => x[0] === k) || [])[2];
      const sites = MAP_SITES.map(s => {
        const ser = siteSeries(s.keys); const first = ser[0], last = ser[ser.length - 1];
        const o = {id: s.id, label: s.label, key: s.keys[0], keys: s.keys.slice(), pair: s.keys.length === 2, growth: growthOf(s.keys[0]),
          value: last ? shown(last.v) : null, change: ser.length > 1 ? diff(last.v, first.v) : null,
          date: last ? last.m.date : null, startDate: first ? first.m.date : null, count: ser.length};
        if (o.pair){ const l = last ? cmOf(last.m[s.keys[0]]) : null, rr = last ? cmOf(last.m[s.keys[1]]) : null;
          o.left = shown(l); o.right = shown(rr); }
        if (s.sub){ const ss = siteSeries([s.sub.key]); const a = ss[0], z = ss[ss.length - 1];
          o.sub = z ? {key: s.sub.key, label: s.sub.label, growth: growthOf(s.sub.key), value: shown(z.v), change: ss.length > 1 ? diff(z.v, a.v) : null, date: z.m.date} : null; }
        return o;
      });
      const m = measSorted();
      return {sites, measured: sites.filter(s => s.value != null).length, date: m.length ? m[m.length - 1].date : null, estimate: bodyEstimate()};
    }

    // ----- weekly sets (Progress tab, unchanged) -----
    function weeklySets(){
      const weeks = {}; for (const s of sessionsSorted()){ const d = parseYmd(s.date); d.setDate(d.getDate() - ((d.getDay()+6)%7)); const k = ymd(d); weeks[k] = (weeks[k]||0) + s.entries.reduce((a,e)=>a+e.sets.length,0); }
      return Object.entries(weeks).sort().map(([x,y])=>({x,y}));
    }

    // ----- Today screen helpers (new; computed only from stored data) -----
    const loggedOn = date => sessionsSorted().some(s => s.date === date);
    function setsLoggedOn(date){ return sessionsSorted().filter(s=>s.date===date).reduce((a,s)=>a+s.entries.reduce((b,e)=>b+e.sets.length,0),0); }
    function weekStart(date){ const d = parseYmd(date); d.setDate(d.getDate() - ((d.getDay()+6)%7)); return ymd(d); }
    /** This week (Mon-Sun): planned days, days with a logged session, and planned days already passed or today. */
    function weekSummary(date){
      date = date || todayStr(); const mon = weekStart(date);
      const days = []; let planned = 0, done = 0, plannedDone = 0;
      for (let i=0;i<7;i++){ const d = addDays(mon, i); const w = planFor(d); const l = loggedOn(d);
        if (w) planned++; if (l) done++; if (w && l) plannedDone++;
        days.push({date:d, workout:w, logged:l, past: d < date, today: d === date}); }
      return {start: mon, planned, done, plannedDone, days};
    }
    /** Planned sessions completed in a row, counting back from today. Today only counts once it is logged. */
    function streak(date){
      date = date || todayStr(); const p = P(); let n = 0;
      for (let i=0, d=date; i<400 && d >= p.startDate; i++, d = addDays(d,-1)){
        if (!planFor(d)) continue;
        if (loggedOn(d)) n++;
        else if (d === date) continue;
        else break;
      }
      return n;
    }
    /** Most recent planned day before `date` (on or after startDate) and whether it was logged. */
    function lastPlannedBefore(date){
      date = date || todayStr(); const p = P();
      for (let i=1, d=addDays(date,-1); i<=14 && d >= p.startDate; i++, d = addDays(d,-1)){
        const w = planFor(d); if (w) return {date:d, workout:w, logged: loggedOn(d)};
      }
      return null;
    }
    /** PRs (best estimated strength / best reps above every earlier session) within the last `days` days. */
    function recentPRs(days=30, date){
      date = date || todayStr(); const out = [];
      for (const ex of new Set(sessionsSorted().flatMap(s => s.entries.map(e => e.ex)))){
        const h = exHistory(ex);
        for (let i=1;i<h.length;i++){
          if (daysBetween(h[i].date, date) > days || h[i].date > date) continue;
          const prev = Math.max(...h.slice(0,i).map(x=>x.bestVal));
          if (h[i].bestVal > prev + 1e-9) out.push({ex, date:h[i].date, set:h[i].bestSet, bw:h[i].bw, value:h[i].bestVal, group: EX_INFO[ex]?.group});
        }
      }
      return out.sort((a,b)=> a.date<b.date?1:a.date>b.date?-1:0);
    }
    /** "HH:MM" >= reminderTime on a planned day with nothing logged yet. */
    function reminderDue(nowHHMM, date){
      date = date || todayStr(); const p = P(); const t = String(p.reminderTime||"");
      if (!/^\d{2}:\d{2}$/.test(t) || !/^\d{2}:\d{2}$/.test(String(nowHHMM||""))) return false;
      return !!planFor(date) && !loggedOn(date) && nowHHMM >= t;
    }
    /** Short rule-based tips from real data only. Each: {id, text, tab?}. */
    function tips(extra={}){
      const t = todayStr(); const out = []; const p = P();
      const hasAny = sessionsSorted().length || bwList().length || measList().length || foodList().length;
      const b = bwSorted();
      if (t >= p.startDate){
        if (!b.length) out.push({id:"bw-none", text:"No bodyweight logged yet. Weigh in once a week so the calorie target can follow your trend.", tab:"body"});
        else { const age = daysBetween(b[b.length-1].date, t); if (age >= 7) out.push({id:"bw-old", text:`Last bodyweight was ${age} days ago (${fmtDate(b[b.length-1].date)}). Weigh in this week.`, tab:"body"}); }
      }
      const n = nutrition(); if (n.adjust) out.push({id:"adjust", text:n.adjust, tab:"fuel"});
      const lp = lastPlannedBefore(t);
      // Only once logging has started: a brand-new user hasn’t missed anything.
      if (lp && !lp.logged && sessionsSorted().length) out.push({id:"missed", text:`${lp.workout} on ${fmtDay(lp.date)} wasn’t logged. If you trained, log it on the Workout tab with that date.`, tab:"train", date:lp.date, workout:lp.workout});
      const m = measSorted();
      if (m.length){ const age = daysBetween(m[m.length-1].date, t); if (age >= 14) out.push({id:"meas-old", text:`Last measurements were ${age} days ago. Measure every 2 weeks to track growth.`, tab:"body"}); }
      if (hasAny && extra.lastBackupAt != null){
        const age = Math.floor((extra.now - extra.lastBackupAt)/86400000);
        if (age >= 14) out.push({id:"backup", text:`Last backup was ${age} days ago. Export one in Settings.`, tab:"settings"});
      } else if (hasAny && extra.lastBackupAt == null && extra.now != null){
        out.push({id:"backup-none", text:"Your data lives only on this phone. Export a backup in Settings.", tab:"settings"});
      }
      return out;
    }

    // ----- calendar file (kept from the original's reminders) -----
    function buildICS(time, stampDate){
      const p = P(); const [hh, mm] = (time||"17:00").split(":").map(Number);
      const stamp = (stampDate || new Date()).toISOString().replace(/[-:]/g,"").replace(/\.\d+Z$/,"Z");
      const dt = (d, h, m) => d.replace(/-/g,"") + "T" + pad(h) + pad(m) + "00";
      const ev = [];
      const add = (date, h, m, title, desc, rrule) => ev.push(["BEGIN:VEVENT", `UID:${date}-${slug(title)}-${h}${m}@coach-app`, `DTSTAMP:${stamp}`,
        `DTSTART:${dt(date,h,m)}`, "DURATION:PT1H", `SUMMARY:${title}`, `DESCRIPTION:${desc}`, ...(rrule?[`RRULE:${rrule}`]:[]),
        "BEGIN:VALARM","ACTION:DISPLAY",`DESCRIPTION:${title}`,"TRIGGER:PT0S","END:VALARM","END:VEVENT"].join("\r\n"));
      const t = todayStr(); const from = addDays(t, 1);
      for (let d = from; d < p.fullStart; d = addDays(d,1)){ const w = planFor(d); if (w) add(d, hh, mm, `${w} workout`, `Open your Coach app for today’s weights.`); }
      const codes = ["SU","MO","TU","WE","TH","FR","SA"];
      for (let i = 0; i < 7; i++){ const d = addDays(p.fullStart > from ? p.fullStart : from, i); const w = WEEKDAY_PLAN[parseYmd(d).getDay()];
        if (w) add(d, hh, mm, `${w} workout`, `Open your Coach app for today’s weights.`, `FREQ=WEEKLY;BYDAY=${codes[parseYmd(d).getDay()]}`); }
      let mon = from; while (parseYmd(mon).getDay() !== 1) mon = addDays(mon,1);
      add(mon, 7, 30, "Weigh in", "Morning, before eating. Log it in Coach.", "FREQ=WEEKLY;BYDAY=MO");
      let meas = addDays(p.startDate, 14); while (meas < from) meas = addDays(meas, 14);
      add(meas, 7, 45, "Measurements and progress photos", "Tape measure and front, side and back photos. Log them in Coach.", "FREQ=WEEKLY;INTERVAL=2");
      return ["BEGIN:VCALENDAR","VERSION:2.0","PRODID:-//Coach//Reminders//EN","CALSCALE:GREGORIAN","X-WR-CALNAME:Coach", ...ev, "END:VCALENDAR"].join("\r\n") + "\r\n";
    }

    return { P, todayStr, planFor, nextPlanned, sessionsSorted, getSession, exHistory, suggestion, isPR,
      bwSorted, currentBW, bwRate, nutrition, measSorted, foodSorted, foodOn, sizeSignal, bodyMap, bodyEstimate, bwNear, weeklySets,
      loggedOn, setsLoggedOn, weekStart, weekSummary, streak, lastPlannedBefore, recentPRs, reminderDue, tips, buildICS };
  }

  // ---------- backup: validate, normalise, merge (pure) ----------
  const num = v => (v === null || v === undefined || v === "" || typeof v === "boolean") ? NaN : Number(v);
  const PROFILE_KEYS = Object.keys(DEFAULT_PROFILE);

  // Import accepts real calendar dates up to one day after today (a backup made in a time zone ahead of this phone).
  const NO_MAX = "9999-12-31";
  const okDate = (d, maxDate) => isRealDate(d) && d <= (maxDate || NO_MAX);
  function cleanTargets(t, maxDate){
    const out = {};
    if (!t || typeof t !== "object" || Array.isArray(t)) return out;
    for (const [k, v] of Object.entries(t)){
      if (!k || !v || typeof v !== "object") continue;
      const w = num(v.w); if (!(w >= 0) || w > 1000) continue;
      out[k] = {w, why: String(v.why ?? "").slice(0, 200), date: okDate(v.date, maxDate) ? v.date : "0000-00-00"};
    }
    return out;
  }
  function cleanProfile(p, maxDate){
    if (!p || typeof p !== "object" || Array.isArray(p)) return null;
    const out = {};
    for (const k of PROFILE_KEYS){
      if (!(k in p)) continue;
      const v = p[k];
      switch (k){
        case "startDate": case "fullStart": if (isRealDate(v)) out[k] = v; break;
        case "startWeightLb": case "stepLb": { const n = num(v); if (n > 0 && n < 1000) out[k] = n; break; }
        case "heightCm": case "age": case "dumbbellMaxLb": { if (v === null) out[k] = null; else { const n = num(v); if (n > 0 && n < 1000) out[k] = n; } break; }
        case "sex": if (v === null || v === "male" || v === "female") out[k] = v; break;
        case "activity": if (ACT[v]) out[k] = v; break;
        case "mode": if (MODES.includes(v)) out[k] = v; break;
        case "reminderTime": if (/^\d{2}:\d{2}$/.test(String(v||""))) out[k] = v; break;
        case "equipment": case "history": if (typeof v === "string") out[k] = v.slice(0, 2000); break;
        case "targets": out.targets = cleanTargets(v, maxDate); break;
      }
    }
    return out;
  }
  function cleanSets(sets){
    if (!Array.isArray(sets)) return [];
    const out = [];
    for (const x of sets){
      if (!x || typeof x !== "object") continue;
      const r = num(x.r), w = x.w == null || x.w === "" ? 0 : num(x.w);
      if (!(r > 0 && r < 1000) || !(w >= 0 && w < 2000)) continue;
      const s = {w, r: Math.round(r)}; const t = num(x.t); if (t > 0) s.t = t;
      out.push(s);
    }
    return out;
  }
  function cleanSession(s, maxDate){
    if (!s || typeof s !== "object" || !okDate(s.date, maxDate) || typeof s.workout !== "string" || !s.workout.trim()) return null;
    const entries = [];
    for (const e of Array.isArray(s.entries) ? s.entries : []){
      if (!e || typeof e.ex !== "string" || !e.ex.trim()) continue;
      const sets = cleanSets(e.sets); if (sets.length) entries.push({ex: e.ex, sets});
    }
    if (!entries.length) return null;
    const out = {date: s.date, workout: s.workout, entries}; const u = num(s.updatedAt); if (u > 0) out.updatedAt = u;
    return out;
  }
  function cleanDated(kind, x, maxDate){
    if (!x || typeof x !== "object" || !okDate(x.date, maxDate)) return null;
    const out = {date: x.date}; const u = num(x.updatedAt); if (u > 0) out.updatedAt = u;
    if (kind === "bodyweight"){ const lb = num(x.lb); if (!(lb > 0 && lb < 1500)) return null; out.lb = lb; return out; }
    if (kind === "food"){ const k = num(x.kcal); if (!(k > 0 && k < 20000)) return null; out.kcal = k; const pr = num(x.protein); out.protein = pr >= 0 ? pr : null; return out; }
    if (kind === "measurements"){ let c = 0; for (const [k] of ALL_MEAS){ const v = num(x[k]); if (v > 0 && v < 1000){ out[k] = v; c++; } } return c ? out : null; }
    return null;
  }
  /** Same rule as atob() (forgiving base64): ASCII whitespace ignored, padding optional, nothing outside A-Z a-z 0-9 + /. */
  function isBase64(s){
    let t = String(s).replace(/[\t\n\f\r ]+/g, "");
    if (t.length % 4 === 0) t = t.replace(/={1,2}$/, "");
    return t.length > 0 && t.length % 4 !== 1 && /^[A-Za-z0-9+/]*$/.test(t);
  }
  function cleanPhoto(x, maxDate){
    if (!x || typeof x !== "object" || !okDate(x.date, maxDate) || typeof x.dataUrl !== "string") return null;
    const m = /^data:(image\/[a-z0-9.+-]+);base64,/i.exec(x.dataUrl); if (!m || !isBase64(x.dataUrl.slice(m[0].length))) return null;
    const id = typeof x.id === "string" && x.id.trim() ? x.id.trim().slice(0, 100) : null; if (!id) return null;
    const out = {id, date: x.date, mime: typeof x.mime === "string" && /^image\//.test(x.mime) ? x.mime : m[1], dataUrl: x.dataUrl};
    if (typeof x.note === "string" && x.note) out.note = x.note.slice(0, 500);
    if (typeof x.pose === "string" && x.pose) out.pose = x.pose.slice(0, 40);
    const u = num(x.updatedAt); if (u > 0) out.updatedAt = u; const ts = num(x.ts); if (ts > 0) out.ts = ts;
    return out;
  }
  const asArray = v => Array.isArray(v) ? v : (v && typeof v === "object") ? Object.values(v) : [];

  /** Parse a backup (string or object). Returns {ok:true, data, counts, skipped, exportedAt} or {ok:false, error}.
   *  opts.today ("YYYY-MM-DD", default: today on this device): entries dated more than a day after it are skipped as damaged. */
  function parseBackup(input, opts={}){
    const maxDate = addDays(isRealDate(opts.today) ? opts.today : ymd(new Date()), 1);
    let o = input;
    if (typeof input === "string"){
      try { o = JSON.parse(input); } catch(_){ return {ok:false, error:"This file isn’t a Coach backup. It isn’t valid JSON."}; }
    }
    if (!o || typeof o !== "object" || Array.isArray(o)) return {ok:false, error:"This file isn’t a Coach backup."};
    if (o.app !== "coach") return {ok:false, error:"This file isn’t a Coach backup. It doesn’t say it came from Coach."};
    if (o.format != null && !(Number(o.format) >= 1)) return {ok:false, error:"This backup has an unknown format."};
    if (Number(o.format) > 1) return {ok:false, error:"This backup is from a newer version of Coach. Update the app, then try again."};
    for (const k of ["sessions","bodyweight","measurements","food","photos"]){
      if (o[k] != null && typeof o[k] !== "object") return {ok:false, error:`This backup is damaged: “${k}” isn’t a list.`};
    }
    if (o.profile != null && (typeof o.profile !== "object" || Array.isArray(o.profile))) return {ok:false, error:"This backup is damaged: the profile isn’t readable."};
    const skipped = {sessions:0, bodyweight:0, measurements:0, food:0, photos:0};
    const sessions = {};
    for (const s of asArray(o.sessions)){ const c = cleanSession(s, maxDate); if (!c){ skipped.sessions++; continue; }
      const id = sessionId(c.date, c.workout); const prev = sessions[id];
      if (!prev || (c.updatedAt||0) >= (prev.updatedAt||0)) sessions[id] = c; }
    const dated = kind => { const m = {}; for (const x of asArray(o[kind])){ const c = cleanDated(kind, x, maxDate); if (!c){ skipped[kind]++; continue; }
      const prev = m[c.date]; m[c.date] = (prev && kind === "measurements") ? {...prev, ...c} : (!prev || (c.updatedAt||0) >= (prev.updatedAt||0)) ? c : prev; }
      return Object.values(m); };
    const bodyweight = dated("bodyweight"), measurements = dated("measurements"), food = dated("food");
    const photos = []; const seen = new Set();
    for (const x of asArray(o.photos)){ const c = cleanPhoto(x, maxDate); if (!c || seen.has(c.id)){ skipped.photos++; continue; } seen.add(c.id); photos.push(c); }
    const profile = cleanProfile(o.profile, maxDate);
    const data = {profile, sessions, bodyweight, measurements, food, photos};
    const counts = {sessions: Object.keys(sessions).length, sets: Object.values(sessions).reduce((a,s)=>a+s.entries.reduce((b,e)=>b+e.sets.length,0),0),
      bodyweight: bodyweight.length, measurements: measurements.length, food: food.length, photos: photos.length,
      profile: !!profile && Object.keys(profile).length > 0, targets: profile && profile.targets ? Object.keys(profile.targets).length : 0};
    const total = counts.sessions + counts.bodyweight + counts.measurements + counts.food + counts.photos + (counts.profile ? 1 : 0);
    if (!total) return {ok:false, error:"This backup has no data Coach can read."};
    const exportedAt = typeof o.exportedAt === "string" && /^\d{4}-\d{2}-\d{2}T/.test(o.exportedAt) && !isNaN(Date.parse(o.exportedAt)) ? o.exportedAt : null;
    return {ok:true, data, counts, skipped, exportedAt};
  }

  const newer = (inc, cur) => (Number(inc && inc.updatedAt) || 0) > (Number(cur && cur.updatedAt) || 0);
  /** Merge parsed backup data into current data. Union by id/date, the newer updatedAt wins (ties keep current).
   *  Measurements merge field by field (one date can hold chest from the phone and arms from the file); the newer
   *  record's values win where both have the same field.
   *  cur = {profile, sessions:{id:..}, bw:[], meas:[], food:[]}; inc = parseBackup(...).data. Returns new objects. */
  function mergeData(cur, inc){
    const sessions = {...(cur.sessions||{})};
    for (const [id, s] of Object.entries(inc.sessions||{})) if (!sessions[id] || newer(s, sessions[id])) sessions[id] = s;
    const byFields = (c, x) => { const out = newer(x, c) ? {...c, ...x} : {...x, ...c};
      const u = Math.max(Number(c.updatedAt) || 0, Number(x.updatedAt) || 0); if (u > 0) out.updatedAt = u; else delete out.updatedAt; return out; };
    const byDate = (curArr, incArr, fieldwise) => { const m = {}; for (const x of curArr||[]) if (x && isDate(x.date)) m[x.date] = x;
      for (const x of incArr||[]){ const c = m[x.date];
        if (!c) m[x.date] = x; else if (fieldwise) m[x.date] = byFields(c, x); else if (newer(x, c)) m[x.date] = x; }
      return Object.values(m).sort((a,b)=>a.date<b.date?-1:1); };
    let profile = cur.profile ? {...cur.profile} : null;
    if (inc.profile){
      profile = profile || {};
      for (const [k, v] of Object.entries(inc.profile)){
        if (k === "targets") continue;
        if (v === null || v === undefined || v === "") continue;   // present = has a value
        profile[k] = v;
      }
      const t = {...((cur.profile||{}).targets||{})};
      for (const [ex, v] of Object.entries(inc.profile.targets||{})) if (!t[ex] || String(v.date) >= String(t[ex].date)) t[ex] = v;
      profile.targets = t;
    }
    return {profile, sessions, bw: byDate(cur.bw, inc.bodyweight), meas: byDate(cur.meas, inc.measurements, true), food: byDate(cur.food, inc.food)};
  }
  /** Replace: the file's data becomes the whole dataset. */
  function replaceData(inc){
    return {profile: inc.profile ? {...inc.profile, targets: {...(inc.profile.targets||{})}} : null, sessions: {...(inc.sessions||{})},
      bw: (inc.bodyweight||[]).slice(), meas: (inc.measurements||[]).slice(), food: (inc.food||[]).slice()};
  }
  /** Build an export object (photos passed in already converted to {id,date,pose,note,mime,dataUrl}). */
  function buildBackup(d, photos, now){
    const sessions = Object.values(d.sessions||{}).filter(s => s && isDate(s.date) && (s.entries||[]).length)
      .sort((a,b)=> a.date<b.date?-1:a.date>b.date?1:0);
    const byDate = arr => (arr||[]).filter(x=>x && isDate(x.date)).slice().sort((a,b)=>a.date<b.date?-1:1);
    return {app:"coach", format:1, exportedAt: (now || new Date()).toISOString(), version: VERSION,
      profile: P0(d.profile), sessions, bodyweight: byDate(d.bw), measurements: byDate(d.meas), food: byDate(d.food), photos: photos || []};
  }

  const api = { VERSION, GROUP, PROGRAM, WORKOUTS, EX_INFO, ALL_EX, WEEKDAY_PLAN, MEAS, MEAS_EXTRA, ALL_MEAS, MAP_SITES, EST_MSG, DEFAULT_PROFILE, ACT, MODES, MODE_DESC, MONTHS, DAYS,
    esc, pad, ymd, parseYmd, addDays, daysBetween, fmtDate, fmtDay, round1, fmtW, slug, isDate, isRealDate, isBase64, fmtRest, railColor, sessionId, e1rm, setsText, lineChart,
    fmt1, fmtChange, fmtFtIn, navyBodyFat, ffmiOf,
    profileOf: P0, makeLogic, parseBackup, mergeData, replaceData, buildBackup, cleanProfile };
  root.CoachLogic = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
