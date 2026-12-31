// Greddle advanced import: fit a selection of the original onto bars, then Warp (Varispeed) on import.
'use strict';
const AdvImport = (() => {
  const $ = id => document.getElementById(id);
  const el = (...a) => App.el(...a);
  let S = null, cv = null, g = null, W = 0, H = 0, dpr = 1;
  const RH = 58;
  const ICON = {
    loop: '<svg viewBox="0 0 20 18"><path d="M4 3l9 6-9 6z"/><path d="M15 5a5 5 0 0 1 0 8" fill="none" stroke="currentColor" stroke-width="1.6"/></svg>',
    stop: '<svg viewBox="0 0 18 18"><rect x="4" y="4" width="10" height="10" rx="1.5"/></svg>',
    met: '<svg viewBox="0 0 18 18" class="line"><path d="M6 16h6L10 3H8zM9 11l5-6"/></svg>',
  };

  // ---------- state ----------
  const P = () => App.P;
  const beatsN = () => S.N;
  const origBpm = () => S.N * 60 / (S.b - S.a);
  const speed = () => P().bpm / origBpm();
  function reset() {
    S.buf = S.orig; S.peaks = S.origPeaks; // undoes Trim too
    const dur = S.buf.duration, spb = 60 / P().bpm, I = S.init;
    Object.assign(S, { a: I ? I.a : 0, b: I ? I.b : dur, N: I ? I.N : Math.max(1, Math.round(dur / spb)), chan: S.buf.numberOfChannels > 1 ? 'Stereo' : 'Mono', preview: false, mode: 'Varispeed', semis: 0, prev: null, view: { t0: -dur * 0.04, span: dur * 1.12 } });
    S.unit = S.N % P().bpb === 0 ? 'bars' : 'beats';
  }

  async function open(file) {
    if (!(await App.longOk([file]))) return;
    App.busy(true, 'Reading ' + file.name + '…');
    let buf;
    try { await Engine.resume(); buf = await Engine.decode(await file.arrayBuffer()); }
    catch (e) { App.busy(false); App.toast('Could not read ' + file.name + ': ' + e.message); return; }
    App.busy(false);
    start({ buf, name: file.name.replace(/\.[^.]+$/, '') });
  }
  // Align: the same fitting screen for a clip that is already in the song
  function openClip(buf, name, init, title, onApply) { start({ buf, name, init, title, onApply }); }
  // Place advanced… from the Imports list: the stored original, no new copy of it is made
  async function openStored(imp) {
    const f = App.files.get(imp.file); if (!f) { App.toast('That file is missing'); return; }
    App.busy(true, 'Reading ' + imp.name + '…');
    let buf;
    try { await Engine.resume(); buf = await Media.readRange(f, 0, f.length); }
    catch (e) { App.busy(false); App.toast('Could not read ' + imp.name + ': ' + e.message); return; }
    App.busy(false);
    start({ buf, name: imp.name, imp });
  }
  function start(o) {
    if (typeof Rec !== 'undefined' && Rec.live && Rec.live()) { App.toast('Stop recording first'); return; }
    S = { buf: o.buf, orig: o.buf, name: o.name, init: o.init || null, title: o.title, onApply: o.onApply || null, imp: o.imp || null, click: false, player: null };
    S.origPeaks = makePeaks(o.buf);
    // normalizing: once when it opens, if that import (or, from the menu, the Settings default) has it on; after that by hand
    S.gain = 1;
    if (!o.onApply) { const on = o.imp ? !!o.imp.normOn : !!App.setting('normImp'); if (on) S.gain = Media.normGainOfBuffer(o.buf, App.setting('ignorePeak')); }
    reset();
    build();
    $('imp').classList.remove('hidden');
    requestAnimationFrame(() => { resize(); });
  }
  function close() { stopPlay(); $('imp').classList.add('hidden'); $('imp').innerHTML = ''; S = null; }

  function makePeaks(buf) {
    const step = 256, n = Math.ceil(buf.length / step), mn = new Float32Array(n), mx = new Float32Array(n);
    const chs = []; for (let c = 0; c < Math.min(2, buf.numberOfChannels); c++) chs.push(buf.getChannelData(c));
    for (let i = 0; i < n; i++) { let lo = 0, hi = 0; for (const d of chs) for (let j = i * step, e = Math.min(d.length, j + step); j < e; j += 2) { const v = d[j]; if (v < lo) lo = v; if (v > hi) hi = v; } mn[i] = lo; mx[i] = hi; }
    return { mn, mx, step };
  }

  // ---------- screen ----------
  function btn(html, cls, label, on) { const b = el('button', { class: 'ib ' + (cls || ''), html }); if (label) b.setAttribute('aria-label', label); if (on) b.onclick = on; return b; }
  function seg(opts, cur, cls, on) {
    const s = el('div', { class: 'seg ' + (cls || '') });
    opts.forEach(o => { const b = el('button', { class: o === cur ? 'on' : '', text: o }); b.onclick = () => on(o); s.append(b); });
    return s;
  }
  function repeatBtn(txt, label, fn) {
    const b = el('button', { class: 'ib sq', text: txt, 'aria-label': label });
    let t1 = 0, t2 = 0;
    const stopR = () => { clearTimeout(t1); clearInterval(t2); };
    b.addEventListener('pointerdown', e => { e.preventDefault(); fn(); t1 = setTimeout(() => { t2 = setInterval(fn, 60); }, 400); });
    ['pointerup', 'pointerleave', 'pointercancel'].forEach(ev => b.addEventListener(ev, stopR));
    window.addEventListener('pointerup', stopR);
    return b;
  }
  function build() {
    const box = $('imp'); box.innerHTML = '';
    const top = el('div', { class: 'mtop' });
    const back = el('button', { class: 'back', text: '‹', 'aria-label': 'Back' }); back.onclick = close;
    const rst = el('button', { class: 'c', text: 'Reset' });
    rst.onclick = () => App.confirmDialog('Reset this import?', 'Trim, selection, length, original tempo and channel choice go back to how they were when you opened the file.', 'Reset', () => { stopPlay(); reset(); refresh(); });
    const atM = el('button', { class: 'c danger', text: S.onApply ? 'Apply' : S.imp ? 'Place at marker' : 'Import at marker' }); atM.onclick = () => doImport(S.onApply ? 'apply' : 'marker');
    if (S.onApply) atM.style.cssText = 'background:#c3adff!important;color:#1a1030!important';
    const atS = el('button', { class: 'c', text: S.imp ? 'Place at start' : 'Import at start' }); atS.onclick = () => doImport('start');
    const trim = el('button', { class: 'c', text: 'Trim ▾' }); trim.onclick = () => miniMenu(trim, [['Trim silence at start', () => trimSilence(true, false)], ['Trim silence at end', () => trimSilence(false, true)], ['Trim both', () => trimSilence(true, true)]]);
    top.append(back, el('h1', { text: S.title || `Import · ${S.name} · ${(S.buf.sampleRate / 1000).toFixed(1).replace('.0', '')} kHz` }), trim, rst, atM);
    if (!S.onApply) top.append(atS);
    const area = el('div', { class: 'icv' }); cv = el('canvas'); area.append(cv); g = cv.getContext('2d');
    // row 1: selection
    const r1 = el('div', { class: 'irow' });
    S.playBtn = btn(ICON.loop, '', 'Play the selection as a loop', togglePlay);
    S.metBtn = btn(ICON.met, '', 'Metronome on or off', () => { S.click = !S.click; S.metBtn.classList.toggle('on2', S.click); if (S.player) S.player.clickGain.gain.value = S.click ? 0.7 : 0; });
    S.lenBtn = el('button', { class: 'ib' }); S.lenBtn.onclick = lengthDialog;
    S.bpmIn = el('input', { type: 'number', class: 'bpm', step: '0.1', inputmode: 'decimal', 'aria-label': 'Original tempo in BPM' });
    S.bpmIn.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); S.bpmIn.blur(); } });
    S.bpmIn.addEventListener('focus', () => setTimeout(() => S.bpmIn.select(), 0));
    S.bpmIn.onchange = () => { const v = +S.bpmIn.value; if (v >= 20 && v <= 400) { S.b = S.a + S.N * 60 / v; changed(); } else refresh(); };
    const nud = d => () => { S.a += d; S.b += d; changed(); };
    const nudE = d => () => { if (S.b + d > S.a + 0.02) { S.b += d; changed(); } };
    r1.append(S.playBtn, S.metBtn, S.lenBtn, el('span', { class: 'lab', text: 'Original' }), S.bpmIn, el('span', { class: 'lab', text: 'BPM' }), el('span', { style: 'flex:1' }),
      (() => { const b = el('button', { class: 'ib', text: 'Align ▾' }); b.onclick = () => miniMenu(b, [['Align start to the first sound', alignStart], ['Align end to the last sound', alignEnd]]); return b; })(),
      el('span', { class: 'lab', text: 'Start' }), repeatBtn('◀', 'Start earlier', nud(-0.003)), repeatBtn('▶', 'Start later', nud(0.003)),
      el('span', { class: 'lab', text: 'End' }), repeatBtn('◀', 'End earlier', nudE(-0.003)), repeatBtn('▶', 'End later', nudE(0.003)));
    // row 2: warp
    const r2 = el('div', { class: 'irow w' });
    S.warpSeg = el('span'); S.pitch = el('div', { class: 'pitch' }); S.info = el('span', { class: 'info' }); S.chanSeg = el('span');
    S.prevBtn = el('button', { class: 'ib pv', text: 'Preview' });
    S.prevBtn.onclick = () => { S.preview = !S.preview; refresh(); if (S.player) startPlay(); };
    const extra = [];
    if (!S.onApply) {
      S.gainLbl = el('span', { class: 'gl', text: 'clip vol ' + App.dbFmt(S.gain) });
      const nb = el('button', { class: 'ib normb', text: 'Normalize' });
      nb.onclick = () => {
        S.gain = Media.normGainOfBuffer(selectionBuffer(), App.setting('ignorePeak'));
        S.gainLbl.textContent = 'clip vol ' + App.dbFmt(S.gain);
        if (S.player) S.player.out.gain.value = S.gain;
        App.toast(`Normalized: clip vol ${App.dbFmt(S.gain)}`);
      };
      extra.push(nb, S.gainLbl);
    }
    r2.append(el('span', { style: 'font-size:12px;font-weight:700;color:#c3adff', text: 'Warp' }), S.warpSeg, S.pitch, S.prevBtn, ...extra, S.info, S.chanSeg);
    box.append(top, area, r1, r2);
    attachGestures();
    refresh();
  }
  function refresh() {
    if (!S) return;
    const per = S.unit === 'bars' ? P().bpb : 1;
    S.lenBtn.textContent = `Length ${S.unit === 'bars' ? S.N / P().bpb : S.N} ${S.unit === 'bars' ? (S.N / P().bpb === 1 ? 'bar' : 'bars') : (S.N === 1 ? 'beat' : 'beats')} ▾`;
    if (document.activeElement !== S.bpmIn) S.bpmIn.value = origBpm().toFixed(1);
    S.warpSeg.innerHTML = ''; S.warpSeg.append(seg(['Varispeed', 'Stretch'], S.mode, 'w', o => { if (o !== S.mode) { S.mode = o; S.prev = null; changed(); } }));
    const sp = speed(), st = 12 * Math.log2(sp);
    if (S.mode === 'Stretch' && S.pitchBuilt === 'Stretch') { S.pitchVal.textContent = fmtPitch(S.semis); }
    else { S.pitch.innerHTML = ''; S.pitchBuilt = S.mode; }
    if (S.mode === 'Varispeed') {
      S.pitch.innerHTML = `<span style="font-size:12px">Pitch</span><svg width="14" height="14" viewBox="0 0 16 16"><path d="M6.5 9.5l3-3M5 11a2.5 2.5 0 0 1 0-3.5L6.5 6M11 5a2.5 2.5 0 0 1 0 3.5L9.5 10" fill="none" stroke="currentColor" stroke-width="1.5"/></svg><b>${st >= 0 ? '+' : '−'}${Math.abs(st).toFixed(1)} st</b>`;
    } else if (!S.pitch.childElementCount) {
      const v = el('button', { class: 'ib', style: 'border-color:#c3adff;font-weight:700', text: fmtPitch(S.semis) }); v.onclick = pitchDialog; S.pitchVal = v;
      S.pitch.append(el('span', { style: 'font-size:12px;color:#ab9fb2', text: 'Pitch' }), repeatBtn('−', 'Pitch down a semitone', () => { S.semis = Math.max(-24, Math.round(S.semis) - 1); S.prev = null; changed(); }), v, repeatBtn('+', 'Pitch up a semitone', () => { S.semis = Math.min(24, Math.round(S.semis) + 1); S.prev = null; changed(); }));
    }
    S.prevBtn.classList.toggle('on2', S.preview); S.prevBtn.textContent = S.preview ? 'Preview on' : 'Preview';
    const pct = (sp - 1) * 100;
    S.info.textContent = S.rendering ? 'Rendering preview…' : Math.abs(pct) < 0.05 ? `same tempo as the project (${P().bpm} BPM)` : `${pct > 0 ? '+' : '−'}${Math.abs(pct).toFixed(1)}% → ${P().bpm} BPM`;
    const chans = S.buf.numberOfChannels > 1 ? ['Stereo', 'Mono', 'L', 'R'] : ['Mono'];
    S.chanSeg.innerHTML = ''; S.chanSeg.append(seg(chans, S.chan, '', o => { S.chan = o; refresh(); if (S.player) startPlay(); }));
    S.metBtn.classList.toggle('on2', S.click);
    draw();
  }
  let restartT = 0;
  function changed() { S.prev = null; refresh(); if (S.player) { clearTimeout(restartT); restartT = setTimeout(startPlay, S.mode === 'Stretch' && S.preview ? 500 : 150); } }
  function lengthDialog() {
    App.dialog((d, closeD) => {
      let unit = S.unit, num = unit === 'bars' ? Math.max(1, Math.round(S.N / P().bpb)) : S.N;
      const val = el('input', { type: 'number', inputmode: 'numeric', min: '1', step: '1', style: 'width:90px;text-align:center;font-size:20px;font-weight:700' });
      val.addEventListener('focus', () => setTimeout(() => val.select(), 0));
      val.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); val.blur(); } });
      val.oninput = () => { const v = Math.round(+val.value); if (v >= 1) num = v; };
      const paint = () => { val.value = String(num); };
      const step = dlt => { num = Math.max(1, Math.round(num) + dlt); paint(); };
      const mk = (t, f) => { const b = el('button', { class: 'c', style: 'width:52px;font-size:18px', text: t }); b.onclick = f; return b; };
      const segU = el('div', { class: 'btnrow' });
      const paintU = () => { segU.innerHTML = ''; ['bars', 'beats'].forEach(u => { const b = el('button', { class: u === unit ? 'primary' : '', text: u }); b.onclick = () => { if (u !== unit) { num = u === 'beats' ? num * P().bpb : Math.max(1, Math.round(num / P().bpb)); unit = u; } paintU(); paint(); }; segU.append(b); }); };
      paint(); paintU();
      const ok = el('button', { class: 'primary', text: 'Set length' });
      ok.onclick = () => { const N = Math.max(1, Math.round(unit === 'bars' ? num * P().bpb : num)); S.N = N; S.unit = unit; closeD(); changed(); };
      const c = el('button', { text: 'Cancel' }); c.onclick = closeD;
      d.append(el('h3', { text: 'The selection is…' }), el('div', { style: 'display:flex;align-items:center;gap:10px;justify-content:center' }, mk('−', () => step(-1)), val, mk('+', () => step(1))), segU,
        el('p', { class: 'note', text: 'The original tempo follows from this and the selection’s length.' }), el('div', { class: 'btnrow' }, c, ok));
    });
  }
  const fmtPitch = v => { const st = Math.trunc(v), ct = Math.round((v - st) * 100); return `${v < 0 ? '−' : '+'}${Math.abs(st)} st ${Math.abs(ct)} ct`; };
  function pitchDialog() {
    App.dialog((d, closeD) => {
      let st = Math.trunc(S.semis), ct = Math.round((S.semis - st) * 100);
      const box = (label, get, set, min, max) => {
        const inp = el('input', { type: 'number', inputmode: 'numeric', style: 'width:80px;text-align:center;font-size:18px;font-weight:700' });
        const paint = () => { inp.value = String(get()); };
        inp.addEventListener('focus', () => setTimeout(() => inp.select(), 0));
        inp.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); inp.blur(); } });
        inp.onchange = () => { set(Math.max(min, Math.min(max, Math.round(+inp.value || 0)))); paint(); };
        const r = (t, dl) => { const b = repeatBtn(t, label + (dl > 0 ? ' up' : ' down'), () => { set(Math.max(min, Math.min(max, get() + dl))); paint(); }); b.style.width = '48px'; return b; };
        paint();
        return el('div', { style: 'display:flex;align-items:center;gap:8px' }, el('span', { style: 'width:90px', text: label }), r('−', -1), inp, r('+', 1));
      };
      const ok = el('button', { class: 'primary', text: 'Set pitch' });
      ok.onclick = () => { S.semis = st + ct / 100; closeD(); changed(); };
      const z = el('button', { text: 'Reset to 0' }); z.onclick = () => { S.semis = 0; closeD(); changed(); };
      const c = el('button', { text: 'Cancel' }); c.onclick = closeD;
      d.append(el('h3', { text: 'Pitch (Stretch keeps the length)' }), box('Semitones', () => st, v => { st = v; }, -24, 24), box('Cents', () => ct, v => { ct = v; }, -99, 99), el('div', { class: 'btnrow' }, c, z, ok));
    });
  }
  function miniMenu(anchor, items) {
    App.dialog((d, closeD) => {
      items.forEach(([t, f]) => { const b = el('button', { text: t }); b.onclick = () => { closeD(); f(); }; d.append(b); });
      const c = el('button', { text: 'Cancel' }); c.onclick = closeD; d.append(c);
    });
  }
  // first and last moment with sound (above about -40 dB)
  function soundBounds() {
    const thr = 0.01, pk = S.peaks;
    let i0 = 0; while (i0 < pk.mn.length && Math.max(pk.mx[i0], -pk.mn[i0]) < thr) i0++;
    let i1 = pk.mn.length - 1; while (i1 > i0 && Math.max(pk.mx[i1], -pk.mn[i1]) < thr) i1--;
    if (i0 >= pk.mn.length) return null;
    const rate = S.buf.sampleRate, chs = []; for (let c = 0; c < Math.min(2, S.buf.numberOfChannels); c++) chs.push(S.buf.getChannelData(c));
    let s0 = i0 * pk.step; while (s0 < S.buf.length && !chs.some(d => Math.abs(d[s0]) >= thr)) s0++;
    let s1 = Math.min(S.buf.length - 1, (i1 + 1) * pk.step); while (s1 > s0 && !chs.some(d => Math.abs(d[s1]) >= thr)) s1--;
    return { t0: s0 / rate, t1: (s1 + 1) / rate };
  }
  function alignStart() { const b = soundBounds(); if (!b) { App.toast('No sound found'); return; } const len = S.b - S.a; S.a = b.t0; S.b = b.t0 + len; changed(); }
  function alignEnd() { const b = soundBounds(); if (!b) { App.toast('No sound found'); return; } if (b.t1 <= S.a + 0.02) { App.toast('The last sound is before the start marker'); return; } S.b = b.t1; changed(); }
  // cut silence off the clip itself; the markers stay on the same sound
  function trimSilence(start, end) {
    const b = soundBounds(); if (!b) { App.toast('No sound found'); return; }
    const rate = S.buf.sampleRate, from = start ? Math.max(0, Math.floor(b.t0 * rate) - Math.round(rate * 0.005)) : 0;
    const to = end ? Math.min(S.buf.length, Math.ceil(b.t1 * rate) + Math.round(rate * 0.005)) : S.buf.length;
    if (to - from >= S.buf.length) { App.toast('There is no silence to trim'); return; }
    const nb = Engine.createBuffer(S.buf.numberOfChannels, to - from);
    for (let c = 0; c < S.buf.numberOfChannels; c++) nb.getChannelData(c).set(S.buf.getChannelData(c).subarray(from, to));
    const shift = from / rate;
    S.buf = nb; S.peaks = makePeaks(nb); S.a -= shift; S.b -= shift; S.view.t0 -= shift;
    App.toast('Silence trimmed'); changed();
  }

  // ---------- drawing ----------
  function resize() {
    if (!cv) return;
    const r = cv.getBoundingClientRect(); dpr = window.devicePixelRatio || 1; W = r.width; H = r.height;
    cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr); draw();
  }
  const tx = t => (t - S.view.t0) / S.view.span * W;
  const xt = x => S.view.t0 + x / W * S.view.span;
  function draw() {
    if (!S || !g) return;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.fillStyle = '#140e17'; g.fillRect(0, 0, W, H);
    const dur = S.buf.duration, xa = tx(S.a), xb = tx(S.b), beatLen = (S.b - S.a) / S.N, bpb = P().bpb;
    // ruler
    g.fillStyle = '#1d1521'; g.fillRect(0, 0, W, RH);
    g.fillStyle = 'rgba(127,212,224,.18)'; g.fillRect(xa, 0, xb - xa, RH);
    const k0 = Math.floor((S.view.t0 - S.a) / beatLen), k1 = Math.ceil((S.view.t0 + S.view.span - S.a) / beatLen);
    const showBeats = beatLen / S.view.span * W > 6;
    g.font = '700 15px system-ui, sans-serif'; g.textBaseline = 'top';
    for (let k = k0; k <= k1 && k - k0 < 4000; k++) {
      const bar = ((k % bpb) + bpb) % bpb === 0;
      if (!bar && !showBeats) continue;
      const x = Math.round(tx(S.a + k * beatLen)) + .5;
      g.strokeStyle = bar ? '#5a4b63' : '#2c2232'; g.beginPath(); g.moveTo(x, RH); g.lineTo(x, H); g.stroke();
      if (bar && k >= 0 && k < S.N) { g.fillStyle = '#f2edf4'; g.fillText(String(k / bpb + 1), x + 5, 8); }
      else if (bar) { g.fillStyle = '#6f6377'; g.fillText(String(Math.floor(k / bpb) + 1), x + 5, 8); }
    }
    g.fillStyle = '#ab9fb2'; g.font = '11px system-ui, sans-serif'; g.textBaseline = 'middle';
    g.fillText('⌕ ⇔  swipe = move view · pinch = zoom', 8, RH - 11);
    g.strokeStyle = '#3b3042'; g.beginPath(); g.moveTo(0, RH - .5); g.lineTo(W, RH - .5); g.stroke();
    // waveform of the file
    const wy = RH + 12, wh = H - RH - 26, mid = wy + wh / 2, amp = wh / 2 - 4;
    const fx1 = tx(0), fx2 = tx(dur);
    g.fillStyle = 'rgba(127,212,224,.14)'; g.fillRect(fx1, wy, fx2 - fx1, wh);
    g.strokeStyle = '#7fd4e0'; g.strokeRect(fx1 + .5, wy + .5, fx2 - fx1 - 1, wh - 1);
    g.fillStyle = '#7fd4e0b0';
    const pk = S.peaks, rate = S.buf.sampleRate;
    for (let x = Math.max(0, Math.floor(fx1)); x < Math.min(W, fx2); x++) {
      const i0 = Math.floor(xt(x) * rate / pk.step), i1 = Math.ceil(xt(x + 1) * rate / pk.step);
      let lo = 0, hi = 0;
      for (let i = Math.max(0, i0); i < Math.min(pk.mn.length, Math.max(i0 + 1, i1)); i++) { if (pk.mn[i] < lo) lo = pk.mn[i]; if (pk.mx[i] > hi) hi = pk.mx[i]; }
      g.fillRect(x, mid - Math.min(1, hi) * amp, 1, Math.max(1, (hi - lo) * amp));
    }
    // dim outside the selection
    g.fillStyle = 'rgba(20,14,23,.72)'; g.fillRect(0, RH, xa, H - RH); g.fillRect(xb, RH, W - xb, H - RH);
    // silence where the selection runs past the file
    g.setLineDash([4, 4]); g.strokeStyle = '#6f6377';
    g.fillStyle = '#ab9fb2'; g.font = '11px system-ui, sans-serif'; g.textAlign = 'center';
    if (S.a < 0) { const x2 = Math.min(xb, fx1); g.strokeRect(xa + .5, wy + .5, x2 - xa, wh - 1); if (x2 - xa > 50) g.fillText('silence', (xa + x2) / 2, mid); }
    if (S.b > dur) { const x1 = Math.max(xa, fx2); g.strokeRect(x1 + .5, wy + .5, xb - x1, wh - 1); if (xb - x1 > 50) g.fillText('silence', (x1 + xb) / 2, mid); }
    g.setLineDash([]); g.textAlign = 'start';
    // markers and move handle
    g.fillStyle = '#f2edf4';
    g.fillRect(Math.round(xa) - 1, RH, 2, H - RH); g.fillRect(Math.round(xb) - 1, RH, 2, H - RH);
    rr(xa - 1, H - 22, 14, 16, 3); g.fill(); rr(xb - 13, H - 22, 14, 16, 3); g.fill();
    const hx = (xa + xb) / 2;
    rr(hx - 44, RH + 4, 88, 26, 13); g.fill();
    g.fillStyle = '#17111a'; g.font = '700 12px system-ui, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillText('⇔ move', hx, RH + 17); g.textAlign = 'start';
    // play position
    if (S.player) {
      const p = S.player, ctx = Engine.context();
      const el2 = ((ctx.currentTime - p.t0) * p.rate) % (S.b - S.a);
      if (el2 >= 0) { const x = tx(S.a + el2); g.fillStyle = '#f2edf4'; g.fillRect(x - 1, RH, 2, H - RH); }
    }
  }
  function rr(x, y, w, h, r) { g.beginPath(); g.moveTo(x + r, y); g.arcTo(x + w, y, x + w, y + h, r); g.arcTo(x + w, y + h, x, y + h, r); g.arcTo(x, y + h, x, y, r); g.arcTo(x, y, x + w, y, r); g.closePath(); }

  // ---------- gestures ----------
  function attachGestures() {
    const pts = new Map(); let gs = null;
    cv.addEventListener('pointerdown', e => {
      cv.setPointerCapture(e.pointerId);
      pts.set(e.pointerId, { x: e.offsetX, y: e.offsetY });
      if (pts.size === 2) {
        const [p1, p2] = [...pts.values()];
        gs = { k: 'pinch', d0: Math.abs(p1.x - p2.x) || 1, span0: S.view.span, t: xt((p1.x + p2.x) / 2), mx: (p1.x + p2.x) / 2 };
        return;
      }
      const x = e.offsetX, y = e.offsetY;
      if (y < RH) { gs = { k: 'pan', x0: x, t00: S.view.t0 }; return; }
      const hx = (tx(S.a) + tx(S.b)) / 2;
      if (Math.abs(x - hx) < 50 && y < RH + 36) { gs = { k: 'move', x0: x, a0: S.a, b0: S.b }; return; }
      const da = Math.abs(x - tx(S.a)), db = Math.abs(x - tx(S.b));
      gs = da <= db ? { k: 'a', off: S.a - xt(x) } : { k: 'b', off: S.b - xt(x) };
    });
    cv.addEventListener('pointermove', e => {
      if (!pts.has(e.pointerId) || !gs) return;
      pts.set(e.pointerId, { x: e.offsetX, y: e.offsetY });
      const x = e.offsetX;
      if (gs.k === 'pinch') {
        const [p1, p2] = [...pts.values()]; if (!p2) return;
        const d = Math.abs(p1.x - p2.x) || 1;
        S.view.span = Math.min(Math.max(0.02, gs.span0 * gs.d0 / d), Math.max(S.buf.duration * 4, 10));
        S.view.t0 = gs.t - gs.mx / W * S.view.span; draw(); return;
      }
      if (gs.k === 'pan') { S.view.t0 = gs.t00 - (x - gs.x0) / W * S.view.span; draw(); return; }
      if (gs.k === 'move') { const dt = (x - gs.x0) / W * S.view.span; S.a = gs.a0 + dt; S.b = gs.b0 + dt; changed(); return; }
      if (gs.k === 'a') { S.a = Math.min(xt(x) + gs.off, S.b - 0.02); changed(); return; }
      if (gs.k === 'b') { S.b = Math.max(xt(x) + gs.off, S.a + 0.02); changed(); return; }
    });
    const end = e => { pts.delete(e.pointerId); if (gs && gs.k === 'pinch' && pts.size) return; gs = null; };
    cv.addEventListener('pointerup', end); cv.addEventListener('pointercancel', end);
    window.addEventListener('resize', () => { if (S) resize(); });
  }

  // ---------- audio: the selection with silence where it runs past the file ----------
  function selectionBuffer() {
    const rate = S.buf.sampleRate, frames = Math.max(1, Math.round((S.b - S.a) * rate)), start = Math.round(S.a * rate);
    const src = []; for (let c = 0; c < Math.min(2, S.buf.numberOfChannels); c++) src.push(S.buf.getChannelData(c));
    const outCh = S.chan === 'Stereo' ? src.length : 1;
    const out = Engine.createBuffer(outCh, frames);
    const i0 = Math.max(0, -start), i1 = Math.min(frames, S.buf.length - start);
    for (let c = 0; c < outCh; c++) {
      const o = out.getChannelData(c);
      for (let i = i0; i < i1; i++) {
        const j = start + i;
        o[i] = S.chan === 'Stereo' ? src[c][j] : S.chan === 'L' ? src[0][j] : S.chan === 'R' ? src[src.length - 1][j] : (src[0][j] + src[src.length - 1][j]) / 2;
      }
    }
    return out;
  }
  function clickBuffer(frames, rate) {
    const b = Engine.createBuffer(1, frames), d = b.getChannelData(0), beat = frames / S.N, bpb = P().bpb;
    for (let k = 0; k < S.N; k++) {
      const s = Math.round(k * beat), f = k % bpb === 0 ? 1600 : 1050;
      for (let i = 0; i < rate * 0.03 && s + i < frames; i++) d[s + i] += Math.sin(2 * Math.PI * f * i / rate) * Math.exp(-i / (rate * 0.006)) * (k % bpb === 0 ? 0.8 : 0.5);
    }
    return b;
  }
  let tok = 0;
  const live = new Set(); // every looping preview started, so none can be left playing
  async function startPlay() {
    if (!S) return;
    stopPlay(true);
    const my = ++tok;
    await Engine.resume();
    const ctx = Engine.context();
    let buf = selectionBuffer(), rate = S.preview ? speed() : 1;
    if (S.preview && S.mode === 'Stretch') {
      if (!S.prev) {
        S.rendering = true; refresh();
        const outFrames = Math.round(buf.length / speed());
        try { S.prev = await Engine.renderStretch(buf, speed(), S.semis, outFrames); } catch (e) { App.toast('Preview failed: ' + e.message); }
        S.rendering = false; refresh();
        if (!S || !S.prev) return;
      }
      buf = S.prev; rate = 1;
    }
    if (!S || my !== tok) return; // stopped, closed or started again meanwhile
    const out = ctx.createGain(); out.gain.value = S.gain || 1; out.connect(ctx.destination);
    const clickGain = ctx.createGain(); clickGain.gain.value = S.click ? 0.7 : 0; clickGain.connect(out);
    const s1 = ctx.createBufferSource(); s1.buffer = buf; s1.loop = true; s1.playbackRate.value = rate; s1.connect(out);
    const s2 = ctx.createBufferSource(); s2.buffer = clickBuffer(buf.length, buf.sampleRate); s2.loop = true; s2.playbackRate.value = rate; s2.connect(clickGain);
    const t0 = ctx.currentTime + 0.08;
    s1.start(t0); s2.start(t0); live.add(s1); live.add(s2);
    S.player = { s1, s2, out, clickGain, t0, rate };
    S.playBtn.innerHTML = ICON.stop; S.playBtn.classList.add('on2');
    const anim = () => { if (S && S.player) { draw(); requestAnimationFrame(anim); } };
    requestAnimationFrame(anim);
  }
  function silenceAll() { tok++; for (const x of [...live]) { try { x.stop(); } catch (e) {} live.delete(x); } }
  function stopPlay(keepIcon) {
    silenceAll();
    if (!S || !S.player) return;
    try { S.player.out.disconnect(); } catch (e) {}
    S.player = null;
    if (!keepIcon && S.playBtn) { S.playBtn.innerHTML = ICON.loop; S.playBtn.classList.remove('on2'); }
    draw();
  }
  function togglePlay() { if (S.player) stopPlay(); else startPlay(); }

  async function doImport(at) {
    stopPlay();
    const p = P(), rate = Engine.rate();
    const outFrames = Math.round(S.N * 60 / p.bpm * rate);
    App.busy(true, 'Importing…');
    try {
      const sel = selectionBuffer();
      let result;
      if (Math.abs(speed() - 1) < 1e-4) {
        result = Engine.createBuffer(sel.numberOfChannels, outFrames);
        for (let c = 0; c < sel.numberOfChannels; c++) result.getChannelData(c).set(sel.getChannelData(c).subarray(0, Math.min(sel.length, outFrames)));
      } else if (S.mode === 'Varispeed') result = await Engine.renderVarispeed(sel, speed(), outFrames);
      if (S.mode === 'Stretch' && (Math.abs(speed() - 1) >= 1e-4 || S.semis)) result = await Engine.renderStretch(sel, speed(), S.semis, outFrames, p => { $('busyText').textContent = `Stretching… ${Math.round(p * 100)}%`; });
      if (at === 'apply') { App.busy(false); const N = S.N, cb = S.onApply; close(); cb(result, N); return; }
      $('busyText').textContent = 'Saving…';
      const imp = S.imp, orig = imp ? null : await Media.fromAudioBuffer(S.orig, S.name, 'import');
      const f = await Media.fromAudioBuffer(result, S.name + ' (placed)', 'bounce');
      App.busy(false);
      const N = S.N;
      close();
      App.placeImported(f, N, at, orig, imp, S.gain);
    } catch (e) { App.busy(false); App.toast('Import failed: ' + e.message); }
  }

  return { open, openClip, openStored, silence: () => stopPlay() };
})();
