/* Coach v1.1.0 - user interface. Depends on js/logic.js (CoachLogic) and js/store.js (CoachStore). */
(function () {
  "use strict";
  const C = window.CoachLogic, Store = window.CoachStore;
  const {PROGRAM, GROUP, WORKOUTS, EX_INFO, ALL_EX, ALL_MEAS, ACT, MODES, MODE_DESC, VERSION, fmt1, fmtChange, fmtFtIn,
    esc, pad, ymd, parseYmd, addDays, daysBetween, fmtDate, fmtDay, round1, fmtW, slug, isDate, fmtRest, railColor, sessionId, setsText, lineChart} = C;
  const D = Store.data;
  const todayStr = () => ymd(new Date());
  const L = C.makeLogic(D, {today: todayStr});
  const P = L.P;
  const $ = (s, el = document) => el.querySelector(s);
  const main = $("#main");
  const hhmm = () => { const d = new Date(); return `${pad(d.getHours())}:${pad(d.getMinutes())}`; };
  const cap = s => s ? s[0].toUpperCase() + s.slice(1) : s;
  const sign = v => (v >= 0 ? "+" : "") + round1(v);
  const plural = (n, one, many) => `${n} ${n === 1 ? one : (many || one + "s")}`;
  // Names can come from an imported file, so never let "constructor" or "toString" find an inherited value.
  const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k) ? o[k] : undefined;
  const exInfo = n => own(EX_INFO, n), progOf = w => own(PROGRAM, w), groupOf = w => own(GROUP, w);
  /** The prescription a Workout card uses: the workout's own entry, else the exercise's first one as an extra. */
  function defFor(name, workout){
    const inPlan = (progOf(workout) || []).find(e => e.n === name);
    return inPlan || {...(exInfo(name) || {n: name, s: 3, lo: 8, hi: 12, rest: 90}), n: name, extra: true};
  }

  // ---------- UI state (not saved data) ----------
  const S = { tab: "today", trainDate: null, trainWorkout: null, progressEx: null, measKey: "armFlexL", cmpA: null, cmpB: null,
    extras: {}, skip: new Set(), skipAll: false, rest: null, photos: [], photosLoaded: false, photoError: null, photoBusy: false,
    urls: new Map(), day: todayStr(), remind: false, updateWorker: null, updateRequested: false, sheet: null };

  // ---------- toasts & errors ----------
  let toastEl = null, toastTimer = 0;
  function toast(msg, ms = 2600){
    if (toastEl) toastEl.remove(); clearTimeout(toastTimer);
    const t = document.createElement("div"); t.className = "toast"; t.setAttribute("role", "status"); t.textContent = msg;
    document.body.appendChild(t); toastEl = t;
    toastTimer = setTimeout(() => { t.remove(); if (toastEl === t) toastEl = null; }, ms);
  }
  function announce(msg){ const l = $("#live"); if (l){ l.textContent = ""; setTimeout(() => { l.textContent = msg; }, 30); } }
  function failMsg(e){
    const c = e && e.code;
    return c === "quota" ? "Storage is full, so that wasn’t saved. Export a backup, then delete old entries you don’t need." :
      c === "baddate" ? "Pick a date up to today." :
      c === "blocked" ? "This browser is blocking storage, so Coach can’t save. Turn off private browsing or allow website data." :
      c === "corrupt" ? "Some saved data couldn’t be read, so Coach won’t overwrite it. Export a backup in Settings." :
      c === "unavailable" ? "Photo storage isn’t available in this browser." : "Couldn’t save. Try again.";
  }
  function fail(e){ console.warn("Coach: save failed", e); toast(failMsg(e), 4500); }
  /** Run a synchronous store write; on failure nothing changed, so just explain it. */
  function save(fn, ok){
    try { const r = fn(); render(); if (ok) toast(ok); return r; }
    catch (e){ fail(e); render(); return undefined; }
  }

  // ---------- UI persistence (per browser tab, survives reloads) ----------
  // The chosen workout and date belong to the day they were picked on. They carry over to a new day only while a
  // workout is still going (a set logged in the last 3 hours), so a session that runs past midnight stays in one piece.
  const ACTIVE_MS = 3 * 3600 * 1000;
  function recentSession(date, workout){
    if (!isDate(date) || !workout) return false;
    const s = L.getSession(date, workout); return !!s && Date.now() - (Number(s.updatedAt) || 0) < ACTIVE_MS;
  }
  function saveUI(){ try { sessionStorage.setItem("coach.ui", JSON.stringify({day: todayStr(), tab: S.tab, trainDate: S.trainDate, trainWorkout: S.trainWorkout, progressEx: S.progressEx, measKey: S.measKey})); } catch (_){} }
  function restoreUI(){
    try {
      const u = JSON.parse(sessionStorage.getItem("coach.ui") || "null"); if (!u) return;
      if (VIEWS[u.tab]) S.tab = u.tab;
      const keep = u.day === todayStr() || recentSession(u.trainDate, u.trainWorkout);
      if (keep && isDate(u.trainDate) && u.trainDate <= todayStr()) S.trainDate = u.trainDate;
      if (keep && typeof u.trainWorkout === "string") S.trainWorkout = u.trainWorkout || null;
      if (typeof u.progressEx === "string") S.progressEx = u.progressEx;
      if (ALL_MEAS.some(m => m[0] === u.measKey)) S.measKey = u.measKey;
    } catch (_){}
  }

  // ---------- theme ----------
  function applyTheme(){
    const th = (D.settings || {}).theme; const root = document.documentElement;
    if (th === "light" || th === "dark") root.setAttribute("data-theme", th); else root.removeAttribute("data-theme");
    document.querySelectorAll('meta[name="theme-color"]').forEach(m => {
      if (!m.dataset.orig) m.dataset.orig = m.getAttribute("content");
      m.setAttribute("content", th === "light" ? "#ECEEF1" : th === "dark" ? "#15181C" : m.dataset.orig);
    });
  }

  // ---------- rendering ----------
  let raf = 0;
  function render(){ if (raf) return; raf = requestAnimationFrame(() => { raf = 0; doRender(); }); }
  function doRender(){
    if (raf){ cancelAnimationFrame(raf); raf = 0; }
    renderHeader();
    const vals = {}; let focus = null, sel = null;
    main.querySelectorAll("input[id],select[id],textarea[id]").forEach(el => { if (el.type !== "file" && el.type !== "checkbox") vals[el.id] = el.value; });
    const a = document.activeElement; if (a && a.id && main.contains(a)){ focus = a.id; try { sel = [a.selectionStart, a.selectionEnd]; } catch (_){} }
    const st = main.scrollTop;
    let pre = "";
    if (!Store.available) pre += `<p class="status warn">This browser is blocking storage, so nothing you enter will be saved. Turn off private browsing or allow website data.</p>`;
    if (Store.loadIssues.length) pre += `<p class="status warn">Some saved data couldn’t be read, so that part starts empty. A copy was kept on this phone and goes into backups you export in Settings.</p>`;
    main.innerHTML = pre + VIEWS[S.tab]();
    watchMap();
    if (!S.skipAll) for (const [id, v] of Object.entries(vals)){ const el = document.getElementById(id); if (el && main.contains(el) && el.dataset.fresh !== "1" && !S.skip.has(id) && el.type !== "file") el.value = v; }
    S.skip.clear(); S.skipAll = false;
    if (focus){ const el = document.getElementById(focus); if (el){ el.focus({preventScroll: true}); try { if (sel && sel[0] != null) el.setSelectionRange(sel[0], sel[1]); } catch (_){} } }
    main.scrollTop = st;
  }
  const TITLES = {today: "Today", train: "Workout", progress: "Progress", body: "Body", fuel: "Fuel"};
  function renderHeader(){
    const t = todayStr(); const plan = L.planFor(t);
    $("#title").textContent = TITLES[S.tab];
    $("#todayChip").innerHTML = plan ? `<span class="dot" style="background:${railColor(GROUP[plan])}"></span>Today: ${esc(plan)}` : `<span class="dot" style="background:var(--line)"></span>Rest day`;
  }
  function setTab(t, opts = {}){
    if (!VIEWS[t]) return;
    S.tab = t;
    document.querySelectorAll("#tabs button").forEach(b => { const on = b.dataset.tab === t; b.setAttribute("aria-selected", String(on)); b.tabIndex = on ? 0 : -1; });
    main.setAttribute("aria-labelledby", "tab-" + t);
    main.innerHTML = ""; main.scrollTop = 0; doRender(); saveUI();
    if (opts.focusId){ const el = document.getElementById(opts.focusId); if (el) el.focus(); }
  }
  /** opts.date / opts.workout open the Workout tab on that day and workout (e.g. a missed session); else today's plan. */
  function goTo(where, opts = {}){
    if (where === "settings"){ openSettings(); return; }
    if (where === "train"){
      S.trainDate = isDate(opts.date) && opts.date <= todayStr() ? opts.date : null;
      S.trainWorkout = S.trainDate && opts.workout ? opts.workout : null; S.skipAll = true;
    }
    setTab(where);
  }
  $("#tabs").addEventListener("click", e => { const b = e.target.closest("button[data-tab]"); if (b) setTab(b.dataset.tab); });
  $("#settingsBtn").addEventListener("click", () => openSettings());
  $("#tabs").addEventListener("keydown", e => {
    const keys = ["ArrowLeft", "ArrowRight", "Home", "End"]; if (!keys.includes(e.key)) return;
    const btns = [...document.querySelectorAll("#tabs button")]; const i = btns.findIndex(b => b.dataset.tab === S.tab);
    const j = e.key === "Home" ? 0 : e.key === "End" ? btns.length - 1 : (i + (e.key === "ArrowRight" ? 1 : -1) + btns.length) % btns.length;
    e.preventDefault(); setTab(btns[j].dataset.tab); btns[j].focus();
  });

  // =====================================================================
  // TODAY
  // =====================================================================
  function todayHTML(){
    const t = todayStr(); const p = P(); const plan = L.planFor(t); const nxt = L.nextPlanned(t); const n = L.nutrition();
    const settings = D.settings || {};
    let h = "";
    const firstRun = !settings.onboarded && !Store.hasData();
    if (firstRun){
      h += `<section class="panel onboard" aria-labelledby="obTitle"><h2 id="obTitle" style="margin-top:0">Welcome to Coach</h2>
        <p class="small">Your home dumbbell program, suggested weights, bodyweight and food targets. Everything stays on this phone and works offline.</p>
        <p class="small">Used Coach before? Bring your data over with a backup file.</p>
        <div class="btn-row"><button class="btn" type="button" id="obImport">Import a backup</button><button class="btn ghost" type="button" id="obFresh">Start fresh</button></div></section>`;
    }
    if (!firstRun && L.reminderDue(hhmm(), t)){
      h += `<div class="banner" role="note"><div><strong>Time to train.</strong><br><span class="small">${esc(plan)} isn’t logged yet today.</span></div><button class="btn slim" type="button" data-go="train">Start</button></div>`;
    }
    const setsToday = L.setsLoggedOn(t);
    let phase = "";
    if (t < p.startDate) phase = `Your program starts ${fmtDay(p.startDate)}.`;
    else if (t < p.fullStart) phase = `Ease-in phase: A workouts on Mon, Wed and Fri. Leave 2–3 reps in the tank. The full 6-day split starts ${fmtDay(p.fullStart)}.`;
    h += `<section class="panel rail" style="--railc:${plan ? railColor(GROUP[plan]) : "var(--line)"}" aria-labelledby="todayPlan">
      <div class="small muted">${esc(fmtDay(t))}</div>
      <div class="big" id="todayPlan" style="margin:4px 0 8px">${plan ? esc(plan) : "Rest day"}</div>
      ${plan ? `<p class="small muted">${PROGRAM[plan].length} exercises${setsToday ? ` · ${setsToday} set${setsToday > 1 ? "s" : ""} logged` : ""}</p>`
        : `<p class="small">${nxt ? `Next: <strong>${esc(nxt.workout)}</strong> on ${esc(fmtDay(nxt.date))}. ` : ""}Recover today: eat well and sleep.${setsToday ? ` ${setsToday} set${setsToday > 1 ? "s" : ""} logged.` : ""}</p>`}
      <button class="btn block" type="button" data-go="train" id="startWorkout">${plan ? (setsToday ? "Continue workout" : "Start workout") : "Open Workout"}</button>
      ${phase ? `<p class="note">${esc(phase)}</p>` : ""}</section>`;

    // suggested weights for today's (or the next) workout
    const show = plan || (nxt && nxt.workout);
    if (show){
      h += `<h2>${plan ? "Today’s weights" : `Next: ${esc(show)}`}</h2><div class="panel rail" style="--railc:${railColor(GROUP[show])}">
        ${!plan && nxt ? `<p class="small muted">For ${esc(fmtDay(nxt.date))}.</p>` : ""}<ul class="list">`;
      for (const e of PROGRAM[show]){
        const sg = L.suggestion(e.n, e);
        const w = sg.bw ? "BW" : sg.w == null ? "—" : `${fmtW(sg.w)}<span class="unit">lb${e.one ? "" : " each"}</span>`;
        h += `<li><div class="sug-row"><span>${esc(e.n)}</span><span class="w">${w}</span></div>
          <div class="small muted">${sg.src === "coach" ? '<span class="tag accent">Saved target</span> ' : ""}<span class="${sg.up ? "up" : sg.down ? "down" : ""}">${esc(sg.why)}</span></div></li>`;
      }
      h += `</ul></div>`;
    }

    // nutrition
    const f = L.foodOn(t);
    const meter = (v, goal) => { const pct = goal > 0 ? Math.min(100, Math.round(v / goal * 100)) : 0; return `<div class="meter${v > goal * 1.1 ? " over" : ""}" role="img" aria-label="${pct}% of target"><span style="width:${pct}%"></span></div>`; };
    h += `<h2>Fuel</h2><div class="panel rail" style="--railc:var(--body)">
      <div class="spread" style="align-items:flex-end"><div><div class="small muted">Eat today · ${esc(cap(n.mode))}</div><span class="big">${n.target.toLocaleString()}</span><span class="unit">kcal</span></div>
      <div style="text-align:right"><div class="small muted">Protein</div><span class="mid">${n.protein}</span><span class="unit">g</span></div></div>
      ${f ? `<div style="margin-top:10px"><div class="spread small"><span>Eaten</span><span><strong>${Number(f.kcal).toLocaleString()}</strong> of ${n.target.toLocaleString()} kcal</span></div>${meter(Number(f.kcal), n.target)}
        <div class="spread small"><span>Protein</span><span>${f.protein != null ? `<strong>${f.protein}</strong> of ${n.protein} g` : "not logged"}</span></div>${f.protein != null ? meter(Number(f.protein), n.protein) : ""}</div>`
        : `<p class="small muted" style="margin-top:8px">No food logged today.</p>`}
      <button class="btn ghost block" type="button" data-go="fuel" style="margin-top:6px">${f ? "Update food log" : "Log food"}</button></div>`;

    // quick bodyweight
    const b = L.bwSorted(); const lastB = b[b.length - 1]; const r = L.bwRate(28); const todayB = b.find(x => x.date === t);
    h += `<h2>Bodyweight</h2><div class="panel"><div class="spread"><div>${lastB ? `<span class="big">${round1(L.currentBW())}</span><span class="unit">lb</span>` : `<span class="big" aria-label="No weigh-in yet">—</span>`}</div>
      <div class="small" style="text-align:right">${lastB ? `Last weigh-in ${esc(fmtDate(lastB.date))}` : `Not logged yet<br><span class="muted">Targets use your start weight, ${fmtW(L.currentBW())} lb</span>`}${r ? `<br><span class="${r.perWeek > 0 ? "up" : ""}">${sign(r.perWeek)} lb/week</span>` : ""}</div></div>
      <form class="row nowrap" id="qbwForm" style="margin-top:10px"><label class="sr-only" for="qbw">Today’s bodyweight in lb</label>
      <input type="number" inputmode="decimal" step="any" id="qbw" placeholder="${todayB ? `Today: ${todayB.lb} lb` : "Today, lb"}"><button class="btn" type="submit">Save</button></form></div>`;

    // this week + streak
    // Planned sessions done (an unplanned extra session is noted separately, so it never reads "7 of 6").
    const wk = L.weekSummary(t); const streak = L.streak(t); const extraDone = wk.done - wk.plannedDone;
    h += `<h2>This week</h2><div class="panel"><div class="spread" style="align-items:flex-end"><div><span class="big">${wk.plannedDone}</span><span class="unit nw">of ${wk.planned}</span>
      <div class="small muted">planned session${wk.planned === 1 ? "" : "s"} done${extraDone > 0 ? ` · +${plural(extraDone, "extra session")}` : ""}</div></div>
      <div style="text-align:right"><div class="small muted">Streak</div><span class="mid">${streak}</span><span class="unit nw">in a row</span></div></div>
      <div class="week">${wk.days.map((d, i) => { const missed = !!d.workout && !d.logged && d.date < t;
        return `<div class="d${d.workout ? " plan" : ""}${d.logged ? " done" : ""}${missed ? " missed" : ""}${d.today ? " today" : ""}" style="--railc:${d.workout ? railColor(GROUP[d.workout]) : "var(--ok)"}" title="${esc(fmtDay(d.date))}: ${esc(d.workout || "rest")}${d.logged ? " (logged)" : missed ? " (missed)" : ""}"><span aria-hidden="true">${"MTWTFSS"[i]}</span><span class="sr-only">${esc(fmtDay(d.date))}: ${esc(d.workout || "rest day")}${d.logged ? ", logged" : missed ? ", missed" : ""}</span><i aria-hidden="true"></i></div>`; }).join("")}</div>
      <p class="note">Streak counts planned sessions logged in a row. Today counts once you log it.</p></div>`;

    // recent PRs
    const prs = L.recentPRs(30, t).slice(0, 5);
    h += `<h2>Recent PRs</h2>` + (prs.length ? `<div class="panel"><ul class="list">${prs.map(x => `<li class="sug-row"><span><span class="dot" style="background:${railColor(x.group)}"></span> ${esc(x.ex)}</span><span class="small nw">${x.bw ? `${x.set.r} reps` : `${fmtW(x.set.w)} lb × ${x.set.r}`} · ${esc(fmtDate(x.date))}</span></li>`).join("")}</ul></div>`
      : `<div class="empty">${L.sessionsSorted().length ? "No PRs in the last 30 days. Beat an earlier session’s best set to get one." : "Log workouts and your personal records show up here."}</div>`);

    // tips (rule-based, from stored data only)
    if (!firstRun){
      const tips = L.tips({lastBackupAt: settings.lastBackupAt ?? null, now: Date.now()});
      const goLabel = {body: "Open Body", fuel: "Open Fuel", train: "Open Workout", settings: "Open Settings"};
      const goAttrs = x => `data-go="${x.tab}"${x.date ? ` data-date="${esc(x.date)}"` : ""}${x.workout ? ` data-workout="${esc(x.workout)}"` : ""}`;
      if (tips.length) h += `<h2>Tips</h2><div class="panel"><ul class="list tips">${tips.map(x => `<li><span>${esc(x.text)}${x.tab ? ` <button type="button" class="linkish" ${goAttrs(x)}>${goLabel[x.tab]}</button>` : ""}</span></li>`).join("")}</ul></div>`;
    }
    return h;
  }

  // =====================================================================
  // WORKOUT
  // =====================================================================
  function currentWorkout(date){
    const day = L.sessionsSorted().filter(s => s.date === date);
    return S.trainWorkout || L.planFor(date) || (day.length ? day[day.length - 1].workout : null) || null;
  }
  function trainHTML(){
    const t = todayStr(); const plan = L.planFor(t); const p = P();
    const date = S.trainDate || t; const workout = currentWorkout(date);
    const nxt = L.nextPlanned(t);
    // Any workout already logged on this date can be opened, even one that isn't in the program (from a backup).
    const opts = WORKOUTS.slice();
    for (const w of [...L.sessionsSorted().filter(x => x.date === date).map(x => x.workout), workout]) if (w && !opts.includes(w)) opts.push(w);
    let h = `<div class="panel"><div class="grid2"><div><label for="trainDate">Date</label><input type="date" id="trainDate" data-fresh="1" value="${date}" max="${t}"></div>
      <div><label for="trainWorkout">Workout</label><select id="trainWorkout" data-fresh="1"><option value="">Choose…</option>${opts.map(w => `<option ${w === workout ? "selected" : ""}>${esc(w)}</option>`).join("")}</select></div></div>
      <p class="note">${date === t ? (plan ? `Planned for today: ${esc(plan)}.` : `Rest day today.${nxt ? ` Next up: ${esc(nxt.workout)} on ${esc(fmtDay(nxt.date))}.` : ""}`) : `Editing ${esc(fmtDay(date))}.`}${date < p.fullStart ? " Ease-in phase: leave 2–3 reps in the tank." : ""}</p></div>`;
    if (!workout) return h + `<div class="empty">${plan || date !== t ? "Pick a workout above." : "Recovery day. Eat well and sleep. If you want to train anyway, pick a workout above."}</div>`;
    const sess = L.getSession(date, workout); const list = (progOf(workout) || []).slice();
    const extraNames = [...(sess?.entries || []).map(x => x.ex), ...(S.extras[sessionId(date, workout)] || [])];
    for (const n of extraNames) if (!list.some(e => e.n === n)) list.push(defFor(n, workout));
    const step = Number(p.stepLb) || 2.5;
    for (const e of list){
      const id = slug(e.n); const sg = L.suggestion(e.n, e); const hist = L.exHistory(e.n).filter(x => x.date < date); const last = hist[hist.length - 1];
      const logged = (sess?.entries || []).find(x => x.ex === e.n)?.sets || [];
      const lastW = logged.length ? logged[logged.length - 1].w : (sg.w ?? "");
      const pr = logged.length && L.isPR(e.n, date);
      const group = groupOf(workout) || exInfo(e.n)?.group;
      const unitW = `lb${e.one ? "" : " each"}`;
      const n = esc(e.n);
      h += `<section class="panel rail" style="--railc:${railColor(group)}" aria-labelledby="h-${id}" id="ex-${id}">
        <div class="spread"><h3 id="h-${id}">${n}${pr ? '<span class="pr-badge">PR</span>' : ""}</h3><span class="small muted"><span aria-hidden="true">${logged.length}/${e.s}</span><span class="sr-only">${logged.length} of ${e.s} sets logged</span></span></div>
        <p class="small muted">${e.s} sets of ${e.lo}–${e.hi} reps${e.side ? " per side" : ""}, rest ${fmtRest(e.rest)}${e.one ? ". One dumbbell" : ""}${e.bw ? ". Bodyweight" : ""}${e.extra ? ". Extra exercise" : ""}</p>
        <div class="spread" style="align-items:flex-end;margin:8px 0 4px"><div>${sg.bw ? `<span class="big">BW</span>` : sg.w == null ? `<span class="big">—</span>` : `<span class="big">${fmtW(sg.w)}</span><span class="unit">${unitW}</span>`}</div>
        ${sg.up ? `<span class="small up">Go up</span>` : sg.down ? `<span class="small down">Drop</span>` : ""}</div>
        <p class="target-why">${sg.src === "coach" ? '<span class="tag accent">Saved target</span> ' : ""}${esc(sg.why)}</p>
        ${last ? `<p class="small">Last time (${esc(fmtDate(last.date))}): ${esc(setsText(last.sets))}</p>` : ""}
        ${logged.length ? `<div class="chips" style="margin:8px 0">${logged.map((x, i) => `<span class="chip has-x"><b>${x.w ? fmtW(x.w) : "BW"}</b>× ${x.r}<button type="button" aria-label="Remove set ${i + 1} of ${n}" data-rm="${n}" data-i="${i}">×</button></span>`).join("")}</div>` : ""}
        <div class="log-grid">
          <div><label class="stepper-label" for="w-${id}">Weight (${e.bw ? "added lb" : unitW})</label><div class="stepper">
            <button type="button" data-step="w" data-ex="${n}" data-d="-1" aria-label="Weight down ${fmtW(step)} lb">−</button>
            <input type="number" inputmode="decimal" step="any" min="0" id="w-${id}" placeholder="${e.bw ? "+lb" : "lb"}" value="${esc(lastW)}">
            <button type="button" data-step="w" data-ex="${n}" data-d="1" aria-label="Weight up ${fmtW(step)} lb">+</button></div></div>
          <div><label class="stepper-label" for="r-${id}">Reps</label><div class="stepper">
            <button type="button" data-step="r" data-ex="${n}" data-d="-1" data-lo="${e.lo}" aria-label="One rep fewer">−</button>
            <input type="number" inputmode="numeric" pattern="[0-9]*" step="1" min="1" id="r-${id}" placeholder="${e.lo}–${e.hi}">
            <button type="button" data-step="r" data-ex="${n}" data-d="1" data-lo="${e.lo}" aria-label="One rep more">+</button></div></div>
        </div>
        <div class="btn-row"><button class="btn" type="button" data-add="${n}" data-rest="${e.rest}" style="flex:2 1 auto">Log set</button><button class="btn ghost" type="button" data-target="${n}" style="flex:1 1 auto">Set next weight</button></div>
        <p class="note">${esc(e.cue || "")}</p></section>`;
    }
    const others = ALL_EX.filter(n => !list.some(e => e.n === n));
    h += `<div class="panel"><label for="extraEx">Add another exercise</label><div class="row nowrap"><select id="extraEx"><option value="">Choose…</option>${others.map(n => `<option>${esc(n)}</option>`).join("")}</select><button class="btn ghost" type="button" id="addExtra">Add</button></div></div>`;
    return h;
  }
  function logSet(btn){
    const name = btn.dataset.add, id = slug(name);
    const wEl = document.getElementById("w-" + id), rEl = document.getElementById("r-" + id);
    const w = wEl.value === "" ? 0 : Number(wEl.value), r = Number(rEl.value);
    if (!(r > 0)){ rEl.focus(); toast("Enter your reps first."); return; }
    if (!Number.isFinite(w) || w < 0 || w > 1000 || r > 300){ toast("That number looks wrong. Check the weight and reps."); return; }
    const date = S.trainDate || todayStr(); const workout = S.trainWorkout || L.planFor(date) || $("#trainWorkout").value;
    if (!workout){ toast("Pick a workout first."); return; }
    unlockAudio();
    const wasPR = L.isPR(name, date);
    try { Store.addSets(date, workout, name, [{w, r}]); }
    catch (e){ fail(e); return; }
    // Pin the day and workout, so sets logged after midnight still go into this session.
    S.trainDate = date; S.trainWorkout = workout; rEl.value = ""; S.skip.add("w-" + id); saveUI();
    startRest(Number(btn.dataset.rest) || 90, "next set");
    render();
    if (!wasPR && L.isPR(name, date)) toast(`PR! Best ${name} yet.`); else announce(`Logged ${r} reps${w ? ` at ${fmtW(w)} lb` : ""}.`);
  }
  function stepInput(btn){
    const id = slug(btn.dataset.ex), d = Number(btn.dataset.d);
    if (btn.dataset.step === "w"){
      const el = document.getElementById("w-" + id); if (!el) return;
      const step = Number(P().stepLb) || 2.5;
      const v = Math.max(0, Math.round(((Number(el.value) || 0) + d * step) * 100) / 100);
      el.value = String(v);
    } else {
      const el = document.getElementById("r-" + id); if (!el) return;
      const lo = Number(btn.dataset.lo) || 8;
      const v = el.value === "" ? lo : Math.max(1, Math.min(300, Math.round(Number(el.value) || 0) + d));
      el.value = String(v);
    }
  }
  function openTargetSheet(name){
    // Same prescription as the card it was opened from (Legs B's goblet squat is 2x12-15, Legs A's is 4x8-12).
    const p = P(); const tgt = own(p.targets || {}, name); const info = defFor(name, currentWorkout(S.trainDate || todayStr())); const sg = L.suggestion(name, info);
    const step = Number(p.stepLb) || 2.5; const start = tgt ? tgt.w : (sg.w ?? "");
    // With no sets of this exercise logged in the session on screen, its weight field follows the new suggestion.
    const syncWeightField = () => {
      const date = S.trainDate || todayStr(); const wk = currentWorkout(date); const sess = wk ? L.getSession(date, wk) : null;
      if (!(sess?.entries || []).some(e => e.ex === name && (e.sets || []).length)) S.skip.add("w-" + slug(name));
    };
    openSheet(`<h2 id="sheetTitle">Set next weight</h2><p><strong>${esc(name)}</strong></p>
      <label for="tgtW">Weight next time (${info.bw ? "added lb" : `lb${info.one ? "" : " each"}`})</label>
      <div class="stepper"><button type="button" data-tstep="-1" aria-label="Down ${fmtW(step)} lb">−</button><input type="number" inputmode="decimal" step="any" min="0" id="tgtW" value="${esc(start)}"><button type="button" data-tstep="1" aria-label="Up ${fmtW(step)} lb">+</button></div>
      <p class="note">${tgt ? `Saved now: ${fmtW(tgt.w)} lb (set ${esc(fmtDate(tgt.date))}, “${esc(tgt.why || "")}”). ` : ""}Shows as the suggested weight until you log this exercise on a later day.</p>
      <div class="btn-row"><button class="btn" id="tgtSave" type="button">Save</button>${tgt ? `<button class="btn ghost" id="tgtClear" type="button">Remove target</button>` : ""}<button class="btn ghost" data-close type="button">Cancel</button></div>`, {
      onClick(e, back, close){
        const ts = e.target.closest("[data-tstep]");
        if (ts){ const el = $("#tgtW", back); el.value = String(Math.max(0, Math.round(((Number(el.value) || 0) + Number(ts.dataset.tstep) * step) * 100) / 100)); return; }
        if (e.target.id === "tgtSave"){
          const raw = $("#tgtW", back).value; const w = Number(raw);
          if (raw === "" || !Number.isFinite(w) || w < 0 || w > 1000){ toast("Enter a weight in lb."); return; }
          syncWeightField();
          const saved = save(() => Store.saveProfile(cur => ({targets: {...(cur.targets || {}), [name]: {w, why: "Set manually", date: todayStr()}}})), `Next ${name}: ${fmtW(w)} lb.`);
          if (saved !== undefined) close();
        }
        if (e.target.id === "tgtClear"){
          syncWeightField();
          const saved = save(() => Store.saveProfile(cur => { const targets = {...(cur.targets || {})}; delete targets[name]; return {targets}; }), "Saved target removed.");
          if (saved !== undefined) close();
        }
      }
    });
  }

  // ---------- rest timer (lives outside <main>, so it survives re-renders and tab switches) ----------
  const REST_KEY = "coach.rest";
  let restTimer = 0, restHide = 0, wake = null, actx = null;
  function saveRest(){ try { if (S.rest) sessionStorage.setItem(REST_KEY, JSON.stringify(S.rest)); else sessionStorage.removeItem(REST_KEY); } catch (_){} }
  function restoreRest(){
    try {
      const r = JSON.parse(sessionStorage.getItem(REST_KEY) || "null");
      if (r && r.end + 4000 > Date.now()){ S.rest = r; if (r.end <= Date.now()) r.fired = true; runRest(); }
      else sessionStorage.removeItem(REST_KEY);
    } catch (_){}
  }
  const fmtLeft = s => `${Math.floor(s / 60)}:${pad(s % 60)}`;
  function runRest(){ clearInterval(restTimer); clearTimeout(restHide); restTimer = setInterval(tickRest, 250); renderRest(); tickRest(); if (S.rest && S.rest.end > Date.now()) requestWake(); }
  function startRest(sec, label){ S.rest = {end: Date.now() + sec * 1000, label, total: sec, fired: false}; saveRest(); runRest(); }
  function addRest(sec){ if (!S.rest) return; S.rest.end = Math.max(S.rest.end, Date.now()) + sec * 1000; S.rest.fired = false; saveRest(); runRest(); }
  function stopRest(){ S.rest = null; clearInterval(restTimer); clearTimeout(restHide); saveRest(); renderRest(); releaseWake(); }
  function tickRest(){
    if (!S.rest) return;
    const left = Math.max(0, Math.ceil((S.rest.end - Date.now()) / 1000));
    const el = $("#restLeft");
    if (left > 0){ if (el) el.textContent = fmtLeft(left); return; }
    clearInterval(restTimer);
    if (!S.rest.fired){
      S.rest.fired = true; saveRest();
      if (Date.now() - S.rest.end < 5000){ try { navigator.vibrate && navigator.vibrate([200, 100, 200]); } catch (_){} beep(); }
      announce("Rest over. Time for the next set.");
    }
    renderRest(); releaseWake();
    clearTimeout(restHide); restHide = setTimeout(() => { if (S.rest && S.rest.end <= Date.now()) stopRest(); }, Math.max(500, S.rest.end + 4000 - Date.now()));
  }
  function renderRest(){
    const slot = $("#restSlot"); const had = document.activeElement && slot.contains(document.activeElement) ? document.activeElement.id : null;
    if (!S.rest){ slot.innerHTML = ""; return; }
    const done = S.rest.end <= Date.now(); const left = Math.max(0, Math.ceil((S.rest.end - Date.now()) / 1000));
    slot.innerHTML = `<div class="rest-bar${done ? " done" : ""}" role="timer" aria-label="Rest timer"><span class="big" id="restLeft">${done ? "Go" : fmtLeft(left)}</span>
      <span class="lbl">${done ? `Rest over<span class="lbl-x">. Time for the ${esc(S.rest.label)}</span>.` : `Rest<span class="lbl-x">, then ${esc(S.rest.label)}</span>.`}</span>
      <button type="button" class="btn slim" id="restPlus" aria-label="Add 15 seconds">+15 s</button><button type="button" class="btn slim" id="restSkip">${done ? "Close" : "Skip"}</button></div>`;
    if (had){ const el = document.getElementById(had); if (el) el.focus({preventScroll: true}); }
  }
  $("#restSlot").addEventListener("click", e => {
    if (e.target.closest("#restPlus")){ unlockAudio(); addRest(15); return; }
    if (e.target.closest("#restSkip")){ stopRest(); }
  });
  function unlockAudio(){
    try {
      const AC = window.AudioContext || window.webkitAudioContext; if (!AC) return;
      if (!actx) actx = new AC();
      if (actx.state === "suspended") actx.resume().catch(() => {});
    } catch (_){}
  }
  function beep(){
    try {
      if (!actx) return; if (actx.state === "suspended") actx.resume().catch(() => {});
      const t0 = actx.currentTime + 0.02;
      [[0, 880], [0.25, 1175]].forEach(([dt, f]) => {
        const o = actx.createOscillator(), g = actx.createGain();
        o.type = "sine"; o.frequency.value = f;
        g.gain.setValueAtTime(0.0001, t0 + dt); g.gain.exponentialRampToValueAtTime(0.35, t0 + dt + 0.02); g.gain.exponentialRampToValueAtTime(0.0001, t0 + dt + 0.2);
        o.connect(g); g.connect(actx.destination); o.start(t0 + dt); o.stop(t0 + dt + 0.22);
      });
    } catch (_){}
  }
  async function requestWake(){
    try {
      if (!("wakeLock" in navigator) || wake || document.visibilityState !== "visible") return;
      const l = await navigator.wakeLock.request("screen"); wake = l;
      l.addEventListener("release", () => { if (wake === l) wake = null; });
      if (!S.rest || S.rest.end <= Date.now()) releaseWake();
    } catch (_){ wake = null; }
  }
  function releaseWake(){ const l = wake; wake = null; try { l && l.release().catch(() => {}); } catch (_){} }

  // =====================================================================
  // PROGRESS
  // =====================================================================
  function liftNames(){
    const extra = [...new Set(L.sessionsSorted().flatMap(s => s.entries.map(e => e.ex)))].filter(n => !exInfo(n));
    return [...ALL_EX, ...extra].filter(n => L.exHistory(n).length);
  }
  function progressHTML(){
    const withData = liftNames();
    if (!withData.length) return `<div class="empty" style="margin-top:12px">Log your first workout and your lift charts show up here.</div>`;
    const ex = withData.includes(S.progressEx) ? S.progressEx : withData[0];
    const h = L.exHistory(ex); const info = exInfo(ex) || {}; const bw = h.every(x => x.bw);
    const first = h[0], last = h[h.length - 1]; const best = h.reduce((a, x) => x.bestVal > a.bestVal ? x : a);
    const change = first.bestVal ? (last.bestVal / first.bestVal - 1) * 100 : 0;
    const series = bw ? [{name: "Best set (reps)", color: railColor(info.group), points: h.map(x => ({x: x.date, y: x.bestVal}))}]
      : [{name: "Estimated 1-rep strength (lb)", color: railColor(info.group), points: h.map(x => ({x: x.date, y: round1(x.bestVal)}))},
         {name: "Heaviest dumbbell (lb)", color: "var(--steel)", dash: true, points: h.map(x => ({x: x.date, y: x.topW}))}];
    let out = `<div class="panel"><label for="progEx">Lift</label><select id="progEx" data-fresh="1">${withData.map(n => `<option ${n === ex ? "selected" : ""}>${esc(n)}</option>`).join("")}</select></div>
    <div class="panel rail" style="--railc:${railColor(info.group)}">
      <div class="grid3"><div><div class="small muted">Best set</div><div class="mid">${bw ? best.bestSet.r + '<span class="unit">reps</span>' : fmtW(best.bestSet.w) + '<span class="unit">× ' + best.bestSet.r + '</span>'}</div></div>
      <div><div class="small muted">Since first</div><div class="mid ${change > 0 ? "up" : change < 0 ? "down" : ""}">${change >= 0 ? "+" : ""}${Math.round(change)}<span class="unit">%</span></div></div>
      <div><div class="small muted">Sessions</div><div class="mid">${h.length}</div></div></div>
      <div style="margin-top:10px">${h.length > 1 ? lineChart(series, {label: `${ex} progress`}) : `<div class="empty">One session so far. Log this lift again to see your trend.</div>`}</div>
      <p class="note">${bw ? "Your best set’s reps each session." : "Estimated 1-rep strength combines weight and reps (weight × (1 + reps ÷ 30)), so it goes up whether you add weight or reps."}</p></div>`;
    // bests & history (per lift)
    const prDates = new Set(h.filter((x, i) => i > 0 && x.bestVal > Math.max(...h.slice(0, i).map(y => y.bestVal)) + 1e-9).map(x => x.date));
    const heaviest = Math.max(...h.map(x => x.topW)); const mostReps = Math.max(...h.flatMap(x => x.sets.map(s => Number(s.r))));
    out += `<h2>Bests</h2><div class="panel"><div class="grid3">
      <div><div class="small muted">${bw ? "Most reps" : "Est. 1-rep"}</div><div class="mid">${bw ? best.bestVal : round1(best.bestVal)}<span class="unit">${bw ? "reps" : "lb"}</span></div><div class="small muted">${esc(fmtDate(best.date))}</div></div>
      <div><div class="small muted">${heaviest ? "Heaviest" : "Most reps"}</div><div class="mid">${heaviest ? fmtW(heaviest) + '<span class="unit">lb</span>' : mostReps + '<span class="unit">reps</span>'}</div></div>
      <div><div class="small muted">PRs</div><div class="mid">${prDates.size}</div></div></div>
      <p class="note">A PR is a session whose best set beats every earlier session${bw ? "" : " on estimated 1-rep strength"}.</p></div>`;
    out += `<h2>History</h2><div class="panel tbl-wrap"><table><thead><tr><th>Date</th><th>Sets</th><th class="num">${bw ? "Best" : "Est. 1RM"}</th></tr></thead><tbody>
      ${h.slice().reverse().map(x => `<tr><td class="nw">${esc(fmtDate(x.date))}</td><td>${esc(setsText(x.sets))}${prDates.has(x.date) ? '<span class="pr-badge">PR</span>' : ""}</td><td class="num">${bw ? x.bestVal : round1(x.bestVal)}</td></tr>`).join("")}</tbody></table></div>`;
    // all lifts (original)
    out += `<h2>All lifts</h2><div class="panel tbl-wrap"><table><thead><tr><th>Lift</th><th>Last</th><th class="num">Change</th></tr></thead><tbody>`;
    for (const n of withData){ const hh = L.exHistory(n); const f = hh[0], l = hh[hh.length - 1]; const c = f.bestVal ? (l.bestVal / f.bestVal - 1) * 100 : 0;
      out += `<tr><td><span class="dot" style="background:${railColor(exInfo(n)?.group)}"></span> ${esc(n)}</td><td>${esc(setsText(l.sets))}</td><td class="num ${c > 0 ? "up" : c < 0 ? "down" : ""}">${hh.length > 1 ? (c >= 0 ? "+" : "") + Math.round(c) + "%" : "—"}</td></tr>`; }
    out += `</tbody></table></div>`;
    const wk = L.weeklySets();
    out += `<h2>Weekly hard sets</h2><div class="panel">${lineChart([{name: "Sets", color: "var(--accent)", points: wk}], {zero: true, label: "Sets per week"})}<p class="note">More quality sets per week, done close to failure, drives more growth. Aim for a steady climb, not a spike.</p></div>`;
    return out;
  }

  // =====================================================================
  // BODY
  // =====================================================================
  // ---------- body diagram ("Measurement map", new in 1.1.0) ----------
  // Geometry from the design: a 358 x 372 box with the figure drawn at translate(91 16) scale(0.88). The figure column
  // shows x 102..258 of that box (on narrow screens a little less, cropped evenly from both sides), so the leader lines
  // start at the column's edge, right next to the labels. top: the label's top in px; its line leaves at top + 30, the
  // middle of the value line, and ends on a dot on the site's tape band.
  const BM_BODY = "M109.5 46.0C112.3 48.4 108.4 59.6 110.0 63.0C111.6 66.4 117.3 68.2 121.0 70.0C124.7 71.8 132.3 74.2 136.0 76.0C139.7 77.8 144.7 80.2 147.0 83.0C149.3 85.8 151.3 91.0 152.5 96.0C153.7 101.0 154.7 111.8 155.5 118.0C156.3 124.2 157.7 134.3 158.5 140.0C159.3 145.7 160.2 152.6 161.0 158.0C161.8 163.4 163.9 172.3 164.5 178.0C165.1 183.7 165.5 192.9 165.5 198.0C165.5 203.1 164.2 209.5 164.5 214.0C164.8 218.5 167.1 225.6 167.5 230.0C167.9 234.4 167.8 241.3 167.0 245.0C166.2 248.7 163.2 255.3 161.5 256.0C159.8 256.7 156.3 253.4 155.0 250.0C153.7 246.6 153.1 237.1 152.5 232.0C151.9 226.9 151.7 219.1 151.0 214.0C150.3 208.9 148.6 201.5 147.5 196.0C146.4 190.5 144.3 180.4 143.5 175.0C142.7 169.6 142.1 163.0 141.5 158.0C140.9 153.0 139.8 145.4 139.0 140.0C138.2 134.6 136.3 120.7 135.5 120.0C134.7 119.3 134.2 130.8 133.5 135.0C132.8 139.2 131.1 146.2 130.5 150.0C129.9 153.8 129.4 157.8 129.5 162.0C129.6 166.2 130.8 175.0 131.5 180.0C132.2 185.0 134.1 191.3 134.5 197.0C134.9 202.7 134.4 213.2 134.0 220.0C133.6 226.8 132.4 238.2 131.5 245.0C130.6 251.8 128.4 262.5 127.5 268.0C126.6 273.5 125.1 279.2 125.0 284.0C124.9 288.8 126.6 297.2 127.0 302.0C127.4 306.8 127.9 312.9 127.5 318.0C127.1 323.1 125.6 332.3 124.5 338.0C123.4 343.7 120.5 353.5 119.5 358.0C118.5 362.5 117.3 366.7 117.5 370.0C117.7 373.3 120.8 378.3 121.0 381.0C121.2 383.7 121.1 387.9 119.0 389.0C116.9 390.1 108.1 390.3 106.0 389.0C103.9 387.7 104.6 383.0 104.5 380.0C104.4 377.0 105.5 372.5 105.5 368.0C105.5 363.5 104.8 354.1 104.5 348.0C104.2 341.9 103.5 331.4 103.5 325.0C103.5 318.6 104.2 308.7 104.5 303.0C104.8 297.3 105.5 290.8 105.5 285.0C105.5 279.2 104.9 269.1 104.5 262.0C104.1 254.9 103.4 241.8 103.0 235.0C102.6 228.2 101.9 218.1 101.5 214.0C101.1 209.9 100.4 206.0 100.0 206.0C99.6 206.0 98.9 209.9 98.5 214.0C98.1 218.1 97.4 228.2 97.0 235.0C96.6 241.8 95.9 254.9 95.5 262.0C95.1 269.1 94.5 279.2 94.5 285.0C94.5 290.8 95.2 297.3 95.5 303.0C95.8 308.7 96.5 318.6 96.5 325.0C96.5 331.4 95.8 341.9 95.5 348.0C95.2 354.1 94.5 363.5 94.5 368.0C94.5 372.5 95.6 377.0 95.5 380.0C95.4 383.0 96.1 387.7 94.0 389.0C91.9 390.3 83.1 390.1 81.0 389.0C78.9 387.9 78.8 383.7 79.0 381.0C79.2 378.3 82.3 373.3 82.5 370.0C82.7 366.7 81.5 362.5 80.5 358.0C79.5 353.5 76.6 343.7 75.5 338.0C74.4 332.3 72.9 323.1 72.5 318.0C72.1 312.9 72.6 306.8 73.0 302.0C73.4 297.2 75.1 288.8 75.0 284.0C74.9 279.2 73.4 273.5 72.5 268.0C71.6 262.5 69.4 251.8 68.5 245.0C67.6 238.2 66.4 226.8 66.0 220.0C65.6 213.2 65.1 202.7 65.5 197.0C65.9 191.3 67.8 185.0 68.5 180.0C69.2 175.0 70.4 166.2 70.5 162.0C70.6 157.8 70.1 153.8 69.5 150.0C68.9 146.2 67.2 139.2 66.5 135.0C65.8 130.8 65.3 119.3 64.5 120.0C63.7 120.7 61.9 134.6 61.0 140.0C60.1 145.4 59.1 153.0 58.5 158.0C57.9 163.0 57.4 169.6 56.5 175.0C55.6 180.4 53.6 190.5 52.5 196.0C51.4 201.5 49.7 208.9 49.0 214.0C48.3 219.1 48.1 226.9 47.5 232.0C46.9 237.1 46.3 246.6 45.0 250.0C43.7 253.4 40.2 256.7 38.5 256.0C36.8 255.3 33.9 248.7 33.0 245.0C32.1 241.3 32.1 234.4 32.5 230.0C32.9 225.6 35.2 218.5 35.5 214.0C35.8 209.5 34.5 203.1 34.5 198.0C34.5 192.9 34.9 183.7 35.5 178.0C36.1 172.3 38.1 163.4 39.0 158.0C39.9 152.6 40.7 145.7 41.5 140.0C42.3 134.3 43.6 124.2 44.5 118.0C45.4 111.8 46.3 101.0 47.5 96.0C48.7 91.0 50.7 85.8 53.0 83.0C55.3 80.2 60.3 77.8 64.0 76.0C67.7 74.2 75.3 71.8 79.0 70.0C82.7 68.2 88.4 66.4 90.0 63.0C91.6 59.6 87.7 48.4 90.5 46.0C93.3 43.6 106.7 43.6 109.5 46.0Z";
  const BM_GEO = {
    neck:      {side: "r", top: 8,   dot: [187.5, 67],    bands: ["M90.3 58 Q100 62 109.7 58"]},
    shoulders: {side: "l", top: 46,  dot: [133.2, 98.7],  bands: ["M48 94 Q100 104 152 94"]},
    chest:     {side: "r", top: 58,  dot: [210.7, 112.8], bands: ["M64 110 Q100 118 136 110"]},
    armFlex:   {side: "l", top: 98,  dot: [129.2, 126.9], bands: ["M43.4 126 Q53.4 131 63.4 126"]},
    armRel:    {side: "r", top: 138, dot: [228.8, 126.9], bands: ["M136.6 126 Q146.6 131 156.6 126"]},
    waist:     {side: "l", top: 162, dot: [152.9, 156.8], bands: ["M70.3 160 Q100 168 129.7 160"]},
    thigh:     {side: "l", top: 212, dot: [150.1, 220.2], bands: ["M67.2 232 Q82.2 238 97.2 232", "M102.8 232 Q117.8 238 132.8 232"]},
    calf:      {side: "l", top: 276, dot: [154.9, 294.1], bands: ["M72.6 316 Q84.3 320 96.1 316", "M103.9 316 Q115.7 320 127.4 316"]}
  };
  const BM_EST_TOP = 206, BM_LINE_DY = 30;
  const bmWords = c => { const r = round1(c) || 0; return r > 0 ? `up ${fmt1(r)} since start` : r < 0 ? `down ${fmt1(-r)} since start` : "no change since start"; };
  const bmChg = (c, growth) => c == null ? "" : `<span class="bm-chg${growth ? " g" : ""}">${fmtChange(c)}</span>`;
  /** selKey: the measurement charted below (its site is shown pressed). empty: no measurements at all yet, so there is
   *  no chart to pick for: the sites are plain buttons (no pressed state) that go to their field in the form below. */
  function bodyMapHTML(selKey, empty){
    const bm = L.bodyMap(); const est = bm.estimate;
    const isOn = s => !empty && (s.keys.includes(selKey) || !!(s.sub && s.sub.key === selKey));
    const btns = bm.sites.map(s => {
      const g = BM_GEO[s.id]; const on = isOn(s);
      const name = `${s.label}, ${s.value == null ? "not measured yet" : `${fmt1(s.value)} cm${s.change == null ? "" : ", " + bmWords(s.change)}`}`;
      let sub = "", desc = "";
      if (s.pair && s.value != null){
        sub = `<span class="nw">L ${fmt1(s.left)} ·</span> <span class="nw">R ${fmt1(s.right)}</span>`;
        desc = `Left ${s.left == null ? "not measured" : fmt1(s.left) + " cm"}, right ${s.right == null ? "not measured" : fmt1(s.right) + " cm"}.`;
      }
      if (s.sub){
        sub = `<span class="nw">${esc(s.sub.label)} ${fmt1(s.sub.value)}</span>${s.sub.change == null ? "" : " " + bmChg(s.sub.change, s.sub.growth)}`;
        desc = `Nipple to nipple ${fmt1(s.sub.value)} cm${s.sub.change == null ? "" : ", " + bmWords(s.sub.change)}.`;
      }
      return `<button type="button" class="bm-site ${g.side}" id="bm-${s.id}" data-meas="${s.key}"${empty ? "" : ` aria-pressed="${on}"`} style="--y:${g.top}px" aria-label="${esc(name)}"${desc ? ` aria-describedby="bm-${s.id}-d"` : ""}>`
        + `<span class="bm-name">${esc(s.label)}</span><span class="bm-val"><b>${fmt1(s.value)}</b>${bmChg(s.change, s.growth)}</span>`
        + `${sub ? `<span class="bm-sub">${sub}</span>` : ""}${desc ? `<span class="sr-only" id="bm-${s.id}-d">${esc(desc)}</span>` : ""}</button>`;
    }).join("");
    const bands = bm.sites.map(s => { const cls = `bm-band${s.growth ? "" : " n"}${isOn(s) ? " on" : ""}`; return BM_GEO[s.id].bands.map(d => `<path class="${cls}" d="${d}"/>`).join(""); }).join("");
    const leads = bm.sites.map(s => { const g = BM_GEO[s.id]; const on = isOn(s) ? " on" : "";
      return `<line class="bm-lead${on}" data-for="bm-${s.id}" x1="${g.side === "l" ? 102 : 258}" y1="${g.top + BM_LINE_DY}" x2="${g.dot[0]}" y2="${g.dot[1]}"/><circle class="bm-dot${s.growth ? "" : " n"}${on}" cx="${g.dot[0]}" cy="${g.dot[1]}" r="2.5"/>`; }).join("");
    const sel = bm.sites.find(isOn);
    const figLabel = `Front view of the body with ${bm.sites.length} tape sites, ${bm.measured ? `${bm.measured} measured` : "none measured yet"}${sel ? `. ${sel.label} is selected` : ""}.`;
    const svg = `<svg class="bm-fig" viewBox="102 0 156 372" preserveAspectRatio="xMidYMid slice" role="img" aria-label="${esc(figLabel)}">`
      + `<g transform="translate(91 16) scale(0.88)"><path class="bm-body" d="${BM_BODY}"/><ellipse class="bm-body" cx="100" cy="30" rx="17" ry="22"/>${bands}`
      + `<circle class="bm-nip" cx="84" cy="112" r="2.2"/><circle class="bm-nip" cx="116" cy="112" r="2.2"/></g><g aria-hidden="true">${leads}</g></svg>`;
    const ok = est.ok, ch = ok ? est.change : null;
    const row = (label, v, unit, c, growth) => `<div><dt>${label}</dt><dd><b>${v == null ? "—" : fmt1(v) + unit}</b>${bmChg(c, growth)}</dd></div>`;
    const estHTML = `<div class="bm-est" style="--y:${BM_EST_TOP}px"><dl>${row("Body fat, est.", ok ? est.bf : null, "%", ch ? ch.bf : null, false)}`
      + `${row("Lean mass, lb", ok ? est.leanLb : null, "", ch ? ch.leanLb : null, true)}${row("FFMI", ok ? est.ffmi : null, "", ch ? ch.ffmi : null, true)}</dl></div>`;
    const note = empty ? esc("Add your first measurements below to fill in the map.")
      : ok ? `Body fat, lean mass and FFMI are tape estimates (US Navy method, from neck, waist and your <span class="nw">${fmtFtIn(est.heightCm).replace("′", '<span class="bm-ft">′</span>')}</span>). Trust the trend more than one reading.`
      : esc(est.message + (/[.!?]$/.test(est.message) ? "" : "."));
    return `<section class="bm" aria-label="Measurement map"><div class="bm-head"><span>Latest, cm</span><span class="bm-legend">+ change since start</span></div>
      <div class="bmap">${svg}${btns}${estHTML}</div><p class="note" id="bmNote">${note}</p></section>`;
  }
  // The labels sit at the design's tops (--y), each leader line leaving level with its label's value. When the text is
  // bigger than designed (the reader's own text size or spacing), a label moves down instead of running into the one
  // above it, and the map and the figure's canvas grow to fit (--h; the figure keeps its scale), so every leader line
  // still reaches its label. Runs after each render and whenever a label changes size.
  const BM_H = 372;
  let bmObs = null;
  function layoutMap(){
    const map = main.querySelector(".bmap"), fig = map && map.querySelector(".bm-fig"); if (!fig) return;
    let bottom = BM_H;
    if (getComputedStyle(fig).position !== "static"){                       // stacked: the grid flows by itself
      for (const col of [".bm-site.l", ".bm-site.r, .bm-est"]){
        let y = 0;
        for (const el of map.querySelectorAll(col)){
          const id = el.id.replace(/^bm-/, ""), top = Math.max(id ? BM_GEO[id].top : BM_EST_TOP, y);
          el.style.setProperty("--y", top + "px");
          y = top + el.offsetHeight;
          const lead = id && map.querySelector(`.bm-lead[data-for="bm-${id}"]`), b = el.querySelector(".bm-val b");
          if (lead && b){ const r = el.getBoundingClientRect(), v = b.getBoundingClientRect(); lead.setAttribute("y1", String(Math.round((top + v.top - r.top + v.height / 2) * 10) / 10)); }
        }
        bottom = Math.max(bottom, y);
      }
    }
    const h = Math.ceil(bottom);
    map.style.setProperty("--h", h + "px"); fig.setAttribute("viewBox", `102 0 156 ${h}`);
  }
  function watchMap(){
    if (bmObs) bmObs.disconnect();
    const map = main.querySelector(".bmap"); if (!map) return;
    layoutMap();
    if (typeof ResizeObserver !== "function") return;
    if (!bmObs) bmObs = new ResizeObserver(() => layoutMap());
    for (const el of map.querySelectorAll(".bm-site, .bm-est")) bmObs.observe(el);
  }
  const photoUrl = p => { let u = S.urls.get(p.id); if (!u && p.blob){ u = URL.createObjectURL(p.blob); S.urls.set(p.id, u); } return u || ""; };
  function bodyHTML(){
    const t = todayStr(); const b = L.bwSorted(); const r = L.bwRate(28); const n = L.nutrition();
    let out = `<h2>Bodyweight</h2><div class="panel"><div class="spread"><div>${b.length ? `<span class="big">${round1(L.currentBW())}</span><span class="unit">lb</span>` : `<span class="big" aria-label="No weigh-in yet">—</span>`}</div>
      <div class="small ${r && r.perWeek > 0 ? "up" : ""}" style="text-align:right">${r ? `${sign(r.perWeek)} lb/week<br><span class="muted">goal ${n.goalRate[0]} to ${n.goalRate[1]}</span>` : b.length ? "Weigh in weekly to see your trend" : `Not logged yet. Targets use your start weight, ${fmtW(L.currentBW())} lb.`}</div></div>
      <div style="margin-top:10px">${lineChart([{name: "Bodyweight", color: "var(--body)", points: b.map(x => ({x: x.date, y: Number(x.lb)}))}], {label: "Bodyweight"})}</div>
      <div class="grid2 stack-narrow" style="margin-top:10px"><div><label for="bwVal">Weight (lb)</label><input type="number" inputmode="decimal" step="any" id="bwVal" placeholder="lb"></div><div><label for="bwDate">Date</label><input type="date" id="bwDate" value="${t}" max="${t}"></div></div>
      <button class="btn block" type="button" id="bwSave" style="margin-top:10px">Save weight</button>
      <p class="note">Same time each week: morning, after the bathroom, before eating.</p>
      ${b.length ? `<div class="chips" style="margin-top:6px">${b.slice(-5).reverse().map(x => `<span class="chip has-x">${esc(fmtDate(x.date))} <b>${x.lb}</b><button type="button" aria-label="Delete bodyweight for ${esc(fmtDate(x.date))}" data-del="bodyweight" data-id="${x.date}">×</button></span>`).join("")}</div>` : ""}
      ${b.length > 5 ? `<details style="margin-top:8px"><summary class="small">All ${b.length} weigh-ins</summary><div class="tbl-wrap"><table><thead><tr><th>Date</th><th class="num">lb</th><th class="x"><span class="sr-only">Delete</span></th></tr></thead><tbody>${b.slice().reverse().map(x => `<tr><td>${esc(fmtDay(x.date))}</td><td class="num">${x.lb}</td><td class="x"><button class="x-btn" type="button" aria-label="Delete bodyweight for ${esc(fmtDate(x.date))}" data-del="bodyweight" data-id="${x.date}">×</button></td></tr>`).join("")}</tbody></table></div></details>` : ""}</div>`;
    const m = L.measSorted(); const fm = m[0], lm = m[m.length - 1];
    const key = ALL_MEAS.some(x => x[0] === S.measKey) ? S.measKey : "armFlexL"; const label = ALL_MEAS.find(x => x[0] === key)[1];
    out += `<h2>Measurements</h2>`;
    if (m.length){
      const signal = L.sizeSignal();
      // Each line of the change chart starts from that measurement's own first value, so one added later (neck) still charts.
      const base = k => { const r = m.find(x => x[k] != null); return r ? Number(r[k]) : null; };
      const b0 = base(key), w0 = base("waist");
      out += `<div class="panel"><p class="small"><strong>Size signal:</strong> ${esc(signal)}</p>
        ${bodyMapHTML(key, false)}
        <label for="measKey">Chart</label><select id="measKey" data-fresh="1">${ALL_MEAS.map(([k, l]) => `<option value="${k}" ${k === key ? "selected" : ""}>${l}</option>`).join("")}</select>
        <div style="margin-top:10px">${m.length > 1 ? lineChart([{name: label + " change (cm)", color: "var(--pull)", points: m.filter(x => x[key] != null && b0 != null).map(x => ({x: x.date, y: round1(Number(x[key]) - b0)}))},
          ...(key !== "waist" ? [{name: "Waist change (cm)", color: "var(--steel)", dash: true, points: m.filter(x => x.waist != null && w0 != null).map(x => ({x: x.date, y: round1(Number(x.waist) - w0)}))}] : [])], {label: label + " change over time"}) : `<div class="empty">Your change chart starts after your second measurement.</div>`}</div>
        <div class="tbl-wrap" style="margin-top:8px"><table><thead><tr><th>cm</th><th class="num">Start</th><th class="num">Latest</th><th class="num">Change</th></tr></thead><tbody>
        ${ALL_MEAS.map(([k, l, g]) => { const a = fm[k], z = lm[k]; if (a == null && z == null) return ""; const d = (a != null && z != null) ? round1(z - a) : null;
          return `<tr><td>${l}</td><td class="num">${a ?? "—"}</td><td class="num">${z ?? "—"}</td><td class="num ${d > 0 && g ? "up" : d > 0 && k === "waist" ? "down" : ""}">${d == null ? "—" : (d >= 0 ? "+" : "") + d}</td></tr>`; }).join("")}</tbody></table></div>
        <p class="note">Started ${esc(fmtDate(fm.date))}. Latest ${esc(fmtDate(lm.date))}.</p>
        <details style="margin-top:6px"><summary class="small">History: ${label} on each date (${m.length} date${m.length > 1 ? "s" : ""})</summary><div class="tbl-wrap"><table><thead><tr><th>Date</th><th class="num">${esc(label)} (cm)</th><th class="num">Values</th><th class="x"><span class="sr-only">Delete</span></th></tr></thead><tbody>
        ${m.slice().reverse().map(x => `<tr><td>${esc(fmtDay(x.date))}</td><td class="num">${x[key] ?? "—"}</td><td class="num">${ALL_MEAS.filter(([k]) => x[k] != null).length}</td><td class="x"><button class="x-btn" type="button" aria-label="Delete measurements for ${esc(fmtDate(x.date))}" data-del="measurements" data-id="${x.date}">×</button></td></tr>`).join("")}</tbody></table></div></details></div>`;
    } else out += `<div class="panel">${bodyMapHTML(key, true)}</div>`;
    const last = lm || {};
    out += `<div class="panel"><h3>Add measurements</h3><p class="small muted">In cm, morning, before training. Leave blank anything you skip.</p>
      <div class="grid2">${ALL_MEAS.map(([k, l]) => `<div><label for="m-${k}">${l}</label><input type="number" inputmode="decimal" step="any" id="m-${k}" placeholder="${last[k] ?? ""}"></div>`).join("")}</div>
      <div class="row nowrap" style="margin-top:10px"><input type="date" id="mDate" value="${t}" max="${t}" aria-label="Measurement date"><button class="btn" type="button" id="mSave">Save</button></div></div>`;
    // photos
    out += `<h2>Progress photos</h2>`;
    if (S.photoError){ out += `<p class="small muted">${esc(S.photoError)}</p>`; return out; }
    out += `<div class="panel"><div class="grid2 stack-narrow"><div><label for="phPose">Pose</label><select id="phPose"><option>Front</option><option>Side</option><option>Back</option></select></div>
      <div><label for="phDate">Date</label><input type="date" id="phDate" value="${t}" max="${t}"></div></div>
      <div style="margin-top:10px"><label for="phNote">Note (optional)</label><input type="text" id="phNote" maxlength="200" autocomplete="off"></div>
      <label class="btn block file-btn" style="margin-top:10px">${S.photoBusy ? "Saving photo…" : "Add photo"}<input type="file" id="phFile" accept="image/*" ${S.photoBusy ? "disabled" : ""}></label>
      <p class="note">Take a new photo or pick one from your library. Same light, distance and pose every time. Photos stay on this phone, and in backups if you include them.</p></div>`;
    if (!S.photosLoaded) return out + `<p class="status">Loading photos…</p>`;
    const ph = S.photos.filter(x => isDate(x.date) && x.blob);
    if (ph.length){
      const dates = [...new Set(ph.map(x => x.date))];
      if (dates.length > 1){
        const a = S.cmpA && dates.includes(S.cmpA) ? S.cmpA : dates[dates.length - 1], z = S.cmpB && dates.includes(S.cmpB) ? S.cmpB : dates[0];
        const pick = d => ph.find(x => x.date === d && x.pose === "Front") || ph.find(x => x.date === d);
        const pa = pick(a), pz = pick(z);
        out += `<div class="panel"><h3>Compare</h3><div class="grid2" style="margin-bottom:8px"><select id="cmpA" data-fresh="1" aria-label="Before date">${dates.map(d => `<option value="${d}" ${d === a ? "selected" : ""}>${esc(fmtDate(d))}</option>`).join("")}</select>
          <select id="cmpB" data-fresh="1" aria-label="After date">${dates.map(d => `<option value="${d}" ${d === z ? "selected" : ""}>${esc(fmtDate(d))}</option>`).join("")}</select></div>
          <div class="compare"><figure><img src="${photoUrl(pa)}" alt="${esc(pa.pose)} photo ${esc(fmtDate(a))}"><figcaption>${esc(pa.pose)} · ${esc(fmtDate(a))}</figcaption></figure><figure><img src="${photoUrl(pz)}" alt="${esc(pz.pose)} photo ${esc(fmtDate(z))}"><figcaption>${esc(pz.pose)} · ${esc(fmtDate(z))}</figcaption></figure></div></div>`;
      }
      for (const d of dates){
        out += `<h3 style="margin-top:12px">${esc(fmtDay(d))}</h3><div class="photo-grid">${ph.filter(x => x.date === d).map(x => `<figure><button type="button" class="ph" data-viewphoto="${esc(x.id)}" aria-label="Open ${esc(x.pose)} photo from ${esc(fmtDate(d))}"><img loading="lazy" src="${photoUrl(x)}" alt="${esc(x.pose)} photo ${esc(fmtDate(d))}"></button><figcaption><span class="cap"${x.note ? ` title="${esc(x.note)}"` : ""}>${esc(x.pose)}${x.note ? ` · ${esc(x.note)}` : ""}</span><button class="x-btn" type="button" data-delphoto="${esc(x.id)}" aria-label="Delete ${esc(x.pose)} photo from ${esc(fmtDate(d))}">×</button></figcaption></figure>`).join("")}</div>`;
      }
    } else out += `<div class="empty">No photos yet. Take front, side and back today as your starting point.</div>`;
    return out;
  }
  async function loadPhotos(){
    try {
      const list = await Store.listPhotos();
      const ids = new Set(list.map(p => p.id));
      for (const [id, u] of S.urls) if (!ids.has(id)){ URL.revokeObjectURL(u); S.urls.delete(id); }
      S.photos = list; S.photoError = null;
    } catch (e){
      console.warn("Coach: photos unavailable", e);
      S.photos = [];
      S.photoError = (e && (e.code === "unavailable" || e.code === "blocked")) ? "Photos can’t be saved in this browser mode (for example private browsing)." : "Photos couldn’t be loaded. Reopen the app to try again.";
    }
    S.photosLoaded = true; render();
  }
  function loadImage(src){
    return new Promise((resolve, reject) => { const i = new Image(); i.onload = () => resolve(i); i.onerror = () => reject(new Error("decode")); i.src = src; });
  }
  /** Downscale to a JPEG with the longest edge <= 1280 px at quality 0.82. */
  async function downscale(file){
    const url = URL.createObjectURL(file);
    try {
      const img = await loadImage(url);
      const w0 = img.naturalWidth, h0 = img.naturalHeight; if (!w0 || !h0) throw new Error("decode");
      const k = Math.min(1, 1280 / Math.max(w0, h0)); const w = Math.max(1, Math.round(w0 * k)), h = Math.max(1, Math.round(h0 * k));
      const c = document.createElement("canvas"); c.width = w; c.height = h;
      const ctx = c.getContext("2d"); ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, w, h); ctx.drawImage(img, 0, 0, w, h);
      const blob = await new Promise(res => c.toBlob(res, "image/jpeg", 0.82));
      if (!blob) throw new Error("encode");
      return {blob, w, h};
    } finally { URL.revokeObjectURL(url); }
  }
  async function addPhotoFromFile(file){
    if (!file) return;
    if (file.type && !/^image\//.test(file.type)){ toast("That file isn’t a photo."); return; }
    S.photoBusy = true; render();
    try {
      const {blob, w, h} = await downscale(file);
      const dv = $("#phDate") ? $("#phDate").value : ""; const date = C.isRealDate(dv) && dv <= todayStr() ? dv : todayStr();
      const pose = $("#phPose") ? $("#phPose").value : "Front"; const note = ($("#phNote") ? $("#phNote").value : "").trim().slice(0, 200);
      const now = Date.now();
      await Store.addPhoto({id: `${date}_${now}`, date, pose, note, mime: "image/jpeg", blob, w, h, ts: now, updatedAt: now});
      const nEl = $("#phNote"); if (nEl){ nEl.value = ""; S.skip.add("phNote"); }
      S.photoBusy = false; await loadPhotos(); toast("Photo saved.");
    } catch (e){
      console.warn("Coach: photo not saved", e);
      toast(e && e.code === "quota" ? "Photo storage is full, so the photo wasn’t saved. Delete old photos to free space." : e && e.code ? failMsg(e) : "That photo couldn’t be read. Try a JPG or PNG.", 4500);
    }
    S.photoBusy = false; render();
  }
  async function deletePhoto(id){
    const ok = await confirmSheet("Delete this photo?", "It will be removed from this phone. Backups you already exported keep their copy.", "Delete photo", {danger: true});
    if (!ok) return;
    try { await Store.deletePhoto(id); await loadPhotos(); toast("Photo deleted."); } catch (e){ fail(e); }
  }
  function viewPhoto(id){
    const p = S.photos.find(x => x.id === id); if (!p) return;
    openSheet(`<div class="spread"><h2 id="sheetTitle">${esc(p.pose || "Photo")} · ${esc(fmtDay(p.date))}</h2><button class="icon-btn" data-close type="button" aria-label="Close">×</button></div>
      <figure class="viewer" style="margin:0"><img src="${photoUrl(p)}" alt="${esc(p.pose || "")} photo ${esc(fmtDate(p.date))}"></figure>
      ${p.note ? `<p style="margin-top:8px">${esc(p.note)}</p>` : ""}
      <div class="btn-row"><button class="btn danger" type="button" id="vDel">Delete photo</button><button class="btn ghost" type="button" data-close>Close</button></div>`, {
      onClick(e, back, close){ if (e.target.id === "vDel"){ close(); deletePhoto(id); } }
    });
  }

  // =====================================================================
  // FUEL
  // =====================================================================
  function fuelHTML(){
    const n = L.nutrition(); const p = P(); const t = todayStr();
    const food = L.foodSorted();
    const recent = food.filter(x => daysBetween(x.date, t) <= 21);
    const last7 = food.filter(x => daysBetween(x.date, t) <= 6 && x.date <= t);
    const avgK = last7.length ? Math.round(last7.reduce((a, x) => a + Number(x.kcal), 0) / last7.length) : null;
    const pr7 = last7.filter(x => x.protein != null && x.protein !== "");
    const avgP = pr7.length ? Math.round(pr7.reduce((a, x) => a + Number(x.protein), 0) / pr7.length) : null;
    let out = `<div class="panel" style="margin-top:6px"><div class="seg" role="group" aria-label="Nutrition mode">${MODES.map(m => `<button type="button" data-mode="${m}" aria-pressed="${m === n.mode}">${cap(m)}</button>`).join("")}</div><p class="small" style="margin-top:8px">${MODE_DESC[n.mode] || ""}</p></div>
    <div class="panel rail" style="--railc:var(--body)"><div class="small muted">Daily target</div><div><span class="big">${n.target.toLocaleString()}</span><span class="unit">kcal</span></div>
      <div class="grid2" style="margin-top:10px"><div><div class="small muted">Protein</div><div class="mid">${n.protein}<span class="unit">g</span></div></div><div><div class="small muted">Maintenance</div><div class="mid">${n.maint.toLocaleString()}<span class="unit">kcal</span></div></div></div>
      <p class="note"><strong>How maintenance was estimated:</strong> ${esc(n.method)}</p>
      <p class="small" style="margin-top:6px">${n.rate ? `Weight trend: <strong>${sign(n.rate.perWeek)} lb/week</strong> (goal ${n.goalRate[0]} to ${n.goalRate[1]}).` : "Log your weight weekly and food daily. After 2–3 weeks the target adjusts to your real metabolism."}</p>
      ${n.adjust ? `<p class="small"><strong>${esc(n.adjust)}</strong></p>` : ""}
      ${n.mode === "cut" && n.lb < 140 ? `<p class="note">At ${round1(n.lb)} lb, most people grow faster on a bulk.</p>` : ""}</div>
    <h2>Food log</h2><div class="panel"><div class="grid2"><div><label for="fKcal">Calories</label><input type="number" inputmode="numeric" id="fKcal"></div><div><label for="fProt">Protein (g)</label><input type="number" inputmode="numeric" id="fProt"></div></div><div style="margin-top:10px"><label for="fDate">Date</label><input type="date" id="fDate" value="${t}" max="${t}"></div>
      <button class="btn block" type="button" id="fSave" style="margin-top:10px">Save day</button><p class="note">Daily totals from your food app or a rough count. Saving the same date replaces it.</p>
      <div style="margin-top:8px">${lineChart([{name: "Eaten", color: "var(--body)", points: recent.map(x => ({x: x.date, y: Number(x.kcal)}))}, ...(recent.length ? [{name: "Target", color: "var(--steel)", dash: true, points: [{x: recent[0].date, y: n.target}, {x: t, y: n.target}]}] : [])], {label: "Calories eaten", empty: "Your daily calories will chart here."})}</div>
      ${avgK != null ? `<p class="small" style="margin-top:8px">Last 7 days average: <strong>${avgK.toLocaleString()} kcal</strong>${avgP != null ? `, <strong>${avgP} g</strong> protein` : ""} (${last7.length} day${last7.length > 1 ? "s" : ""} logged).</p>` : ""}
      ${food.length ? `<div class="chips" style="margin-top:8px">${food.slice(-7).reverse().map(x => `<span class="chip has-x">${esc(fmtDate(x.date))} <b>${x.kcal}</b>${x.protein ? ` ${x.protein}g` : ""}<button type="button" aria-label="Delete food for ${esc(fmtDate(x.date))}" data-del="food" data-id="${x.date}">×</button></span>`).join("")}</div>` : ""}
      ${food.length > 7 ? `<details style="margin-top:8px"><summary class="small">History: all ${food.length} days</summary><div class="tbl-wrap"><table><thead><tr><th>Date</th><th class="num">kcal</th><th class="num">Protein</th><th class="x"><span class="sr-only">Delete</span></th></tr></thead><tbody>${food.slice().reverse().map(x => `<tr><td>${esc(fmtDay(x.date))}</td><td class="num">${Number(x.kcal).toLocaleString()}</td><td class="num">${x.protein != null && x.protein !== "" ? x.protein + " g" : "—"}</td><td class="x"><button class="x-btn" type="button" aria-label="Delete food for ${esc(fmtDate(x.date))}" data-del="food" data-id="${x.date}">×</button></td></tr>`).join("")}</tbody></table></div></details>` : ""}</div>
    <h2>Your details</h2><div class="panel"><p class="small muted">Makes the calorie estimate more accurate.</p>
      <div class="grid3"><div><label for="dFt">Height ft</label><input type="number" inputmode="numeric" id="dFt" value="${p.heightCm ? Math.floor(p.heightCm / 30.48) : ""}"></div><div><label for="dIn">in</label><input type="number" inputmode="decimal" step="any" id="dIn" value="${p.heightCm ? round1((p.heightCm / 2.54) % 12) : ""}"></div><div><label for="dAge">Age</label><input type="number" inputmode="numeric" id="dAge" value="${p.age || ""}"></div></div>
      <div class="grid2" style="margin-top:10px"><div><label for="dSex">Sex</label><select id="dSex"><option value="">—</option><option value="male" ${p.sex === "male" ? "selected" : ""}>Male</option><option value="female" ${p.sex === "female" ? "selected" : ""}>Female</option></select></div></div>
      <div style="margin-top:10px"><label for="dAct">Daily activity</label><select id="dAct">${Object.entries(ACT).map(([k, v]) => `<option value="${k}" ${k === (p.activity || "moderate") ? "selected" : ""}>${v.label}</option>`).join("")}</select></div>
      <button class="btn block" type="button" id="dSave" style="margin-top:10px">Save details</button></div>`;
    return out;
  }

  const VIEWS = {today: todayHTML, train: trainHTML, progress: progressHTML, body: bodyHTML, fuel: fuelHTML};

  // =====================================================================
  // EVENTS (delegated on <main>)
  // =====================================================================
  main.addEventListener("change", e => {
    const id = e.target.id;
    if (id === "trainDate"){ const v = e.target.value; S.trainDate = isDate(v) && v <= todayStr() ? v : null; S.trainWorkout = null; S.skipAll = true; saveUI(); render(); }
    else if (id === "trainWorkout"){ S.trainWorkout = e.target.value || null; S.skipAll = true; saveUI(); render(); }
    else if (id === "progEx"){ S.progressEx = e.target.value; saveUI(); render(); }
    else if (id === "measKey"){ S.measKey = e.target.value; saveUI(); render(); }
    else if (id === "cmpA"){ S.cmpA = e.target.value; render(); }
    else if (id === "cmpB"){ S.cmpB = e.target.value; render(); }
    else if (id === "phFile"){ const f = e.target.files && e.target.files[0]; e.target.value = ""; addPhotoFromFile(f); }
  });
  /** A date input's value if it is a real date up to today; today when empty; otherwise null (future or invalid). */
  function pickDate(v){ if (!v) return todayStr(); return C.isRealDate(v) && v <= todayStr() ? v : null; }
  const BAD_DATE = "Pick a date up to today.";
  main.addEventListener("submit", e => {
    if (e.target.id === "qbwForm"){
      e.preventDefault();
      const el = $("#qbw"); const lb = Number(el.value);
      if (!(lb > 50 && lb < 500)){ toast("Enter your weight in lb."); el.focus(); return; }
      if (save(() => Store.saveDated("bodyweight", todayStr(), {lb}), "Bodyweight saved.") !== undefined){ el.value = ""; S.skip.add("qbw"); el.blur(); }
    }
  });
  main.addEventListener("click", async e => {
    const tg = e.target;
    const go = tg.closest("[data-go]"); if (go){ goTo(go.dataset.go, {date: go.dataset.date, workout: go.dataset.workout}); return; }
    const ms = tg.closest("[data-meas]");
    if (ms){ S.measKey = ms.dataset.meas; saveUI();
      // no measurements yet (no chart to pick for): go to that site's field in the form; it is charted once saved
      if (!ms.hasAttribute("aria-pressed")){ const inp = document.getElementById("m-" + ms.dataset.meas); if (inp){ inp.scrollIntoView({block: "center"}); inp.focus({preventScroll: true}); } return; }
      render(); return; }
    const add = tg.closest("[data-add]"); if (add){ logSet(add); return; }
    const stp = tg.closest("[data-step]"); if (stp){ stepInput(stp); return; }
    const rm = tg.closest("[data-rm]");
    if (rm){ const date = S.trainDate || todayStr(); const workout = currentWorkout(date);
      if (workout) save(() => Store.removeSet(date, workout, rm.dataset.rm, Number(rm.dataset.i)), "Set removed."); return; }
    const tgt = tg.closest("[data-target]"); if (tgt){ openTargetSheet(tgt.dataset.target); return; }
    const md = tg.closest("[data-mode]");
    if (md){ const m = md.dataset.mode; save(() => Store.saveProfile({mode: m}), `${cap(m)} mode on.`); return; }
    const del = tg.closest("[data-del]");
    if (del){ const kind = del.dataset.del, id = del.dataset.id; const what = {bodyweight: "bodyweight", food: "food log", measurements: "measurements"}[kind];
      if (await confirmSheet(`Delete ${what}?`, `This removes the ${what} entry for ${fmtDay(id)}.`, "Delete", {danger: true})) save(() => Store.delDated(kind, id), "Deleted.");
      return; }
    const vp = tg.closest("[data-viewphoto]"); if (vp){ viewPhoto(vp.dataset.viewphoto); return; }
    const dp = tg.closest("[data-delphoto]"); if (dp){ deletePhoto(dp.dataset.delphoto); return; }
    switch (tg.closest("button") && tg.closest("button").id){
      case "obImport": $("#importFile").click(); return;
      case "obFresh": save(() => Store.saveSettings({onboarded: true}), "All set. Your first workout is on the Workout tab."); return;
      case "addExtra": {
        const n = $("#extraEx").value; if (!n){ toast("Choose an exercise first."); return; }
        const date = S.trainDate || todayStr(); const workout = currentWorkout(date) || $("#trainWorkout").value;
        if (!workout){ toast("Pick a workout first."); return; }
        S.trainWorkout = workout; const k = sessionId(date, workout);
        S.extras[k] = [...(S.extras[k] || []), n]; saveUI(); toast(`${n} added at the bottom.`); render(); return;
      }
      case "bwSave": {
        const lb = Number($("#bwVal").value); const d = pickDate($("#bwDate").value);
        if (!(lb > 50 && lb < 500)){ toast("Enter your weight in lb."); return; }
        if (!d){ toast(BAD_DATE); return; }
        if (save(() => Store.saveDated("bodyweight", d, {lb}), "Bodyweight saved.") !== undefined){ $("#bwVal").value = ""; S.skip.add("bwVal"); }
        return;
      }
      case "mSave": {
        const d = pickDate($("#mDate").value); if (!d){ toast(BAD_DATE); return; }
        const cur = {...(D.meas.find(x => x.date === d) || {})}; let c = 0;
        for (const [k] of ALL_MEAS){ const v = Number($("#m-" + k).value); if (v > 5 && v < 300){ cur[k] = round1(v); c++; } }
        if (!c){ toast("Enter at least one measurement."); return; }
        delete cur.date; delete cur.updatedAt;
        if (save(() => Store.saveDated("measurements", d, cur), "Measurements saved.") !== undefined) ALL_MEAS.forEach(([k]) => { $("#m-" + k).value = ""; S.skip.add("m-" + k); });
        return;
      }
      case "fSave": {
        const kcal = Number($("#fKcal").value), prot = $("#fProt").value === "" ? null : Number($("#fProt").value); const d = pickDate($("#fDate").value);
        if (!(kcal > 0 && kcal < 10000)){ toast("Enter your calories for the day."); return; }
        if (!d){ toast(BAD_DATE); return; }
        if (prot != null && !(prot >= 0 && prot < 1000)){ toast("Protein looks wrong. Enter grams."); return; }
        if (save(() => Store.saveDated("food", d, {kcal, protein: prot || null}), "Day saved.") !== undefined) ["fKcal", "fProt"].forEach(i => { $("#" + i).value = ""; S.skip.add(i); });
        return;
      }
      case "dSave": {
        const ft = Number($("#dFt").value) || 0, inch = Number($("#dIn").value) || 0;
        const patch = {age: Number($("#dAge").value) || null, sex: $("#dSex").value || null, activity: $("#dAct").value};
        if (ft || inch) patch.heightCm = round1((ft * 12 + inch) * 2.54);
        if (save(() => Store.saveProfile(patch), "Details saved.") !== undefined) S.skipAll = true;
        return;
      }
    }
  });

  // =====================================================================
  // SHEETS
  // =====================================================================
  function trapFocus(e, root){
    const f = [...root.querySelectorAll('button,[href],input,select,textarea,[tabindex]:not([tabindex="-1"])')].filter(el => !el.disabled && el.offsetParent !== null);
    if (!f.length) return; const first = f[0], last = f[f.length - 1];
    if (e.shiftKey && (document.activeElement === first || !root.contains(document.activeElement))){ e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && document.activeElement === last){ e.preventDefault(); first.focus(); }
  }
  // Sheets add one history entry, so the Android back gesture or the browser's Back button closes the sheet instead
  // of leaving Coach. A sheet that replaces another reuses the entry; closing from the UI removes it again.
  let sheetHist = false, histTimer = 0, ownBack = false;
  function pushSheetHistory(){
    clearTimeout(histTimer);
    if (sheetHist) return;
    try { history.pushState({coachSheet: true}, ""); sheetHist = true; } catch (_){}
  }
  function dropSheetHistory(){
    // Wait a tick: a flow that closes one sheet and opens the next (confirmations) keeps the same entry.
    clearTimeout(histTimer);
    histTimer = setTimeout(() => {
      if (S.sheet || !sheetHist) return;
      sheetHist = false; ownBack = true;
      try { history.back(); } catch (_){ ownBack = false; }
    }, 0);
  }
  window.addEventListener("popstate", () => {
    if (ownBack){
      // Our own back() from a closed sheet. If another sheet opened before it landed, that sheet keeps an entry.
      ownBack = false;
      if (S.sheet){ sheetHist = !!(history.state && history.state.coachSheet); pushSheetHistory(); }
      return;
    }
    if (!sheetHist) return;
    sheetHist = false;
    if (S.sheet) S.sheet.close(false, "back");
  });
  /** beforeClose(replacing, back) may return false to keep the sheet open (never when it is being replaced). */
  function openSheet(html, {onClick, onChange, onSubmit, onClose, beforeClose, labelId = "sheetTitle"} = {}){
    if (S.sheet) S.sheet.close(true);
    const opener = document.activeElement;
    const back = document.createElement("div"); back.className = "sheet-back";
    back.innerHTML = `<div class="sheet" role="dialog" aria-modal="true" aria-labelledby="${labelId}" tabindex="-1">${html}</div>`;
    document.body.appendChild(back);
    const app = $(".app"); app.inert = true; app.setAttribute("aria-hidden", "true");
    const obj = {back, close: null};
    const key = e => { if (e.key === "Escape"){ e.preventDefault(); obj.close(); } else if (e.key === "Tab") trapFocus(e, back); };
    obj.close = (replacing, how) => {
      if (!back.isConnected) return true;
      if (beforeClose && beforeClose(!!replacing, back) === false && !replacing){
        if (how === "back") pushSheetHistory();       // Back was used up, but the sheet stays: put its entry back
        return false;
      }
      back.remove(); document.removeEventListener("keydown", key, true);
      if (S.sheet === obj) S.sheet = null;
      if (!S.sheet){ app.inert = false; app.removeAttribute("aria-hidden"); }
      if (onClose) onClose();
      if (!replacing && how !== "back") dropSheetHistory();
      if (!replacing && opener && opener.focus && document.contains(opener)) opener.focus({preventScroll: true});
      return true;
    };
    document.addEventListener("keydown", key, true);
    back.addEventListener("click", e => { if (e.target === back || e.target.closest("[data-close]")){ obj.close(); return; } if (onClick) onClick(e, back, obj.close); });
    if (onChange) back.addEventListener("change", e => onChange(e, back, obj.close));
    if (onSubmit) back.addEventListener("submit", e => { e.preventDefault(); onSubmit(e, back, obj.close); });
    S.sheet = obj; pushSheetHistory();
    const f = back.querySelector("[autofocus]") || back.querySelector(".sheet"); f.focus({preventScroll: true});
    return obj;
  }
  function confirmSheet(title, body, okLabel, {danger} = {}){
    return new Promise(resolve => {
      let done = false;
      openSheet(`<h2 id="sheetTitle">${esc(title)}</h2><p>${esc(body)}</p><div class="btn-row"><button class="btn${danger ? " danger" : ""}" id="cfOk" type="button">${esc(okLabel)}</button><button class="btn ghost" data-close type="button" autofocus>Cancel</button></div>`, {
        onClick(e, back, close){ if (e.target.id === "cfOk"){ done = true; close(); resolve(true); } },
        onClose(){ if (!done) resolve(false); }
      });
    });
  }
  function messageSheet(title, body){
    openSheet(`<h2 id="sheetTitle">${esc(title)}</h2><p>${esc(body)}</p><div class="btn-row"><button class="btn" data-close type="button" autofocus>OK</button></div>`);
  }

  // =====================================================================
  // SETTINGS
  // =====================================================================
  const fmtBytes = b => b == null ? "—" : b < 1024 ? `${b} B` : b < 1048576 ? `${round1(b / 1024)} KB` : b < 1073741824 ? `${round1(b / 1048576)} MB` : `${round1(b / 1073741824)} GB`;
  function canShareFiles(){
    try { return !!(navigator.canShare && navigator.share && navigator.canShare({files: [new File(["{}"], "coach.json", {type: "application/json"})]})); } catch (_){ return false; }
  }
  function openSettings(){
    const p = P(); const st = D.settings || {}; const theme = st.theme || "system";
    const sel = (a, b) => a === b ? "selected" : "";
    const html = `<div class="spread"><h2 id="sheetTitle">Settings</h2><button class="icon-btn" data-close type="button" aria-label="Close settings">×</button></div>
    <form id="setForm" novalidate>
    <div class="panel"><h3>You</h3>
      <div class="grid2">
        <div class="field"><label for="sStartW">Start weight (lb)</label><input type="number" inputmode="decimal" step="any" id="sStartW" value="${p.startWeightLb ?? ""}"></div>
        <div class="field"><label for="sHeight">Height (cm)</label><input type="number" inputmode="decimal" step="any" id="sHeight" value="${p.heightCm ?? ""}"></div>
        <div class="field"><label for="sAge">Age</label><input type="number" inputmode="numeric" id="sAge" value="${p.age ?? ""}"></div>
        <div class="field"><label for="sSex">Sex</label><select id="sSex"><option value="">—</option><option value="male" ${sel(p.sex, "male")}>Male</option><option value="female" ${sel(p.sex, "female")}>Female</option></select></div>
      </div>
      <div class="field"><label for="sAct">Daily activity</label><select id="sAct">${Object.entries(ACT).map(([k, v]) => `<option value="${k}" ${sel(k, p.activity || "moderate")}>${v.label}</option>`).join("")}</select></div>
    </div>
    <div class="panel"><h3>Equipment</h3>
      <div class="grid2">
        <div class="field"><label for="sMax">Heaviest per hand (lb)</label><input type="number" inputmode="decimal" step="any" id="sMax" value="${p.dumbbellMaxLb ?? ""}"></div>
        <div class="field"><label for="sStep">Smallest jump (lb)</label><input type="number" inputmode="decimal" step="any" id="sStep" value="${p.stepLb ?? 2.5}"></div>
      </div>
      <div class="field"><label for="sEquip">Equipment</label><textarea id="sEquip" rows="2">${esc(p.equipment || "")}</textarea></div>
      <div class="field"><label for="sNotes">Notes</label><textarea id="sNotes" rows="3" placeholder="Background, injuries, anything to remember">${esc(p.history || "")}</textarea></div>
    </div>
    <div class="panel"><h3>Program</h3>
      <div class="grid2 stack-narrow">
        <div class="field"><label for="sStart">Start date</label><input type="date" id="sStart" value="${esc(p.startDate)}"></div>
        <div class="field"><label for="sFull">Full split starts</label><input type="date" id="sFull" value="${esc(p.fullStart)}"></div>
      </div>
      <p class="note">From the start date: Push A, Pull A and Legs A in turn on Mon, Wed and Fri (ease-in). From the full split date: Mon Push A, Tue Pull A, Wed Legs A, Thu rest, Fri Push B, Sat Pull B, Sun Legs B.</p>
    </div>
    <button class="btn block" type="submit" id="sSave">Save settings</button>
    </form>
    <div class="panel" style="margin-top:12px"><h3 id="thLbl">Theme</h3><div class="seg" role="group" aria-labelledby="thLbl">${["system", "light", "dark"].map(k => `<button type="button" data-theme-set="${k}" aria-pressed="${k === theme}">${cap(k)}</button>`).join("")}</div></div>
    <div class="panel"><h3>Workout reminder</h3>
      <label for="sTime">Reminder time</label><input type="time" id="sTime" value="${esc(p.reminderTime || "17:00")}">
      <p class="note">After this time on a training day, Today shows a reminder if nothing is logged yet. Coach can’t send notifications while it’s closed.</p>
      <button class="btn ghost block" type="button" id="sIcs" style="margin-top:6px">Add workouts to my calendar</button>
      <p class="note">Optional: downloads a calendar file with your workouts, a Monday weigh-in and measurements every 2 weeks. Your Calendar app sends those alerts. Open the file and tap “Add All”.</p></div>
    <div class="panel"><h3>Backup</h3>
      <p class="small">Your data lives only on this phone. Export a backup regularly and keep it somewhere safe, like Files, iCloud Drive, Google Drive or email.</p>
      <label class="check"><input type="checkbox" id="sPhotos"> Include photos (bigger file)</label>
      <div class="btn-row"><button class="btn" type="button" id="sExport">Export backup</button>${canShareFiles() ? `<button class="btn ghost" type="button" id="sShare">Share backup…</button>` : ""}</div>
      <div class="btn-row"><button class="btn ghost" type="button" id="sImport">Import backup</button></div>
      <p class="note">${st.lastBackupAt ? `Last export: ${esc(fmtDay(ymd(new Date(st.lastBackupAt))))}.` : "No backup exported yet."}</p></div>
    <div class="panel"><h3>Reset</h3><p class="small">Deletes everything on this phone: workouts, bodyweight, measurements, food, photos and settings.</p><button class="btn danger block" type="button" id="sReset">Reset all data</button></div>
    <div class="panel"><h3>About</h3><dl class="kv"><dt>App</dt><dd>Coach v${VERSION}</dd><dt>Storage used</dt><dd id="sUsage">…</dd><dt>Protected from automatic cleanup</dt><dd id="sPersist">…</dd></dl>
      <p class="note">Fonts: Barlow and Barlow Condensed, SIL Open Font License.</p></div>`;
    // The You, Equipment and Program fields save with "Save settings", and also when the sheet is closed any other way
    // (close button, Escape, a tap outside, Back), so edits are never dropped without a word. If a field is invalid,
    // the first close attempt keeps the sheet open and says why; a second one closes without saving.
    let dirty = false, warned = false;
    const readForm = back => {
      const num = id => { const v = $("#" + id, back).value.trim(); return v === "" ? null : Number(v); };
      const patch = {};
      const sw = num("sStartW"); if (sw != null){ if (!(sw > 50 && sw < 500)) return {error: "Start weight should be in lb, between 50 and 500."}; patch.startWeightLb = sw; }
      const hc = num("sHeight"); if (hc != null && !(hc > 90 && hc < 250)) return {error: "Height should be in cm, for example 170."}; patch.heightCm = hc;
      const ag = num("sAge"); if (ag != null && !(ag >= 10 && ag < 110)) return {error: "Enter your age in years."}; patch.age = ag != null ? Math.round(ag) : null;
      patch.sex = $("#sSex", back).value || null;
      patch.activity = ACT[$("#sAct", back).value] ? $("#sAct", back).value : "moderate";
      const mx = num("sMax"); if (mx != null && !(mx > 0 && mx < 500)) return {error: "Heaviest dumbbell should be in lb."}; patch.dumbbellMaxLb = mx;
      const stp = num("sStep"); if (stp != null && !(stp > 0 && stp <= 50)) return {error: "Smallest jump should be in lb, for example 2.5."}; patch.stepLb = stp || 2.5;
      patch.equipment = $("#sEquip", back).value.slice(0, 2000);
      patch.history = $("#sNotes", back).value.slice(0, 2000);
      const sd = $("#sStart", back).value, fs = $("#sFull", back).value;
      if (!C.isRealDate(sd) || !C.isRealDate(fs)) return {error: "Enter both program dates."};
      if (fs < sd) return {error: "The full split can’t start before the start date."};
      patch.startDate = sd; patch.fullStart = fs;
      return {patch};
    };
    const saveForm = back => {
      const r = readForm(back); if (r.error){ toast(r.error); return false; }
      save(() => Store.saveProfile(r.patch), "Settings saved.");
      dirty = false; warned = false; return true;      // a storage error was already explained; the edits can't be kept anyway
    };
    const sheet = openSheet(html, {
      beforeClose(replacing, back){
        if (!dirty) return true;
        const r = readForm(back);
        if (r.error){
          if (replacing || warned) return true;
          warned = true; toast(`${r.error} Close again to discard your changes.`, 4500); return false;
        }
        return saveForm(back);
      },
      async onClick(e, back, close){
        const b = e.target.closest("button"); if (!b) return;
        if (b.dataset.themeSet){
          const th = b.dataset.themeSet;
          if (save(() => Store.saveSettings({theme: th})) !== undefined){ applyTheme(); back.querySelectorAll("[data-theme-set]").forEach(x => x.setAttribute("aria-pressed", String(x.dataset.themeSet === th))); }
          return;
        }
        switch (b.id){
          case "sIcs": {
            const time = $("#sTime", back).value || "17:00";
            downloadFile("coach-reminders.ics", new Blob([L.buildICS(time)], {type: "text/calendar"}));
            toast("Calendar file downloaded."); return;
          }
          case "sExport": await exportBackup(false, $("#sPhotos", back).checked); return;
          case "sShare": await exportBackup(true, $("#sPhotos", back).checked); return;
          case "sImport": $("#importFile").click(); return;
          case "sReset": if (close() === false) return; resetFlow(); return;
        }
      },
      onChange(e, back){
        if (e.target.id === "sTime"){ const v = e.target.value; if (/^\d{2}:\d{2}$/.test(v)) save(() => Store.saveProfile({reminderTime: v}), "Reminder time saved."); }
      },
      onSubmit(e, back){ saveForm(back); }
    });
    const form = $("#setForm", sheet.back);
    for (const ev of ["input", "change"]) form.addEventListener(ev, () => { dirty = true; warned = false; });
    Store.estimate().then(est => {
      if (!sheet.back.isConnected) return;
      const u = $("#sUsage", sheet.back), ps = $("#sPersist", sheet.back);
      if (u) u.textContent = est.usage == null ? "Not available" : `${fmtBytes(est.usage)}${est.quota ? ` of ${fmtBytes(est.quota)}` : ""}`;
      if (ps) ps.textContent = est.persisted == null ? "Unknown" : est.persisted ? "Yes" : "Not yet";
    });
  }
  function downloadFile(name, blob){
    const url = URL.createObjectURL(blob); const a = document.createElement("a");
    a.href = url; a.download = name; a.rel = "noopener"; a.style.display = "none";
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
  }
  async function exportBackup(share, withPhotos){
    let photos = [], note = "";
    if (withPhotos){
      try {
        const list = await Store.listPhotos();
        for (const p of list) photos.push({id: p.id, date: p.date, pose: p.pose, note: p.note || undefined, mime: p.mime || (p.blob && p.blob.type) || "image/jpeg", dataUrl: await Store.blobToDataURL(p.blob), ts: p.ts, updatedAt: p.updatedAt});
      } catch (e){ console.warn(e); photos = []; note = " Photos couldn’t be read, so they were left out."; }
    }
    const obj = C.buildBackup(D, photos, new Date());
    const unreadable = Store.corruptCopies(); if (unreadable.length) obj.unreadable = unreadable;   // kept for recovery; Import ignores it
    const name = `coach-backup-${todayStr()}.json`;
    const blob = new Blob([JSON.stringify(obj)], {type: "application/json"});
    if (share){
      try { await navigator.share({files: [new File([blob], name, {type: "application/json"})], title: "Coach backup"}); }
      catch (e){ if (e && e.name === "AbortError") return; toast("Sharing didn’t work. Use Export backup instead."); return; }
    } else downloadFile(name, blob);
    try { Store.saveSettings({lastBackupAt: Date.now()}); } catch (_){}
    render();
    toast(`Backup ${share ? "shared" : "downloaded"}: ${plural(obj.sessions.length, "workout")}${withPhotos ? `, ${plural(photos.length, "photo")}` : ""}.${note}`, note ? 5000 : 3000);
  }

  // ---------- import ----------
  $("#importFile").addEventListener("change", async e => {
    const f = e.target.files && e.target.files[0]; e.target.value = ""; if (!f) return;
    if (f.size > 300 * 1024 * 1024){ messageSheet("Can’t import this file", "That file is too big to be a Coach backup."); return; }
    let text; try { text = await f.text(); } catch (_){ messageSheet("Can’t import this file", "Coach couldn’t read that file."); return; }
    const res = C.parseBackup(text, {today: todayStr()});
    if (!res.ok){ messageSheet("Can’t import this file", res.error); return; }
    openImportSheet(res);
  });
  function openImportSheet(res){
    const c = res.counts; const skipped = Object.values(res.skipped).reduce((a, v) => a + v, 0);
    const exp = res.exportedAt && !isNaN(new Date(res.exportedAt)) ? fmtDay(ymd(new Date(res.exportedAt))) : null;
    const has = Store.hasData();
    const html = `<h2 id="sheetTitle">Import backup</h2>${exp ? `<p class="small muted">Exported ${esc(exp)}.</p>` : ""}
      <div class="panel"><dl class="kv">
        <dt>Workouts</dt><dd>${c.sessions} (${c.sets} sets)</dd><dt>Bodyweight entries</dt><dd>${c.bodyweight}</dd>
        <dt>Measurement dates</dt><dd>${c.measurements}</dd><dt>Food days</dt><dd>${c.food}</dd><dt>Photos</dt><dd>${c.photos}</dd>
        <dt>Profile</dt><dd>${c.profile ? `Yes${c.targets ? `, ${c.targets} saved target${c.targets > 1 ? "s" : ""}` : ""}` : "No"}</dd></dl></div>
      ${skipped ? `<p class="note">${skipped} damaged entr${skipped > 1 ? "ies" : "y"} will be skipped.</p>` : ""}
      ${has ? `<p class="small"><strong>Merge</strong> keeps what’s on this phone and adds the backup. Where both have the same workout or day, the newer edit wins.</p>
      <p class="small"><strong>Replace</strong> deletes what’s on this phone and uses only the backup.${c.photos ? "" : " This backup has no photos, so photos on this phone are kept."}</p>` : `<p class="small">This phone has no Coach data yet, so the backup becomes your data.</p>`}
      <div class="btn-row"><button class="btn" type="button" id="imMerge">${has ? "Merge" : "Import"}</button>${has ? `<button class="btn danger" type="button" id="imReplace">Replace</button>` : ""}<button class="btn ghost" type="button" data-close>Cancel</button></div>`;
    openSheet(html, {
      async onClick(e, back, close){
        if (e.target.id === "imMerge"){ close(); await applyImport(res, "merge"); }
        if (e.target.id === "imReplace"){ close();
          if (await confirmSheet("Replace all data?", "Everything on this phone will be replaced by the backup. This can’t be undone.", "Replace", {danger: true})) await applyImport(res, "replace"); }
      }
    });
  }
  async function applyImport(res, mode){
    const inc = res.data;
    if (mode !== "replace") Store.refreshAll();       // merge into what is stored now, even if another tab just changed it
    const next = mode === "replace" ? C.replaceData(inc) : C.mergeData(Store.snapshot(), inc);
    try { Store.writeMany({profile: next.profile, sessions: next.sessions, bw: next.bw, meas: next.meas, food: next.food}); }
    catch (e){
      if (e && e.code === "quota"){ console.warn("Coach: import too big", e); toast("Storage is full, so the backup wasn’t imported. Nothing on this phone changed.", 5000); }
      else fail(e);
      return;
    }
    try { Store.saveSettings({onboarded: true}); } catch (_){}
    let photoMsg = "";
    if (inc.photos.length){
      // Convert each photo on its own, so one damaged photo doesn't stop the rest.
      let recs = [], damaged = 0;
      for (const p of inc.photos){
        try { recs.push({id: p.id, date: p.date, pose: p.pose || "Front", note: p.note || "", mime: p.mime, blob: Store.dataURLToBlob(p.dataUrl), ts: p.ts || Date.now(), updatedAt: p.updatedAt || 0}); }
        catch (e){ damaged++; console.warn("Coach: damaged photo skipped", e); }
      }
      try {
        if (mode === "merge"){
          const existing = new Map((await Store.listPhotos()).map(p => [p.id, p]));
          recs = recs.filter(r => !existing.has(r.id) || (r.updatedAt || 0) > (existing.get(r.id).updatedAt || 0));
        }
        if (recs.length || mode === "replace") await Store.putPhotos(recs, mode === "replace");
        if (damaged) photoMsg = ` ${plural(damaged, "photo was", "photos were")} damaged and skipped.`;
      } catch (e){ console.warn(e); photoMsg = e && e.code === "quota" ? " Photos weren’t imported: storage is full." : " Photos couldn’t be imported."; }
    }
    S.trainDate = null; S.trainWorkout = null; S.extras = {}; S.skipAll = true;
    await loadPhotos();
    applyTheme(); render();
    toast(`Backup ${mode === "replace" ? "restored" : "imported"}: ${plural(res.counts.sessions, "workout")}, ${plural(res.counts.bodyweight, "weigh-in")}.${photoMsg}`, photoMsg ? 6000 : 3500);
  }

  // ---------- reset ----------
  async function resetFlow(){
    if (!await confirmSheet("Reset all data?", "This deletes every workout, bodyweight, measurement, food entry, photo and setting on this phone. Export a backup first if you might want any of it back.", "Continue", {danger: true})) return;
    if (!await confirmSheet("Delete everything?", "Last check. This can’t be undone.", "Delete everything", {danger: true})) return;
    let err = null;
    try { await Store.resetAll(); } catch (e){ err = e; }
    stopRest();
    for (const u of S.urls.values()) URL.revokeObjectURL(u); S.urls.clear();
    Object.assign(S, {trainDate: null, trainWorkout: null, progressEx: null, measKey: "armFlexL", cmpA: null, cmpB: null, extras: {}, skipAll: true});
    await loadPhotos(); applyTheme(); setTab("today");
    if (err && err.stage === "photos") toast("Your data was deleted, but photos couldn’t be removed in this browser.", 5000);
    else if (err) fail(err); else toast("All data deleted.");
  }

  // =====================================================================
  // SERVICE WORKER + UPDATE TOAST
  // =====================================================================
  let updateEl = null;
  function showUpdate(worker){
    S.updateWorker = worker;
    if (updateEl) return;
    updateEl = document.createElement("button"); updateEl.type = "button"; updateEl.className = "toast action raised"; updateEl.id = "updateToast";
    updateEl.textContent = "Update ready. Tap to reload.";
    updateEl.addEventListener("click", () => {
      S.updateRequested = true; updateEl.textContent = "Updating…";
      try { S.updateWorker.postMessage({type: "SKIP_WAITING"}); } catch (_){ location.reload(); return; }
      setTimeout(() => location.reload(), 4000);   // fallback if controllerchange never fires
    });
    document.body.appendChild(updateEl);
    announce("Update ready. Tap the button at the bottom of the screen to reload.");
  }
  function registerSW(){
    if (!("serviceWorker" in navigator) || !/^https?:$/.test(location.protocol) || document.documentElement.hasAttribute("data-standalone-file")) return;
    let reloading = false;
    navigator.serviceWorker.addEventListener("controllerchange", () => { if (S.updateRequested && !reloading){ reloading = true; location.reload(); } });
    navigator.serviceWorker.register("sw.js").then(reg => {
      const check = () => { if (reg.waiting && navigator.serviceWorker.controller) showUpdate(reg.waiting); };
      check();
      reg.addEventListener("updatefound", () => {
        const w = reg.installing; if (!w) return;
        w.addEventListener("statechange", () => { if (w.state === "installed") check(); });
      });
      document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") reg.update().catch(() => {}); });
    }).catch(err => console.warn("Coach: service worker not registered", err));
  }

  // =====================================================================
  // START
  // =====================================================================
  function checkDay(){
    const t = todayStr(); const due = L.reminderDue(hhmm(), t);
    if (t !== S.day){
      // A new day: drop yesterday's workout choice, unless that workout is still going (see recentSession).
      S.day = t; S.remind = due;
      if (!(S.trainDate && recentSession(S.trainDate, currentWorkout(S.trainDate)))){ S.trainDate = null; S.trainWorkout = null; S.extras = {}; S.skipAll = true; }
      saveUI(); render();
    } else if (due !== S.remind){ S.remind = due; render(); }
  }
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible"){ checkDay(); tickRest(); if (S.rest && S.rest.end > Date.now()) requestWake(); }
  });
  Store.onChange(() => { applyTheme(); loadPhotos(); render(); });   // another tab changed the data

  applyTheme();
  restoreUI();
  S.remind = L.reminderDue(hhmm(), todayStr());
  setTab(S.tab);
  restoreRest();
  loadPhotos();
  registerSW();
  setInterval(checkDay, 30000);
  window.CoachApp = {version: VERSION, render, state: S};
})();
