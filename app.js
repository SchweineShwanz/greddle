// Greddle v0.1 - timeline, ruler, tracks, transport.
'use strict';
{
const $ = id => document.getElementById(id);
const VERSION = 'v0.1';

// ---------- constants ----------
const RULER_H = 40, R_H = 48;
const COLORS = ['#7fd4e0', '#c3adff', '#ffad73', '#9be39b', '#ff8a80', '#f2c94c'];
const TAP_MOVE = 10, LONG_MS = 500, DOUBLE_MS = 280;

// ---------- project (v0.1: one demo song in memory) ----------
const P = {
  bpm: 96, bpb: 4,
  tracks: [],          // {id, kind:'T', num, name, color, vol, pan, ms:'' | 'm' | 's', clips:[{id, buf, start, len, offset}]}
  bufs: {},            // id -> {buf, peaks, name}
  songStart: 0, marker: 0,
  loop: { on: false, start: 8, end: 24 },
  sel: null,           // {a, b} in beats
  selClip: null,       // {track, clip}
  selTrack: null,
  grid: 'flex',
  nextTrack: 1, nextClip: 1, nextBuf: 1,
};
const spb = () => 60 / P.bpm;

// ---------- view ----------
const V = { ppb: 22, trackH: 56, sx: 0, sy: 0, w: 0, h: 0, dpr: 1 };
const cv = $('cv'), g = cv.getContext('2d');

function resize() {
  const r = cv.getBoundingClientRect();
  V.dpr = window.devicePixelRatio || 1;
  V.w = r.width; V.h = r.height;
  cv.width = Math.round(r.width * V.dpr); cv.height = Math.round(r.height * V.dpr);
  clampScroll(); renderHeads(); draw();
}
const lanesTop = () => RULER_H + R_H;
const lanesH = () => V.h - lanesTop();
const beatToX = b => b * V.ppb - V.sx;
const xToBeat = x => (x + V.sx) / V.ppb;
function contentBeats() { return Math.max(songEnd() + P.bpb * 8, 64); }
function clampScroll() {
  const maxX = Math.max(0, contentBeats() * V.ppb - V.w + 60);
  V.sx = Math.min(Math.max(0, V.sx), maxX);
  const rows = P.tracks.length + 1;
  const maxY = Math.max(0, rows * V.trackH - lanesH() + 70);
  V.sy = Math.min(Math.max(0, V.sy), maxY);
}
function minTrackH() { return 40; }
function maxTrackH() { return Math.max(60, Math.floor((lanesH()) / 2)); } // fully zoomed in: 2 tracks

// grid unit in beats
function gridUnit() {
  if (P.grid !== 'flex') return +P.grid;
  const opts = [P.bpb * 4, P.bpb, 1, 0.5, 0.25];
  let u = opts[0];
  for (const o of opts) if (o * V.ppb >= 26) u = o;
  return u;
}
const snap = b => { const u = gridUnit(); return Math.max(0, Math.round(b / u) * u); };

// ---------- demo audio ----------
function synthDrums(bars) {
  const rate = Engine.rate(), beat = spb(), len = Math.round(bars * P.bpb * beat * rate);
  const buf = Engine.createBuffer(1, len), d = buf.getChannelData(0);
  const hit = (t, fn, dur) => { const s = Math.round(t * rate); for (let i = 0; i < dur * rate && s + i < len; i++) d[s + i] += fn(i / rate); };
  for (let b = 0; b < bars * P.bpb; b++) {
    const t = b * beat;
    if (b % 2 === 0) hit(t, x => Math.sin(2 * Math.PI * (55 + 90 * Math.exp(-x * 30)) * x) * Math.exp(-x * 9) * 0.9, 0.35);
    else hit(t, x => ((Math.random() * 2 - 1) * 0.5 + Math.sin(2 * Math.PI * 190 * x) * 0.3) * Math.exp(-x * 18), 0.2);
    for (const h of [0, 0.5]) hit(t + h * beat, x => (Math.random() * 2 - 1) * 0.18 * Math.exp(-x * 60), 0.05);
  }
  return buf;
}
function synthNotes(notes, wave, amp) { // notes: [[startBeat, lenBeats, [freqs]]], total beats
  const rate = Engine.rate(), beat = spb();
  const total = notes.reduce((m, n) => Math.max(m, n[0] + n[1]), 0);
  const len = Math.round(total * beat * rate);
  const buf = Engine.createBuffer(1, len), d = buf.getChannelData(0);
  for (const [st, ln, fs] of notes) {
    const s = Math.round(st * beat * rate), n = Math.round(ln * beat * rate);
    for (let i = 0; i < n && s + i < len; i++) {
      const x = i / rate, env = Math.min(1, x * 80) * Math.min(1, (n - i) / (rate * 0.05)) * (wave === 'pad' ? 0.8 : Math.exp(-x * 1.5));
      let v = 0;
      for (const f of fs) v += wave === 'pad' ? Math.sin(2 * Math.PI * f * x) + 0.3 * Math.sin(4 * Math.PI * f * x) : Math.sin(2 * Math.PI * f * x) + 0.4 * Math.sin(2 * Math.PI * 2 * f * x);
      d[s + i] += v * env * amp / fs.length;
    }
  }
  return buf;
}
const hz = m => 440 * Math.pow(2, (m - 69) / 12);

function addBuf(buf, name) {
  const id = 'b' + (P.nextBuf++);
  P.bufs[id] = { buf, peaks: makePeaks(buf), name };
  return id;
}
function newTrack(name, color) {
  const t = { id: 't' + Date.now().toString(36) + P.nextTrack, kind: 'T', num: P.nextTrack++, name, color, vol: 1, pan: 0, ms: '', clips: [] };
  P.tracks.push(t);
  return t;
}
function addClip(t, bufId, start, len, offset = 0) {
  const c = { id: P.nextClip++, buf: bufId, start, len, offset };
  t.clips.push(c);
  return c;
}

function buildDemo() {
  Object.assign(P, { tracks: [], bufs: {}, nextTrack: 1, nextClip: 1, nextBuf: 1, songStart: 0, marker: 0, sel: null, selClip: null, selTrack: null });
  P.loop = { on: false, start: 8, end: 24 };
  const drums = addBuf(synthDrums(2), 'drums');
  const bassNotes = [];
  const roots = [45, 41, 48, 43]; // A F C G
  roots.forEach((r, i) => { for (let k = 0; k < 4; k++) bassNotes.push([i * 4 + k, 0.9, [hz(r)]]); });
  const bass = addBuf(synthNotes(bassNotes, 'bass', 0.7), 'bass line');
  const chords = [[57, 60, 64], [53, 57, 60], [55, 60, 64], [55, 59, 62]];
  const keys = addBuf(synthNotes(chords.map((c, i) => [i * 4, 4, c.map(hz)]), 'pad', 0.35), 'keys');
  const t1 = newTrack('drums', COLORS[0]);
  for (let i = 0; i < 8; i++) addClip(t1, drums, i * 8, 8);
  const t2 = newTrack('bass', COLORS[1]);
  for (let i = 0; i < 4; i++) addClip(t2, bass, i * 16, 16);
  const t3 = newTrack('keys', COLORS[2]);
  addClip(t3, keys, 16, 16); addClip(t3, keys, 32, 16);
  P.tracks.forEach(applyTrack);
}

// ---------- peaks for waveforms ----------
const PEAK = 256;
function makePeaks(buf) {
  const n = Math.ceil(buf.length / PEAK), mn = new Float32Array(n), mx = new Float32Array(n);
  const chs = [];
  for (let c = 0; c < Math.min(2, buf.numberOfChannels); c++) chs.push(buf.getChannelData(c));
  for (let i = 0; i < n; i++) {
    let lo = 0, hi = 0;
    const s = i * PEAK, e = Math.min(buf.length, s + PEAK);
    for (const d of chs) for (let j = s; j < e; j += 2) { const v = d[j]; if (v < lo) lo = v; if (v > hi) hi = v; }
    mn[i] = lo; mx[i] = hi;
  }
  return { mn, mx };
}

function songEnd() {
  let e = 0;
  for (const t of P.tracks) for (const c of t.clips) e = Math.max(e, c.start + c.len);
  return e;
}

// ---------- mute / solo / volume ----------
function anySolo() { return P.tracks.some(t => t.ms === 's'); }
function applyTrack(t) {
  const audible = t.ms === 'm' ? false : (anySolo() ? t.ms === 's' : true);
  Engine.setTrack(t.id, audible ? t.vol : 0, t.pan);
}
const applyAll = () => P.tracks.forEach(applyTrack);

// ---------- transport ----------
const T = { playing: false, paused: false, pos: 0, passes: [], sources: [], timers: [] };
function currentBeat() {
  if (!T.playing) return T.pos;
  const heard = Engine.now() - Engine.outLatency();
  let pass = T.passes[0];
  for (const p of T.passes) if (p.time <= heard) pass = p;
  if (!pass) return T.pos;
  return Math.max(pass.from, Math.min(pass.end, pass.from + (heard - pass.time) / spb()));
}
function startPoint() { return P.sel ? P.sel.a : P.marker; }

async function play() {
  await Engine.resume();
  let from = T.paused ? T.pos : startPoint();
  if (P.loop.on && (from < P.loop.start || from >= P.loop.end)) from = P.loop.start;
  if (!P.loop.on && from >= songEnd()) from = P.songStart;
  T.playing = true; T.paused = false;
  T.passes = []; T.sources = []; T.timers = [];
  schedulePass(from, Engine.now() + 0.12);
  wake(true);
  updateBar();
  loop();
}
function schedulePass(from, when) {
  const end = P.loop.on ? P.loop.end : Math.max(songEnd(), from + 0.001);
  const s = spb();
  for (const t of P.tracks) for (const c of t.clips) {
    const a = Math.max(c.start, from), b = Math.min(c.start + c.len, end);
    if (b <= a) continue;
    const info = P.bufs[c.buf];
    const offset = c.offset + (a - c.start) * s;
    const dur = Math.min((b - a) * s, info.buf.duration - offset);
    if (dur <= 0) continue;
    track(Engine.playSlice(info.buf, t.id, when + (a - from) * s, offset, dur));
  }
  for (let k = Math.ceil(from - 1e-9); k < end; k++) track(Engine.click(when + (k - from) * s, k % P.bpb === 0));
  const endTime = when + (end - from) * s;
  T.passes.push({ from, end, time: when });
  if (T.passes.length > 3) T.passes.shift();
  const lead = Math.max(0, (endTime - Engine.now() - 0.6) * 1000);
  T.timers.push(setTimeout(() => {
    if (!T.playing) return;
    if (P.loop.on) schedulePass(P.loop.start, endTime);
    else T.timers.push(setTimeout(() => { if (T.playing) stop(true); }, Math.max(0, (endTime - Engine.now()) * 1000 + 300)));
  }, lead));
}
function track(src) {
  if (!src) return;
  T.sources.push(src);
  src.onended = () => { const i = T.sources.indexOf(src); if (i >= 0) T.sources.splice(i, 1); };
}
function halt() {
  Engine.stopAll(T.sources);
  T.timers.forEach(clearTimeout);
  T.sources = []; T.timers = []; T.passes = [];
  T.playing = false;
}
function pause() { T.pos = currentBeat(); halt(); T.paused = true; wake(false); updateBar(); draw(); }
function stop(atEnd) {
  halt(); T.paused = false;
  T.pos = startPoint();
  wake(false); updateBar(); draw();
}
function restartIfPlaying() {
  if (!T.playing) return;
  const b = currentBeat();
  halt(); T.paused = true; T.pos = b; play();
}
function toSongStart() {
  const wasPlaying = T.playing;
  halt(); T.paused = false;
  P.marker = P.songStart; P.sel = null; T.pos = P.songStart;
  scrollTo(P.songStart);
  if (wasPlaying) play(); else { updateBar(); draw(); }
}
function scrollTo(beat) { V.sx = Math.max(0, beat * V.ppb - 40); clampScroll(); }

let wakeLock = null;
async function wake(on) {
  try {
    if (on && !wakeLock && navigator.wakeLock) wakeLock = await navigator.wakeLock.request('screen');
    if (!on && wakeLock) { await wakeLock.release(); wakeLock = null; }
  } catch (e) {}
}

let clickOn = false;
function updateBar() {
  $('playLabel').textContent = T.playing ? 'Pause' : 'Play';
  $('playIcon').innerHTML = T.playing ? '<rect x="4" y="3" width="3.5" height="12" rx="1"/><rect x="10.5" y="3" width="3.5" height="12" rx="1"/>' : '<path d="M5 3l10 6-10 6z"/>';
  $('bLoop').classList.toggle('on', P.loop.on);
  $('bClick').classList.toggle('on', clickOn);
}

// ---------- drawing ----------
let rafOn = false;
function loop() {
  if (rafOn) return;
  rafOn = true;
  const step = () => {
    if (!T.playing) { rafOn = false; draw(); return; }
    follow();
    draw();
    requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}
let touching = false;
function follow() {
  if (touching) return;
  const x = beatToX(currentBeat());
  if (x > V.w - 50 || x < 0) { V.sx = Math.max(0, currentBeat() * V.ppb - 40); clampScroll(); renderHeads(); }
}

function draw() {
  const W = V.w, H = V.h;
  g.setTransform(V.dpr, 0, 0, V.dpr, 0, 0);
  g.fillStyle = '#17111a'; g.fillRect(0, 0, W, H);
  const b0 = xToBeat(0), b1 = xToBeat(W);
  const unit = gridUnit();
  const top = lanesTop();

  // lanes background + grid
  g.save();
  g.beginPath(); g.rect(0, RULER_H, W, H - RULER_H); g.clip();
  g.fillStyle = 'rgba(255,90,78,.05)'; g.fillRect(0, RULER_H, W, R_H);
  // loop tint
  if (P.loop.on) { g.fillStyle = 'rgba(255,207,90,.05)'; g.fillRect(beatToX(P.loop.start), RULER_H, (P.loop.end - P.loop.start) * V.ppb, H); }
  for (let b = Math.floor(b0 / unit) * unit; b <= b1; b += unit) {
    const x = Math.round(beatToX(b)) + 0.5;
    const bar = Math.abs(b / P.bpb - Math.round(b / P.bpb)) < 1e-6;
    g.strokeStyle = bar ? '#3a2e42' : '#261d2b';
    g.beginPath(); g.moveTo(x, RULER_H); g.lineTo(x, H); g.stroke();
  }
  // lane separators
  g.strokeStyle = '#3b3042';
  g.beginPath(); g.moveTo(0, top - 0.5); g.lineTo(W, top - 0.5); g.stroke();
  g.restore();

  // R lane label (v0.1)
  g.fillStyle = '#8a7e91'; g.font = '12px system-ui, sans-serif'; g.textBaseline = 'middle';
  g.fillText('Recording comes in v0.4', 10, RULER_H + R_H / 2);

  // tracks
  g.save();
  g.beginPath(); g.rect(0, top, W, H - top); g.clip();
  P.tracks.forEach((t, i) => {
    const y = top + i * V.trackH - V.sy;
    if (y > H || y + V.trackH < top) return;
    if (P.selTrack === t) { g.fillStyle = 'rgba(255,255,255,.04)'; g.fillRect(0, y, W, V.trackH); }
    for (const c of t.clips) drawClip(t, c, y);
    g.strokeStyle = '#3b3042'; g.beginPath(); g.moveTo(0, y + V.trackH - 0.5); g.lineTo(W, y + V.trackH - 0.5); g.stroke();
  });
  const ey = top + P.tracks.length * V.trackH - V.sy;
  g.fillStyle = '#8a7e91'; g.font = '12px system-ui, sans-serif';
  g.fillText('Empty track: load a WAV from the Menu and it gets a number', 10, ey + 20);
  g.restore();

  // selection overlay
  if (P.sel) {
    const x1 = beatToX(P.sel.a), x2 = beatToX(P.sel.b);
    g.fillStyle = 'rgba(127,212,224,.10)'; g.fillRect(x1, RULER_H, x2 - x1, H);
    g.strokeStyle = 'rgba(127,212,224,.6)';
    g.beginPath(); g.moveTo(x1 + .5, RULER_H); g.lineTo(x1 + .5, H); g.moveTo(x2 - .5, RULER_H); g.lineTo(x2 - .5, H); g.stroke();
  }

  drawRuler(b0, b1);

  // playhead
  if (T.playing || T.paused) {
    const x = beatToX(currentBeat());
    g.fillStyle = '#f2edf4'; g.fillRect(Math.round(x) - 1, 0, 2, H);
  }
}

function drawClip(t, c, y) {
  const x1 = beatToX(c.start), x2 = beatToX(c.start + c.len);
  if (x2 < 0 || x1 > V.w) return;
  const h = V.trackH, py = y + 5, ph = h - 10;
  const muted = t.ms === 'm' || (anySolo() && t.ms !== 's');
  g.globalAlpha = muted ? 0.4 : 1;
  g.fillStyle = t.color + '2e';
  roundRect(x1 + 1, py, x2 - x1 - 2, ph, 6); g.fill();
  // waveform
  const info = P.bufs[c.buf];
  const pk = info.peaks, rate = info.buf.sampleRate, s = spb();
  const xa = Math.max(x1 + 2, 0), xb = Math.min(x2 - 2, V.w);
  const mid = py + ph / 2 + 6, amp = (ph - 16) / 2;
  g.fillStyle = t.color + 'b0';
  for (let x = Math.floor(xa); x < xb; x++) {
    const bStart = xToBeat(x) - c.start, bEnd = xToBeat(x + 1) - c.start;
    const sa = Math.floor((c.offset + bStart * s) * rate / PEAK), sb = Math.ceil((c.offset + bEnd * s) * rate / PEAK);
    let lo = 0, hi = 0;
    for (let i = Math.max(0, sa); i < Math.min(pk.mn.length, Math.max(sa + 1, sb)); i++) { if (pk.mn[i] < lo) lo = pk.mn[i]; if (pk.mx[i] > hi) hi = pk.mx[i]; }
    const y1 = mid - Math.min(1, hi) * amp, y2 = mid - Math.max(-1, lo) * amp;
    g.fillRect(x, y1, 1, Math.max(1, y2 - y1));
  }
  // outline (selected = white)
  const sel = P.selClip && P.selClip.clip === c;
  g.strokeStyle = sel ? '#ffffff' : t.color; g.lineWidth = sel ? 2 : 1;
  roundRect(x1 + 1.5, py + .5, x2 - x1 - 3, ph - 1, 6); g.stroke(); g.lineWidth = 1;
  if (sel && P.sel) {
    const a = Math.max(P.sel.a, c.start), b = Math.min(P.sel.b, c.start + c.len);
    if (b > a) { g.fillStyle = 'rgba(255,255,255,.14)'; g.fillRect(beatToX(a), py, (b - a) * V.ppb, ph); }
  }
  if (x2 - x1 > 40) {
    g.fillStyle = '#f2edf4'; g.font = '600 11px system-ui, sans-serif'; g.textBaseline = 'top';
    g.save(); g.beginPath(); g.rect(x1, py, x2 - x1 - 4, 16); g.clip();
    g.fillText(info.name, Math.max(x1, 0) + 6, py + 3);
    g.restore();
  }
  g.globalAlpha = 1;
}
function roundRect(x, y, w, h, r) {
  r = Math.min(r, w / 2, h / 2);
  g.beginPath(); g.moveTo(x + r, y); g.arcTo(x + w, y, x + w, y + h, r); g.arcTo(x + w, y + h, x, y + h, r);
  g.arcTo(x, y + h, x, y, r); g.arcTo(x, y, x + w, y, r); g.closePath();
}

function drawRuler(b0, b1) {
  const W = V.w;
  g.fillStyle = '#1d1521'; g.fillRect(0, 0, W, RULER_H);
  // loop region
  const lx1 = beatToX(P.loop.start), lx2 = beatToX(P.loop.end);
  g.fillStyle = P.loop.on ? 'rgba(255,207,90,.16)' : 'rgba(255,207,90,.06)'; g.fillRect(lx1, 0, lx2 - lx1, RULER_H);
  // selection
  if (P.sel) { g.fillStyle = 'rgba(127,212,224,.30)'; g.fillRect(beatToX(P.sel.a), 0, (P.sel.b - P.sel.a) * V.ppb, RULER_H); }
  // bar numbers
  const barPx = P.bpb * V.ppb;
  let every = 1; while (every * barPx < 30) every *= 2;
  g.font = '600 12px system-ui, sans-serif'; g.textBaseline = 'top';
  for (let bar = Math.max(0, Math.floor(b0 / P.bpb)); bar * P.bpb <= b1; bar++) {
    const x = beatToX(bar * P.bpb);
    g.fillStyle = '#4a3d52'; g.fillRect(Math.round(x), 22, 1, 18);
    if (bar % every === 0) { g.fillStyle = '#f2edf4'; g.fillText(String(bar + 1), x + 4, 4); }
  }
  if (V.ppb >= 14) {
    g.fillStyle = '#3b3042';
    for (let b = Math.ceil(b0); b <= b1; b++) if (b % P.bpb) g.fillRect(Math.round(beatToX(b)), 32, 1, 8);
  }
  // loop flags
  const lc = P.loop.on ? '#ffcf5a' : '#8a7442';
  g.fillStyle = lc;
  g.fillRect(lx1, 12, 2, 28); g.fillRect(lx1 + 2, 14, 14, 12);
  g.fillRect(lx2 - 2, 12, 2, 28); g.fillRect(lx2 - 16, 14, 14, 12);
  // song start
  const sx = beatToX(P.songStart);
  g.fillStyle = '#9be39b'; g.fillRect(sx, 0, 2, RULER_H);
  g.font = '700 10px system-ui, sans-serif'; g.fillText('S', sx + 4, 26);
  // play marker
  const mx = beatToX(P.marker);
  g.fillStyle = '#f2edf4';
  g.beginPath(); g.moveTo(mx - 7, RULER_H); g.lineTo(mx + 7, RULER_H); g.lineTo(mx, RULER_H - 10); g.closePath(); g.fill();
  g.strokeStyle = '#3b3042'; g.beginPath(); g.moveTo(0, RULER_H - .5); g.lineTo(W, RULER_H - .5); g.stroke();
}

// ---------- track headers ----------
function renderHeads() {
  const box = $('heads');
  box.innerHTML = '';
  box.style.transform = `translateY(${-V.sy}px)`;
  P.tracks.forEach(t => {
    const row = document.createElement('div');
    row.className = 'head' + (P.selTrack === t ? ' sel' : '');
    row.style.height = V.trackH + 'px';
    const num = document.createElement('button');
    num.className = 'num';
    num.style.color = t.color;
    num.innerHTML = '';
    num.append(t.kind + String(t.num).padStart(2, '0'));
    const sm = document.createElement('small'); sm.textContent = t.name; num.append(sm);
    num.onclick = () => { P.selTrack = P.selTrack === t ? null : t; P.selClip = null; renderHeads(); draw(); };
    const ms = document.createElement('button');
    ms.className = 'ms' + (t.ms ? ' ' + t.ms : '');
    ms.textContent = t.ms === 'm' ? 'M' : t.ms === 's' ? 'S' : '–';
    ms.setAttribute('aria-label', 'Normal, mute or solo');
    ms.onclick = () => { t.ms = t.ms === '' ? 'm' : t.ms === 'm' ? 's' : ''; applyAll(); renderHeads(); draw(); };
    const dd = document.createElement('button');
    dd.className = 'dd'; dd.setAttribute('aria-label', 'Track dropdown');
    dd.innerHTML = '<svg viewBox="0 0 12 12"><path d="M2 4l4 4 4-4"/></svg>';
    dd.onclick = e => openTrackSheet(t, row);
    row.append(num, ms, dd);
    box.append(row);
  });
  const empty = document.createElement('div');
  empty.className = 'head empty'; empty.style.height = V.trackH + 'px';
  empty.innerHTML = '<span class="num">T–<small>empty</small></span>';
  box.append(empty);
}

// ---------- track dropdown ----------
const sheet = $('sheet');
function closeSheet() { sheet.classList.add('hidden'); sheet.innerHTML = ''; }
function openTrackSheet(t, row) {
  sheet.innerHTML = '';
  const h = document.createElement('h3'); h.textContent = `${t.kind}${String(t.num).padStart(2, '0')} · track`; sheet.append(h);
  const slider = (label, min, max, step, val, fmt, on) => {
    const r = document.createElement('label'); r.className = 'row';
    const s = document.createElement('span'); s.textContent = label;
    const inp = document.createElement('input'); inp.type = 'range'; inp.min = min; inp.max = max; inp.step = step; inp.value = val;
    const v = document.createElement('span'); v.className = 'val'; v.textContent = fmt(val);
    inp.oninput = () => { on(+inp.value); v.textContent = fmt(+inp.value); };
    r.append(s, inp, v); sheet.append(r);
  };
  const db = v => v <= 0.001 ? '−∞' : (20 * Math.log10(v)).toFixed(1) + ' dB';
  slider('Volume', 0, 1.5, 0.01, t.vol, db, v => { t.vol = v; applyTrack(t); });
  slider('Pan', -1, 1, 0.05, t.pan, v => Math.abs(v) < 0.025 ? 'C' : (v < 0 ? 'L' : 'R') + Math.round(Math.abs(v) * 100), v => { t.pan = v; applyTrack(t); });
  const nr = document.createElement('label'); nr.className = 'row';
  const ns = document.createElement('span'); ns.textContent = 'Name';
  const ni = document.createElement('input'); ni.type = 'text'; ni.value = t.name; ni.maxLength = 30;
  ni.oninput = () => { t.name = ni.value; renderHeads(); };
  nr.append(ns, ni); sheet.append(nr);
  const cr = document.createElement('div'); cr.className = 'row';
  const cs = document.createElement('span'); cs.textContent = 'Tag'; cr.append(cs);
  const chips = document.createElement('div'); chips.className = 'chips';
  COLORS.forEach(c => {
    const b = document.createElement('button'); b.className = 'chip' + (t.color === c ? ' on' : ''); b.style.background = c;
    b.setAttribute('aria-label', 'Colour ' + c);
    b.onclick = () => { t.color = c; chips.querySelectorAll('.chip').forEach(x => x.classList.toggle('on', x === b)); renderHeads(); draw(); };
    chips.append(b);
  });
  cr.append(chips); sheet.append(cr);
  const br = document.createElement('div'); br.className = 'btnrow';
  const close = document.createElement('button'); close.textContent = 'Close'; close.onclick = () => { closeSheet(); renderHeads(); };
  br.append(close); sheet.append(br);
  const rr = row.getBoundingClientRect();
  sheet.style.left = (rr.right + 4) + 'px';
  sheet.classList.remove('hidden');
  const sh = sheet.getBoundingClientRect().height;
  sheet.style.top = Math.max(4, Math.min(window.innerHeight - sh - 66, rr.top)) + 'px';
}

// ---------- toast ----------
let toastT = 0;
function toast(msg) {
  const el = $('toast'); el.textContent = msg; el.classList.add('on');
  clearTimeout(toastT); toastT = setTimeout(() => el.classList.remove('on'), 2200);
}

// ---------- canvas gestures ----------
const pts = new Map();
let gest = null;      // current gesture
let lastTap = { t: 0, x: 0, y: 0, zone: '' };
let tapTimer = 0;

cv.addEventListener('pointerdown', e => {
  cv.setPointerCapture(e.pointerId);
  closeSheet();
  pts.set(e.pointerId, { x: e.offsetX, y: e.offsetY });
  touching = true;
  if (pts.size === 2) { startPinch(); return; }
  if (pts.size > 2) return;
  const x = e.offsetX, y = e.offsetY;
  if (y < RULER_H) {
    const h = loopHandleAt(x);
    gest = { kind: h ? 'loopdrag' : 'rpending', handle: h, x0: x, y0: y, t0: performance.now(), moved: false };
    if (!h) gest.long = setTimeout(() => { if (gest && gest.kind === 'rpending') { gest.kind = 'done'; P.songStart = snap(xToBeat(x)); toast('Song start set'); draw(); } }, LONG_MS);
  } else {
    gest = { kind: 'tpending', x0: x, y0: y, sx0: V.sx, sy0: V.sy, t0: performance.now() };
    gest.long = setTimeout(() => { if (gest && gest.kind === 'tpending') { gest.kind = 'done'; toast('Long press = mute selection (comes in v0.3)'); } }, LONG_MS);
  }
});

cv.addEventListener('pointermove', e => {
  if (!pts.has(e.pointerId)) return;
  pts.set(e.pointerId, { x: e.offsetX, y: e.offsetY });
  if (gest && gest.kind === 'pinch') { doPinch(); return; }
  if (!gest) return;
  const x = e.offsetX, y = e.offsetY, dx = x - gest.x0, dy = y - gest.y0;
  const far = Math.hypot(dx, dy) > TAP_MOVE;
  if (gest.kind === 'loopdrag') {
    const b = snap(xToBeat(x));
    if (gest.handle === 'start') P.loop.start = Math.min(b, P.loop.end - gridUnit());
    else P.loop.end = Math.max(b, P.loop.start + gridUnit());
    gest.moved = true; draw();
  } else if (gest.kind === 'rpending' && far) {
    clearTimeout(gest.long);
    gest.kind = 'select'; gest.anchor = snap(xToBeat(gest.x0));
  }
  if (gest.kind === 'select') {
    const b = snap(xToBeat(x));
    const a = gest.anchor;
    P.sel = b === a ? null : { a: Math.min(a, b), b: Math.max(a, b) };
    draw();
  }
  if (gest.kind === 'tpending' && far) { clearTimeout(gest.long); gest.kind = 'scroll'; }
  if (gest.kind === 'scroll') {
    V.sx = gest.sx0 - dx; V.sy = gest.sy0 - dy; clampScroll();
    $('heads').style.transform = `translateY(${-V.sy}px)`;
    draw();
  }
});

function endPointer(e) {
  pts.delete(e.pointerId);
  if (pts.size === 0) touching = false;
  if (!gest) return;
  if (gest.kind === 'pinch') { if (pts.size === 0) gest = null; return; }
  clearTimeout(gest.long);
  const x = gest.x0, y = gest.y0;
  if (gest.kind === 'loopdrag') { if (gest.moved) restartIfPlaying(); }
  else if (gest.kind === 'rpending') rulerTap(x);
  else if (gest.kind === 'tpending') trackTap(x, y);
  else if (gest.kind === 'select' && T.playing) { /* keep playing */ }
  gest = null;
}
cv.addEventListener('pointerup', endPointer);
cv.addEventListener('pointercancel', endPointer);

function loopHandleAt(x) {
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
  const b = xToBeat(x);
  const inLoop = b >= P.loop.start && b < P.loop.end;
  clearTimeout(tapTimer);
  if (isDouble('ruler', x, 0) && inLoop) {
    P.sel = { a: P.loop.start, b: P.loop.end }; draw();
    return;
  }
  tapTimer = setTimeout(() => {
    P.marker = snap(b); P.sel = null;
    if (!T.playing) { T.paused = false; T.pos = P.marker; }
    draw();
  }, DOUBLE_MS);
}

function hitClip(x, y) {
  const top = lanesTop();
  if (y < top) return null;
  const i = Math.floor((y - top + V.sy) / V.trackH);
  const t = P.tracks[i];
  if (!t) return null;
  const b = xToBeat(x);
  const c = t.clips.find(c => b >= c.start && b < c.start + c.len);
  return c ? { track: t, clip: c } : { track: t, clip: null };
}

function trackTap(x, y) {
  const h = hitClip(x, y);
  clearTimeout(tapTimer);
  if (h && h.clip && isDouble('clip' + h.clip.id, x, y)) { toast('Double tap = clip menu (comes in v0.3)'); return; }
  tapTimer = setTimeout(() => {
    P.selClip = h && h.clip ? (P.selClip && P.selClip.clip === h.clip ? null : h) : null;
    draw();
  }, h && h.clip ? DOUBLE_MS : 0);
}

// pinch: horizontal finger distance zooms time, vertical distance zooms track height
function startPinch() {
  if (gest && gest.long) clearTimeout(gest.long);
  const [p1, p2] = [...pts.values()];
  gest = { kind: 'pinch', dx0: Math.abs(p1.x - p2.x), dy0: Math.abs(p1.y - p2.y), ppb0: V.ppb, th0: V.trackH,
    beat: xToBeat((p1.x + p2.x) / 2), midx: (p1.x + p2.x) / 2, row: (((p1.y + p2.y) / 2) - lanesTop() + V.sy) / V.trackH, midy: (p1.y + p2.y) / 2 };
}
function doPinch() {
  const [p1, p2] = [...pts.values()];
  if (!p2) return;
  const dx = Math.abs(p1.x - p2.x), dy = Math.abs(p1.y - p2.y);
  if (gest.dx0 > 40) setZoom(gest.ppb0 * dx / gest.dx0, gest.beat, gest.midx);
  if (gest.dy0 > 40) {
    V.trackH = Math.round(Math.min(maxTrackH(), Math.max(minTrackH(), gest.th0 * dy / gest.dy0)));
    V.sy = gest.row * V.trackH - (gest.midy - lanesTop());
    clampScroll(); renderHeads();
  }
  draw();
}
function setZoom(ppb, anchorBeat, anchorX) {
  V.ppb = Math.min(400, Math.max(1.2, ppb));
  V.sx = anchorBeat * V.ppb - anchorX;
  clampScroll();
}

// desktop testing: wheel scrolls, ctrl+wheel zooms
cv.addEventListener('wheel', e => {
  e.preventDefault();
  if (e.ctrlKey) setZoom(V.ppb * Math.exp(-e.deltaY * 0.002), xToBeat(e.offsetX), e.offsetX);
  else { V.sx += e.deltaX || (e.shiftKey ? e.deltaY : 0); if (!e.shiftKey) V.sy += e.deltaY; clampScroll(); renderHeads(); }
  draw();
}, { passive: false });

// ---------- buttons ----------
$('zIn').onclick = () => { setZoom(V.ppb * 1.5, xToBeat(V.w / 2), V.w / 2); draw(); };
$('zOut').onclick = () => { setZoom(V.ppb / 1.5, xToBeat(V.w / 2), V.w / 2); draw(); };
$('hIn').onclick = () => { V.trackH = Math.min(maxTrackH(), Math.round(V.trackH * 1.25)); clampScroll(); renderHeads(); draw(); };
$('hOut').onclick = () => { V.trackH = Math.max(minTrackH(), Math.round(V.trackH / 1.25)); clampScroll(); renderHeads(); draw(); };
$('bPlay').onclick = () => { T.playing ? pause() : play(); };
$('bStop').onclick = () => stop();
$('bStart').onclick = toSongStart;
$('bLoop').onclick = () => { P.loop.on = !P.loop.on; updateBar(); restartIfPlaying(); draw(); };
$('bClick').onclick = () => { clickOn = !clickOn; Engine.setClick(clickOn ? +$('mClickVol').value : 0); updateBar(); };
$('bRec').onclick = () => toast('Recording comes in v0.4');
$('bUndo').onclick = $('bRedo').onclick = () => toast('Undo and redo come in v0.3');
$('rDrop').onclick = $('rNum').onclick = () => toast('The recording track comes in v0.4');
$('bMenu').onclick = () => { closeSheet(); $('menu').classList.remove('hidden'); };
$('mClose').onclick = () => $('menu').classList.add('hidden');
$('mGrid').onchange = e => { P.grid = e.target.value; draw(); };
$('mMaster').oninput = e => Engine.setMaster(+e.target.value);
$('mClickVol').oninput = e => { if (clickOn) Engine.setClick(+e.target.value); };
$('mReset').onclick = () => { halt(); T.paused = false; T.pos = 0; buildDemo(); V.sx = 0; V.sy = 0; renderHeads(); updateBar(); draw(); $('menu').classList.add('hidden'); toast('Demo song reset'); };
$('mLoad').onclick = () => $('fileIn').click();
$('fileIn').onchange = async e => {
  const f = e.target.files[0]; e.target.value = '';
  if (!f) return;
  try {
    toast('Loading ' + f.name + '…');
    const buf = await Engine.decode(await f.arrayBuffer());
    const id = addBuf(buf, f.name.replace(/\.[^.]+$/, ''));
    const beats = Math.max(1, Math.round(buf.duration / spb()));
    const t = newTrack(P.bufs[id].name, COLORS[(P.nextTrack - 1) % COLORS.length]);
    addClip(t, id, P.marker, beats);
    applyTrack(t);
    $('menu').classList.add('hidden');
    renderHeads(); restartIfPlaying(); draw();
    toast(`Placed on T${String(t.num).padStart(2, '0')} at bar ${Math.floor(P.marker / P.bpb) + 1}`);
  } catch (err) { toast('Could not read that file: ' + err.message); }
};

document.addEventListener('keydown', e => {
  if (e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT') return;
  if (e.code === 'Space') { e.preventDefault(); T.playing ? pause() : play(); }
});
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && T.playing) wake(true); });
window.addEventListener('resize', resize);

// ---------- start ----------
Engine.init();
buildDemo();
updateBar();
resize();
Engine.setClick(0);

if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(() => {});
window.Greddle = { P, V, T }; // for debugging
}
