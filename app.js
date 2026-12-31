// Greddle - arrangement screen, transport, projects, tags, quick import.
'use strict';
const VERSION = 'v1.2.0';
const $ = id => document.getElementById(id);
const COLORS = ['#7fd4e0', '#c3adff', '#ffad73', '#9be39b', '#ff8a80', '#f2c94c', '#f28ad0', '#a0b4ff'];
const DEFAULT_COLOR = '#b8aec0';
const RULER_H = 46, R_H = 48, TAP_MOVE = 10, LONG_MS = 500, DOUBLE_MS = 280;

const App = (() => {
  let P = null;                 // the open project (saved automatically)
  const files = new Map();      // file id -> file record (with peaks)
  const V = { ppb: 22, trackH: 56, sx: 0, sy: 0, w: 0, h: 0, dpr: 1 };
  const cv = $('cv'), g = cv.getContext('2d');
  const spb = () => 60 / P.bpm;

  // ---------- helpers ----------
  const tagOf = t => P.tags.find(x => x.id === t.tag) || null;
  const REC_COLOR = '#ff8a80';
  const PLACE_ICON = '<svg viewBox="0 0 18 18" class="pl"><path d="M2 4.5h14M2 13.5h14" opacity=".45"/><path d="M2 9h7M7 6.5L9.5 9 7 11.5"/><rect x="10.5" y="6.8" width="6" height="4.4" rx="1.2" fill="currentColor" stroke="none"/></svg>';
  const EXPORT_ICON = '<svg viewBox="0 0 18 18" class="pl"><path d="M9 12V3M5 7l4-4 4 4M3 11v4h12v-4"/></svg>';
  const colorOf = t => t.id === 'R' ? REC_COLOR : (tagOf(t) || { color: DEFAULT_COLOR }).color;
  // T01…T99, then TAA, TAB… (same for L, G and R)
  // settings kept across projects (Menu → Settings, and the R track's Normalize toggle)
  const SET_KEY = 'greddle_settings', SET_DEF = { normRec: false, normImp: false, ignorePeak: true };
  function setting(k) { try { const o = JSON.parse(localStorage.getItem(SET_KEY) || '{}'); return k in o ? o[k] : SET_DEF[k]; } catch (e) { return SET_DEF[k]; } }
  function setSetting(k, v) { try { const o = JSON.parse(localStorage.getItem(SET_KEY) || '{}'); o[k] = v; localStorage.setItem(SET_KEY, JSON.stringify(o)); } catch (e) {} }
  // a recording's or import's normalizing: worked out once when it lands in a list, kept unseen; the toggle says whether it's used
  const normOf = r => r && r.normOn && r.norm ? r.norm : 1;
  async function calcNorm(r) {
    if (!r || r.norm != null) return r ? r.norm : 1;
    try { r.norm = await Media.normGainOfFile(r.file, setting('ignorePeak')); } catch (e) { r.norm = 1; }
    dirty(); return r.norm;
  }
  // 01…99, then AA…ZZ (676 more), then AAA… : always the same label, never "100"
  const numStr = n => {
    if (n <= 99) return String(n).padStart(2, '0');
    let k = n - 100, len = 2, span = 676;
    while (k >= span) { k -= span; len++; span *= 26; }
    let t = ''; for (let i = 0; i < len; i++) { t = String.fromCharCode(65 + k % 26) + t; k = Math.floor(k / 26); }
    return t;
  };
  const label = t => t.kind + numStr(t.num);
  let toastT = 0;
  function toast(msg) { const el = $('toast'); el.textContent = msg; el.classList.add('on'); clearTimeout(toastT); toastT = setTimeout(() => el.classList.remove('on'), 2400); }
  function busy(on, text) { $('busy').classList.toggle('hidden', !on); if (text) $('busyText').textContent = text; }
  function el(tag, props = {}, ...kids) {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(props)) {
      if (k === 'style') e.style.cssText = v; else if (k.startsWith('on')) e[k] = v; else if (k === 'text') e.textContent = v; else if (k === 'html') e.innerHTML = v; else e.setAttribute(k, v);
    }
    for (const k of kids) if (k != null) e.append(k);
    return e;
  }
  const PEN = '<svg viewBox="0 0 16 16"><path d="M3 13l1-3 7-7 2 2-7 7z"/></svg>';

  // ---------- saving ----------
  let saveT = 0;
  function dirty() {
    clearTimeout(saveT);
    saveT = setTimeout(save, 500);
  }
  async function save() {
    if (!P) return;
    P.modified = Date.now();
    P.view = { ppb: V.ppb, trackH: V.trackH, sx: V.sx, sy: V.sy };
    try { await DB.putProject(JSON.parse(JSON.stringify(P))); } catch (e) { toast('Could not save: ' + e.message); }
  }

  // ---------- project ----------
  function newProjectData(name, bpm, bpb, rate) {
    return { id: Media.uid('p'), name, bpm, bpb, rate, created: Date.now(), modified: Date.now(), tracks: [], tags: [], songStart: 0, marker: 0,
      loop: { on: false, start: 0, end: bpb * 4 }, sel: null, grid: 'flex', master: 0.7079, nextTrack: 1, nums: { T: 1, L: 1, G: 1 }, nextClip: 1, view: null, recordings: [], nextRec: 1, rec: { shown: null, ms: '' }, imports: [] };
  }
  // audio that no project points to anymore (an undone import, a replaced warp): only undo still knew it,
  // and a project that just opened has no undo history, so it goes
  async function clearOrphans() {
    try {
      const keep = new Set(); for (const q of await DB.allProjects()) Media.filesOf(q).forEach(id => keep.add(id));
      if (P) Media.filesOf(P).forEach(id => keep.add(id));
      for (const f of await DB.allFiles()) if (!keep.has(f.id) && !f.partial) { await DB.deleteFile(f); files.delete(f.id); }
    } catch (e) { console.warn('orphans', e); }
  }
  async function openProject(p) {
    halt(); T.paused = false;
    if (DB.setCurrent) DB.setCurrent(p.id);
    Engine.init(p.rate); // first: audio brought back from the project file is decoded at the project rate
    if (p.master == null) p.master = 1; // projects from before v1.1 keep 0 dB
    Engine.setMaster(p.master);
    if (DB.isFolders) { // every file this project uses belongs in its own folder
      const r = await Folders.repair(p);
      if (r.changed) await DB.putProject(p);
      if (r.restored) setTimeout(() => toast(`${r.restored} audio file${r.restored > 1 ? 's' : ''} brought into this project's folder`), 600);
      if (r.missing.length) setTimeout(() => toast(`${r.missing.length} audio file${r.missing.length > 1 ? 's are' : ' is'} missing from this project (shown as "file missing")`), 1800);
    }
    files.clear();
    const ids = new Set();
    p.tracks.forEach(t => t.clips.forEach(c => ids.add(c.file)));
    for (const id of ids) { const f = await DB.getFile(id); if (f) files.set(id, f); }
    P = p;
    if (!P.recordings) P.recordings = [];
    if (!P.nextRec) P.nextRec = 1;
    if (!P.rec) P.rec = { shown: null, ms: '' };
    if (!P.nums) P.nums = { T: P.nextTrack || 1, L: 1, G: 1 };
    for (const r of P.recordings) if (!files.has(r.file)) { const f = await DB.getFile(r.file); if (f) files.set(r.file, f); }
    if (!P.nums.I) P.nums.I = 1;
    P.recordings.forEach(r => { delete r.archived; }); // folders now: Active (used), Archive (not used), Trash
    if (!P.imports) {
      // older projects: every imported file a clip uses becomes an entry in the Imports list
      P.imports = [];
      const seen = new Set(), walk = t => { t.clips.forEach(c => seen.add(c.file)); (t.fused || []).forEach(walk); };
      P.tracks.forEach(walk);
      for (const id of seen) { const f = files.get(id) || await DB.getFile(id); if (f && f.source === 'import') { files.set(id, f); P.imports.push({ id: Media.uid('i'), kind: 'I', num: P.nums.I++, file: id, name: f.name, tag: null, vol: 1, created: f.created || Date.now(), derived: [] }); } }
    }
    for (const im of P.imports) if (!files.has(im.file)) { const f = await DB.getFile(im.file); if (f) files.set(im.file, f); }
    await Rec.recover(P);
    if (P.view) Object.assign(V, P.view);
    selClip = null; selTrack = null; undoS.length = 0; redoS.length = 0; wallMsg = ''; updateUndo();
    try { localStorage.setItem('greddle_last', P.id); } catch (e) {}
    applyAll(); Engine.setClick(clickOn ? +$('mClickVol').value : 0);
    T.pos = startPoint();
    refreshLabels(); resize();
    if (typeof Rec !== 'undefined' && Rec.useProjectInput) Rec.useProjectInput(); // the input this project used last time
    clearOrphans();
  }
  function refreshLabels() {
    $('bpmLabel').textContent = P.bpm + ' BPM';
    $('measLabel').textContent = P.bpb + '/4';
    $('mTempo').textContent = P.bpm + ' BPM · fixed';
    $('mName').textContent = P.name;
    $('mGrid').value = P.grid;
    $('mMeas').value = String(P.bpb);
  }
  function newTrack(name, tagId) {
    const t = { id: Media.uid('t'), kind: 'T', num: nextNum('T'), name, tag: tagId || null, vol: 1, pan: 0, ms: '', clips: [] };
    P.tracks.push(t);
    applyTrack(t);
    return t;
  }
  const nextNum = k => P.nums[k]++;
  function addClip(t, fileId, start, len, offset = 0) { const c = { id: P.nextClip++, file: fileId, start, len, offset, gain: 1, env: null, mute: false }; t.clips.push(c); t.clips.sort(byStart); return c; }
  const byStart = (a, b) => a.start - b.start;
  // ---------- folders: Active = used by a clip, Archive = not used, Trash = deleted for good after 7 days ----------
  function usedSet() { const u = new Set(), walk = t => { t.clips.forEach(c => u.add(c.file)); (t.fused || []).forEach(walk); }; P.tracks.forEach(walk); return u; }
  const itemFiles = it => [it.file, ...(it.derived || [])];
  const isUsed = (it, u = usedSet()) => itemFiles(it).some(f => u.has(f));
  const folderOf = (it, u) => it.trashed ? 'trash' : isUsed(it, u) ? 'active' : 'archive';
  // a file made from another one (normalize, warp, align, join, advanced import) still counts for the original
  function derive(oldId, newId) { for (const it of [...P.recordings, ...(P.imports || [])]) if (itemFiles(it).includes(oldId)) { (it.derived = it.derived || []).push(newId); return; } }
  function usersOf(it) { const fs = new Set(itemFiles(it)), out = []; const walk = (t, top) => { if (t.clips.some(c => fs.has(c.file))) out.push(label(top || t)); (t.fused || []).forEach(x => walk(x, top || t)); }; P.tracks.forEach(t => walk(t, null)); return [...new Set(out)]; }
  function newImport(f, name, derived) { const im = { id: Media.uid('i'), kind: 'I', num: P.nums.I++, file: f.id, name: name || f.name, tag: null, vol: 1, normOn: !!setting('normImp'), created: Date.now(), derived: derived || [] }; P.imports.push(im); calcNorm(im); return im; }
  function songEnd() { let e = 0; for (const t of P.tracks) for (const c of t.clips) e = Math.max(e, c.start + c.len); return e; }

  // ---------- demo song (first start) ----------
  async function makeDemo() {
    Engine.init(48000);
    const p = newProjectData('Demo song', 96, 4, Engine.rate());
    p.loop = { on: false, start: 8, end: 24 };
    const prev = P; P = p;
    await DB.putProject(p); if (DB.setCurrent) DB.setCurrent(p.id); // its folder exists before its audio
    const rate = Engine.rate(), beat = 60 / 96;
    const mk = (beats, fn) => { const len = Math.round(beats * beat * rate), b = Engine.createBuffer(1, len), d = b.getChannelData(0); fn(d, rate, beat, len); return b; };
    const hit = (d, len, s, fn, dur, rate) => { const n = Math.floor(dur * rate), f = Math.floor(rate * 0.01); for (let i = 0; i < n && s + i < len; i++) d[s + i] += fn(i / rate) * Math.min(1, (n - i) / f); };
    const drums = mk(8, (d, r, bt, len) => {
      for (let b = 0; b < 8; b++) {
        const s = Math.round(b * bt * r);
        if (b % 2 === 0) hit(d, len, s, x => Math.sin(2 * Math.PI * (55 + 90 * Math.exp(-x * 30)) * x) * Math.exp(-x * 9) * 0.9, 0.35, r);
        else hit(d, len, s, x => ((Math.random() * 2 - 1) * 0.5 + Math.sin(2 * Math.PI * 190 * x) * 0.3) * Math.exp(-x * 18), 0.2, r);
        for (const h of [0, 0.5]) hit(d, len, s + Math.round(h * bt * r), x => (Math.random() * 2 - 1) * 0.18 * Math.exp(-x * 60), 0.05, r);
      }
    });
    const hz = m => 440 * Math.pow(2, (m - 69) / 12);
    const notes = (list, total, pad, amp) => mk(total, (d, r, bt, len) => {
      for (const [st, ln, fs] of list) {
        const s = Math.round(st * bt * r), n = Math.round(ln * bt * r);
        for (let i = 0; i < n && s + i < len; i++) {
          const x = i / r, env = Math.min(1, x * 80) * Math.min(1, (n - i) / (r * 0.05)) * (pad ? 0.8 : Math.exp(-x * 1.5));
          let v = 0; for (const f of fs) v += pad ? Math.sin(2 * Math.PI * f * x) + 0.3 * Math.sin(4 * Math.PI * f * x) : Math.sin(2 * Math.PI * f * x) + 0.4 * Math.sin(4 * Math.PI * f * x);
          d[s + i] += v * env * amp / fs.length;
        }
      }
    });
    const bassList = []; [45, 41, 48, 43].forEach((r, i) => { for (let k = 0; k < 4; k++) bassList.push([i * 4 + k, 0.9, [hz(r)]]); });
    const fd = await Media.fromAudioBuffer(drums, 'drums', 'demo');
    const fb = await Media.fromAudioBuffer(notes(bassList, 16, false, 0.7), 'bass line', 'demo');
    const fk = await Media.fromAudioBuffer(notes([[57, 60, 64], [53, 57, 60], [55, 60, 64], [55, 59, 62]].map((c, i) => [i * 4, 4, c.map(hz)]), 16, true, 0.35), 'keys', 'demo');
    p.nums.I = 1;
    p.tags = [{ id: 'g1', name: 'rhythm', color: COLORS[0] }, { id: 'g2', name: 'bass', color: COLORS[1] }, { id: 'g3', name: 'keys', color: COLORS[2] }];
    const t1 = newTrack('drums', 'g1'); for (let i = 0; i < 8; i++) addClip(t1, fd.id, i * 8, 8);
    const t2 = newTrack('bass line', 'g2'); for (let i = 0; i < 4; i++) addClip(t2, fb.id, i * 16, 16);
    const t3 = newTrack('keys', 'g3'); addClip(t3, fk.id, 16, 16); addClip(t3, fk.id, 32, 16);
    P = prev;
    await DB.putProject(p);
    return p;
  }

  // ---------- view ----------
  function resize() {
    const r = cv.getBoundingClientRect();
    V.dpr = window.devicePixelRatio || 1; V.w = r.width; V.h = r.height;
    cv.width = Math.round(r.width * V.dpr); cv.height = Math.round(r.height * V.dpr);
    clampScroll(); renderHeads(); draw();
  }
  const AM = { on: false, sel: null, full: false }; // arrange mode
  const lanesTop = () => RULER_H + (AM.on ? 0 : R_H);
  const lanesH = () => V.h - lanesTop();
  const beatToX = b => b * V.ppb - V.sx;
  const xToBeat = x => (x + V.sx) / V.ppb;
  const contentBeats = () => Math.max(songEnd() + P.bpb * 8, 64);
  function clampScroll() {
    V.sx = Math.min(Math.max(0, V.sx), Math.max(0, contentBeats() * V.ppb - V.w + 60));
    V.sy = Math.min(Math.max(0, V.sy), Math.max(0, (lanes().length + 1) * V.trackH - lanesH() + 40));
  }
  const minTrackH = () => 40, maxTrackH = () => Math.max(60, Math.floor(lanesH() / 2));
  function gridUnit() {
    if (P.grid !== 'flex') return +P.grid;
    let u = P.bpb * 4;
    for (const o of [P.bpb * 4, P.bpb, 1, 0.5, 0.25]) if (o * V.ppb >= 26) u = o;
    return u;
  }
  const snap = b => { const u = gridUnit(); return Math.max(0, Math.round(b / u) * u); };
  function setZoom(ppb, anchorBeat, anchorX) { V.ppb = Math.min(400, Math.max(0.6, ppb)); V.sx = anchorBeat * V.ppb - anchorX; clampScroll(); }
  function fit(a, b) { if (b <= a) return; V.ppb = Math.min(400, Math.max(0.6, (V.w - 40) / (b - a))); V.sx = a * V.ppb - 20; clampScroll(); renderHeads(); draw(); dirty(); }

  // ---------- mute / solo ----------
  // the lanes on screen: tracks and groups; a group's tracks only when the group is open
  const groupOf = t => t.group ? P.tracks.find(x => x.id === t.group) : null;
  const membersOf = g => P.tracks.filter(t => t.group === g.id);
  function lanes() { return P.tracks.filter(t => { const g = groupOf(t); return !g || g.open; }); }
  // solo works on the top level (tracks outside groups, groups, R); inside an open group the tracks can solo among themselves
  let songGain = 1, recording = false, recsMode = false;
  const topSolo = () => P.tracks.some(t => !t.group && t.ms === 's') || (!recsMode && P.rec.ms === 's');
  const anySolo = topSolo;
  const topAudible = x => x.ms === 'm' ? false : (topSolo() ? x.ms === 's' : true);
  // in the mix (normal playback, or Full mix in arrange mode): is this track heard?
  function heardInMix(t) {
    if (t.kind === 'G') return topAudible(t);
    const g = groupOf(t);
    if (!g) return topAudible(t);
    const ms = membersOf(g), inSolo = ms.some(m => m.ms === 's');
    return topAudible(g) && t.ms !== 'm' && (!inSolo || t.ms === 's');
  }
  // arrange mode without Full mix: only the selected track (mute/solo ignored), or the selected group (its own mutes/solos kept)
  // headphones in the mixer view: while held, only that track (or group, with its own mutes/solos) is heard
  const listening = () => typeof Mixer !== 'undefined' && Mixer.on() ? Mixer.listen() : null;
  function arrangeGain(t, sel) {
    const s = (sel || AM.sel) && P.tracks.find(x => x.id === (sel || AM.sel));
    if (!s) return 0;
    if (s.kind === 'G') { if (t.group !== s.id) return 0; const ms = membersOf(s), inSolo = ms.some(m => m.ms === 's'); return t.ms !== 'm' && (!inSolo || t.ms === 's') ? t.vol * s.vol : 0; }
    if (t.id !== s.id) return 0;
    const g = groupOf(t); return t.vol * (g ? g.vol : 1);
  }
  // a group's pan shifts all its members, keeping their spread, up to hard left/right
  const panOf = t => { const g = groupOf(t), p = (t.pan || 0) + (g ? g.pan || 0 : 0); return Math.max(-1, Math.min(1, p)); };
  function applyTrack(t) {
    if (t.kind === 'G') { membersOf(t).forEach(applyTrack); return; }
    const ls = listening();
    if (ls) { Engine.setTrack(t.id, ls === 'R' ? 0 : arrangeGain(t, ls) * songGain, panOf(t)); return; }
    if (AM.on && !AM.full) { Engine.setTrack(t.id, arrangeGain(t) * songGain, panOf(t)); return; }
    const g = groupOf(t);
    let audible, gain = t.vol * songGain;
    if (g) { const ms = membersOf(g), inSolo = ms.some(m => m.ms === 's'); audible = topAudible(g) && t.ms !== 'm' && (!inSolo || t.ms === 's'); gain *= g.vol; }
    else audible = topAudible(t);
    Engine.setTrack(t.id, audible ? gain : 0, panOf(t));
  }
  function applyRec() { const r = shownRec(), ls = listening(), audible = !AM.on && !recording && r && (ls ? ls === 'R' : recsMode || (P.rec.ms !== 'm' && (!topSolo() || P.rec.ms === 's'))); Engine.setTrack('R', audible ? (r.vol ?? 1) * normOf(r) : 0, 0); }
  const applyAll = () => { P.tracks.forEach(applyTrack); applyRec(); if (preview) Engine.setTrack('P', preview.vol, 0); };
  // the recording track: shows (and plays) one recording, by default the newest
  const shownRec = () => P && P.recordings.find(r => r.id === P.rec.shown && r.status !== 'recording') || null;
  const recLoopLen = r => r.loop ? r.loop.len : r.len;
  const recClip = r => ({ id: 'r' + r.id + ':' + (r.loop ? r.loop.take : 0), file: r.file, start: r.start, len: recLoopLen(r), offset: r.offset + (r.loop ? r.loop.take * r.loop.len * spb() : 0), gain: 1, env: null, mute: false });
  let recT = null;
  function recTrack() {
    const r = shownRec(); if (!r || recording) return null;
    const c = recClip(r);
    if (!recT || recT.clips[0].id !== c.id || recT.clips[0].start !== c.start) recT = { id: 'R', name: 'R', ms: P.rec.ms, clips: [c] };
    return recT;
  }
  let preview = null; // the Imports list plays one file on its own: no song, no metronome
  const playTracks = () => { if (preview) return [preview]; const r = recTrack(); return r ? [...P.tracks, r] : P.tracks; };

  // ---------- transport: schedules a little ahead, loads audio pieces just in time ----------
  const T = { playing: false, paused: false, pos: 0, passes: [], sources: [], tick: 0, tok: 0, loading: false };
  const startPoint = () => P.sel ? P.sel.a : P.marker;
  const tAt = (p, b) => p.time + (b - p.from) * spb();
  const bAt = (p, t) => p.from + (t - p.time) / spb();
  function currentBeat() {
    if (!T.playing) return T.paused ? T.pos : startPoint();
    const heard = Engine.now() - Engine.outLatency();
    let pass = T.passes[0];
    for (const p of T.passes) if (p.time <= heard) pass = p;
    if (!pass) return T.pos;
    return Math.max(pass.from, Math.min(pass.end, bAt(pass, heard)));
  }
  const loopActive = () => P.loop.on && !T.noLoop;
  // wherever playback would start, the first seconds of audio get loaded already
  let preAt = null;
  setInterval(() => {
    if (!P || T.playing) return;
    const b = startPoint(); if (b === preAt) return; preAt = b;
    try { for (const q of pieces(b, b + 8 / spb())) if (!Engine.cached(q.f, q.i)) Engine.load(q.f, q.i); } catch (e) {}
  }, 600);
  function passEnd(from) { return loopActive() ? P.loop.end : Infinity; } // without loop: keeps playing until Stop
  function addPass(from, time) { T.passes.push({ from, end: passEnd(from), time, sched: from, done: new Set() }); if (T.passes.length > 4) T.passes.shift(); }

  // clip edges: two clips that touch crossfade (no dip); an edge against silence gets an S-shaped fade,
  // placed outside the clip when the file has audio there, so the clip itself stays untouched
  const EDGE_S = 0.003;
  function edgeSpecs(clips) {
    const s = spb(), m = new Map(), live = clips.filter(c => !c.mute && files.get(c.file));
    const before = c => c.offset >= EDGE_S, after = c => { const f = files.get(c.file); return f.length / f.rate - (c.offset + c.len * s) >= EDGE_S; };
    for (const c of live) m.set(c, { in: { len: EDGE_S, s: true, out: before(c) }, out: { len: EDGE_S, s: true, out: after(c) } });
    for (const A of live) for (const B of live) if (A !== B && Math.abs(A.start + A.len - B.start) < 1e-6) {
      const mode = after(A) ? 'after' : before(B) ? 'before' : 'dip';
      m.get(A).out = { len: EDGE_S, s: mode === 'dip', out: mode === 'after' };
      m.get(B).in = { len: EDGE_S, s: mode === 'dip', out: mode === 'before' };
    }
    return m;
  }
  // the pieces of audio needed for beats a..b of one pass
  function pieces(a, b) {
    const out = [], s = spb();
    for (const t of playTracks()) { const specs = edgeSpecs(t.clips); for (const c of t.clips) {
      const x = Math.max(a, c.start), y = Math.min(b, c.start + c.len);
      if (y <= x || c.mute) continue;
      const f = files.get(c.file); if (!f) continue;
      let fo = c.offset + (x - c.start) * s, beat = x, dur = (y - x) * s, skipped = false;
      // a clip that starts before its file (sound slid later): silence first
      if (fo < 0) { const k = Math.min(-fo, dur); beat += k / s; dur -= k; fo = 0; skipped = true; }
      const fileDur = f.length / f.rate;
      dur = Math.min(dur, fileDur - fo);
      const cd = f.chunkFrames / f.rate;
      let first = true;
      while (dur > 0.0005) {
        const i = Math.floor(fo / cd + 1e-9), within = fo - i * cd, n = Math.min(dur, cd - within);
        out.push({ t, c, f, i, within, n, beat, first, last: n >= dur - 1e-6, clipStart: x === c.start || skipped, clipEnd: Math.abs(y - (c.start + c.len)) < 1e-6, edgeIn: x === c.start && !skipped, e: specs.get(c) });
        fo += n; dur -= n; beat += n / s; first = false;
      }
    } }
    return out;
  }
  // Each piece of audio is scheduled once, whole (up to 10 s or the clip end), so joins are rare.
  function scheduleRange(pass, a, b) {
    const s = spb();
    for (const p of pieces(pass.from, pass.end)) {
      const key = p.c.id + ':' + p.i + ':' + p.t.id;
      if (pass.done.has(key) || p.beat >= b) continue;
      const buf = Engine.cached(p.f, p.i);
      if (!buf) { Engine.load(p.f, p.i); continue; }
      pass.done.add(key);
      const EDGE = 0.003, JOIN = Engine.XF() / buf.sampleRate;
      // clip edges get a tiny fade; where one stored piece meets the next, they overlap and crossfade
      let fadeIn = p.first ? ((p.clipStart || Math.abs(p.beat - pass.from) < 1e-9) ? { len: EDGE, s: true } : 0) : JOIN;
      let fadeOut = p.last ? ((p.clipEnd || Math.abs(p.beat + p.n / s - pass.end) < 1e-6) ? EDGE : 0) : 0;
      let when = tAt(pass, p.beat), off = p.within, dur = Math.min(p.n, buf.duration - p.within);
      if (!p.last && buf.extra) { dur = Math.min(p.n + buf.extra, buf.duration - p.within); fadeOut = buf.extra; }
      const E = p.e;
      if (E && p.first && p.edgeIn) { if (E.in.out && off >= E.in.len) { when -= E.in.len; off -= E.in.len; dur += E.in.len; } fadeIn = { len: E.in.len, s: E.in.s }; }
      if (E && p.last && p.clipEnd && !(Math.abs(p.beat + p.n / s - pass.end) < 1e-6 && p.c.start + p.c.len > pass.end + 1e-6)) { if (E.out.out && off + dur + E.out.len <= buf.duration + 1e-9) dur += E.out.len; fadeOut = { len: E.out.len, s: E.out.s }; }
      const late = Engine.now() - when;
      if (late > 0) { if (late > 0.003 && !p.first) T.lateN = (T.lateN || 0) + 1; when += late; off += late; dur -= late; fadeIn = { len: EDGE, s: true }; }
      if (dur > 0.002) track(Engine.playSlice(buf, p.t.id, when, off, dur, fadeIn, fadeOut, volPoints(p.c, p.beat + (when - tAt(pass, p.beat)) / s, when, dur)));
    }
    if (!preview) for (let k = Math.ceil(a - 1e-9); k < b; k++) track(Engine.click(tAt(pass, k), k % P.bpb === 0));
    return b;
  }
  function track(src) { if (!src) return; T.sources.push(src); src.onended = () => { const i = T.sources.indexOf(src); if (i >= 0) T.sources.splice(i, 1); }; }
  function tick() {
    if (!T.playing) return;
    const now = Engine.now(), horizon = now + 1.0;
    let last = T.passes[T.passes.length - 1];
    while (loopActive() && tAt(last, last.end) < horizon + 0.5) { addPass(P.loop.start, tAt(last, last.end)); last = T.passes[T.passes.length - 1]; }
    for (const p of T.passes) {
      if (p.sched >= p.end - 1e-9) continue;
      const until = Math.min(p.end, bAt(p, horizon));
      if (until > p.sched) p.sched = scheduleRange(p, p.sched, until);
    }
    // fetch the next ~10 seconds of audio pieces
    for (const p of T.passes) {
      const a = Math.max(p.from, bAt(p, now)), b = Math.min(p.end, bAt(p, now + 10));
      if (b > a) for (const q of pieces(a, b)) if (!Engine.cached(q.f, q.i)) Engine.load(q.f, q.i);
    }
  }
  async function play(fromBeat, at, noLoop) {
    if (T.loading) return; // already on its way (shown on the Play button)
    const tok = ++T.tok;
    await Engine.resume();
    T.noLoop = !!noLoop;
    let from = fromBeat != null ? fromBeat : T.paused ? T.pos : startPoint();
    if (loopActive() && (from < P.loop.start || from >= P.loop.end)) from = P.loop.start;
    // load the first few seconds before starting; many fresh files can take a moment, the Play button shows it
    const end = Math.min(passEnd(from), from + 4 / spb());
    const need = pieces(from, end);
    const slow = setTimeout(() => { if (tok === T.tok) { T.loading = true; updateBar(); } }, 150);
    try { await Promise.all(need.map(q => Engine.load(q.f, q.i).catch(e => console.warn('piece', e)))); }
    finally { clearTimeout(slow); if (tok === T.tok) T.loading = false; }
    if (tok !== T.tok) { updateBar(); return; } // Stop was pressed while loading
    halt();
    T.playing = true; T.paused = false; T.passes = []; T.sources = [];
    addPass(from, at != null ? at : Engine.now() + 0.1);
    tick(); T.tick = setInterval(tick, 50);
    updateBar(); loop();
  }
  function halt() { Engine.stopAll(T.sources); clearInterval(T.tick); T.sources = []; T.passes = []; T.playing = false; }
  function pause() { T.pos = currentBeat(); halt(); T.paused = true; updateBar(); draw(); }
  function stop() { T.tok++; T.loading = false; halt(); T.paused = false; T.pos = startPoint(); clearClipLed(); updateBar(); draw(); }
  function restartIfPlaying() { if (!T.playing || Rec.live()) return; /* never pull the song out from under a recording */ const b = currentBeat(); halt(); T.paused = true; T.pos = b; play(); }
  function toSongStart() {
    const was = T.playing; halt(); T.paused = false; clearClipLed();
    P.marker = P.songStart; P.sel = null; V.sx = Math.max(0, P.songStart * V.ppb - 40); clampScroll(); dirty();
    if (was) play(); else { updateBar(); renderHeads(); draw(); }
  }

  let wakeLock = null;
  async function wake() { try { if (!wakeLock && navigator.wakeLock && document.visibilityState === 'visible') { wakeLock = await navigator.wakeLock.request('screen'); wakeLock.addEventListener('release', () => { wakeLock = null; }); } } catch (e) {} }

  let clickOn = false;
  function updateBar() {
    $('bPlay').classList.toggle('loading', !!T.loading);
    $('playIcon').innerHTML = T.loading ? '<circle cx="4.5" cy="9" r="1.6"/><circle cx="9" cy="9" r="1.6"/><circle cx="13.5" cy="9" r="1.6"/>' : T.playing ? (AM.on ? '<rect x="4" y="4" width="10" height="10" rx="1.5"/>' : '<rect x="4" y="3" width="3.5" height="12" rx="1"/><rect x="10.5" y="3" width="3.5" height="12" rx="1"/>') : '<path d="M5 3l10 6-10 6z"/>';
    $('bLoop').classList.toggle('on', P.loop.on);
    $('bClick').classList.toggle('on', clickOn);
  }

  // ---------- drawing ----------
  let rafOn = false;
  function loop() {
    if (rafOn) return; rafOn = true;
    const step = () => { if (!T.playing) { rafOn = false; draw(); meterDraw(true); return; } follow(); draw(); meterDraw(); requestAnimationFrame(step); };
    requestAnimationFrame(step);
  }
  // one meter: the whole song's level. Red only above 0 dB; the clip light stays on until Stop or Song start.
  let hold = 0;
  function meterDraw(off) {
    const fill = $('meterFill'); if (!fill) return;
    if (off) { fill.style.width = '0%'; return; }
    const { peak } = Engine.level();
    const db = peak > 0 ? 20 * Math.log10(peak) : -60;
    fill.style.width = Math.max(0, Math.min(100, (db + 48) / 48 * 100)) + '%';
    if (peak > 1.0001) { hold = performance.now() + 1500; $('clipLed').classList.remove('hidden'); }
    fill.style.background = performance.now() < hold ? '#ff5a4e' : db > -6 ? '#ffcf5a' : '#9be39b';
  }
  const clearClipLed = () => { $('clipLed').classList.add('hidden'); $('inClip').classList.add('hidden'); };
  let touching = false;
  function follow() {
    if (touching) return;
    const x = beatToX(currentBeat());
    if (x > V.w - 50 || x < 0) { V.sx = Math.max(0, currentBeat() * V.ppb - 40); clampScroll(); renderHeads(); }
  }
  function draw() {
    if (!P) return;
    const W = V.w, H = V.h;
    overlays();
    g.setTransform(V.dpr, 0, 0, V.dpr, 0, 0);
    g.fillStyle = '#17111a'; g.fillRect(0, 0, W, H);
    const b0 = xToBeat(0), b1 = xToBeat(W), unit = gridUnit(), top = lanesTop();
    g.save(); g.beginPath(); g.rect(0, RULER_H, W, H - RULER_H); g.clip();
    if (!AM.on) g.fillStyle = 'rgba(255,90,78,.05)', g.fillRect(0, RULER_H, W, R_H);
    if (P.loop.on && !AM.on) { g.fillStyle = 'rgba(255,207,90,.05)'; g.fillRect(beatToX(P.loop.start), RULER_H, (P.loop.end - P.loop.start) * V.ppb, H); }
    for (let b = Math.floor(b0 / unit) * unit; b <= b1; b += unit) {
      const x = Math.round(beatToX(b)) + 0.5, bar = Math.abs(b / P.bpb - Math.round(b / P.bpb)) < 1e-6;
      g.strokeStyle = bar ? '#3a2e42' : '#261d2b'; g.beginPath(); g.moveTo(x, RULER_H); g.lineTo(x, H); g.stroke();
    }
    g.strokeStyle = '#3b3042'; g.beginPath(); g.moveTo(0, top - 0.5); g.lineTo(W, top - 0.5); g.stroke();
    g.restore();
    if (!AM.on) drawRecLane(W);
    g.save(); g.beginPath(); g.rect(0, top, W, H - top); g.clip();
    const L = lanes();
    L.forEach((t, i) => {
      const y = top + i * V.trackH - V.sy;
      if (y > H || y + V.trackH < top) return;
      if (selTrack === t) { g.fillStyle = 'rgba(255,255,255,.04)'; g.fillRect(0, y, W, V.trackH); }
      if (t.group) { g.fillStyle = 'rgba(255,255,255,.025)'; g.fillRect(0, y, W, V.trackH); }
      if (AM.on && AM.sel === t.id) { g.fillStyle = 'rgba(127,212,224,.08)'; g.fillRect(0, y, W, V.trackH); }
      if (t.kind === 'G') drawGroupLane(t, y);
      else for (const c of t.clips) drawClip(t, c, y);
      if (AM.on && AM.full && !heardInMix(t)) { g.fillStyle = 'rgba(15,10,18,.62)'; g.fillRect(0, y, W, V.trackH); }
      g.strokeStyle = '#3b3042'; g.beginPath(); g.moveTo(0, y + V.trackH - 0.5); g.lineTo(W, y + V.trackH - 0.5); g.stroke();
    });
    const ey = top + L.length * V.trackH - V.sy;
    g.fillStyle = '#8a7e91'; g.font = '12px system-ui, sans-serif'; g.textBaseline = 'middle';
    if (selTrack === 'empty') { g.fillStyle = 'rgba(255,255,255,.04)'; g.fillRect(0, ey, W, V.trackH); g.fillStyle = '#8a7e91'; }
    if (!AM.on) g.fillText('Empty track: paste or import here and it gets a number', 10, ey + Math.min(V.trackH, 40) / 2);
    g.restore();
    if (P.sel) {
      const x1 = beatToX(P.sel.a), x2 = beatToX(P.sel.b);
      g.fillStyle = 'rgba(127,212,224,.10)'; g.fillRect(x1, RULER_H, x2 - x1, H);
      g.strokeStyle = 'rgba(127,212,224,.6)'; g.beginPath(); g.moveTo(x1 + .5, RULER_H); g.lineTo(x1 + .5, H); g.moveTo(x2 - .5, RULER_H); g.lineTo(x2 - .5, H); g.stroke();
    }
    drawRuler(b0, b1);
    const x = beatToX(currentBeat());
    g.fillStyle = T.playing ? '#f2edf4' : 'rgba(242,237,244,.75)'; g.fillRect(Math.round(x) - 1, 0, 2, H);
  }
  function drawRecLane(W) {
    const y = RULER_H, live = Rec.live();
    g.save(); g.beginPath(); g.rect(0, y, W, R_H); g.clip();
    if (live) {
      const x1 = beatToX(live.start), x2 = beatToX(Math.max(live.start, currentBeat()));
      g.fillStyle = 'rgba(255,90,78,.25)'; roundRect(x1 + 1, y + 5, Math.max(4, x2 - x1 - 2), R_H - 10, 6); g.fill();
      const pk = live.peaks(), s = spb(), rate = Engine.rate(), mid = y + R_H / 2 + 5, amp = (R_H - 22) / 2;
      g.fillStyle = '#ff5a4e';
      for (let x = Math.max(0, Math.floor(x1)); x < Math.min(W, x2); x++) {
        const i = Math.floor(live.timeAt(xToBeat(x)) * rate / Media.PEAK);
        if (i >= 0 && i < pk.mx.length) { const v = Math.max(pk.mx[i], -pk.mn[i]); g.fillRect(x, mid - v * amp, 1, Math.max(1, 2 * v * amp)); }
      }
      g.fillStyle = '#ffd6d2'; g.font = '700 11px system-ui, sans-serif'; g.textBaseline = 'top';
      g.fillText('● ' + live.label, Math.max(x1, 0) + 6, y + 8);
    } else {
      const r = shownRec();
      if (r) drawClip({ id: 'R', ms: P.rec.ms, clips: [] }, recClip(r), y, R_H, recName(r) + (r.loop ? ` · take ${r.loop.take + 1} of ${r.loop.n}` : ''));
      else { g.fillStyle = '#8a7e91'; g.font = '12px system-ui, sans-serif'; g.textBaseline = 'middle'; g.fillText('Press record: every take lands here and is kept', 10, y + R_H / 2); }
    }
    g.restore();
  }
  const recName = r => label(r) + (r.name ? ' · ' + r.name : '');
  // a closed group shows its tracks' clips as thin strips
  function drawGroupLane(gt, y) {
    const ms = membersOf(gt), py = y + 5, ph = V.trackH - 10, rh = 4; // strips stay this thin; the ones that don't fit aren't drawn
    g.fillStyle = colorOf(gt) + '22'; roundRect(2, py, V.w - 4, ph, 6); g.fill();
    ms.forEach((m, k) => {
      if (py + 14 + (k + 1) * rh > py + ph - 1) return;
      g.fillStyle = colorOf(m) + (m.ms === 'm' ? '44' : 'aa');
      for (const c of m.clips) { const x1 = beatToX(c.start), x2 = beatToX(c.start + c.len); if (x2 < 0 || x1 > V.w) continue; g.fillRect(x1 + 1, py + 14 + k * rh, Math.max(1, x2 - x1 - 2), rh - 1); }
    });
    g.fillStyle = '#f2edf4'; g.font = '600 11px system-ui, sans-serif'; g.textBaseline = 'top';
    g.fillText(`${label(gt)} · ${gt.name} · ${ms.length} tracks · double tap to ${gt.open ? 'close' : 'open'}`, 8, py + 2);
  }
  function drawClip(t, c, y, hh, title) {
    const x1 = beatToX(c.start), x2 = beatToX(c.start + c.len);
    if (x2 < 0 || x1 > V.w) return;
    const col = colorOf(t), h = hh || V.trackH, py = y + 5, ph = h - 10;
    const muted = t.ms === 'm' || (anySolo() && t.ms !== 's');
    g.globalAlpha = muted ? 0.4 : 1;
    g.fillStyle = col + '2e'; roundRect(x1 + 1, py, x2 - x1 - 2, ph, 6); g.fill();
    const f = files.get(c.file);
    if (f && f.peaks) {
      const pk = f.peaks, s = spb(), P2 = Media.PEAK;
      const xa = Math.max(x1 + 2, 0), xb = Math.min(x2 - 2, V.w), mid = py + ph / 2 + 6, amp = (ph - 16) / 2;
      g.fillStyle = col + 'b0';
      for (let x = Math.floor(xa); x < xb; x++) {
        const ba = xToBeat(x) - c.start, bb = xToBeat(x + 1) - c.start;
        const sa = Math.floor((c.offset + ba * s) * f.rate / P2), sb = Math.ceil((c.offset + bb * s) * f.rate / P2);
        let lo = 0, hi = 0;
        for (let i = Math.max(0, sa); i < Math.min(pk.mn.length, Math.max(sa + 1, sb)); i++) { if (pk.mn[i] < lo) lo = pk.mn[i]; if (pk.mx[i] > hi) hi = pk.mx[i]; }
        const y1 = mid - Math.min(1, hi) * amp, y2 = mid - Math.max(-1, lo) * amp;
        g.fillRect(x, y1, 1, Math.max(1, y2 - y1));
      }
    }
    if (c.mute) {
      g.save(); roundRect(x1 + 1, py, x2 - x1 - 2, ph, 6); g.clip();
      g.fillStyle = 'rgba(23,17,26,.55)'; g.fillRect(x1, py, x2 - x1, ph);
      g.strokeStyle = col + '66'; g.beginPath();
      for (let k = Math.floor(x1 / 10) * 10 - ph; k < x2; k += 10) { g.moveTo(k, py + ph); g.lineTo(k + ph, py); }
      g.stroke(); g.restore();
    }
    if (c.env || (c.gain != null && Math.abs(c.gain - 1) > 0.001)) {
      g.strokeStyle = '#ffcf5a'; g.lineWidth = 1.2; g.beginPath();
      const gy = v => py + 4 + (1 - volPos(v * (c.gain ?? 1))) * (ph - 8);
      const pts = c.env && c.env.length ? c.env : [[0, 1], [c.len, 1]];
      pts.forEach(([b, v], k) => { const X = beatToX(c.start + b), Y = gy(v); k ? g.lineTo(X, Y) : g.moveTo(X, Y); });
      g.stroke(); g.lineWidth = 1;
    }
    const sel = selClip && selClip.clip === c;
    g.strokeStyle = sel ? '#ffffff' : col; g.lineWidth = sel ? 2 : 1;
    roundRect(x1 + 1.5, py + .5, x2 - x1 - 3, ph - 1, 6); g.stroke(); g.lineWidth = 1;
    if (x2 - x1 > 40 && f) {
      g.fillStyle = '#f2edf4'; g.font = '600 11px system-ui, sans-serif'; g.textBaseline = 'top';
      g.save(); g.beginPath(); g.rect(x1, py, x2 - x1 - 4, 16); g.clip(); g.fillText((c.mute ? 'muted · ' : '') + (title || f.name), Math.max(x1, 0) + 6, py + 3); g.restore();
    }
    g.globalAlpha = 1;
  }
  function roundRect(x, y, w, h, r) {
    r = Math.max(0, Math.min(r, w / 2, h / 2));
    g.beginPath(); g.moveTo(x + r, y); g.arcTo(x + w, y, x + w, y + h, r); g.arcTo(x + w, y + h, x, y + h, r); g.arcTo(x, y + h, x, y, r); g.arcTo(x, y, x + w, y, r); g.closePath();
  }
  function drawRuler(b0, b1) {
    const W = V.w;
    g.fillStyle = '#1d1521'; g.fillRect(0, 0, W, RULER_H);
    const lx1 = beatToX(P.loop.start), lx2 = beatToX(P.loop.end);
    if (!AM.on) { g.fillStyle = P.loop.on ? 'rgba(255,207,90,.16)' : 'rgba(255,207,90,.06)'; g.fillRect(lx1, 0, lx2 - lx1, RULER_H); }
    if (P.sel) {
      const xa = beatToX(P.sel.a), xb = beatToX(P.sel.b);
      g.fillStyle = 'rgba(127,212,224,.30)'; g.fillRect(xa, 0, xb - xa, RULER_H);
      g.fillStyle = '#7fd4e0'; g.fillRect(xa - 2, 6, 4, RULER_H - 12); g.fillRect(xb - 2, 6, 4, RULER_H - 12);
    }
    const barPx = P.bpb * V.ppb; let every = 1; while (every * barPx < 30) every *= 2;
    g.font = '700 14px system-ui, sans-serif'; g.textBaseline = 'top';
    for (let bar = Math.max(0, Math.floor(b0 / P.bpb)); bar * P.bpb <= b1; bar++) {
      const x = beatToX(bar * P.bpb);
      g.fillStyle = '#4a3d52'; g.fillRect(Math.round(x), 24, 1, RULER_H - 24);
      if (bar % every === 0) { g.fillStyle = '#f2edf4'; g.fillText(String(bar + 1), x + 4, 5); }
    }
    if (V.ppb >= 14) { g.fillStyle = '#3b3042'; for (let b = Math.ceil(b0); b <= b1; b++) if (b % P.bpb) g.fillRect(Math.round(beatToX(b)), RULER_H - 8, 1, 8); }
    g.fillStyle = P.loop.on ? '#ffcf5a' : '#8a7442';
    if (!AM.on) g.fillRect(lx1, 14, 2, RULER_H - 14); if (!AM.on) { g.fillRect(lx1 + 2, 16, 14, 13); g.fillRect(lx2 - 2, 14, 2, RULER_H - 14); g.fillRect(lx2 - 16, 16, 14, 13); }
    const sx = beatToX(P.songStart);
    g.fillStyle = '#9be39b'; g.fillRect(sx, 0, 2, RULER_H); g.font = '700 10px system-ui, sans-serif'; g.fillText('S', sx + 4, RULER_H - 15);
    const mx = beatToX(P.marker);
    g.fillStyle = '#f2edf4'; g.beginPath(); g.moveTo(mx - 7, RULER_H); g.lineTo(mx + 7, RULER_H); g.lineTo(mx, RULER_H - 10); g.closePath(); g.fill();
    g.strokeStyle = '#3b3042'; g.beginPath(); g.moveTo(0, RULER_H - .5); g.lineTo(W, RULER_H - .5); g.stroke();
    let cb = T.playing ? currentBeat() : T.paused ? T.pos : startPoint();
    const lv = Rec.live(), early = lv && T.playing ? lv.when - (Engine.now() - Engine.outLatency()) : 0;
    if (early > 0) drawCounter(g, W, -early / spb(), true, -early); // count-in: -1.1 … up to the take's start
    else drawCounter(g, W, cb, true);
  }
  // the counter: bars.beats over minutes:seconds. Not tappable. Playhead while playing, marker when stopped.
  const timeFmt = sec => { const neg = sec < -0.05; sec = Math.abs(sec); const m = Math.floor(sec / 60), s = sec - m * 60; return (neg ? '-' : '') + m + ':' + (s < 10 ? '0' : '') + s.toFixed(1); };
  function drawCounter(gc, W, beat, bars, secOverride) {
    let l1 = null;
    if (bars) {
      if (beat < -1e-9) { const k = Math.ceil(-beat - 1e-9), bt = P.bpb - ((k - 1) % P.bpb); l1 = '-' + (Math.floor((k - 1) / P.bpb) + 1) + '.' + bt; } // count-in: -1.1 … -1.4, then bar 1
      else l1 = (Math.floor(beat / P.bpb) + 1) + '.' + (Math.floor(beat % P.bpb) + 1);
    }
    const l2 = timeFmt(secOverride != null ? secOverride : beat * spb());
    gc.font = '700 11px system-ui, sans-serif'; gc.textBaseline = 'top';
    const w = Math.max(l1 ? gc.measureText(l1).width : 0, gc.measureText(l2).width) + 12, h = l1 ? 30 : 17;
    gc.fillStyle = 'rgba(16,11,19,.82)'; gc.beginPath(); if (gc.roundRect) gc.roundRect(W - w - 4, 3, w, h, 5); else gc.rect(W - w - 4, 3, w, h); gc.fill();
    gc.fillStyle = '#f2edf4'; gc.textAlign = 'right';
    if (l1) { gc.fillText(l1, W - 10, 5); gc.fillStyle = '#ab9fb2'; gc.fillText(l2, W - 10, 18); } else gc.fillText(l2, W - 10, 6);
    gc.textAlign = 'left';
  }

  // ---------- track headers ----------
  let selClip = null, selTrack = null;
  function renderHeads() {
    if (!P) return;
    const rm = $('rMs'); rm.className = 'ms' + (P.rec.ms ? ' ' + P.rec.ms : ''); rm.textContent = P.rec.ms === 'm' ? 'M' : P.rec.ms === 's' ? 'S' : '–';
    $('rNum').innerHTML = 'R<small>select</small>';
    const box = $('heads'); box.innerHTML = ''; box.style.transform = `translateY(${-V.sy}px)`;
    lanes().forEach(t => {
      const row = el('div', { class: 'head' + (selTrack === t ? ' sel' : '') + (t.group ? ' member' : '') + (t.kind === 'G' ? ' grp' : ''), style: `height:${V.trackH}px` + (t.group ? `;background-image:linear-gradient(to right,transparent 6px,${colorOf(groupOf(t))} 6px,${colorOf(groupOf(t))} 9px,transparent 9px)` : '') });
      const num = el('button', { class: 'num', style: `color:${colorOf(t)}` }, label(t), el('small', { text: t.name }));
      num.onclick = () => { selTrack = selTrack === t ? null : t; selClip = null; renderHeads(); draw(); };
      const ms = el('button', { class: 'ms' + (t.ms ? ' ' + t.ms : ''), 'aria-label': 'Normal, mute or solo', text: t.ms === 'm' ? 'M' : t.ms === 's' ? 'S' : '–' });
      ms.onclick = () => { remember(); t.ms = t.ms === '' ? 'm' : t.ms === 'm' ? 's' : ''; applyAll(); renderHeads(); draw(); dirty(); };
      if (AM.on) {
        // arrange mode: number (tap = select), mute/solo, grip to drag
        row.className += AM.sel === t.id ? ' asel' : '';
        if (AM.full && !heardInMix(t)) row.style.opacity = '.45';
        num.onclick = () => amPick(t.id);
        const grip = el('div', { class: 'grip', 'aria-label': 'Drag to move', html: '<svg viewBox="0 0 16 16"><path d="M3 5h10M3 8h10M3 11h10"/></svg>' });
        dragGrip(grip, t);
        row.append(num, ms, grip); box.append(row); return;
      }
      if (typeof Mixer !== 'undefined' && Mixer.on()) {
        // mixer view: no dropdown; S/M where the dropdown was, a group's arrow left of it
        if (t.kind === 'G') {
          const ch = el('button', { class: 'dd chevb', 'aria-label': t.open ? 'Close the group' : 'Open the group', text: t.open ? '▾' : '▸' });
          ch.onclick = () => toggleGroup(t);
          row.append(num, ch, ms);
        } else row.append(num, ms);
        box.append(row); return;
      }
      const dd = el('button', { class: 'dd', 'aria-label': 'Track dropdown', html: '<svg viewBox="0 0 12 12"><path d="M2 4l4 4 4-4"/></svg>' });
      dd.onclick = () => t.kind === 'G' ? openGroupPop(t, row) : openTrackPop(t, row);
      row.append(num, ms, dd); box.append(row);
    });
    if (typeof Mixer !== 'undefined') Mixer.paint();
    if (AM.on || (typeof Mixer !== 'undefined' && Mixer.on())) return;
    const eh = el('div', { class: 'head empty' + (selTrack === 'empty' ? ' sel' : ''), style: `height:${V.trackH}px` });
    const fb = el('button', { class: 'lbtn', 'aria-label': 'Open the Imports list', html: '<svg viewBox="0 0 18 18"><path d="M2 5h5l1.5 2H16v7.5H2z"/></svg>' });
    fb.onclick = () => Recs.open('imp');
    const en = el('button', { class: 'num', html: 'T–<small>empty</small>' });
    en.onclick = () => { selTrack = selTrack === 'empty' ? null : 'empty'; selClip = null; renderHeads(); draw(); };
    eh.append(fb, en); box.append(eh);
  }

  // ---------- popups ----------
  const pop = $('pop');
  let popOwner = null;
  function closePop() { pop.classList.add('hidden'); pop.innerHTML = ''; popOwner = null; }
  const popOpenFor = k => !pop.classList.contains('hidden') && popOwner === k;
  function showPop(x, y, w) {
    pop.style.width = w ? w + 'px' : ''; pop.style.left = x + 'px'; pop.style.top = '0px';
    pop.classList.remove('hidden');
    const r = pop.getBoundingClientRect(), H = window.innerHeight, Wd = window.innerWidth;
    pop.style.top = Math.max(4, Math.min(H - r.height - 60, y)) + 'px';
    pop.style.left = Math.max(4, Math.min(Wd - r.width - 4, x)) + 'px';
  }
  function slider(label, min, max, step, val, fmt, on, reset, onStart) {
    const r = el('label', { class: 'row' });
    const inp = el('input', { type: 'range', min, max, step, value: val });
    const v = el('span', { class: 'val', text: fmt(val) });
    inp.oninput = () => { on(+inp.value); v.textContent = fmt(+inp.value); };
    let lastDown = 0;
    inp.addEventListener('pointerdown', () => { if (onStart) onStart(); const n = performance.now(); if (n - lastDown < 320) { setTimeout(() => { inp.value = reset; on(reset); v.textContent = fmt(reset); }, 0); } lastDown = n; });
    r.append(el('span', { class: 'lbl', text: label }), inp, v);
    return r;
  }
  const dbFmt = v => { if (v <= 0.001) return '−∞'; const d = 20 * Math.log10(v); return (d > 0.05 ? '+' : d < -0.05 ? '−' : '') + Math.abs(d).toFixed(1) + ' dB'; };
  const panFmt = v => Math.abs(v) < 0.025 ? 'C' : (v < 0 ? 'L' : 'R') + Math.round(Math.abs(v) * 100);
  function openTrackPop(t, row) {
    if (popOpenFor('track:' + t.id)) { closePop(); return; }
    closePop(); popOwner = 'track:' + t.id;
    const tag = tagOf(t);
    const head = el('div', { class: 'thead' },
      el('span', { class: 'tn', style: `color:${colorOf(t)}`, text: `${label(t)} · ${t.name}` }),
      tag ? el('span', { class: 'chip', style: `background:${tag.color}33;color:${tag.color}`, text: tag.name }) : null);
    const pen = el('button', { class: 'pen', 'aria-label': 'Rename and tag', html: PEN });
    pen.onclick = () => { closePop(); renameTagDialog(t); };
    head.append(pen);
    pop.append(head,
      fader('Vol', t.vol, v => { t.vol = v; applyTrack(t); dirty(); }, remember, 6, () => t.mixVol ?? 1),
      slider('Pan', -1, 1, 0.05, t.pan, panFmt, v => { t.pan = v; applyTrack(t); dirty(); }, 0, remember));
    // loop track: which take, or lay all takes out
    if (t.loop) {
      const v = el('b', { style: 'flex:1;text-align:center', text: `take ${t.loop.take + 1} of ${t.loop.n}` });
      const step = d => { const k = Math.max(0, Math.min(t.loop.n - 1, t.loop.take + d)); if (k === t.loop.take) return; remember(); const sh = (k - t.loop.take) * t.loop.len * spb(); t.clips.forEach(c => { c.offset += sh; }); t.loop.take = k; v.textContent = `take ${k + 1} of ${t.loop.n}`; afterEdit(); };
      const mk = (tx, d) => { const b = el('button', { class: 'c', style: 'width:48px', text: tx }); b.onclick = () => step(d); return b; };
      pop.append(el('div', { class: 'row' }, el('span', { class: 'lbl', text: 'Take' }), mk('−', -1), v, mk('+', 1)));
    }
    const tb = (txt, ok, fn) => { const e = el('button', { text: txt }); if (!ok) e.disabled = true; e.onclick = () => { if (ok) { closePop(); fn(); } }; return e; };
    const below = (() => { const L = lanes().filter(x => x.kind !== 'G'), i = L.indexOf(t); return i >= 0 ? L[i + 1] : null; })();
    pop.append(el('div', { class: 'grid2' },
      t.loop ? tb('Expand takes', true, () => expandTakes(t)) : null,
      tb('Duplicate track', true, () => duplicateTrack(t)),
      tb('Fuse down' + (below ? ' (+' + label(below) + ')' : ''), !!below && (below.group || null) === (t.group || null), () => fuseDown(t, below)),
      tb('Recall originals', !!t.fused, () => recallOriginals(t))));
    let armed = false;
    const del = el('button', { text: 'Delete track' });
    del.onclick = () => {
      if (!armed) { armed = true; del.textContent = 'Tap again to delete ' + label(t); del.classList.add('danger'); return; }
      const before = usedSet();
      remember(); P.tracks = P.tracks.filter(x => x !== t); closePop(); applyAll(); renderHeads(); restartIfPlaying(); draw(); dirty();
      const after = usedSet(), freed = [...P.recordings, ...P.imports].filter(it => !it.trashed && isUsed(it, before) && !isUsed(it, after));
      if (!freed.length) { toast(label(t) + ' deleted · Undo brings it back'); return; }
      dialog((d, close) => {
        const keep = el('button', { class: 'primary', text: 'Keep in Archive' }); keep.onclick = () => { close(); toast(label(t) + ' deleted. ' + freed.map(label).join(', ') + ' stay' + (freed.length === 1 ? 's' : '') + ' in the Archive.'); };
        const tr = el('button', { class: 'danger', text: 'Move to trash' }); tr.onclick = () => { close(); freed.forEach(it => trashItem(it, true)); toast(`${label(t)} deleted. ${freed.map(label).join(', ')} moved to the trash (deleted for good after 7 days).`); };
        d.append(el('h3', { text: label(t) + ' deleted' }), el('p', { class: 'note', style: 'font-size:14px', text: `${freed.map(it => it.kind === 'R' ? recName(it) : label(it) + ' · ' + it.name).join(', ')} ${freed.length === 1 ? 'is' : 'are'} not used on any track anymore. Keep ${freed.length === 1 ? 'it' : 'them'} in the Archive, or move ${freed.length === 1 ? 'it' : 'them'} to the trash?` }), el('div', { class: 'btnrow' }, tr, keep));
      });
    };
    pop.append(del);
    const rr = row.getBoundingClientRect();
    showPop(rr.right + 4, rr.top, 320);
  }

  // ---------- dialogs ----------
  // soft: a tap outside the box closes it and keeps whatever was chosen (choice menus)
  let softClose = null;
  function dialog(build, soft) {
    const d = $('dlg'); d.innerHTML = ''; $('dim').classList.remove('hidden'); d.classList.remove('hidden');
    const close = () => { d.classList.add('hidden'); $('dim').classList.add('hidden'); d.innerHTML = ''; softClose = null; };
    softClose = soft ? close : null;
    build(d, close);
    return close;
  }
  // our own tag chooser (the phone's native list misbehaves near the gesture bar): coloured button + list
  function tagPicker(get, set, onNew) {
    const b = el('button', { class: 'tagpick' });
    const paint = () => { const t = P.tags.find(x => x.id === get()); b.innerHTML = ''; b.style.borderColor = t ? t.color : ''; b.style.background = t ? t.color + '2a' : '';
      b.append(el('span', { class: 'dot', style: 'background:' + (t ? t.color : 'transparent') + ';border-color:' + (t ? t.color : '#8a7e91') }), el('span', { class: 'tx', text: t ? t.name : 'no tag' }), el('span', { html: '<svg viewBox="0 0 12 12" style="width:10px;height:10px;fill:none;stroke:currentColor;stroke-width:1.6"><path d="M2 4l4 4 4-4"/></svg>' })); };
    b.onclick = () => dialog((d, close) => {
      d.append(el('h3', { text: 'Tag' }));
      const list = el('div', { class: 'tagchoose' });
      const item = (txt, col, on, fn) => { const i = el('button', { class: on ? 'on' : '', style: col ? `border-color:${col};background:${col}22` : '' }, el('span', { class: 'dot', style: col ? `background:${col};border-color:${col}` : 'border-color:#8a7e91' }), txt); i.onclick = () => { close(); fn(); }; list.append(i); };
      item('+ New tag…', null, false, () => newTagDialog(tag => { if (tag) { set(tag.id); paint(); } if (onNew) onNew(tag); }));
      item('no tag', null, !get(), () => { set(null); paint(); });
      P.tags.forEach(t => item(t.name, t.color, get() === t.id, () => { set(t.id); paint(); }));
      d.append(list);
    }, true);
    paint(); return b;
  }
  function textInput(value, max) {
    const i = el('input', { type: 'text', value: value || '', maxlength: max || 40 });
    i.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); i.blur(); } });
    return i;
  }
  function renameTagDialog(t, state, onDone) {
    dialog((d, close) => {
      let chosen = state ? state.chosen : t.tag;
      const name = textInput(state ? state.name : t.name, 40);
      const list = el('div', { class: 'taglist' });
      const paint = () => {
        list.innerHTML = '';
        const nb = el('button', { class: 'tagrow', style: 'color:#7fd4e0;font-weight:700', text: '+ New tag' });
        nb.onclick = () => { const keep = { name: name.value, chosen }; newTagDialog(tag => renameTagDialog(t, { name: keep.name, chosen: tag ? tag.id : keep.chosen }, onDone)); };
        list.append(nb);
        const opt = (id, nm, col) => {
          const b = el('button', { class: 'tagrow' + (chosen === id ? ' on' : '') }, el('span', { class: 'dot', style: `background:${col}` }), el('span', { text: nm }), chosen === id ? el('span', { class: 'tick', text: '✓' }) : null);
          b.onclick = () => { chosen = id; paint(); };
          list.append(b);
        };
        opt(null, 'No tag', '#6f6377');
        P.tags.forEach(tg => opt(tg.id, tg.name, tg.color));
      };
      paint();
      const done = el('button', { class: 'primary', text: 'Done' });
      done.onclick = () => { if (t.kind !== 'R') remember(); t.name = name.value.trim() || (t.kind === 'R' ? '' : t.name); t.tag = chosen; close(); renderHeads(); draw(); dirty(); if (onDone) onDone(); };
      const cancel = el('button', { text: 'Cancel' }); cancel.onclick = close;
      d.append(el('h3', { text: `${label(t)} · rename and tag` }),
        el('div', { class: 'grid2', style: 'gap:14px' },
          el('div', { style: 'display:flex;flex-direction:column;gap:8px' }, el('label', { class: 'f' }, 'Track name', name), el('p', { class: 'note', text: t.kind === 'R' ? 'Name and tag of this recording. Placing it on a track gives the track this name and tag.' : "Renaming the track doesn't rename the recording." })),
          el('div', { style: 'display:flex;flex-direction:column;gap:6px' }, el('span', { class: 'note', text: 'Tag' }), list)),
        el('div', { class: 'btnrow' }, cancel, done));
    });
  }
  function newTagDialog(onMade) {
    dialog((d, close) => {
      const name = textInput('', 24);
      const used = new Set(P.tags.map(t => t.color));
      let col = COLORS.find(c => !used.has(c)) || COLORS[0];
      const row = el('div', { class: 'colors' });
      const paint = () => { row.innerHTML = ''; COLORS.forEach(c => { const b = el('button', { class: (used.has(c) ? 'used ' : '') + (c === col ? 'on' : ''), style: `background:${c}`, 'aria-label': 'Colour ' + c }); b.onclick = () => { col = c; paint(); }; row.append(b); }); };
      paint();
      const ok = el('button', { class: 'primary', text: 'Create tag' });
      ok.onclick = () => {
        const n = name.value.trim(); if (!n) { name.focus(); return; }
        const tag = { id: Media.uid('g'), name: n, color: col }; P.tags.push(tag); dirty(); close(); onMade(tag);
      };
      const cancel = el('button', { text: 'Cancel' }); cancel.onclick = () => { close(); onMade(null); };
      d.append(el('h3', { text: 'New tag' }), el('label', { class: 'f' }, 'Tag name', name), el('p', { class: 'note', text: 'Colour · faded ones are already used, the first free one is picked' }), row, el('div', { class: 'btnrow' }, cancel, ok));
      setTimeout(() => name.focus(), 50);
    });
  }
  function confirmDialog(title, text, yes, onYes) {
    dialog((d, close) => {
      const y = el('button', { class: 'danger', text: yes }); y.onclick = () => { close(); onYes(); };
      const n = el('button', { text: 'Cancel' }); n.onclick = close;
      d.append(el('h3', { text: title }), el('p', { class: 'note', style: 'font-size:14px', text }), el('div', { class: 'btnrow' }, n, y));
    });
  }

  // ---------- ruler long-press menu and zoom menu ----------
  function rulerMenu(x) {
    closePop();
    const b = snap(xToBeat(x)), barTxt = 'bar ' + (Math.floor(b / P.bpb) + 1) + (b % P.bpb ? ' beat ' + (b % P.bpb + 1) : '');
    const mk = (txt, fn) => { const e = el('button', { text: txt }); e.onclick = () => { fn(); closePop(); dirty(); restartIfPlaying(); draw(); }; return e; };
    pop.append(el('div', { class: 'note', text: 'Long press · ' + barTxt }),
      mk('Song start here', () => { P.songStart = b; toast('Song start set'); }),
      mk('Loop start here', () => { P.loop.start = b; if (P.loop.end <= b) P.loop.end = b + P.bpb; }),
      mk('Loop end here', () => { if (b <= P.loop.start) { toast('Loop end must be after the loop start'); return; } P.loop.end = b; }));
    const r = cv.getBoundingClientRect();
    showPop(r.left + x - 100, r.top + 44, 210);
  }
  function zoomMenu() {
    if (popOpenFor('zoom')) { closePop(); return; }
    closePop(); popOwner = 'zoom';
    const zb = (txt, f) => { const e = el('button', { class: 'c', style: 'flex:1;font-size:18px', text: txt }); e.onclick = f; return e; };
    const fitB = (txt, f, ok) => { const e = el('button', { text: txt }); if (!ok) e.disabled = true; e.onclick = () => { closePop(); f(); }; return e; };
    pop.append(
      el('div', { style: 'display:flex;gap:6px;align-items:center' },
        zb('−', () => { setZoom(V.ppb / 1.5, xToBeat(V.w / 2), V.w / 2); draw(); dirty(); }),
        el('span', { style: 'width:36px;display:grid;place-items:center;color:#ab9fb2', html: '<svg viewBox="0 0 16 16" width="18" height="18"><circle cx="7" cy="7" r="4.5" fill="none" stroke="currentColor" stroke-width="1.6"/><path d="M10.5 10.5L14 14" stroke="currentColor" stroke-width="1.8"/></svg>' }),
        zb('+', () => { setZoom(V.ppb * 1.5, xToBeat(V.w / 2), V.w / 2); draw(); dirty(); })),
      el('div', { style: 'display:flex;gap:6px' },
        zb('↕−', () => { V.trackH = Math.max(minTrackH(), Math.round(V.trackH / 1.25)); clampScroll(); renderHeads(); draw(); dirty(); }),
        zb('↕+', () => { V.trackH = Math.min(maxTrackH(), Math.round(V.trackH * 1.25)); clampScroll(); renderHeads(); draw(); dirty(); })),
      fitB('Fit song', () => fit(Math.min(P.songStart, 0), Math.max(songEnd(), P.bpb * 4)), true),
      fitB('Fit selection', () => fit(P.sel.a, P.sel.b), !!P.sel),
      fitB('Fit loop', () => fit(P.loop.start, P.loop.end), true),
      fitB('Fit clip', () => fit(selClip.clip.start, selClip.clip.start + selClip.clip.len), !!selClip));
    const r = $('zoomBtn').getBoundingClientRect();
    showPop(r.right + 6, r.top, 230);
  }

  // ---------- canvas gestures ----------
  const pts = new Map();
  let gest = null, lastTap = { t: 0, x: 0, y: 0, zone: '' }, tapTimer = 0;
  cv.addEventListener('pointerdown', e => {
    cv.setPointerCapture(e.pointerId); closePop(); wake();
    pts.set(e.pointerId, { x: e.offsetX, y: e.offsetY }); touching = true;
    if (pts.size === 2) { startPinch(); return; }
    if (pts.size > 2) return;
    const x = e.offsetX, y = e.offsetY;
    if (y < RULER_H) {
      const edge = selEdgeAt(x);
      if (edge) { gest = { kind: 'seldrag', edge, x0: x, y0: y, moved: false }; return; }
      const h = loopHandleAt(x);
      gest = { kind: h ? 'loopdrag' : 'rpending', handle: h, x0: x, y0: y };
      if (!h && !AM.on) gest.long = setTimeout(() => { if (gest && gest.kind === 'rpending') { gest.kind = 'done'; rulerMenu(x); } }, LONG_MS);
    } else {
      gest = { kind: 'tpending', x0: x, y0: y, sx0: V.sx, sy0: V.sy };
      gest.long = setTimeout(() => {
        if (!gest || gest.kind !== 'tpending' || AM.on) return;
        gest.kind = 'done';
        const h = hitClip(x, y), r = cv.getBoundingClientRect();
        if (y < lanesTop()) { if (navigator.vibrate) navigator.vibrate(15); recMenu(r.left + x, r.top + y, true); return; }
        if (navigator.vibrate) navigator.vibrate(15);
        if (h && h.clip) { selClip = h; selTrack = null; } else { selClip = null; selTrack = h ? h.track : 'empty'; }
        renderHeads(); draw();
        if (h && h.group) { openGroupPop(h.track, null, r.left + x, r.top + y); return; }
        clipMenu(h && h.clip ? h : { track: h ? h.track : null, clip: null }, r.left + x, r.top + y);
      }, LONG_MS);
    }
  });
  cv.addEventListener('pointermove', e => {
    if (!pts.has(e.pointerId)) return;
    pts.set(e.pointerId, { x: e.offsetX, y: e.offsetY });
    if (gest && gest.kind === 'pinch') { doPinch(); return; }
    if (!gest) return;
    const x = e.offsetX, y = e.offsetY, dx = x - gest.x0, dy = y - gest.y0, far = Math.hypot(dx, dy) > TAP_MOVE;
    if (gest.kind === 'seldrag') {
      if (!far && !gest.moved) return;
      const b = snap(xToBeat(x)), u = gridUnit();
      if (gest.edge === 'a') { P.sel.a = Math.max(0, Math.min(b, P.sel.b - u)); P.marker = P.sel.a; }
      else P.sel.b = Math.max(b, P.sel.a + u);
      gest.moved = true; draw(); return;
    }
    if (gest.kind === 'loopdrag' && (gest.moved || far)) {
      const b = snap(xToBeat(x));
      if (gest.handle === 'start') P.loop.start = Math.min(b, P.loop.end - gridUnit()); else P.loop.end = Math.max(b, P.loop.start + gridUnit());
      gest.moved = true; draw();
    } else if (gest.kind === 'rpending' && far) { clearTimeout(gest.long); gest.kind = 'select'; gest.anchor = snap(xToBeat(gest.x0)); }
    if (gest.kind === 'select') {
      const b = snap(xToBeat(x)), a = gest.anchor;
      P.sel = b === a ? null : { a: Math.min(a, b), b: Math.max(a, b) };
      if (P.sel) P.marker = P.sel.a;
      draw();
    }
    if (gest.kind === 'tpending' && far) { clearTimeout(gest.long); gest.kind = 'scroll'; }
    if (gest.kind === 'scroll') { V.sx = gest.sx0 - dx; V.sy = gest.sy0 - dy; clampScroll(); $('heads').style.transform = `translateY(${-V.sy}px)`; draw(); }
  });
  function endPointer(e) {
    pts.delete(e.pointerId);
    if (pts.size === 0) touching = false;
    if (!gest) return;
    if (gest.kind === 'pinch') { if (pts.size === 0) { gest = null; dirty(); } return; }
    clearTimeout(gest.long);
    const x = gest.x0, y = gest.y0;
    if (gest.kind === 'seldrag') { if (!gest.moved) rulerTap(x); else dirty(); }
    else if (gest.kind === 'loopdrag') {
      if (gest.moved) { restartIfPlaying(); dirty(); }
      else { P.marker = gest.handle === 'start' ? P.loop.start : P.loop.end; P.sel = null; if (T.playing && !Rec.live() && P.marker < P.loop.end) { halt(); play(P.marker); } draw(); dirty(); } // tap on a loop flag = marker there
    }
    else if (gest.kind === 'rpending') rulerTap(x);
    else if (gest.kind === 'tpending') trackTap(x, y);
    else if (gest.kind === 'select' || gest.kind === 'scroll') dirty();
    gest = null;
  }
  cv.addEventListener('pointerup', endPointer);
  cv.addEventListener('pointercancel', endPointer);
  function selEdgeAt(x) {
    if (!P.sel) return null;
    const da = Math.abs(x - beatToX(P.sel.a)), db = Math.abs(x - beatToX(P.sel.b));
    if (Math.min(da, db) > 28) return null;
    return da <= db ? 'a' : 'b';
  }
  function loopHandleAt(x) {
    if (AM.on) return null;
    const s = beatToX(P.loop.start), e = beatToX(P.loop.end);
    if (Math.abs(x - (s + 9)) < 16) return 'start';
    if (Math.abs(x - (e - 9)) < 16) return 'end';
    return null;
  }
  function isDouble(zone, x, y) {
    const now = performance.now();
    const d = now - lastTap.t < DOUBLE_MS && lastTap.zone === zone && Math.hypot(x - lastTap.x, y - lastTap.y) < 30;
    lastTap = d ? { t: 0, x: 0, y: 0, zone: '' } : { t: now, x, y, zone };
    return d;
  }
  function rulerTap(x) {
    const b = xToBeat(x), inLoop = b >= P.loop.start && b < P.loop.end;
    clearTimeout(tapTimer);
    if (isDouble('ruler', x, 0) && inLoop) { P.sel = { a: P.loop.start, b: P.loop.end }; P.marker = P.sel.a; draw(); dirty(); return; }
    tapTimer = setTimeout(() => {
      P.marker = snap(b); P.sel = null; if (!T.playing) T.paused = false;
      // while playing: jump there (with the loop on, only inside the loop)
      if (T.playing && !Rec.live() && (!P.loop.on || (P.marker >= P.loop.start && P.marker < P.loop.end))) { halt(); play(P.marker); }
      draw(); dirty();
    }, DOUBLE_MS);
  }
  function hitClip(x, y) {
    const top = lanesTop(); if (y < top) return null;
    const t = lanes()[Math.floor((y - top + V.sy) / V.trackH)]; if (!t) return null;
    if (t.kind === 'G') return { track: t, clip: null, group: true };
    const b = xToBeat(x), c = t.clips.find(c => b >= c.start && b < c.start + c.len);
    return c ? { track: t, clip: c } : { track: t, clip: null };
  }
  function trackTap(x, y) {
    const h = hitClip(x, y);
    clearTimeout(tapTimer);
    if (AM.on) {
      if (h && h.group && isDouble('grp' + h.track.id, x, y)) { toggleGroup(h.track); return; } // double tap opens/closes a group
      if (h) amPick(h.track.id); return; // a tap selects the track and plays it
    }
    // R lane: double tap the recording = Select recording
    if (y >= RULER_H && y < lanesTop()) { const r = shownRec(); if (r && isDouble('rlane', x, y)) { const c = recClip(r), b = xToBeat(x); if (b >= c.start && b < c.start + c.len) Recs.open(); } return; }
    if (h && h.group) { if (isDouble('grp' + h.track.id, x, y)) toggleGroup(h.track); return; }
    if (h && h.clip && isDouble('clip' + h.clip.id, x, y)) { selClip = h; selTrack = null; toggleMute(h); return; }
    tapTimer = setTimeout(() => { selClip = h && h.clip ? (selClip && selClip.clip === h.clip ? null : h) : null; if (selClip) selTrack = null; renderHeads(); draw(); }, DOUBLE_MS);
  }
  function startPinch() {
    if (gest && gest.long) clearTimeout(gest.long);
    const [p1, p2] = [...pts.values()];
    gest = { kind: 'pinch', dx0: Math.abs(p1.x - p2.x), dy0: Math.abs(p1.y - p2.y), ppb0: V.ppb, th0: V.trackH, beat: xToBeat((p1.x + p2.x) / 2), midx: (p1.x + p2.x) / 2, row: (((p1.y + p2.y) / 2) - lanesTop() + V.sy) / V.trackH, midy: (p1.y + p2.y) / 2 };
  }
  function doPinch() {
    const [p1, p2] = [...pts.values()]; if (!p2) return;
    const dx = Math.abs(p1.x - p2.x), dy = Math.abs(p1.y - p2.y);
    // a pinch zooms one way only: the direction the fingers move most at the start decides
    if (!gest.axis) { const mx = Math.abs(dx - gest.dx0), my = Math.abs(dy - gest.dy0); if (Math.max(mx, my) < 12) return; gest.axis = mx >= my ? 'x' : 'y'; }
    if (gest.axis === 'x' && gest.dx0 > 40) setZoom(gest.ppb0 * dx / gest.dx0, gest.beat, gest.midx);
    if (gest.axis === 'y' && gest.dy0 > 40) { V.trackH = Math.round(Math.min(maxTrackH(), Math.max(minTrackH(), gest.th0 * dy / gest.dy0))); V.sy = gest.row * V.trackH - (gest.midy - lanesTop()); clampScroll(); renderHeads(); }
    draw();
  }
  cv.addEventListener('wheel', e => {
    e.preventDefault();
    if (e.ctrlKey) setZoom(V.ppb * Math.exp(-e.deltaY * 0.002), xToBeat(e.offsetX), e.offsetX);
    else { V.sx += e.deltaX || (e.shiftKey ? e.deltaY : 0); if (!e.shiftKey) V.sy += e.deltaY; clampScroll(); renderHeads(); }
    draw();
  }, { passive: false });

  // ---------- volume: fader scale in dB (fine steps around 0 dB), tap the number to type ----------
  // top of the fader = max dB (+6 for tracks, +24 for Edit clip); 0 dB always sits at 3/4
  const posToDb = (p, mx = 6) => p <= 0.004 ? -Infinity : p >= 0.75 ? (p - 0.75) / 0.25 * mx : p >= 0.5 ? (p - 0.75) * 24 : -6 - (0.5 - p) / 0.5 * 54;
  const dbToPos = (d, mx = 6) => d === -Infinity || d <= -60 ? 0 : d >= 0 ? Math.min(1, 0.75 + d / mx * 0.25) : d >= -6 ? d / 24 + 0.75 : 0.5 - (-6 - d) / 54 * 0.5;
  const fromPos = (p, mx) => { const d = posToDb(p, mx); return d === -Infinity ? 0 : Math.pow(10, d / 20); };
  const volPos = (gn, mx) => gn <= 0.001 ? 0 : dbToPos(20 * Math.log10(gn), mx);
  // an on/off switch with a label (and an optional line under it)
  function toggleRow(label, sub, on, set) {
    const sw = el('button', { class: 'tog' + (on ? ' on' : ''), role: 'switch', 'aria-checked': String(!!on), 'aria-label': label }, el('i'));
    sw.onclick = () => { on = !on; sw.classList.toggle('on', on); sw.setAttribute('aria-checked', String(on)); set(on); };
    return el('div', { class: 'row togrow' }, el('span', { class: 'lbl tl' }, label, ...(sub ? [el('br'), el('small', { text: sub })] : [])), sw);
  }
  // every slider: it stays with the finger that touched it (move your finger away to look, nothing scrolls),
  // it moves from where it was rather than jumping to the finger, and a little finer than the finger
  const FINE = 0.75;
  document.addEventListener('touchstart', e => { const t = e.target; if (t instanceof HTMLInputElement && t.type === 'range') e.preventDefault(); }, { passive: false, capture: true });
  document.addEventListener('pointerdown', e => {
    const inp = e.target;
    if (!(inp instanceof HTMLInputElement) || inp.type !== 'range' || inp.disabled) return;
    e.preventDefault();
    const r = inp.getBoundingClientRect(), min = inp.min === '' ? 0 : +inp.min, max = inp.max === '' ? 100 : +inp.max, step = inp.step === 'any' || !inp.step ? 0 : +inp.step;
    const v0 = +inp.value, x0 = e.clientX, id = e.pointerId;
    try { inp.setPointerCapture(id); } catch (er) {}
    const move = ev => {
      if (ev.pointerId !== id) return;
      let v = Math.min(max, Math.max(min, v0 + (ev.clientX - x0) / Math.max(1, r.width) * (max - min) * FINE));
      if (step) v = Math.round((v - min) / step) * step + min;
      if (Math.abs(v - +inp.value) > 1e-9) { inp.value = v; inp.dispatchEvent(new Event('input', { bubbles: true })); }
    };
    const up = ev => {
      if (ev.pointerId !== id) return;
      inp.removeEventListener('pointermove', move); inp.removeEventListener('pointerup', up); inp.removeEventListener('pointercancel', up);
      inp.dispatchEvent(new Event('change', { bubbles: true }));
    };
    inp.addEventListener('pointermove', move); inp.addEventListener('pointerup', up); inp.addEventListener('pointercancel', up);
  }, true);
  // resetTo: what a double tap goes back to (a track's Vol: the value last set in the mixer view)
  function fader(lbl, gain, on, onStart, mx = 6, resetTo) {
    const r = el('div', { class: 'row' });
    const inp = el('input', { type: 'range', min: 0, max: 1, step: 0.001, value: volPos(gain, mx) });
    const v = el('button', { class: 'val tap', 'aria-label': lbl + ': type a value', text: dbFmt(gain) });
    const set = gn => { inp.value = volPos(gn, mx); v.textContent = dbFmt(gn); on(gn); };
    inp.oninput = () => { const gn = fromPos(+inp.value, mx); v.textContent = dbFmt(gn); on(gn); };
    let lastDown = 0;
    inp.addEventListener('pointerdown', () => { if (onStart) onStart(); const n = performance.now(); if (n - lastDown < 320) setTimeout(() => set(resetTo ? resetTo() : 1), 0); lastDown = n; });
    v.onclick = () => { if (onStart) onStart(); dbDialog(lbl, fromPos(+inp.value, mx), set, mx); };
    r.append(el('span', { class: 'lbl', text: lbl }), inp, v);
    r.setGain = set;
    return r;
  }
  function dbDialog(title, gain, onSet, mx = 6) {
    dialog((d, close) => {
      const cur = gain <= 0.001 ? '' : (20 * Math.log10(gain)).toFixed(1);
      const i = el('input', { type: 'text', inputmode: 'decimal', value: cur, style: 'font-size:20px;font-weight:700;text-align:center' });
      i.addEventListener('focus', () => setTimeout(() => i.select(), 0));
      const ok = el('button', { class: 'primary', text: 'Set' });
      const apply = () => {
        const t = i.value.trim().replace(',', '.').replace('−', '-');
        let gn;
        if (!t || /inf/i.test(t)) gn = 0;
        else { const n = parseFloat(t); if (!isFinite(n)) { i.focus(); return; } gn = Math.pow(10, Math.min(mx, Math.max(-60, n)) / 20); }
        close(); onSet(gn);
      };
      ok.onclick = apply;
      i.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); apply(); } });
      const sign = el('button', { class: 'c', style: 'width:56px;font-size:18px', text: '±' });
      sign.onclick = () => { const t = i.value.trim(); i.value = t.startsWith('-') || t.startsWith('−') ? t.slice(1) : '-' + t; };
      const inf = el('button', { class: 'c', text: '−∞' }); inf.onclick = () => { close(); onSet(0); };
      const c = el('button', { text: 'Cancel' }); c.onclick = close;
      d.append(el('h3', { text: title + ' in dB' }), el('div', { style: 'display:flex;gap:8px;align-items:center' }, sign, i, inf),
        el('p', { class: 'note', text: `0 dB = unchanged. Highest is +${mx} dB.` }), el('div', { class: 'btnrow' }, c, ok));
      setTimeout(() => i.focus(), 60);
    });
  }

  // ---------- clip volume and volume line ----------
  function envAt(env, x) {
    if (!env || !env.length) return 1;
    if (x <= env[0][0]) return env[0][1];
    for (let i = 1; i < env.length; i++) if (x <= env[i][0]) { const [x0, y0] = env[i - 1], [x1, y1] = env[i]; return x1 - x0 < 1e-9 ? y1 : y0 + (y1 - y0) * (x - x0) / (x1 - x0); }
    return env[env.length - 1][1];
  }
  // the volume line between clip beats a and b, measured from a
  function envSlice(env, a, b) {
    if (!env || !env.length) return null;
    const out = [[0, envAt(env, a)]];
    for (const [x, y] of env) if (x > a + 1e-9 && x < b - 1e-9) out.push([x - a, y]);
    out.push([b - a, envAt(env, b)]);
    return out;
  }
  function volPoints(c, b0, when, dur) {
    const gn = c.gain ?? 1;
    if (!c.env && Math.abs(gn - 1) < 1e-4) return null;
    const s = spb(), r0 = b0 - c.start, r1 = r0 + dur / s;
    const pts = [[when, envAt(c.env, r0) * gn]];
    if (c.env) for (const [x, v] of c.env) if (x > r0 && x < r1) pts.push([when + (x - r0) * s, v * gn]);
    pts.push([when + dur, envAt(c.env, r1) * gn]);
    return pts;
  }

  // ---------- rendering clips to audio (join, warp, align, edit clip preview) ----------
  async function renderRange(clips, a, b, raw) {
    const s = spb(), rate = Engine.rate(), frames = Math.max(1, Math.round((b - a) * s * rate)), specs = raw ? null : edgeSpecs(clips);
    const shape = (t, S) => S ? 0.5 - 0.5 * Math.cos(Math.PI * t) : t;
    let ch = 1; for (const c of clips) { const f = files.get(c.file); if (f && f.channels > 1) ch = 2; }
    const out = Engine.createBuffer(ch, frames);
    for (const c of clips) {
      if (c.mute && !raw) continue;
      const f = files.get(c.file); if (!f) continue;
      const x = Math.max(a, c.start), y = Math.min(b, c.start + c.len); if (y <= x) continue;
      const n = Math.round((y - x) * s * rate), o0 = Math.round((x - a) * s * rate), st = Math.round((c.offset + (x - c.start) * s) * f.rate);
      const fade = Math.round(rate * EDGE_S), edgeA = Math.abs(x - c.start) < 1e-9, edgeB = Math.abs(y - c.start - c.len) < 1e-9, gn = c.gain ?? 1;
      const E = specs && specs.get(c);
      // outward fades use the file's audio just outside the clip, when it's there and inside the export
      const pre = E && edgeA && E.in.out && o0 >= fade && st >= fade ? fade : 0;
      const post = E && edgeB && E.out.out && o0 + n + fade <= frames && st + n + fade <= f.length ? fade : 0;
      const sIn = E ? E.in.s : false, sOut = E ? E.out.s : false;
      const src = await Media.readRange(f, st - pre, n + pre + post);
      for (let k = 0; k < ch; k++) {
        const d = src.getChannelData(Math.min(k, src.numberOfChannels - 1)), o = out.getChannelData(k);
        let ev = 1;
        for (let i = 0; i < n + pre + post && o0 - pre + i < frames; i++) {
          let v = d[i]; const j = i - pre;
          if (!raw) {
            if (c.env && i % 64 === 0) ev = envAt(c.env, Math.max(0, Math.min(c.len, (x - c.start) + j / rate / s)));
            v *= ev * gn;
            if (edgeA) { if (pre) { if (j < 0) v *= shape(i / pre, sIn); } else if (j < fade) v *= shape(j / fade, sIn); }
            if (edgeB) { if (post) { if (j >= n) v *= shape((n + post - j) / post, sOut); } else if (n - j < fade) v *= shape((n - j) / fade, sOut); }
          }
          o[o0 - pre + i] += v;
        }
      }
    }
    return out;
  }
  const renderClip = (c, raw) => renderRange([{ ...c, start: 0 }], 0, c.len, raw);

  // ---------- undo / redo (within this session) ----------
  const undoS = [], redoS = [];
  let wallMsg = '';
  // after emptying the trash (or deleting for good) undo can't go back past that point: the audio is gone
  function undoWall(msg) { undoS.length = 0; redoS.length = 0; wallMsg = msg; updateUndo(); }
  const snapshot = () => JSON.stringify({ tracks: P.tracks, tags: P.tags, nums: P.nums, loop: P.loop, songStart: P.songStart, items: [...P.recordings, ...P.imports].map(r => [r.id, r.start, r.trashed || 0]) });
  function remember() { if (!P) return; undoS.push(snapshot()); if (undoS.length > 80) undoS.shift(); redoS.length = 0; updateUndo(); }
  function updateUndo() { $('bUndo').classList.toggle('soon', !undoS.length); $('bRedo').classList.toggle('soon', !redoS.length); }
  async function restore(str) {
    const o = JSON.parse(str), items = o.items || []; delete o.items;
    Object.assign(P, o);
    for (const [id, st, tr] of items) { const r = [...P.recordings, ...P.imports].find(x => x.id === id); if (r) { if (r.kind === 'R') r.start = st; if (tr) r.trashed = tr; else delete r.trashed; } }
    recT = null; Engine.setMaster(P.master ?? 1);
    for (const t of P.tracks) for (const c of t.clips) if (!files.has(c.file)) { const f = await DB.getFile(c.file); if (f) files.set(f.id, f); }
    selClip = null; selTrack = null; closePop(); afterEdit(); updateUndo();
  }
  function undo() { if (Rec.live()) { toast('Stop recording first'); return; } if (!undoS.length) { toast(wallMsg || 'Nothing to undo'); return; } redoS.push(snapshot()); restore(undoS.pop()); toast('Undone'); }
  function redo() { if (Rec.live()) { toast('Stop recording first'); return; } if (!redoS.length) { toast('Nothing to redo'); return; } undoS.push(snapshot()); restore(redoS.pop()); toast('Redone'); }
  function afterEdit() { applyAll(); renderHeads(); clampScroll(); restartIfPlaying(); draw(); dirty(); }
  // opening or closing a group changes nothing in the sound: no restart (that was the stutter)
  function toggleGroup(g) { g.open = !g.open; renderHeads(); clampScroll(); draw(); dirty(); }

  // ---------- editing: clips are only cut where an edit needs it ----------
  const cEnd = c => c.start + c.len;
  function sliceClip(c, a, b) {
    const x = Math.max(a, c.start), y = Math.min(b, cEnd(c));
    if (y - x < 1e-6) return null;
    return { id: P.nextClip++, file: c.file, start: x, len: y - x, offset: c.offset + (x - c.start) * spb(), gain: c.gain ?? 1, env: envSlice(c.env, x - c.start, y - c.start), mute: !!c.mute };
  }
  function clearRegion(t, a, b) {
    const keep = [];
    for (const c of t.clips) {
      if (cEnd(c) <= a + 1e-6 || c.start >= b - 1e-6) { keep.push(c); continue; }
      const l = sliceClip(c, -Infinity, a), r = sliceClip(c, b, Infinity);
      if (l) keep.push(l); if (r) keep.push(r);
    }
    t.clips = keep.sort(byStart);
  }
  const copyRegion = (t, a, b) => t.clips.map(c => sliceClip(c, a, b)).filter(Boolean).map(c => ({ ...c, start: c.start - a }));
  function placeClips(t, list, at, len) {
    clearRegion(t, at, at + len);
    for (const c of list) t.clips.push({ ...c, id: P.nextClip++, start: c.start + at, env: c.env ? c.env.map(p => [...p]) : null });
    t.clips.sort(byStart);
  }
  function splitAt(t, x) {
    const c = t.clips.find(c => c.start < x - 1e-6 && cEnd(c) > x + 1e-6); if (!c) return;
    t.clips.splice(t.clips.indexOf(c), 1, sliceClip(c, -Infinity, x), sliceClip(c, x, Infinity));
  }
  function rangeOf(h) {
    if (h.clip) {
      const c = h.clip; let a = c.start, b = cEnd(c), inSel = false;
      if (P.sel && P.sel.b > a + 1e-6 && P.sel.a < b - 1e-6) { a = Math.max(a, P.sel.a); b = Math.min(b, P.sel.b); inSel = true; }
      return { a, b, inSel };
    }
    if (!h.track) return null;
    if (P.sel) return { a: P.sel.a, b: P.sel.b, inSel: true };
    let e = 0; for (const c of h.track.clips) e = Math.max(e, cEnd(c));
    return e > 0 ? { a: 0, b: e, inSel: false } : null;
  }
  const clipsIn = (t, a, b) => t ? t.clips.filter(c => cEnd(c) > a + 1e-6 && c.start < b - 1e-6) : [];
  const barsTxt = (a, b) => { const b1 = Math.floor(a / P.bpb) + 1, b2 = Math.max(b1, Math.ceil(b / P.bpb - 1e-6)); return b1 === b2 ? 'bar ' + b1 : `bars ${b1}–${b2}`; };
  const lenTxt = n => { const bars = n / P.bpb; return Math.abs(bars - Math.round(bars)) < 1e-6 ? `${Math.round(bars)} bar${Math.round(bars) === 1 ? '' : 's'}` : `${+n.toFixed(2)} beat${n === 1 ? '' : 's'}`; };
  let clip = null; // the clipboard: { len, clips, name }
  function toggleMute(h) {
    if (!h.clip) return;
    remember(); h.clip.mute = !h.clip.mute;
    afterEdit(); toast(h.clip.mute ? 'Muted' : 'Unmuted');
  }
  // long press on a button (track numbers); a normal tap still does its own thing
  function longPress(btn, onLong, onTap) {
    let t = 0, fired = false, x0 = 0, y0 = 0;
    btn.addEventListener('pointerdown', e => { fired = false; x0 = e.clientX; y0 = e.clientY; t = setTimeout(() => { fired = true; if (navigator.vibrate) navigator.vibrate(15); onLong(); }, LONG_MS); });
    btn.addEventListener('pointermove', e => { if (Math.hypot(e.clientX - x0, e.clientY - y0) > TAP_MOVE) clearTimeout(t); });
    ['pointerup', 'pointercancel', 'pointerleave'].forEach(ev => btn.addEventListener(ev, () => clearTimeout(t)));
    btn.addEventListener('contextmenu', e => e.preventDefault());
    btn.onclick = () => { if (!fired) onTap(); };
  }
  async function joinClips(t, a, b) {
    const list = clipsIn(t, a, b); if (list.length < 2) return;
    const x = Math.max(a, list[0].start), y = Math.min(b, Math.max(...list.map(cEnd)));
    busy(true, 'Joining clips…');
    try {
      const buf = await renderRange(list, x, y);
      const f = await Media.fromAudioBuffer(buf, t.name + ' (joined)', 'bounce');
      files.set(f.id, f);
      remember(); list.forEach(c => derive(c.file, f.id)); clearRegion(t, x, y); addClip(t, f.id, x, y - x);
      busy(false); afterEdit(); toast(`${list.length} clips joined into one`);
    } catch (e) { busy(false); toast('Join failed: ' + e.message); }
  }
  let popAt = 0;
  function clipMenu(h, fx, fy) {
    if (!P) return;
    closePop(); popOwner = 'clip'; popAt = performance.now();
    const t = h.track, c = h.clip;
    const title = !t ? 'T– · empty track' : c ? `${label(t)} · ${(files.get(c.file) || {}).name || t.name} · ${barsTxt(c.start, cEnd(c))}` : `${label(t)} · ${t.name}`;
    const target = () => t || newTrack(clip ? clip.name : 'track', null);
    const done = msg => { closePop(); selClip = null; afterEdit(); if (msg) toast(msg); };
    const b = (txt, ok, fn) => { const e = el('button', { text: txt }); if (!ok) e.disabled = true; e.onclick = () => { if (ok && performance.now() - popAt > 350) fn(); }; return e; };
    const at = P.sel ? P.sel.a : P.marker;
    const keepOk = !!(t && P.sel && t.clips.some(k => k.start < P.sel.a - 1e-6 || cEnd(k) > P.sel.b + 1e-6));
    const canSlice = c && P.marker > c.start + 1e-6 && P.marker < cEnd(c) - 1e-6;
    const joinT = t && P.sel && clipsIn(t, P.sel.a, P.sel.b).length > 1;
    const grid = el('div', { class: 'grid2' },
      b('Copy', !!c, () => { clip = { len: c.len, clips: copyRegion(t, c.start, cEnd(c)), name: t.name }; done(`Copied ${lenTxt(clip.len)}`); }),
      b('Cut', !!c, () => { clip = { len: c.len, clips: copyRegion(t, c.start, cEnd(c)), name: t.name }; remember(); t.clips = t.clips.filter(k => k !== c); done(`Cut ${lenTxt(clip.len)}`); }),
      b('Paste', !!clip, () => { remember(); const tt = target(); placeClips(tt, clip.clips, at, clip.len); done(`Pasted onto ${label(tt)} at ${barsTxt(at, at + clip.len)}`); }),
      b('Delete', !!c, () => { remember(); t.clips = t.clips.filter(k => k !== c); done('Clip deleted'); }),
      b('Slice at marker', !!canSlice, () => { remember(); splitAt(t, P.marker); done('Sliced at the marker'); }),
      b('Duplicate after', !!c, () => { remember(); placeClips(t, copyRegion(t, c.start, cEnd(c)), cEnd(c), c.len); done(`Duplicated after, at ${barsTxt(cEnd(c), cEnd(c) + c.len)}`); }),
      b('Fill selection', !!clip && !!P.sel, () => {
        remember(); const tt = target(), A = P.sel.a, B = P.sel.b;
        clearRegion(tt, A, B);
        for (let s0 = A; s0 < B - 1e-6; s0 += clip.len) for (const k of clip.clips) { const part = sliceClip({ ...k, start: k.start + s0 }, s0, Math.min(B, s0 + clip.len)); if (part) tt.clips.push(part); }
        tt.clips.sort(byStart); done(`Filled ${barsTxt(A, B)}`);
      }),
      b('Keep selection only', keepOk, () => {
        remember(); const A = P.sel.a, B = P.sel.b;
        t.clips = t.clips.map(k => sliceClip(k, A, B)).filter(Boolean);
        done(`${label(t)}: only ${barsTxt(A, B)} kept`);
      }),
      b('Join clips', !!joinT, () => { closePop(); joinClips(t, P.sel.a, P.sel.b); }),
      b('Edit clip…', !!c, () => { closePop(); EditClip.open(t, c); }));
    pop.append(el('div', { class: 'note', style: 'font-size:13px;color:#ab9fb2', text: title }), grid,
      el('div', { class: 'note', text: (clip ? `Clipboard: ${lenTxt(clip.len)} from ${clip.name} · ` : '') + 'Double tap a clip = mute' }));
    // right of the finger; flips to the left of it when there is no room
    const W = 340, gap = 16;
    let px = fx + gap; if (px + W > window.innerWidth - 8) px = fx - W - gap;
    showPop(px, fy - 30, W);
  }

  // ---------- things drawn over the field: scroll indicator, Place arrow ----------
  function overlays() {
    const si = $('scrollInd'), th = $('scrollThumb'), cvr = cv.getBoundingClientRect(), mr = $('main').getBoundingClientRect();
    const total = (lanes().length + 1) * V.trackH, vis = lanesH();
    if (total > vis + 4) {
      si.classList.remove('hidden');
      si.style.top = (cvr.top - mr.top + lanesTop()) + 'px'; si.style.height = vis + 'px';
      const h = Math.max(16, vis * vis / total);
      th.style.height = h + 'px'; th.style.top = (V.sy / Math.max(1, total - vis) * (vis - h)) + 'px';
    } else si.classList.add('hidden');
    const rp = $('rPlace'), sr = shownRec();
    rp.classList.toggle('hidden', !sr || !!Rec.live() || AM.on);
    rp.style.top = (RULER_H + (R_H - 34) / 2) + 'px';
    const im = $('inMeter'); im.style.top = lanesTop() + 'px';
    $('inClip').style.top = (lanesTop() + 4) + 'px';
  }
  // ---------- arrange mode ----------
  // arrange mode: tapping a track plays it from the marker; while playing, another tap just switches what you hear
  function amPick(id) {
    AM.sel = id; applyAll(); renderHeads(); draw();
    if (!T.playing && !T.loading) play(P.marker, null, true);
  }
  function arrangeMode(on) {
    if (Rec.live()) return;
    halt(); T.paused = false; closePop();
    AM.on = on; if (on) { AM.sel = null; AM.full = false; selClip = null; selTrack = null; }
    document.body.classList.toggle('arranging', on);
    $('bArr').classList.toggle('on', on);
    $('bFull').classList.toggle('on', AM.full);
    applyAll(); clampScroll(); renderHeads(); updateBar(); draw();
    if (on) toast('Arrange: drag the grip to move a track. Tap a number or clip to hear that track.');
  }
  $('bArr').onclick = () => { if (Mixer.on()) Mixer.set(false); arrangeMode(!AM.on); };
  $('bMix').onclick = () => { if (AM.on) arrangeMode(false); Mixer.set(!Mixer.on()); };
  $('bGroup').onclick = () => groupSoloed();
  $('mExport').onclick = () => { $('menu').classList.add('hidden'); Export.open(); };
  if ($('mClean')) $('mClean').onclick = () => { $('menu').classList.add('hidden'); Export.cleanup(); };
  $('bFull').onclick = () => { AM.full = !AM.full; $('bFull').classList.toggle('on', AM.full); applyAll(); renderHeads(); draw(); };
  // drag a track (or a group with its tracks) by its grip; it can go into, inside and out of an open group
  function dragGrip(grip, t) {
    grip.addEventListener('pointerdown', e => {
      e.preventDefault();
      const line = $('dropLine'), hw = $('headWrap').getBoundingClientRect(), top0 = cv.getBoundingClientRect().top + lanesTop();
      const L = lanes(), from = L.indexOf(t);
      let at = from;
      const rowEl = grip.parentElement; rowEl.classList.add('dragging');
      const move = ev => {
        const rel = ev.clientY - top0 + V.sy;
        at = Math.max(0, Math.min(L.length, Math.round(rel / V.trackH)));
        line.classList.remove('hidden');
        line.style.top = (top0 - $('main').getBoundingClientRect().top + at * V.trackH - V.sy - 1) + 'px';
        if (ev.clientY > hw.bottom - 20) { V.sy += 6; clampScroll(); renderHeads(); draw(); } else if (ev.clientY < top0 + 16) { V.sy -= 6; clampScroll(); renderHeads(); draw(); }
      };
      const up = () => {
        window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); window.removeEventListener('pointercancel', up);
        line.classList.add('hidden'); rowEl.classList.remove('dragging');
        if (at === from || at === from + 1) return;
        moveTrack(t, L, at);
      };
      window.addEventListener('pointermove', move); window.addEventListener('pointerup', up); window.addEventListener('pointercancel', up);
    });
  }
  function moveTrack(t, L, at) {
    const before = L[at] || null, after = L[at - 1] || null;
    const unit = t.kind === 'G' ? [t, ...membersOf(t)] : [t];
    if (before && unit.includes(before)) return;
    remember();
    let group = null, anchor = before;
    if (t.kind !== 'G') {
      if (before && before.group) group = before.group;                       // above a group's track: into that group
      else if (after && after.kind === 'G' && after.open) group = after.id;   // right under an open group's row: its first track
    } else if (before && before.group) anchor = groupOf(before);               // a group can't go inside a group
    P.tracks = P.tracks.filter(x => !unit.includes(x));
    if (t.kind !== 'G') { if (group) t.group = group; else delete t.group; }
    const i = anchor ? P.tracks.indexOf(anchor) : -1;
    if (i < 0) P.tracks.push(...unit); else P.tracks.splice(i, 0, ...unit);
    afterEdit();
  }

  // after a new buffer size: a fresh audio context with everything set up again
  function audioRestart() {
    halt(); T.paused = false;
    Engine.init(P.rate, true);
    applyAll(); Engine.setMaster(P.master ?? 1); Engine.setClick(clickOn ? +$('mClickVol').value : 0);
    updateBar(); draw();
  }
  // Android drops fullscreen when you leave the app; a web app may only ask again on a tap
  let wantFS = false;
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') wantFS = true; });
  document.addEventListener('pointerdown', () => {
    if (!wantFS) return; wantFS = false;
    const de = document.documentElement;
    if (!document.fullscreenElement && de.requestFullscreen && window.innerHeight < screen.height - 8 && window.innerWidth >= window.innerHeight) de.requestFullscreen({ navigationUI: 'hide' }).then(() => setTimeout(refresh, 300)).catch(() => {});
  }, true);

  // ---------- tracks: duplicate, fuse, loop takes, groups ----------
  const copyTrack = t => ({ ...JSON.parse(JSON.stringify(t)), id: Media.uid('t'), clips: t.clips.map(c => ({ ...c, id: P.nextClip++, env: c.env ? c.env.map(p => [...p]) : null })) });
  function duplicateTrack(t) {
    remember();
    const d = copyTrack(t); d.num = nextNum(t.kind); delete d.fused;
    P.tracks.splice(P.tracks.indexOf(t) + 1, 0, d);
    afterEdit(); toast(`${label(t)} duplicated as ${label(d)}`);
  }
  // all takes of a loop track one after another, the chosen take stays where it is; it becomes a normal track
  function expandTakes(t) {
    const L = t.loop; if (!L) return;
    remember();
    const s = spb(), out = [];
    for (let k = 0; k < L.n; k++) { const start = L.start + (k - L.take) * L.len; if (start < -1e-6) continue; out.push({ id: P.nextClip++, file: t.clips[0] ? t.clips[0].file : null, start, len: L.len, offset: L.offset0 + k * L.len * s, gain: 1, env: null, mute: false }); }
    const file = (P.recordings.find(r => r.id === L.rec) || {}).file || (t.clips[0] && t.clips[0].file);
    out.forEach(c => { c.file = file; });
    const skipped = L.n - out.length;
    t.clips = out; delete t.loop; t.kind = 'T'; t.num = nextNum('T');
    afterEdit(); toast(`${out.length} takes laid out on ${label(t)}` + (skipped ? ` (${skipped} would start before bar 1)` : ''));
  }
  // bounce a track with the one below it into one new track; the two originals are kept inside it
  async function fuseDown(a, b) {
    const all = [...a.clips, ...b.clips]; if (!all.length) { toast('Both tracks are empty'); return; }
    const A = Math.min(...all.map(c => c.start)), B = Math.max(...all.map(c => c.start + c.len));
    busy(true, 'Fusing tracks…');
    try {
      const rate = Engine.rate(), frames = Math.max(1, Math.round((B - A) * spb() * rate)), out = Engine.createBuffer(2, frames);
      for (const t of [a, b]) {
        if (t.ms === 'm') continue;
        const buf = await renderRange(t.clips, A, B), p = (t.pan + 1) * Math.PI / 4, gl = Math.cos(p) * Math.SQRT2 * t.vol, gr = Math.sin(p) * Math.SQRT2 * t.vol;
        const L0 = buf.getChannelData(0), R0 = buf.numberOfChannels > 1 ? buf.getChannelData(1) : L0, oL = out.getChannelData(0), oR = out.getChannelData(1);
        for (let i = 0; i < frames; i++) { oL[i] += L0[i] * Math.min(gl, t.vol * 1.414); oR[i] += R0[i] * Math.min(gr, t.vol * 1.414); }
      }
      const f = await Media.fromAudioBuffer(out, `${label(a)}+${label(b)} fused`, 'bounce');
      files.set(f.id, f);
      remember();
      const n = { id: Media.uid('t'), kind: 'T', num: nextNum('T'), name: `${a.name} + ${b.name}`, tag: a.tag, vol: 1, pan: 0, ms: '', clips: [], fused: [JSON.parse(JSON.stringify(a)), JSON.parse(JSON.stringify(b))] };
      if (a.group) n.group = a.group;
      n.clips.push({ id: P.nextClip++, file: f.id, start: A, len: B - A, offset: 0, gain: 1, env: null, mute: false });
      P.tracks.splice(P.tracks.indexOf(a), 0, n);
      P.tracks = P.tracks.filter(x => x !== a && x !== b);
      busy(false); afterEdit(); toast(`${label(a)} and ${label(b)} fused into ${label(n)}. Recall originals brings them back.`);
    } catch (e) { busy(false); toast('Fuse failed: ' + e.message); }
  }
  function recallOriginals(t) {
    if (!t.fused) return;
    remember();
    const i = P.tracks.indexOf(t);
    P.tracks.splice(i, 1, ...t.fused);
    afterEdit(); toast(`${t.fused.map(label).join(' and ')} are back`);
  }
  function groupSoloed() {
    const sol = P.tracks.filter(t => !t.group && t.kind !== 'G' && t.ms === 's');
    if (sol.length < 2) { toast('Solo two or more tracks first, then group them'); return; }
    remember();
    const g = { id: Media.uid('g'), kind: 'G', num: nextNum('G'), name: 'group', tag: null, vol: 1, pan: 0, ms: 's', clips: [], open: false };
    const at = P.tracks.indexOf(sol[0]);
    P.tracks = P.tracks.filter(t => !sol.includes(t));
    sol.forEach(t => { t.group = g.id; t.ms = ''; });
    P.tracks.splice(at, 0, g, ...sol);
    afterEdit(); toast(`${sol.length} tracks grouped as ${label(g)}. The solo moved to the group.`);
  }
  function ungroup(g) {
    remember();
    const ms = membersOf(g);
    ms.forEach(t => { delete t.group; if (g.ms) t.ms = g.ms; t.vol *= g.vol; });
    P.tracks = P.tracks.filter(t => t !== g);
    afterEdit(); toast(`${label(g)} ungrouped`);
  }
  function addToGroup(g) {
    const free = P.tracks.filter(t => !t.group && t.kind !== 'G');
    if (!free.length) { toast('No tracks outside groups'); return; }
    dialog((d, close) => {
      d.append(el('h3', { text: 'Add a track to ' + label(g) }));
      free.forEach(t => { const b = el('button', { style: 'color:' + colorOf(t), text: `${label(t)} · ${t.name}` }); b.onclick = () => {
        close(); remember();
        P.tracks = P.tracks.filter(x => x !== t); t.group = g.id;
        const ms = membersOf(g), last = ms.length ? P.tracks.indexOf(ms[ms.length - 1]) : P.tracks.indexOf(g);
        P.tracks.splice(last + 1, 0, t); afterEdit();
      }; d.append(b); });
      const c = el('button', { text: 'Cancel' }); c.onclick = close; d.append(c);
    });
  }
  function openGroupPop(g, row, px, py) {
    if (popOpenFor('group:' + g.id)) { closePop(); return; }
    closePop(); popOwner = 'group:' + g.id; popAt = row ? 0 : performance.now(); // the guard is only for a long press
    const pen = el('button', { class: 'pen', 'aria-label': 'Rename and tag', html: PEN });
    pen.onclick = () => { closePop(); renameTagDialog(g); };
    pop.append(el('div', { class: 'thead' }, el('span', { class: 'tn', style: `color:${colorOf(g)}`, text: `${label(g)} · ${g.name} · ${membersOf(g).length} tracks` }), pen),
      fader('Vol', g.vol, v => { g.vol = v; applyTrack(g); dirty(); }, remember, 6, () => g.mixVol ?? 1),
      slider('Pan', -1, 1, 0.05, g.pan || 0, panFmt, v => { g.pan = v; applyTrack(g); dirty(); }, 0, remember));
    const b = (txt, fn) => { const e = el('button', { text: txt }); e.onclick = () => { if (performance.now() - popAt > 350) { closePop(); fn(); } }; return e; };
    pop.append(el('div', { class: 'grid2' },
      b(g.open ? 'Hide tracks' : 'Show tracks', () => toggleGroup(g)),
      b('Add track…', () => addToGroup(g)),
      b('Ungroup', () => ungroup(g))));
    if (row) { const rr = row.getBoundingClientRect(); showPop(rr.right + 4, rr.top, 320); }
    else showPop(px + 16 + 320 > window.innerWidth - 8 ? px - 336 : px + 16, py - 30, 320);
  }

  // ---------- recording track menu ----------
  function recMenu(x, y, fromLong) {
    if (popOpenFor('rec')) { closePop(); return; }
    closePop(); popOwner = 'rec'; popAt = fromLong ? performance.now() : 0;
    const r = shownRec();
    const b = (txt, ok, fn) => { const e = el('button', { text: txt }); if (!ok) e.disabled = true; e.onclick = () => { if (ok && performance.now() - popAt > 350) { closePop(); fn(); } }; return e; };
    const gear = el('button', { class: 'pen', 'aria-label': 'Audio settings', html: '<svg viewBox="0 0 18 18" style="width:16px;height:16px;fill:none;stroke:currentColor;stroke-width:1.5"><path d="M7.7 1.8h2.6l.4 2.1 1.3.7 2-.8 1.3 2.2-1.6 1.4v1.5l1.6 1.4-1.3 2.2-2-.8-1.3.7-.4 2.1H7.7l-.4-2.1-1.3-.7-2 .8-1.3-2.2 1.6-1.4V7.4L2.7 6l1.3-2.2 2 .8 1.3-.7z"/><circle cx="9" cy="9" r="2.3"/></svg>' });
    gear.onclick = () => { closePop(); Rec.settings(); };
    pop.append(el('div', { class: 'thead' }, el('span', { class: 'tn', style: 'color:' + REC_COLOR, text: r ? recName(r) + (r.loop ? ` · take ${r.loop.take + 1}/${r.loop.n}` : '') : 'R · Recording track' }), gear));
    // one Normalize state for the R track: it stays as it is from recording to recording, until you tap it
    const normSet = on => { setSetting('normRec', on); if (r) { r.normOn = on; calcNorm(r).then(() => { applyRec(); dirty(); }); } };
    if (!r) pop.append(toggleRow('Normalize new recordings', 'turned on for a recording when it\'s finished', !!setting('normRec'), normSet));
    if (r) {
      // name and tag right here; empty name = the default name
      const nm = el('input', { type: 'text', value: r.name || '', maxlength: 40, placeholder: label(r) + ' · name this take', style: 'flex:1;min-width:0' });
      nm.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); nm.blur(); } });
      nm.oninput = () => { r.name = nm.value.trim(); renderHeads(); draw(); dirty(); };
      const tg = tagPicker(() => r.tag, v => { r.tag = v; renderHeads(); draw(); dirty(); });
      pop.append(el('div', { class: 'row', style: 'gap:6px' }, nm, tg), fader('Vol', r.vol ?? 1, v => { r.vol = v; applyRec(); dirty(); }), toggleRow('Normalize', null, !!r.normOn, normSet));
      if (r.loop) {
        const v = el('b', { style: 'flex:1;text-align:center', text: `take ${r.loop.take + 1} of ${r.loop.n}` });
        const step = d => { r.loop.take = Math.max(0, Math.min(r.loop.n - 1, r.loop.take + d)); v.textContent = `take ${r.loop.take + 1} of ${r.loop.n}`; recT = null; renderHeads(); draw(); dirty(); restartIfPlaying(); };
        const mk = (tx, d) => { const b = el('button', { class: 'c', style: 'width:48px', text: tx }); b.onclick = () => step(d); return b; };
        pop.append(el('div', { class: 'row' }, el('span', { class: 'lbl', text: 'Take' }), mk('−', -1), v, mk('+', 1)));
      }
    }
    if (r) {
      const pl = el('button', { class: 'wide', html: PLACE_ICON + ' Place' }); pl.onclick = () => { if (performance.now() - popAt > 350) { closePop(); placeRec(r); } };
      const bin = el('button', { class: 'binb', 'aria-label': 'Move this recording to the trash', html: '<svg viewBox="0 0 18 18"><path d="M3.5 5h11M7 5V3h4v2M5 5l.8 10h6.4L13 5M7.5 8v5M10.5 8v5"/></svg>' });
      bin.onclick = () => { if (performance.now() - popAt > 350) { closePop(); trashRec(r); } };
      const ar = b('Archive', true, () => { P.rec.shown = null; recT = null; applyAll(); renderHeads(); draw(); dirty(); toast(`${recName(r)} is in the Archive. Find it with R select → Folder: Archive.`); });
      ar.style.flex = '1';
      pop.append(el('div', { class: 'row', style: 'gap:8px' }, bin, ar), pl);
    }
    showPop(x, y, 330);
  }
  function trashRec(r) { trashItem(r); }
  // to the trash: deleted for good after 7 days, unless restored (R select or the Imports list → Folder: Trash)
  function trashItem(it, quiet) {
    if (isUsed(it)) { toast(`${label(it)} is used on a track, so it can't go to the trash`); return; }
    remember();
    it.trashed = Date.now();
    if (it.kind === 'R' && P.rec.shown === it.id) P.rec.shown = null;
    recT = null; applyAll(); renderHeads(); draw(); dirty();
    if (!quiet) toast(`${label(it)} moved to the trash. Deleted for good after 7 days; restore it from Folder: Trash.`);
  }
  // put (part of) a recording's take onto a new track, at the time it was recorded
  function placeRec(r, sel) {
    if (!r) return;
    const c = recClip(r);
    let a = c.start, b = c.start + c.len;
    if (sel) { a = Math.max(a, sel.a); b = Math.min(b, sel.b); if (b - a < 1e-6) { toast('The selection is outside this recording'); return; } }
    remember();
    const f = files.get(r.file);
    const t = newTrack(r.name || label(r), r.tag);
    P.tracks.splice(P.tracks.indexOf(t), 1); P.tracks.unshift(t); // recordings land on top, right under R
    t.ms = P.rec.ms; t.vol = r.vol ?? 1; t.mixVol = t.vol;
    if (r.loop && !sel) { P.nums.T--; t.kind = 'L'; t.num = nextNum('L'); t.loop = { rec: r.id, n: r.loop.n, take: r.loop.take, len: r.loop.len, start: r.start, offset0: r.offset }; }
    t.clips.push({ ...c, id: P.nextClip++, start: a, len: b - a, offset: c.offset + (a - c.start) * spb(), gain: normOf(r) });
    afterEdit(); toast(`${label(r)} placed on ${label(t)}`);
    return t;
  }

  // ---------- insert or remove bars (all tracks) ----------
  function barsDialog() {
    let mode = 'insert', from = Math.floor(P.marker / P.bpb) + 1, n = 1;
    if (P.sel) { from = Math.floor(P.sel.a / P.bpb) + 1; n = Math.max(1, Math.ceil((P.sel.b - P.sel.a) / P.bpb - 1e-6)); }
    dialog((d, close) => {
      const segB = el('div', { class: 'btnrow' }), info = el('p', { class: 'note', style: 'font-size:13px' });
      const go = el('button', { class: 'primary' });
      const num = (get, set, min) => {
        const v = el('b', { style: 'width:56px;text-align:center;font-size:18px' });
        const mk = (t, dl) => { const e = repeatBtn(t, '', () => { set(Math.max(min, get() + dl)); paint(); }); e.style.width = '48px'; return e; };
        const row = el('div', { style: 'display:flex;align-items:center;gap:8px' }, mk('−', -1), v, mk('+', 1));
        row.paintV = () => { v.textContent = String(get()); };
        return row;
      };
      const fr = num(() => from, v => { from = v; }, 1), nr = num(() => n, v => { n = v; }, 1);
      const paint = () => {
        segB.innerHTML = '';
        [['insert', 'Insert bars'], ['remove', 'Remove bars']].forEach(([k, t]) => { const e = el('button', { class: k === mode ? (k === 'remove' ? 'danger' : 'primary') : '', text: t }); e.onclick = () => { mode = k; paint(); }; segB.append(e); });
        fr.paintV(); nr.paintV();
        const last = from + n - 1, bb = n === 1 ? `Bar ${from}` : `Bars ${from}–${last}`;
        info.textContent = mode === 'insert' ? `${n} empty bar${n > 1 ? 's' : ''} ${n > 1 ? 'are' : 'is'} put in before bar ${from} on every track. Everything from there moves ${n} bar${n > 1 ? 's' : ''} later.` : `${bb} ${n > 1 ? 'are' : 'is'} removed from every track. Everything after moves ${n} bar${n > 1 ? 's' : ''} earlier.`;
        go.textContent = (mode === 'insert' ? 'Insert ' : 'Remove ') + n + ' bar' + (n > 1 ? 's' : '');
        go.className = mode === 'remove' ? 'danger' : 'primary';
      };
      go.onclick = () => { close(); applyBars(mode, (from - 1) * P.bpb, n * P.bpb); };
      const c = el('button', { text: 'Cancel' }); c.onclick = close;
      d.append(el('h3', { text: 'Insert or remove bars · all tracks' }), segB,
        el('div', { style: 'display:flex;justify-content:space-between;align-items:center' }, el('span', { text: 'From bar' }), fr),
        el('div', { style: 'display:flex;justify-content:space-between;align-items:center' }, el('span', { text: 'Number of bars' }), nr),
        info, el('p', { class: 'note', text: 'If you made a selection, it fills these in.' }), el('div', { class: 'btnrow' }, c, go));
      paint();
    });
  }
  function applyBars(mode, X, dl) {
    remember();
    const mv = p => mode === 'insert' ? (p >= X - 1e-6 ? p + dl : p) : (p >= X + dl ? p - dl : p > X ? X : p);
    for (const t of P.tracks) {
      if (mode === 'insert') { splitAt(t, X); t.clips.forEach(c => { if (c.start >= X - 1e-6) c.start += dl; }); }
      else { clearRegion(t, X, X + dl); t.clips.forEach(c => { if (c.start >= X + dl - 1e-6) c.start -= dl; }); }
    }
    for (const r of P.recordings) r.start = mv(r.start); // recordings move by their start, never cut
    recT = null;
    P.songStart = mv(P.songStart); P.marker = mv(P.marker);
    const ls = mv(P.loop.start), le = mv(P.loop.end); P.loop.start = ls; P.loop.end = le > ls ? le : ls + P.bpb;
    P.sel = null; selClip = null;
    afterEdit();
    toast(`${dl / P.bpb} bar${dl / P.bpb > 1 ? 's' : ''} ${mode === 'insert' ? 'inserted' : 'removed'}`);
  }

  // ---------- small shared controls ----------
  function repeatBtn(txt, lbl, fn) {
    const b = el('button', { class: 'ib sq c', text: txt }); if (lbl) b.setAttribute('aria-label', lbl);
    let t1 = 0, t2 = 0;
    const stopR = () => { clearTimeout(t1); clearInterval(t2); };
    b.addEventListener('pointerdown', e => { e.preventDefault(); fn(); t1 = setTimeout(() => { t2 = setInterval(fn, 60); }, 400); });
    ['pointerup', 'pointerleave', 'pointercancel'].forEach(ev => b.addEventListener(ev, stopR));
    window.addEventListener('pointerup', stopR);
    return b;
  }
  function segBtns(opts, cur, cls, on) {
    const s = el('div', { class: 'seg ' + (cls || '') });
    opts.forEach(o => { const b = el('button', { class: o === cur ? 'on' : '', text: o }); b.onclick = () => on(o); s.append(b); });
    return s;
  }
  const GRIDS = () => [['1 bar', P.bpb], ['1 beat', 1], ['1/2 beat', 0.5], ['1/4 beat', 0.25], ['1/8 beat', 0.125], ['1/16 beat', 0.0625]];
  const gridName = v => (GRIDS().find(x => Math.abs(x[1] - v) < 1e-9) || ['?'])[0];
  function gridMenu(cur, on) {
    dialog((d, close) => {
      d.append(el('h3', { text: 'Grid' }));
      GRIDS().forEach(([t, v]) => { const b = el('button', { class: Math.abs(v - cur) < 1e-9 ? 'primary' : '', text: t }); b.onclick = () => { close(); on(v); }; d.append(b); });
    });
  }

  // ---------- quick import ----------
  let importAt = 'marker';
  // very long files can run the phone out of memory while importing: ask first (over 20 minutes)
  function durationOf(file) {
    return new Promise(res => {
      const a = document.createElement('audio'), url = URL.createObjectURL(file); let done = false;
      const fin = v => { if (done) return; done = true; URL.revokeObjectURL(url); res(v); };
      a.preload = 'metadata'; a.onloadedmetadata = () => fin(isFinite(a.duration) ? a.duration : 0); a.onerror = () => fin(0);
      setTimeout(() => fin(0), 3000); a.src = url;
    });
  }
  async function longOk(list) {
    const long = [];
    for (const f of list) { const d = await durationOf(f); if (d > 20 * 60) long.push(`${f.name} (${Math.round(d / 60)} min)`); }
    if (!long.length) return true;
    return new Promise(res => dialog((d, close) => {
      const go = el('button', { class: 'danger', text: 'Import anyway' }); go.onclick = () => { close(); res(true); };
      const c = el('button', { class: 'primary', text: 'Cancel' }); c.onclick = () => { close(); res(false); };
      d.append(el('h3', { text: 'Very long file' }), el('p', { class: 'note', style: 'font-size:14px', text: `${long.join(', ')} ${long.length > 1 ? 'are' : 'is'} over 20 minutes. Importing a file this long can crash Greddle, because the phone runs out of memory while it reads the whole file. Import anyway?` }), el('div', { class: 'btnrow' }, c, go));
    }));
  }
  async function quickImport(list) {
    if (!(await longOk(list))) return;
    const at = importAt === 'start' ? P.songStart : P.marker;
    remember();
    let n = 0;
    for (const file of list) {
      try {
        busy(true, `Importing ${file.name}…`);
        const f = await Media.importFile(file, p => { $('busyText').textContent = `Importing ${file.name}… ${Math.round(p * 100)}%`; });
        files.set(f.id, f);
        const beats = Math.max(1, Math.round((f.length / f.rate) / spb()));
        const im = newImport(f);
        await calcNorm(im);
        const t = newTrack(im.name, null);
        addClip(t, f.id, at, beats).gain = normOf(im);
        n++;
      } catch (err) { toast(`Could not read ${file.name}: ${err.message}`); }
    }
    busy(false);
    $('menu').classList.add('hidden');
    renderHeads(); restartIfPlaying(); draw(); dirty();
    if (n) toast(`${n} file${n > 1 ? 's' : ''} imported at ${importAt === 'start' ? 'the song start' : 'the marker'}`);
  }
  // called by the advanced import screen when it has made its bounce
  // origId: the untouched original kept for the Imports list; imp: the entry it came from (Place advanced)
  function placeImported(f, beats, at, origId, imp, gain) {
    remember();
    files.set(f.id, f);
    if (imp) (imp.derived = imp.derived || []).push(f.id);
    else if (origId) { files.set(origId.id, origId); imp = newImport(origId, origId.name, [f.id]); }
    const t = newTrack(imp ? imp.name : f.name, imp ? imp.tag : null);
    if (imp) { t.vol = imp.vol ?? 1; t.mixVol = t.vol; }
    const c = addClip(t, f.id, at === 'start' ? P.songStart : P.marker, beats);
    if (gain != null) c.gain = gain; else if (imp) c.gain = normOf(imp);
    renderHeads(); draw(); dirty();
    toast(`${imp ? label(imp) + ' placed' : 'Imported'} on ${label(t)}`);
    return t;
  }
  // from the Imports list: a new track at the bottom, at the marker or the song start, with the entry's vol
  function placeImport(imp, at) {
    const f = files.get(imp.file); if (!f) { toast('That file is missing'); return; }
    remember();
    const t = newTrack(imp.name, imp.tag); t.vol = imp.vol ?? 1; t.mixVol = t.vol;
    addClip(t, f.id, at === 'start' ? P.songStart : P.marker, Math.max(1, Math.round((f.length / f.rate) / spb()))).gain = normOf(imp);
    afterEdit(); toast(`${label(imp)} placed on ${label(t)}`);
    return t;
  }

  // ---------- projects screen ----------
  // ---------- names are unique; albums are only a grouping in this list (kept in each project file) ----------
  const sameName = (a, b) => a.trim().toLowerCase() === b.trim().toLowerCase();
  async function nameTaken(name, exceptId) { return (await DB.allProjects()).some(q => q.id !== exceptId && sameName(q.name, name)); }
  async function freeName(base) { const all = await DB.allProjects(); let n = base, k = 2; while (all.some(q => sameName(q.name, n))) n = `${base} (${k++})`; return n; }
  async function albumsList() { const s = new Map(); for (const q of await DB.allProjects()) if (q.album) s.set(q.album.toLowerCase(), q.album); return [...s.values()].sort((a, b) => a.localeCompare(b)); }
  // album picker: existing albums, No album, or a new one (its name can't be one that exists)
  async function albumPicker(cur) {
    const albums = await albumsList();
    const sel = el('select'); sel.append(el('option', { value: '', text: 'No album' }));
    albums.forEach(a => sel.append(el('option', { value: a, text: a })));
    sel.append(el('option', { value: '\u0000new', text: '+ New album…' }));
    sel.value = cur && albums.includes(cur) ? cur : '';
    const nw = textInput('', 40); nw.placeholder = 'Name of the new album'; nw.style.display = 'none';
    sel.onchange = () => { nw.style.display = sel.value === '\u0000new' ? '' : 'none'; if (sel.value === '\u0000new') nw.focus(); };
    const box = el('div', { style: 'display:flex;flex-direction:column;gap:6px' }, sel, nw);
    box.value = () => {
      if (sel.value !== '\u0000new') return { album: sel.value || null };
      const v = nw.value.trim(); if (!v) return { err: 'Give the new album a name' };
      if (albums.some(a => sameName(a, v))) return { err: `There's already an album called “${v}”` };
      return { album: v };
    };
    return box;
  }
  async function showProjects() {
    await save();
    $('menu').classList.add('hidden');
    const list = (await DB.allProjects()).sort((a, b) => b.modified - a.modified);
    const box = $('pList'); box.innerHTML = '';
    const fmtDate = t => { const d = new Date(t), n = new Date(); return d.toDateString() === n.toDateString() ? 'Today ' + d.toTimeString().slice(0, 5) : d.toLocaleDateString(); };
    const groups = new Map();
    for (const p of list) { const k = p.album || ''; if (!groups.has(k)) groups.set(k, []); groups.get(k).push(p); }
    const order = [...groups.keys()].sort((a, b) => (a === '') - (b === '') || a.localeCompare(b));
    for (const k of order) {
      if (groups.size > 1 || k) {
        const h = el('div', { class: 'palb' }, el('b', { text: k || 'No album' }), el('small', { text: `${groups.get(k).length} project${groups.get(k).length === 1 ? '' : 's'}` }));
        if (k) { const m = el('button', { class: 'c', style: 'width:44px;min-height:32px', 'aria-label': 'Rename album', text: '⋯' }); m.onclick = () => renameAlbum(k); h.append(m); }
        box.append(h);
      }
      for (const p of groups.get(k)) {
      const open = el('button', { text: 'Open' }); open.onclick = async () => { await openProject(await DB.getProject(p.id)); $('projects').classList.add('hidden'); };
      const more = el('button', { class: 'c', style: 'width:44px', 'aria-label': 'More', text: '⋯' });
      more.onclick = () => projectMore(p, more);
      box.append(el('div', { class: 'prow' + (P && p.id === P.id ? ' cur' : '') },
        el('div', { class: 'pn' }, el('b', { text: p.name }), el('small', { text: `${p.bpm} BPM · ${p.bpb}/4 · ${p.rate / 1000} kHz · ${p.tracks.length} track${p.tracks.length === 1 ? '' : 's'}` })),
        el('span', { class: 'pt', text: fmtDate(p.modified) }), open, more));
      }
    }
    const est = await DB.estimate();
    $('pFoot').textContent = est ? (est.free != null ? `Projects folder "${est.folder || 'Greddle'}": ${(est.usage / 1e6).toFixed(0)} MB used · ${(est.free / 1e9).toFixed(1)} GB free` : `Greddle uses ${(est.usage / 1e6).toFixed(0)} MB · about ${(est.quota / 1e9).toFixed(1)} GB available to it on this phone`) : '';
    $('projects').classList.remove('hidden');
  }
  function renameAlbum(old) {
    dialog((d, close) => {
      const i = textInput(old, 40);
      const ok = el('button', { class: 'primary', text: 'Rename' });
      ok.onclick = async () => {
        const v = i.value.trim(); if (!v || v === old) { close(); return; }
        if ((await albumsList()).some(a => a !== old && sameName(a, v))) { toast(`There's already an album called “${v}”`); return; }
        for (const q of await DB.allProjects()) if (q.album === old) { const full = await DB.getProject(q.id); full.album = v; await DB.putProject(full); if (P && P.id === q.id) P.album = v; }
        close(); showProjects();
      };
      const c = el('button', { text: 'Cancel' }); c.onclick = close;
      d.append(el('h3', { text: 'Rename album' }), i, el('div', { class: 'btnrow' }, c, ok));
    });
  }
  function moveToAlbum(p) {
    dialog(async (d, close) => {
      const pick = await albumPicker(p.album);
      const ok = el('button', { class: 'primary', text: 'Move' });
      ok.onclick = async () => {
        const r = pick.value(); if (r.err) { toast(r.err); return; }
        const full = await DB.getProject(p.id); full.album = r.album; await DB.putProject(full); if (P && P.id === p.id) P.album = r.album;
        close(); showProjects();
      };
      const c = el('button', { text: 'Cancel' }); c.onclick = close;
      d.append(el('h3', { text: `Move “${p.name}” to an album` }), pick, el('div', { class: 'btnrow' }, c, ok));
    });
  }
  function projectMore(p, anchor) {
    closePop();
    const b = (txt, f, cls) => { const e = el('button', { text: txt, class: cls || '' }); e.onclick = () => { closePop(); f(); }; return e; };
    pop.append(
      b('Rename', () => dialog((d, close) => {
        const i = textInput(p.name, 40);
        const ok = el('button', { class: 'primary', text: 'Rename' });
        ok.onclick = async () => { const v = i.value.trim(); if (v && await nameTaken(v, p.id)) { toast(`There's already a project called “${v}”`); return; } const full = await DB.getProject(p.id); full.name = v || full.name; await DB.putProject(full); if (P && P.id === p.id) { P.name = full.name; refreshLabels(); } close(); showProjects(); };
        const c = el('button', { text: 'Cancel' }); c.onclick = close;
        d.append(el('h3', { text: 'Rename project' }), i, el('div', { class: 'btnrow' }, c, ok));
      })),
      b('Move to album…', () => moveToAlbum(p)),
      b('Duplicate', async () => { const full = await DB.getProject(p.id); full.id = Media.uid('p'); full.name = await freeName(full.name + ' (copy)'); full.created = full.modified = Date.now(); await DB.putProject(full); showProjects(); }),
      b('Back up', async () => { const full = await DB.getProject(p.id); await exportBackup(full); }),
      b('Delete', () => confirmDialog('Delete project for good?', `“${p.name}” is deleted with all its recordings, imports and bounces` + (DB.isFolders ? ', and its folder with its project file and exports.' : '.') + ` This can't be undone. A backup keeps a copy you can restore.`, 'Delete for good', async () => {
        await DB.deleteProject(p.id);
        const rest = await DB.allProjects(), used = new Set();
        rest.forEach(q => Media.filesOf(q).forEach(id => used.add(id))); // everything other projects use, imports and fused originals too
        for (const f of await DB.allFiles()) if (!used.has(f.id)) { Engine.dropFile(f.id); await DB.deleteFile(f); }
        if (P && P.id === p.id) { P = null; const next = rest.sort((a, b) => b.modified - a.modified)[0] || await makeDemo(); await openProject(next); }
        showProjects();
      }), 'danger'));
    const r = anchor.getBoundingClientRect();
    showPop(r.right - 200, r.bottom + 4, 200);
  }
  function newProjectDialog() {
    dialog((d, close) => {
      const name = textInput('Untitled song', 40);
      const bpm = el('input', { type: 'number', value: 105, min: 30, max: 300, step: 0.1, inputmode: 'decimal' });
      bpm.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); bpm.blur(); } });
      const meas = el('select'); for (let n = 2; n <= 7; n++) meas.append(el('option', { value: n, text: n + '/4' })); meas.value = '4';
      const rate = el('select'); rate.append(el('option', { value: 48000, text: '48 kHz' }), el('option', { value: 44100, text: '44.1 kHz' }));
      const ok = el('button', { class: 'primary', text: 'Create project' });
      const alb = el('div');
      albumPicker(P && P.album).then(pk => { alb.replaceWith(pk); alb.pick = pk; });
      ok.onclick = async () => {
        const t = Math.round(+bpm.value * 10) / 10;
        if (!(t >= 30 && t <= 300)) { toast('Tempo must be between 30 and 300 BPM'); return; }
        const nm = name.value.trim() || 'Untitled song';
        if (await nameTaken(nm)) { toast(`There's already a project called “${nm}”. Pick another name.`); return; }
        const a = alb.pick ? alb.pick.value() : { album: null }; if (a.err) { toast(a.err); return; }
        const p = newProjectData(nm, t, +meas.value, +rate.value); p.album = a.album;
        await DB.putProject(p); close(); await openProject(p); $('projects').classList.add('hidden');
      };
      const c = el('button', { text: 'Cancel' }); c.onclick = close;
      d.append(el('h3', { text: 'New project' }),
        el('div', { class: 'grid2', style: 'gap:10px' }, el('label', { class: 'f' }, 'Name', name), el('label', { class: 'f' }, 'Tempo (BPM)', bpm), el('label', { class: 'f' }, 'Measure', meas), el('label', { class: 'f' }, 'Sample rate', rate), el('label', { class: 'f', style: 'grid-column:1/-1' }, 'Album', alb)),
        el('p', { class: 'note', style: 'color:#ffcf5a', text: 'The tempo is fixed once the project exists. Measure can still change later.' }),
        el('div', { class: 'btnrow' }, c, ok));
    });
  }
  async function exportBackup(p) {
    busy(true, 'Making backup…');
    try {
      const ids = new Set(), walk = t => { t.clips.forEach(c => ids.add(c.file)); (t.fused || []).forEach(walk); }; p.tracks.forEach(walk);
      [...(p.recordings || []), ...(p.imports || [])].forEach(r => [r.file, ...(r.derived || [])].forEach(id => ids.add(id)));
      const list = []; for (const id of ids) { const f = await DB.getFile(id); if (f) list.push(f); }
      const blob = await Media.exportBackup(p, list);
      await saveBlob(blob, p.name.replace(/[^\w \-]+/g, '').trim() + ' ' + new Date().toISOString().slice(0, 16).replace('T', ' ').replace(':', '') + '.greddle', 'backup');
      if (isApp) toast('Backup saved to ' + saveWhere('backup'));
    } catch (e) { toast('Backup failed: ' + e.message); }
    busy(false);
  }

  // ---------- saving files: the browser downloads them; the Android app writes them to Documents/Greddle ----------
  const isApp = !!(window.Capacitor && window.Capacitor.isNativePlatform && window.Capacitor.isNativePlatform());
  const saveWhere = kind => DB.isFolders ? (kind === 'backup' ? 'the Backups folder' : 'this project\'s Exports folder') : isApp ? 'Documents/Greddle on your phone' : 'your Downloads';
  async function saveBlob(blob, name, kind) {
    if (DB.isFolders) {
      const FS = window.Capacitor.Plugins.GreddleFS, path = kind === 'backup' ? DB.backupPath(name) : DB.exportPath(P.id, name), CH = 3 * 1024 * 1024;
      const b64 = async part => { const u = new Uint8Array(await part.arrayBuffer()); let s = ''; for (let i = 0; i < u.length; i += 32768) s += String.fromCharCode.apply(null, u.subarray(i, i + 32768)); return btoa(s); };
      for (let i = 0; i < Math.max(1, blob.size); i += CH) await FS.writeAt({ path, offset: i, data: await b64(blob.slice(i, i + CH)), truncate: i === 0 });
      return;
    }
    if (!isApp) {
      const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name;
      document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 60000); return;
    }
    const FS = window.Capacitor.Plugins.Filesystem, path = 'Greddle/' + name, CH = 3 * 1024 * 1024;
    const b64 = async part => { const u = new Uint8Array(await part.arrayBuffer()); let s = ''; for (let i = 0; i < u.length; i += 32768) s += String.fromCharCode.apply(null, u.subarray(i, i + 32768)); return btoa(s); };
    for (let i = 0; i < Math.max(1, blob.size); i += CH) {
      const data = await b64(blob.slice(i, i + CH));
      if (i === 0) await FS.writeFile({ path, data, directory: 'DOCUMENTS', recursive: true });
      else await FS.appendFile({ path, data, directory: 'DOCUMENTS' });
    }
  }

  // the storage line in the menu
  function storeLine(est) {
    const t = $('mStore'); t.innerHTML = '';
    if (!est) return;
    const mbs = b => b >= 1e9 ? (b / 1e9).toFixed(1) + ' GB' : Math.round(b / 1e6) + ' MB';
    if (est.free != null) {
      t.append('Projects folder: ', el('b', { text: est.folder || 'Greddle' }), el('br'),
        `${mbs(est.usage)} used · ${mbs(est.free)} free · about ${Math.floor(est.free / (P.rate * 8 * 60))} min of stereo recording`);
    } else t.append(`Browser storage: ${mbs(est.usage)} used by Greddle` + (est.quota ? ` · ${mbs(Math.max(0, est.quota - est.usage))} free` : ''));
  }
  // "Tidy up project file": first what it does, then how much it frees, then the work
  async function tidyDialog() {
    busy(true, 'Looking at the project file…');
    let info; try { await save(); info = await Folders.tidyInfo(P.id); } catch (e) { info = { none: true }; }
    busy(false);
    const mbs = b => b >= 1e9 ? (b / 1e9).toFixed(1) + ' GB' : (b / 1e6).toFixed(b < 1e7 ? 1 : 0) + ' MB';
    dialog((d, close) => {
      const go = el('button', { class: 'primary', text: 'Tidy up' }), c = el('button', { text: 'Cancel' });
      c.onclick = close;
      const nothing = info.none || info.free < 1e6;
      if (nothing) go.disabled = true;
      go.onclick = async () => {
        close(); busy(true, 'Tidying up the project file…');
        try {
          const r = await Folders.tidy(P.id, q => busy(true, `Tidying up the project file… ${Math.round(q * 100)}%`));
          busy(false); toast(`Project file tidied up: ${mbs(r.before)} → ${mbs(r.after)}`);
        } catch (e) { busy(false); dialog((d2, close2) => { const ok = el('button', { class: 'primary', text: 'OK' }); ok.onclick = close2; d2.append(el('h3', { text: 'Tidying up stopped' }), el('p', { class: 'note', style: 'font-size:14px', text: (e.message || String(e)) + ' Nothing was lost.' }), el('div', { class: 'btnrow' }, ok)); }); }
      };
      const p = t => el('p', { class: 'note', style: 'font-size:14px;margin:0 0 8px', text: t });
      d.append(el('h3', { text: 'Tidy up project file' }),
        p('Every project folder has a hidden project file: a safety copy of the whole project in one file. If audio goes missing, Greddle brings it back from there when you open the project.'),
        p('Greddle only ever adds to it, so it keeps audio you have since deleted. Tidying up writes a new one without that. Your current project file stays in use until the new one is complete and checked. Big projects can take a few minutes.'),
        p(info.none ? 'The project file of this project is still being made. Try again in a moment.' : nothing ? `The project file is ${mbs(info.size)} and there's nothing worth tidying yet.` : `The project file is ${mbs(info.size)}. Tidying up frees about ${mbs(info.free)}.`),
        el('div', { class: 'btnrow' }, c, go));
    });
  }

  // ---------- buttons and menu ----------
  for (let n = 2; n <= 7; n++) $('mMeas').append(el('option', { value: n, text: n + '/4' }));
  $('verLabel').textContent = 'Greddle by SchweineShwanz · ' + VERSION + (isApp ? ' · app' : '');
  $('zoomBtn').onclick = zoomMenu;
  $('bPlay').onclick = () => {
    if (Rec.live()) { Rec.stop(); return; }
    if (AM.on) { if (T.playing) { stop(); return; } /* arrange mode: one play/stop button */ if (!AM.sel && !AM.full) { toast('Tap a track to hear it, or switch on Full mix'); return; } play(null, null, true); return; }
    T.playing ? pause() : play();
  };
  $('bStop').onclick = () => { if (Rec.live()) Rec.stop(); else stop(); };
  $('bStart').onclick = () => { if (Rec.live()) Rec.stop(); toSongStart(); };
  $('bLoop').onclick = () => { P.loop.on = !P.loop.on; updateBar(); restartIfPlaying(); draw(); dirty(); };
  $('bClick').onclick = () => { clickOn = !clickOn; Engine.setClick(clickOn ? +$('mClickVol').value : 0); updateBar(); };
  $('bRec').onclick = () => Rec.press();
  $('bUndo').onclick = undo;
  $('bRedo').onclick = redo;
  $('mBars').onclick = () => { $('menu').classList.add('hidden'); barsDialog(); };
  $('rDrop').onclick = () => { const r = $('rDrop').getBoundingClientRect(); recMenu(r.right + 4, r.top); };
  $('rNum').onclick = () => Recs.open('rec');
  $('rPlace').onclick = () => { const r = shownRec(); if (r && !Rec.live()) placeRec(r); };
  $('mSettings').onclick = () => { $('menu').classList.add('hidden'); settingsDialog(); };
  $('mFunctions').onclick = () => { $('menu').classList.add('hidden'); functionsDialog(); };
  $('rMs').onclick = () => { remember(); P.rec.ms = P.rec.ms === '' ? 'm' : P.rec.ms === 'm' ? 's' : ''; recT = null; applyAll(); renderHeads(); draw(); dirty(); };
  $('bMenu').onclick = async () => {
    if (Rec.live()) await Rec.stop();
    closePop(); refreshLabels();
    const est = await DB.estimate();
    storeLine(est);
    $('menu').classList.remove('hidden');
  };
  document.querySelectorAll('[data-close]').forEach(b => b.onclick = () => $(b.dataset.close).classList.add('hidden'));
  $('mGrid').onchange = e => { P.grid = e.target.value; draw(); dirty(); };
  $('mMeas').onchange = e => { P.bpb = +e.target.value; refreshLabels(); restartIfPlaying(); draw(); dirty(); };
  // Fit master: work out the whole song as you hear it (without Master), then set Master so its loudest moment peaks at −1 dB
  async function fitMaster() {
    if (!P.tracks.some(t => t.kind !== 'G' && t.clips.length)) { toast('Nothing to fit yet: the song has no audio'); return; }
    halt(); T.paused = false; updateBar();
    busy(true, 'Listening through the song…');
    let pk = 0;
    try { pk = await Export.songPeak((k, n) => busy(true, `Listening through the song… ${k} of ${n} tracks`)); }
    catch (e) { busy(false); toast('Fit master failed: ' + e.message); return; }
    busy(false);
    if (pk < 1e-5) { toast('Everything is silent: nothing to fit'); return; }
    const before = P.master ?? 1, target = Math.pow(10, -1 / 20) / pk, v = Math.min(target, Math.pow(10, 6 / 20)); // the fader goes up to +6 dB
    remember(); setMaster(v);
    const peakNow = pk * v;
    toast(`Master ${dbFmt(before)} → ${dbFmt(v)} · loudest moment now ${(20 * Math.log10(peakNow)).toFixed(1).replace('-', '−')} dB` + (v < target ? ' (Master is at its highest)' : ''));
  }
  function setMaster(v) { P.master = v; Engine.setMaster(v); dirty(); if (typeof Mixer !== 'undefined') Mixer.paint(); }
  $('mFit').onclick = () => { $('menu').classList.add('hidden'); fitMaster(); };
  $('mNotes').onclick = () => { $('menu').classList.add('hidden'); Notes.open(); };
  $('mClickVol').oninput = e => { if (clickOn) Engine.setClick(+e.target.value); };
  $('mImpMarker').onclick = () => { importAt = 'marker'; $('fileIn').click(); };
  $('mImpStart').onclick = () => { importAt = 'start'; $('fileIn').click(); };
  $('fileIn').onchange = e => { const l = [...e.target.files]; e.target.value = ''; if (l.length) quickImport(l); };
  $('mImpAdv').onclick = () => $('fileAdv').click();
  $('fileAdv').onchange = e => { const f = e.target.files[0]; e.target.value = ''; if (f) { $('menu').classList.add('hidden'); AdvImport.open(f); } };
  $('mProjects').onclick = showProjects;
  function folderButtons() {}
  // ---------- Menu → Settings: Audio settings, then a plain list ----------
  function settingsDialog() {
    dialog((d, close) => {
      const a = el('button', { class: 'primary', style: 'width:100%', text: 'Audio settings…' });
      a.onclick = () => { close(); Rec.settings(); };
      const c = el('button', { text: 'Close' }); c.onclick = close;
      d.append(el('h3', { text: 'Settings' }), a, el('div', { class: 'mline', style: 'height:1px;background:var(--line);margin:10px 0' }),
        toggleRow('Normalize new imports', 'turned on for an import right after importing', !!setting('normImp'), v => setSetting('normImp', v)),
        toggleRow('Ignore a single loud peak', 'when normalizing: one odd clap or hit doesn\'t count', !!setting('ignorePeak'), v => setSetting('ignorePeak', v)),
        el('div', { class: 'btnrow' }, c));
    });
  }
  // ---------- Menu → Functions ----------
  function functionsDialog() {
    dialog((d, close) => {
      const f = (title, sub, fn) => { const b = el('button', { class: 'fn' }, el('b', { text: title }), el('small', { text: sub })); b.onclick = () => { close(); fn(); }; return b; };
      const items = [f('Rebase master', 'Master back to −3 dB, the mix sounds the same.', rebaseMaster)];
      if (DB.isFolders) {
        const tidy = f('Tidy up project file…', 'Looking at the project file…', tidyDialog);
        const mbs = b => b >= 1e9 ? (b / 1e9).toFixed(1) + ' GB' : (b / 1e6).toFixed(b < 1e7 ? 1 : 0) + ' MB';
        Folders.tidyInfo(P.id).then(i => { tidy.querySelector('small').textContent = i.none ? 'The project file is still being made.' : i.free < 1e6 ? 'Nothing to tidy yet.' : `About ${mbs(i.free)} can be freed.`; }).catch(() => {});
        items.push(tidy, f('Projects folder…', 'Another folder or the SD card; take your projects along.', async () => { await save(); await Folders.idle(P.id); if (await Folders.changeFolder()) { busy(true, 'Opening your projects…'); location.reload(); } }));
      }
      const c = el('button', { text: 'Close' }); c.onclick = close;
      d.append(el('h3', { text: 'Functions' }), ...items, el('div', { class: 'btnrow' }, c));
    });
  }
  // Rebase master: Master to −3 dB, and every track and group fader (not inside a group) the other way, so the mix sounds the same
  function rebaseMaster() {
    const M = P.master ?? 1, T3 = Math.pow(10, -3 / 20), k = M / T3, MAX = Math.pow(10, 6 / 20);
    if (Math.abs(20 * Math.log10(k)) < 0.05) { toast('Master is already at −3 dB'); return; }
    const top = P.tracks.filter(t => !t.group);
    const over = top.filter(t => (t.vol ?? 1) * k > MAX + 1e-6);
    if (over.length) { toast(`Can't rebase: ${over.map(label).join(', ')} would go above +6 dB. Turn ${over.length > 1 ? 'them' : 'it'} down first.`); return; }
    remember();
    for (const t of top) { t.vol = (t.vol ?? 1) * k; t.mixVol = t.vol; }
    setMaster(T3); applyAll(); renderHeads(); draw();
    toast(`Master ${dbFmt(M)} → −3.0 dB · tracks ${dbFmt(k)}`);
  }
  $('mBackup').onclick = async () => { await save(); exportBackup(P); };
  $('pNew').onclick = newProjectDialog;
  $('pImport').onclick = () => $('backupIn').click();
  $('backupIn').onchange = async e => {
    const f = e.target.files[0]; e.target.value = ''; if (!f) return;
    busy(true, 'Restoring backup…');
    try {
      const p = await Media.importBackup(f, async q => {
        if (await DB.getProject(q.id)) { q.id = Media.uid('p'); q.name += ' (restored)'; }
        q.name = await freeName(q.name); // names stay unique
        await DB.putProject(q); if (DB.setCurrent) DB.setCurrent(q.id); // its audio goes into its own folder
      });
      await DB.putProject(p); if (DB.setCurrent && P) DB.setCurrent(P.id);
      busy(false); showProjects(); toast('Backup restored: ' + p.name);
    } catch (err) { busy(false); toast('Could not restore: ' + err.message); }
  };
  document.addEventListener('keydown', e => {
    if (['INPUT', 'SELECT', 'TEXTAREA'].includes(e.target.tagName)) return;
    if (e.code === 'Space') { e.preventDefault(); T.playing ? pause() : play(); }
  });
  $('dim').addEventListener('click', () => { if (softClose) softClose(); });
  document.addEventListener('pointerdown', e => { if (!pop.contains(e.target) && !e.target.closest('#zoomBtn') && !e.target.closest('.dd') && !e.target.closest('#pList') && !e.target.closest('#dlg') && !e.target.closest('#dim')) closePop(); }, true);
  // redraw after coming back from the file picker or another app. The phone's bars can still be
  // showing for a moment, so measure again a few times (fixes the dark band after returning).
  const refresh = () => { if (P) { resize(); } window.dispatchEvent(new Event('greddle-resize')); };
  const refreshSoon = () => [50, 300, 800, 1600].forEach(ms => setTimeout(refresh, ms));
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') { wake(); refreshSoon(); if (Engine.input()) Engine.resume(); return; } // input open: let it flow again (meters, calibration)
    save();
    // leaving Greddle (home, app switcher, closing it): everything goes quiet, except a recording in progress
    if (recording || (Rec.live && Rec.live())) return;
    if (T.playing) pause(); else { T.tok++; T.loading = false; }
    if (typeof EditClip !== 'undefined' && EditClip.silence) EditClip.silence();
    if (typeof AdvImport !== 'undefined' && AdvImport.silence) AdvImport.silence();
    Engine.suspend();
  });
  window.addEventListener('focus', refreshSoon);
  window.addEventListener('resize', refresh);
  if (window.visualViewport) window.visualViewport.addEventListener('resize', refresh);
  // the field itself: whenever its size changes, for whatever reason (system bars coming or going), draw it again
  if (window.ResizeObserver) { let last = ''; new ResizeObserver(es => { const r = es[0].contentRect, k = Math.round(r.width) + 'x' + Math.round(r.height); if (k !== last) { last = k; refresh(); } }).observe($('right')); }
  window.addEventListener('orientationchange', refreshSoon);

  // ---------- back swipe: closes what is open, or asks to swipe again before leaving ----------
  let backAt = 0;
  function closeTop() {
    if (!$('dlg').classList.contains('hidden')) { $('dlg').classList.add('hidden'); $('dim').classList.add('hidden'); $('dlg').innerHTML = ''; return true; }
    if (!pop.classList.contains('hidden')) { closePop(); return true; }
    for (const id of ['imp', 'warp', 'edit', 'recs', 'arrange', 'projects', 'menu']) if (!$(id).classList.contains('hidden')) { const b = $(id).querySelector('.back'); if (b) b.click(); else $(id).classList.add('hidden'); return true; }
    return false;
  }
  history.pushState({ greddle: 1 }, '');
  window.addEventListener('popstate', () => {
    if (closeTop()) { history.pushState({ greddle: 1 }, ''); return; }
    const n = performance.now();
    if (n - backAt < 2500) { history.back(); return; }
    backAt = n; toast('Swipe again to leave Greddle'); history.pushState({ greddle: 1 }, '');
  });

  // ---------- start ----------
  // the screen settles (full screen, landscape) during the first moments; show Greddle only after that
  function settled() {
    return new Promise(res => {
      let w = innerWidth, h = innerHeight, same = 0, n = 0;
      const tick = () => {
        n++;
        if (innerWidth === w && innerHeight === h) same++; else { same = 0; w = innerWidth; h = innerHeight; }
        if ((same >= 8 && (!isApp || innerWidth > innerHeight)) || n > 120) res(); else requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    });
  }
  async function start() {
    busy(true, 'Opening Greddle…');
    await Promise.resolve();
    settled().then(() => { document.body.classList.remove('starting'); window.dispatchEvent(new Event('resize')); });
    if (isApp && window.Capacitor.Plugins.GreddleFS) { DB.use(await Folders.start(DB.idb)); folderButtons(); } // the app: real project folders
    await DB.open(); DB.persist();
    let p = null;
    try { const last = localStorage.getItem('greddle_last'); if (last) p = await DB.getProject(last); } catch (e) {}
    if (!p) {
      const all = (await DB.allProjects()).sort((a, b) => b.modified - a.modified);
      p = all[0];
      if (!p) p = await makeDemo();
    }
    await openProject(p);
    busy(false); updateBar(); wake();
    if (DB.isFolders && Folders.restoredJson.length) setTimeout(() => toast(`Project data brought back from the project file: ${Folders.restoredJson.join(', ')}`), 3000);
    EditClip.restoreSaved();
    if (!isApp && 'serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(() => {});
  }
  start().catch(e => { busy(false); toast('Start failed: ' + e.message); console.error(e); });

  return { toggleGroup, panOf, toggleRow, setting, setSetting, normOf, calcNorm, VERSION, setMaster, lanesTop, clampScroll, R_H, RULER_H, posToDb, dbToPos, fromPos, volPos, panFmt, closePop, fitMaster, undoWall, audioBusy: () => T.playing || recording, lateCount: () => T.lateN || 0, isApp, saveBlob, saveWhere, longOk, tagPicker, setPreview: t => { preview = t; applyAll(); }, usedSet, isUsed, folderOf, usersOf, derive, newImport, placeImport, trashItem, newTagDialog, PLACE_ICON, EXPORT_ICON, timeFmt, drawCounter, renderRange, heardInMix, songEnd, selected: () => ({ clip: selClip, track: selTrack }), arrangeMode, AM, lanes, membersOf, groupOf, numStr, setRecsMode: on => { recsMode = on; applyAll(); }, audioRestart, trashRec, toggleClick: () => $('bClick').onclick(), clickOn: () => clickOn, pause: () => pause(), tagOf, recClip, shownRec, recName, recLoopLen, placeRec, applyAll, play, stop, halt, currentBeat, snap, startPoint, setRecording: on => { recording = on; recT = null; applyAll(); }, setSongGain: v => { songGain = v; applyAll(); }, draw: () => draw(), renderHeads: () => renderHeads(), updateBar: () => updateBar(), loop: () => loop(), renameTagDialog, REC_COLOR, newTrack,
    remember, afterEdit, renderClip, clearRegion, envSlice, envAt, fader, volPos, fromPos, dbFmt, label, colorOf, repeatBtn, segBtns, gridMenu, gridName, barsTxt, _pieces: (a, b) => pieces(a, b).map(q => ({ t: q.t.name, i: q.i, within: q.within, n: q.n, beat: q.beat })), get P() { return P; }, V, T, files, toast, busy, placeImported, el, dialog, confirmDialog, textInput, spb: () => spb(), save, dirty };
})();
window.Greddle = App;
