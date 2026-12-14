/* Coach v1.1.0 - storage.
 *
 * JSON data lives in localStorage under namespaced keys (one key per collection, written atomically
 * with a single setItem). Progress photos are downscaled JPEG blobs in IndexedDB ("coach" / "photos").
 *
 * Every write first re-reads its key (another tab may have changed it), builds the next value, persists it, and only
 * then swaps it into memory, so a failed write (quota, blocked storage) leaves both memory and the stored copy exactly
 * as they were. Photo changes are announced to other tabs on a BroadcastChannel.
 * Failures throw a StoreError with .code = "quota" | "blocked" | "corrupt" | "unavailable" | "baddate" | "unknown".
 */
(function (root) {
  "use strict";
  const C = root.CoachLogic;
  const NS = "coach.v1.";
  const KEYS = { profile: NS + "profile", sessions: NS + "sessions", bw: NS + "bodyweight", meas: NS + "measurements", food: NS + "food", settings: NS + "settings" };
  const DB_NAME = "coach", DB_VERSION = 1, PHOTO_STORE = "photos";

  class StoreError extends Error {
    constructor(code, message, cause){ super(message || code); this.name = "StoreError"; this.code = code; this.cause = cause; }
  }
  function classify(e){
    if (e instanceof StoreError) return e;
    const name = e && e.name, code = e && e.code;
    if (name === "QuotaExceededError" || name === "NS_ERROR_DOM_QUOTA_REACHED" || code === 22 || code === 1014) return new StoreError("quota", "Storage is full", e);
    if (name === "SecurityError" || name === "InvalidStateError" || name === "UnknownError") return new StoreError("blocked", "Storage is blocked", e);
    return new StoreError("unknown", (e && e.message) || "Storage error", e);
  }

  // ---------- in-memory data (read by CoachLogic.makeLogic) ----------
  const data = { profile: null, sessions: {}, bw: [], meas: [], food: [], settings: {} };
  const blockedKeys = new Set();     // keys whose stored text couldn't be parsed or set aside: never overwrite them
  const loadIssues = [];
  const raws = {};                   // the stored text last read or written per key (skips re-parsing unchanged keys)
  const CORRUPT = NS + "corrupt.";
  let lsOK = true;

  function ls(){ try { return root.localStorage || null; } catch (_){ return null; } }

  function readKey(key, fallback, validate){
    const store = ls(); if (!store){ lsOK = false; return fallback; }
    let raw;
    try { raw = store.getItem(key); } catch (e){ lsOK = false; return fallback; }
    raws[key] = raw;
    if (raw == null) return fallback;
    try {
      const v = JSON.parse(raw);
      if (validate && !validate(v)) throw new Error("unexpected shape");
      return v;
    } catch (_){
      // Keep the unreadable text aside so nothing is lost, then start this collection empty. The bad key is removed
      // once its copy is safe, so it is set aside only once (not again on every start).
      const aside = `${CORRUPT}${key.slice(NS.length)}.${Date.now()}`;
      try { store.setItem(aside, raw); loadIssues.push(key); }
      catch (_e){ blockedKeys.add(key); loadIssues.push(key); return fallback; }
      try { store.removeItem(key); raws[key] = null; } catch (_e){}
      return fallback;
    }
  }
  const isObj = v => v && typeof v === "object" && !Array.isArray(v);
  const SPEC = {
    profile: [() => null, v => v === null || isObj(v)],
    sessions: [() => ({}), v => isObj(v) || Array.isArray(v),
      v => Array.isArray(v) ? Object.fromEntries(v.filter(s => s && C.isDate(s.date) && s.workout).map(s => [C.sessionId(s.date, s.workout), s])) : v],
    bw: [() => [], Array.isArray], meas: [() => [], Array.isArray], food: [() => [], Array.isArray], settings: [() => ({}), isObj]
  };
  function readOne(name){ const [fb, validate, post] = SPEC[name]; const v = readKey(KEYS[name], fb(), validate); return post ? post(v) : v; }

  function load(){
    blockedKeys.clear(); loadIssues.length = 0;
    for (const name of Object.keys(SPEC)) data[name] = readOne(name);
    return data;
  }
  /** Re-read one collection if its stored text changed since we last saw it (another tab wrote it). */
  function refresh(name){
    const store = ls(); if (!store || !SPEC[name]) return;
    let raw; try { raw = store.getItem(KEYS[name]); } catch (_){ return; }
    if (raw === raws[KEYS[name]]) return;
    data[name] = readOne(name);
  }
  function refreshAll(){ for (const name of Object.keys(SPEC)) refresh(name); }
  /** Stored text Coach couldn't read (set aside by readKey, or left in place when it couldn't be), as [{key, text}].
   *  Exported backups include it under "unreadable", so it isn't lost. */
  function corruptCopies(){
    const store = ls(); const out = []; if (!store) return out;
    try {
      for (let i = 0; i < store.length; i++){ const k = store.key(i); if (k && (k.startsWith(CORRUPT) || blockedKeys.has(k))) out.push({key: k, text: store.getItem(k)}); }
    } catch (_){}
    return out.sort((a, b) => a.key < b.key ? -1 : 1);
  }

  // ---------- writes ----------
  let persistAsked = false;
  function askPersist(){
    if (persistAsked) return; persistAsked = true;
    try {
      const s = root.navigator && root.navigator.storage;
      if (s && s.persist) (s.persisted ? s.persisted() : Promise.resolve(false)).then(p => p || s.persist()).catch(() => {});
    } catch (_){}
  }
  function writeRaw(key, value){
    if (blockedKeys.has(key)) throw new StoreError("corrupt", "Saved data for this part couldn’t be read, so it won’t be overwritten.");
    const store = ls(); if (!store) throw new StoreError("blocked", "Storage is not available");
    const json = JSON.stringify(value);
    try { store.setItem(key, json); }
    catch (e){ throw classify(e); }
    raws[key] = json;
  }
  function write(name, value){ writeRaw(KEYS[name], value); data[name] = value; askPersist(); emitLocal(); return value; }

  const listeners = new Set();
  function onChange(fn){ listeners.add(fn); return () => listeners.delete(fn); }
  function emitLocal(){ /* local writes re-render via the caller */ }
  function emitExternal(){ for (const fn of listeners) try { fn(); } catch (e){ console.error(e); } }

  // Another tab or window changed our data: reload it so this one never writes back stale copies.
  try {
    root.addEventListener && root.addEventListener("storage", e => { if (!e.key || e.key.startsWith(NS)){ load(); emitExternal(); } });
  } catch (_){}
  // Photos live in IndexedDB, which has no storage event: tell other tabs on a BroadcastChannel.
  let bc = null;
  try { if (root.BroadcastChannel){ bc = new root.BroadcastChannel("coach"); bc.onmessage = e => { if (e.data && e.data.type === "photos") emitExternal(); }; } } catch (_){ bc = null; }
  function photosChanged(){ try { if (bc) bc.postMessage({type: "photos"}); } catch (_){} }

  const clone = v => JSON.parse(JSON.stringify(v));
  const profileNow = () => C.profileOf(data.profile);

  /** patch: an object, or a function (current profile) => object, for changes that build on the stored value. */
  function saveProfile(patch){ refresh("profile"); const cur = profileNow(); return write("profile", {...cur, ...(typeof patch === "function" ? patch(cur) : patch)}); }
  function saveSettings(patch){ refresh("settings"); return write("settings", {...(data.settings || {}), ...patch}); }

  function writeSession(date, workout, mutate){
    refresh("sessions");
    const id = C.sessionId(date, workout);
    const cur = clone(data.sessions[id] || {date, workout, entries: []});
    mutate(cur); cur.updatedAt = Date.now();
    cur.entries = (cur.entries || []).filter(e => e.sets && e.sets.length);
    const next = {...data.sessions};
    if (!cur.entries.length) delete next[id]; else next[id] = cur;
    write("sessions", next);
    return cur;
  }
  function addSets(date, workout, ex, sets){
    return writeSession(date, workout, cur => {
      let en = cur.entries.find(e => e.ex === ex);
      if (!en){ en = {ex, sets: []}; cur.entries.push(en); }
      for (const s of sets) en.sets.push({w: Number(s.w) || 0, r: Math.round(Number(s.r)), t: Date.now()});
    });
  }
  function removeSet(date, workout, ex, idx){
    return writeSession(date, workout, cur => { const en = cur.entries.find(e => e.ex === ex); if (en) en.sets.splice(idx, 1); });
  }
  const DATED = {bodyweight: "bw", measurements: "meas", food: "food"};
  function saveDated(kind, date, rec){
    const name = DATED[kind]; if (!name) throw new StoreError("unknown", "Unknown collection " + kind);
    if (!C.isRealDate(date) || date > C.ymd(new Date())) throw new StoreError("baddate", "Pick a date up to today.");
    refresh(name);
    const next = (data[name] || []).filter(x => x && x.date !== date);
    next.push({date, ...rec, updatedAt: Date.now()});
    next.sort((a, b) => a.date < b.date ? -1 : a.date > b.date ? 1 : 0);
    return write(name, next);
  }
  function delDated(kind, date){
    const name = DATED[kind]; if (!name) throw new StoreError("unknown", "Unknown collection " + kind);
    refresh(name);
    return write(name, (data[name] || []).filter(x => x && x.date !== date));
  }

  /** Write several collections; if any write fails, put back every key already written. */
  function writeMany(values){
    const store = ls(); if (!store) throw new StoreError("blocked", "Storage is not available");
    const names = Object.keys(values);
    for (const n of names) if (blockedKeys.has(KEYS[n])) throw new StoreError("corrupt", "Saved data couldn’t be read, so it won’t be overwritten.");
    const before = {};
    for (const n of names){ try { before[n] = store.getItem(KEYS[n]); } catch (e){ throw classify(e); } }
    const done = [], json = {};
    try {
      for (const n of names){ json[n] = JSON.stringify(values[n]); store.setItem(KEYS[n], json[n]); done.push(n); }
    } catch (e){
      for (const n of done){ try { if (before[n] == null) store.removeItem(KEYS[n]); else store.setItem(KEYS[n], before[n]); } catch (_){} }
      throw classify(e);
    }
    for (const n of names){ data[n] = values[n]; raws[KEYS[n]] = json[n]; }
    askPersist();
  }
  function snapshot(){ return {profile: data.profile, sessions: data.sessions, bw: data.bw, meas: data.meas, food: data.food}; }

  function hasData(){
    return !!(data.profile || Object.keys(data.sessions || {}).length || (data.bw || []).length || (data.meas || []).length || (data.food || []).length);
  }

  // ---------- photos (IndexedDB) ----------
  let dbp = null;
  function openDB(){
    if (dbp) return dbp;
    dbp = new Promise((resolve, reject) => {
      let req;
      try { req = root.indexedDB && root.indexedDB.open(DB_NAME, DB_VERSION); } catch (e){ reject(classify(e)); return; }
      if (!req){ reject(new StoreError("unavailable", "IndexedDB is not available")); return; }
      req.onupgradeneeded = () => { const db = req.result; if (!db.objectStoreNames.contains(PHOTO_STORE)) db.createObjectStore(PHOTO_STORE, {keyPath: "id"}); };
      req.onsuccess = () => { const db = req.result; db.onversionchange = () => { db.close(); dbp = null; }; resolve(db); };
      req.onerror = () => reject(classify(req.error));
      req.onblocked = () => reject(new StoreError("blocked", "Photo storage is busy in another tab"));
    });
    dbp.catch(() => { dbp = null; });
    return dbp;
  }
  function tx(mode, fn){
    return openDB().then(db => new Promise((resolve, reject) => {
      let t, out;
      try { t = db.transaction(PHOTO_STORE, mode); } catch (e){ reject(classify(e)); return; }
      const os = t.objectStore(PHOTO_STORE);
      try { out = fn(os); } catch (e){ try { t.abort(); } catch (_){} reject(classify(e)); return; }
      t.oncomplete = () => resolve(out && "result" in out ? out.result : out);
      t.onerror = () => reject(classify(t.error));
      t.onabort = () => reject(classify(t.error || new DOMException("Aborted", "AbortError")));
    }));
  }
  function listPhotos(){
    return tx("readonly", os => os.getAll()).then(list => (list || []).sort((a, b) => a.date < b.date ? 1 : a.date > b.date ? -1 : (b.ts || 0) - (a.ts || 0)));
  }
  function addPhoto(rec){ return tx("readwrite", os => { os.put(rec); return null; }).then(() => { askPersist(); photosChanged(); return rec; }); }
  function deletePhoto(id){ return tx("readwrite", os => { os.delete(id); return null; }).then(() => { photosChanged(); }); }
  function clearPhotos(){ return tx("readwrite", os => { os.clear(); return null; }).then(() => { photosChanged(); }); }
  /** Put many photo records in ONE transaction (all or nothing). replace=true clears the store first. */
  function putPhotos(recs, replace){ return tx("readwrite", os => { if (replace) os.clear(); for (const r of recs) os.put(r); return null; }).then(() => { askPersist(); photosChanged(); }); }

  function blobToDataURL(blob){
    return new Promise((resolve, reject) => { const fr = new FileReader(); fr.onload = () => resolve(fr.result); fr.onerror = () => reject(fr.error); fr.readAsDataURL(blob); });
  }
  function dataURLToBlob(url){
    const m = /^data:([^;,]+)?(;base64)?,(.*)$/s.exec(url); if (!m) throw new Error("bad data URL");
    const mime = m[1] || "application/octet-stream";
    if (!m[2]) return new Blob([decodeURIComponent(m[3])], {type: mime});
    const bin = atob(m[3]); const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new Blob([bytes], {type: mime});
  }

  // ---------- reset ----------
  async function resetAll(){
    const store = ls();
    if (store){
      const keys = []; for (let i = 0; i < store.length; i++){ const k = store.key(i); if (k && k.startsWith(NS)) keys.push(k); }
      for (const k of keys) try { store.removeItem(k); } catch (_){}
    }
    let photoErr = null;
    try { await clearPhotos(); } catch (e){ photoErr = e; }
    load();
    // Everything in localStorage is gone at this point; say so when only the photos couldn't be removed.
    if (photoErr && photoErr.code !== "unavailable"){ const e = classify(photoErr); e.stage = "photos"; throw e; }
  }

  async function estimate(){
    try {
      const s = root.navigator && root.navigator.storage;
      const out = {usage: null, quota: null, persisted: null};
      if (s && s.estimate){ const e = await s.estimate(); out.usage = e.usage; out.quota = e.quota; }
      if (s && s.persisted) out.persisted = await s.persisted();
      return out;
    } catch (_){ return {usage: null, quota: null, persisted: null}; }
  }

  load();
  root.CoachStore = {
    NS, KEYS, StoreError, data, load, refresh, refreshAll, corruptCopies, get loadIssues(){ return loadIssues.slice(); }, get available(){ return lsOK && !!ls(); },
    onChange, saveProfile, saveSettings, writeSession, addSets, removeSet, saveDated, delDated, writeMany, snapshot, hasData,
    openDB, listPhotos, addPhoto, deletePhoto, clearPhotos, putPhotos, blobToDataURL, dataURLToBlob, resetAll, estimate, askPersist
  };
})(typeof globalThis !== "undefined" ? globalThis : this);
