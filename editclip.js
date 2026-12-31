// Greddle Edit clip screen (slide, trim, volume line, clip volume) and its Warp and Align screens.
'use strict';
const EditClip = (() => {
  const $ = id => document.getElementById(id);
  const el = (...a) => App.el(...a);
  const P = () => App.P, spb = () => App.spb();
  const RH = 48;
  let E = null, cv = null, g = null, W = 0, H = 0, dpr = 1;
  const ICON = {
    play: '<svg viewBox="0 0 18 18"><path d="M5 3l10 6-10 6z"/></svg>',
    stop: '<svg viewBox="0 0 18 18"><rect x="4" y="4" width="10" height="10" rx="1.5"/></svg>',
  };
  const copy = c => ({ file: c.file, start: c.start, len: c.len, offset: c.offset, gain: c.gain ?? 1, env: c.env ? c.env.map(p => [...p]) : null, mute: !!c.mute });
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const nameOf = () => (E.f && E.f.name) || E.t.name;
  const ms = v => `${v >= 0 ? '+' : '−'}${Math.abs(Math.round(v * 1000))} ms`;
  function makePeaks(buf) {
    const step = 256, n = Math.ceil(buf.length / step), mn = new Float32Array(n), mx = new Float32Array(n);
    const chs = []; for (let c = 0; c < Math.min(2, buf.numberOfChannels); c++) chs.push(buf.getChannelData(c));
    for (let i = 0; i < n; i++) { let lo = 0, hi = 0; for (const d of chs) for (let j = i * step, e = Math.min(d.length, j + step); j < e; j += 2) { const v = d[j]; if (v < lo) lo = v; if (v > hi) hi = v; } mn[i] = lo; mx[i] = hi; }
    return { mn, mx, step };
  }
  function rr(x, y, w, h, r) { r = Math.max(0, Math.min(r, w / 2, h / 2)); g.beginPath(); g.moveTo(x + r, y); g.arcTo(x + w, y, x + w, y + h, r); g.arcTo(x + w, y + h, x, y + h, r); g.arcTo(x, y + h, x, y, r); g.arcTo(x, y, x + w, y, r); g.closePath(); }
  function ibtn(html, cls, lbl, on) { const b = el('button', { class: 'ib ' + (cls || ''), html }); if (lbl) b.setAttribute('aria-label', lbl); if (on) b.onclick = on; return b; }

  // ---------- open / close ----------
  function open(t, c, saved) {
    if (typeof Rec !== 'undefined' && Rec.live && Rec.live()) { App.toast('Stop recording first'); return; }
    const f = App.files.get((saved && saved.w.file) || c.file);
    if (!f) { App.toast('The audio of this clip is missing'); return; }
    E = { t, c, f, w: copy(c), orig: copy(c), grid: 1, mode: 'Draw volume', player: null, view: { b0: c.start - c.len * 0.12, span: c.len * 1.24 } };
    if (saved) Object.assign(E, { w: saved.w, orig: saved.orig, grid: saved.grid, mode: saved.mode, view: saved.view });
    build();
    $('edit').classList.remove('hidden');
    requestAnimationFrame(resize);
    keep();
  }
  // if the phone closes Greddle while Edit clip is open, it comes back here with the changes
  function keep() { if (!E) return; try { localStorage.setItem('greddle_edit', JSON.stringify({ p: App.P.id, t: E.t.id, c: E.c.id, w: E.w, orig: E.orig, grid: E.grid, mode: E.mode, view: E.view })); } catch (e) {} }
  async function restoreSaved() {
    let o = null; try { o = JSON.parse(localStorage.getItem('greddle_edit') || 'null'); } catch (e) {}
    if (!o || !App.P || o.p !== App.P.id) return;
    const t = App.P.tracks.find(x => x.id === o.t), c = t && t.clips.find(x => x.id === o.c);
    if (!c) { localStorage.removeItem('greddle_edit'); return; }
    if (!App.files.has(o.w.file)) { const f = await DB.getFile(o.w.file); if (f) App.files.set(f.id, f); }
    open(t, c, o);
  }
  function close() { stopPlay(); closeJoint(); $('edit').classList.add('hidden'); $('edit').innerHTML = ''; E = null; try { localStorage.removeItem('greddle_edit'); } catch (e) {} }
  function back() {
    if (same(E.w, E.orig)) { close(); return; }
    App.confirmDialog('Leave without saving?', 'The changes you made to this clip are dropped.', 'Discard', close);
  }
  function done() {
    if (!same(E.w, E.orig)) {
      App.remember();
      const t = E.t, w = E.w;
      t.clips = t.clips.filter(x => x !== E.c);
      App.clearRegion(t, w.start, w.start + w.len);
      t.clips.push(Object.assign(E.c, w));
      t.clips.sort((a, b) => a.start - b.start);
      App.afterEdit();
      App.toast('Clip changed');
    }
    close();
  }

  // ---------- screen ----------
  function build() {
    const box = $('edit'); box.innerHTML = '';
    const top = el('div', { class: 'mtop' });
    const bk = el('button', { class: 'back', text: '‹', 'aria-label': 'Back' }); bk.onclick = back;
    E.title = el('h1');
    const ok = el('button', { class: 'c primary', text: 'Done' }); ok.onclick = done;
    top.append(bk, E.title, ok);
    const area = el('div', { class: 'icv' }); cv = el('canvas'); area.append(cv); g = cv.getContext('2d');
    const r1 = el('div', { class: 'irow' });
    E.gridBtn = el('button', { class: 'ib' }); E.gridBtn.onclick = () => App.gridMenu(E.grid, v => { E.grid = v; refresh(); });
    E.modeSeg = el('span');
    const warp = el('button', { class: 'ib', style: 'border-color:#c3adff;color:#e2d8ff', text: 'Warp…' }); warp.onclick = openWarp;
    const align = el('button', { class: 'ib', style: 'border-color:#c3adff;color:#e2d8ff', text: 'Align…' }); align.onclick = alignClip;
    const norm = el('button', { class: 'ib', text: 'Normalize' }); norm.onclick = normalize;
    const rst = el('button', { class: 'ib', text: 'Reset' });
    rst.onclick = () => App.confirmDialog('Reset this clip?', 'Edges, slide, volume line and clip volume go back to how they were when you opened Edit clip.', 'Reset', () => { E.w = copy(E.orig); E.f = App.files.get(E.w.file); E.vol.setGain(E.w.gain); changed(); });
    E.modeBox = el('div', { style: 'display:flex;align-items:center;gap:6px;margin-left:auto;flex:none' });
    r1.append(E.gridBtn, E.modeSeg, warp, align, rst);
    const r2 = el('div', { class: 'irow w' });
    E.playBtn = ibtn(ICON.play, '', 'Play the clip as a loop', () => E.player ? stopPlay() : startPlay());
    E.vol = App.fader('Clip vol', E.w.gain, v => { E.w.gain = v; changed(); }, null, 24);
    E.vol.className = 'sl2';
    norm.classList.add('normb'); E.vol.append(norm); // Normalize sets Clip vol, so it sits right next to it
    E.info = el('span', { class: 'info', text: 'Snaps to the chosen grid.' });
    r2.append(E.playBtn, E.vol, E.info, E.modeBox);
    box.append(top, area, r2, r1);
    gestures();
    E.ver = 0; prepare().catch(() => {}); // ready by the time you press Play
    refresh();
  }
  function refresh() {
    if (!E) return;
    const w = E.w;
    E.title.textContent = `Edit clip · ${App.label(E.t)} · ${nameOf()} · ${App.barsTxt(w.start, w.start + w.len)}`;
    E.gridBtn.textContent = 'Grid: ' + App.gridName(E.grid) + ' ▾';
    E.modeSeg.innerHTML = ''; E.modeSeg.append(App.segBtns(['Slide clip', 'Draw volume'], E.mode, '', m => { E.mode = m; refresh(); }));
    // built once per mode, so held nudge buttons keep repeating
    if (E.builtMode !== E.mode) {
      E.builtMode = E.mode; E.modeBox.innerHTML = '';
      if (E.mode === 'Slide clip') {
        E.slideVal = el('span', { class: 'lab', style: 'min-width:58px;text-align:center' });
        E.modeBox.append(el('span', { class: 'lab', text: 'Slide' }), App.repeatBtn('◀', 'Sound earlier', () => { E.w.offset += 0.002; changed(); }), E.slideVal, App.repeatBtn('▶', 'Sound later', () => { E.w.offset -= 0.002; changed(); }));
      }
    }
    if (E.mode === 'Slide clip') E.slideVal.textContent = w.file === E.orig.file ? ms(E.orig.offset - w.offset + (w.start - E.orig.start) * spb()) : '';
    E.info.textContent = E.mode === 'Slide clip' ? 'Drag the sound. Edges snap to the grid.' : 'Tap = add a joint · drag = move · long press = delete. Top = +6 dB.';
    draw();
  }
  let restartT = 0;
  // the clip as it sounds: worked out once when Edit clip opens, kept until the next edit (and then only again on Play)
  function prepare() {
    const ver = E.ver, w = JSON.parse(JSON.stringify(E.w));
    const p = App.renderClip(w).then(buf => { if (E && E.ver === ver) E.cache = { ver, buf }; return buf; });
    E.pending = { ver, p };
    return p;
  }
  async function clipBuffer() {
    if (E.cache && E.cache.ver === E.ver) return E.cache.buf;
    if (E.pending && E.pending.ver === E.ver) return E.pending.p;
    return prepare();
  }
  function changed() {
    E.ver = (E.ver || 0) + 1; // the kept sound is out of date now; worked out again on the next Play
    refresh(); keep();
    if (E.player) { clearTimeout(restartT); restartT = setTimeout(startPlay, 250); }
  }

  // ---------- drawing ----------
  function resize() {
    if (!cv) return;
    const r = cv.getBoundingClientRect(); dpr = window.devicePixelRatio || 1; W = r.width; H = r.height;
    cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr); draw();
  }
  const bx = b => (b - E.view.b0) / E.view.span * W;
  const xb = x => E.view.b0 + x / W * E.view.span;
  const wy = () => RH + 10, wh = () => H - RH - 20;
  const yGain = gn => wy() + (1 - App.volPos(gn)) * wh();
  const gainY = y => App.fromPos(Math.max(0, Math.min(1, 1 - (y - wy()) / wh())));
  function draw() {
    if (!E || !g || !W) return;
    const w = E.w, f = E.f, s = spb(), bpb = P().bpb;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.fillStyle = '#140e17'; g.fillRect(0, 0, W, H);
    const b0 = E.view.b0, b1 = b0 + E.view.span;
    // grid and ruler
    const step = E.grid * Math.max(1, Math.pow(2, Math.ceil(Math.log2(8 / (E.grid / E.view.span * W)))));
    for (let b = Math.floor(b0 / step) * step; b <= b1; b += step) {
      const x = Math.round(bx(b)) + .5, bar = Math.abs(b / bpb - Math.round(b / bpb)) < 1e-6;
      g.strokeStyle = bar ? '#4a3d52' : '#2a2030'; g.beginPath(); g.moveTo(x, RH); g.lineTo(x, H); g.stroke();
    }
    g.fillStyle = '#1d1521'; g.fillRect(0, 0, W, RH);
    g.fillStyle = 'rgba(127,212,224,.16)'; g.fillRect(bx(w.start), 0, w.len / E.view.span * W, RH);
    g.font = '700 13px system-ui, sans-serif'; g.textBaseline = 'top';
    let every = 1; while (every * bpb / E.view.span * W < 34) every *= 2;
    for (let bar = Math.max(0, Math.floor(b0 / bpb)); bar * bpb <= b1; bar++) {
      const x = bx(bar * bpb); g.fillStyle = '#4a3d52'; g.fillRect(Math.round(x), 24, 1, RH - 24);
      if (bar % every === 0) { g.fillStyle = '#f2edf4'; g.fillText(String(bar + 1), x + 4, 6); }
    }
    g.strokeStyle = '#3b3042'; g.beginPath(); g.moveTo(0, RH - .5); g.lineTo(W, RH - .5); g.stroke();
    // the whole file under the clip; the clip itself between the white edges
    const Y = wy(), Hh = wh(), mid = Y + Hh / 2, amp = Hh / 2 - 6;
    const fs = w.start - w.offset / s, fe = fs + f.length / f.rate / s;
    const xa = bx(w.start), xe = bx(w.start + w.len);
    g.fillStyle = 'rgba(195,173,255,.10)'; g.fillRect(xa, Y, xe - xa, Hh);
    const pk = f.peaks;
    if (pk) {
      g.fillStyle = '#c3adffb0';
      for (let x = Math.max(0, Math.floor(bx(fs))); x < Math.min(W, bx(fe)); x++) {
        const t0 = (xb(x) - fs) * s, t1 = (xb(x + 1) - fs) * s;
        const i0 = Math.floor(t0 * f.rate / Media.PEAK), i1 = Math.ceil(t1 * f.rate / Media.PEAK);
        let lo = 0, hi = 0;
        for (let i = Math.max(0, i0); i < Math.min(pk.mn.length, Math.max(i0 + 1, i1)); i++) { if (pk.mn[i] < lo) lo = pk.mn[i]; if (pk.mx[i] > hi) hi = pk.mx[i]; }
        g.fillRect(x, mid - Math.min(1, hi) * amp, 1, Math.max(1, (Math.min(1, hi) - Math.max(-1, lo)) * amp));
      }
    }
    g.fillStyle = 'rgba(20,14,23,.74)'; g.fillRect(0, RH, Math.max(0, xa), H - RH); g.fillRect(xe, RH, W - xe, H - RH);
    g.strokeStyle = '#c3adff'; g.strokeRect(xa + .5, Y + .5, xe - xa - 1, Hh - 1);
    // volume line
    g.strokeStyle = '#ffcf5a'; g.lineWidth = E.mode === 'Draw volume' ? 2 : 1.3; g.beginPath();
    const pts = w.env && w.env.length ? w.env : [[0, 1], [w.len, 1]];
    pts.forEach(([b, v], k) => { const X = bx(w.start + b), YY = yGain(v); k ? g.lineTo(X, YY) : g.moveTo(X, YY); });
    g.stroke(); g.lineWidth = 1;
    if (E.mode === 'Draw volume') {
      g.fillStyle = '#ffcf5a';
      pts.forEach(([b, v]) => { g.beginPath(); g.arc(bx(w.start + b), yGain(v), 6, 0, Math.PI * 2); g.fill(); });
      g.setLineDash([3, 5]); g.strokeStyle = '#ffcf5a55'; g.beginPath(); g.moveTo(xa, yGain(1)); g.lineTo(xe, yGain(1)); g.stroke(); g.setLineDash([]);
      g.fillStyle = '#ffcf5a'; g.font = '11px system-ui, sans-serif'; g.textBaseline = 'bottom'; g.fillText('0 dB', Math.max(4, xa) + 10, yGain(1) - 6);
    }
    // white edges
    g.fillStyle = '#f2edf4';
    rr(xa - 4, Y, 8, Hh, 3); g.fill(); rr(xe - 4, Y, 8, Hh, 3); g.fill();
    if (E.player) {
      const p = E.player, el2 = (Engine.context().currentTime - p.t0) % p.dur;
      if (el2 >= 0) { const x = bx(w.start + el2 / s); g.fillStyle = '#f2edf4'; g.fillRect(x - 1, RH, 2, H - RH); }
    }
  }

  // ---------- gestures ----------
  function gestures() {
    const pts = new Map(); let gs = null;
    cv.addEventListener('pointerdown', e => {
      cv.setPointerCapture(e.pointerId);
      pts.set(e.pointerId, { x: e.offsetX, y: e.offsetY });
      if (pts.size === 2) { const [p1, p2] = [...pts.values()]; gs = { k: 'pinch', d0: Math.abs(p1.x - p2.x) || 1, span0: E.view.span, b: xb((p1.x + p2.x) / 2), mx: (p1.x + p2.x) / 2 }; return; }
      const x = e.offsetX, y = e.offsetY, w = E.w;
      if (y < RH) { gs = { k: 'pan', x0: x, b00: E.view.b0 }; return; }
      closeJoint();
      if (E.mode === 'Draw volume') {
        const i = jointAt(x, y);
        if (i >= 0) { gs = { k: 'joint', i, x0: x, y0: y, moved: false }; gs.long = setTimeout(() => { if (gs && gs.k === 'joint' && !gs.moved) { const r = cv.getBoundingClientRect(); jointMenu(gs.i, r.left + x, r.top + y); gs = null; } }, 500); return; }
      }
      const da = Math.abs(x - bx(w.start)), de = Math.abs(x - bx(w.start + w.len));
      if (Math.min(da, de) < 24) { gs = { k: da <= de ? 'ea' : 'ee', env0: w.env ? w.env.map(p => [...p]) : null, s0: w.start, l0: w.len, o0: w.offset }; return; }
      if (E.mode === 'Slide clip') gs = { k: 'slide', x0: x, o0: w.offset };
      else if (x > bx(w.start) && x < bx(w.start + w.len)) { const i = addJoint(x, y); gs = { k: 'joint', i, x0: x, y0: y, moved: true }; changed(); }
    });
    cv.addEventListener('pointermove', e => {
      if (!pts.has(e.pointerId) || !gs) return;
      pts.set(e.pointerId, { x: e.offsetX, y: e.offsetY });
      const x = e.offsetX, y = e.offsetY, w = E.w, s = spb();
      if (gs.k === 'pinch') {
        const [p1, p2] = [...pts.values()]; if (!p2) return;
        E.view.span = Math.min(Math.max(0.05, gs.span0 * gs.d0 / (Math.abs(p1.x - p2.x) || 1)), 2000);
        E.view.b0 = gs.b - gs.mx / W * E.view.span; draw(); return;
      }
      if (gs.k === 'pan') { E.view.b0 = gs.b00 - (x - gs.x0) / W * E.view.span; draw(); return; }
      const snapB = b => Math.max(0, Math.round(b / E.grid) * E.grid);
      if (gs.k === 'ea') {
        const nb = Math.min(snapB(xb(x)), gs.s0 + gs.l0 - E.grid), d = nb - gs.s0;
        if (Math.abs(nb - w.start) > 1e-9) { w.offset = gs.o0 + d * s; w.env = edgeEnv(gs.env0, d, gs.l0 - d, 'a'); w.len = gs.l0 - d; w.start = nb; changed(); }
        return;
      }
      if (gs.k === 'ee') {
        const ne = Math.max(snapB(xb(x)), gs.s0 + E.grid);
        if (Math.abs(ne - w.start - w.len) > 1e-9) { w.env = edgeEnv(gs.env0, 0, ne - gs.s0, 'b'); w.len = ne - gs.s0; changed(); }
        return;
      }
      if (gs.k === 'slide') { w.offset = gs.o0 - (x - gs.x0) / W * E.view.span * s; changed(); return; }
      if (gs.k === 'joint') {
        if (!gs.moved && Math.hypot(x - gs.x0, y - gs.y0) < 8) return;
        gs.moved = true; clearTimeout(gs.long);
        const env = w.env, i = gs.i, last = env.length - 1;
        const r = i === 0 ? 0 : i === last ? w.len : Math.max(env[i - 1][0] + 0.01, Math.min(env[i + 1][0] - 0.01, xb(x) - w.start));
        env[i] = [r, gainY(y)]; changed();
      }
    });
    const end = e => { pts.delete(e.pointerId); if (gs && gs.k === 'pinch' && pts.size) return; if (gs) clearTimeout(gs.long); gs = null; };
    cv.addEventListener('pointerup', end); cv.addEventListener('pointercancel', end);
    window.addEventListener('resize', () => { if (E) resize(); });
    window.addEventListener('greddle-resize', () => { if (E) resize(); });
  }
  // the line after moving an edge: cut it, or when the edge moves outward, move the edge joint along
  function edgeEnv(env0, a, len, side) {
    if (!env0) return null;
    if (side === 'a' && a < 0) return [[0, env0[0][1]], ...env0.slice(1).map(([x, v]) => [x - a, v])];
    if (side === 'b' && len > env0[env0.length - 1][0]) return [...env0.slice(0, -1), [len, env0[env0.length - 1][1]]];
    return App.envSlice(env0, a, a + len);
  }
  // ---------- volume line joints ----------
  const ensureEnv = () => { if (!E.w.env || !E.w.env.length) E.w.env = [[0, 1], [E.w.len, 1]]; return E.w.env; };
  function jointAt(x, y) {
    const w = E.w, pts = w.env && w.env.length ? w.env : [[0, 1], [w.len, 1]];
    let best = -1, bd = 22;
    pts.forEach(([b, v], i) => { const d = Math.hypot(bx(w.start + b) - x, yGain(v) - y); if (d < bd) { bd = d; best = i; } });
    if (best >= 0) ensureEnv();
    return best;
  }
  function addJoint(x, y) {
    const env = ensureEnv(), r = Math.max(0.01, Math.min(E.w.len - 0.01, xb(x) - E.w.start));
    env.push([r, gainY(y)]); env.sort((a, b) => a[0] - b[0]);
    return env.findIndex(p => p[0] === r);
  }
  let jm = null;
  function closeJoint() { if (jm) { jm.remove(); jm = null; } }
  function jointMenu(i, cx, cy) {
    closeJoint();
    const env = E.w.env, edge = i === 0 || i === env.length - 1;
    const b = el('button', { text: edge ? 'Set to 0 dB' : 'Delete joint' });
    b.onclick = () => { if (edge) env[i] = [env[i][0], 1]; else env.splice(i, 1); closeJoint(); changed(); };
    jm = el('div', { style: `position:absolute;z-index:6;left:${Math.min(window.innerWidth - 170, cx + 14)}px;top:${Math.max(4, cy - 50)}px;background:#2a2030;border:1px solid #5a4b63;border-radius:12px;padding:8px;box-shadow:0 12px 32px rgba(0,0,0,.6)` }, b);
    $('edit').append(jm);
  }
  // Normalize: Clip vol is set so the loudest moment of this clip as it is now (between its edges,
  // without the volume line) lands at −1 dB. No new file, nothing remembered: it's just Clip vol.
  async function normalize() {
    stopPlay();
    App.busy(true, 'Normalizing…');
    try {
      const buf = await App.renderClip({ ...E.w, gain: 1, env: null, mute: false }, true);
      const g = Media.normGainOfBuffer(buf, App.setting('ignorePeak'));
      App.busy(false);
      E.w.gain = g; E.vol.setGain(g); changed();
      App.toast(`Normalized: Clip vol ${App.dbFmt(g)}`);
    } catch (e) { App.busy(false); App.toast('Normalize failed: ' + e.message); }
  }

  // ---------- playing the clip ----------
  // every looping preview that was started, so none can be left playing (two quick taps used to start two)
  const live = new Set();
  let tok = 0;
  function loopSrc(buf) {
    const ctx = Engine.context(), src = ctx.createBufferSource();
    src.buffer = buf; src.loop = true; src.connect(ctx.destination);
    live.add(src); src.onended = () => live.delete(src);
    return src;
  }
  function silenceAll() { tok++; for (const s of [...live]) { try { s.stop(); } catch (e) {} live.delete(s); } }
  async function startPlay() {
    if (!E) return;
    stopPlay(true);
    const my = ++tok;
    E.playBtn.classList.add('loading'); // preparing the clip can take a moment the first time
    await Engine.resume();
    let buf;
    try { buf = await clipBuffer(); } finally { if (E && E.playBtn) E.playBtn.classList.remove('loading'); }
    if (!E || my !== tok) return; // closed, stopped or started again meanwhile
    const ctx = Engine.context(), src = loopSrc(buf);
    const t0 = ctx.currentTime + 0.06; src.start(t0);
    E.player = { src, t0, dur: buf.duration };
    E.playBtn.innerHTML = ICON.stop; E.playBtn.classList.add('on2');
    const anim = () => { if (E && E.player) { draw(); requestAnimationFrame(anim); } };
    requestAnimationFrame(anim);
  }
  function stopPlay(keepIcon) {
    silenceAll();
    if (!E || !E.player) return;
    E.player = null;
    if (!keepIcon) { E.playBtn.innerHTML = ICON.play; E.playBtn.classList.remove('on2'); }
    draw();
  }

  // ---------- Align: the Advanced import fitting screen, for this clip ----------
  async function alignClip() {
    stopPlay();
    const w = E.w, f = E.f, s = spb(), pad = 10, fileDur = f.length / f.rate;
    const from = Math.max(0, Math.min(fileDur, w.offset) - pad), to = Math.min(fileDur, Math.max(0, w.offset + w.len * s) + pad);
    if (to - from < 0.05) { App.toast('This clip has no audio to align'); return; }
    App.busy(true, 'Loading the audio…');
    let buf;
    try { buf = await Media.readRange(f, Math.round(from * f.rate), Math.round((to - from) * f.rate)); } catch (e) { App.busy(false); App.toast('Could not load: ' + e.message); return; }
    App.busy(false);
    const a = w.offset - from, nm = nameOf();
    AdvImport.openClip(buf, nm, { a, b: a + w.len * s, N: Math.max(1, Math.round(w.len)) }, `Align · ${App.label(E.t)} · ${nm}`, async (result, N) => {
      App.busy(true, 'Saving…');
      try {
        const nf = await Media.fromAudioBuffer(result, nm.replace(/ \((aligned|warped)\)$/, '') + ' (aligned)', 'bounce');
        App.files.set(nf.id, nf); App.derive(w.file, nf.id);
        const ratio = N / w.len;
        w.env = w.env ? w.env.map(([x, v]) => [x * ratio, v]) : null;
        Object.assign(w, { file: nf.id, offset: 0, len: N }); E.f = nf;
        App.busy(false); changed(); App.toast('Aligned. Tap Done to keep it.');
      } catch (e) { App.busy(false); App.toast('Align failed: ' + e.message); }
    });
  }

  // ---------- Warp: Pitch (length stays) or Stretch (Varispeed or Stretch, fit to the grid) ----------
  let Wp = null, wcv = null, wg = null, WW = 0, WH = 0;
  async function openWarp() {
    stopPlay();
    App.busy(true, 'Loading the clip…');
    let buf;
    try { buf = await App.renderClip({ ...E.w, gain: 1, env: null, mute: false }, true); } catch (e) { App.busy(false); App.toast('Could not load: ' + e.message); return; }
    App.busy(false);
    Wp = { buf, dur: buf.duration, peaks: makePeaks(buf), tab: 'Pitch', semis: 0, cents: 0, mode: 'Varispeed', speed: 1, ssemis: 0, grid: E.grid, fit: 'Add silence', preview: true, prev: null, player: null, rendering: false, ver: 0 };
    buildWarp();
    $('warp').classList.remove('hidden');
    requestAnimationFrame(wResize);
  }
  function closeWarp() { wStop(); $('warp').classList.add('hidden'); $('warp').innerHTML = ''; Wp = null; }
  const outDur = () => Wp.tab === 'Pitch' ? Wp.dur : Wp.dur / Wp.speed;
  function resultBeats() {
    if (Wp.tab === 'Pitch') return E.w.len;
    const raw = outDur() / spb(), gr = Wp.grid;
    return Wp.fit === 'Add silence' ? Math.max(gr, Math.ceil(raw / gr - 1e-6) * gr) : Math.max(gr, Math.floor(raw / gr + 1e-6) * gr);
  }
  async function renderResult(onProgress) {
    const rate = Engine.rate(), outF = Math.max(1, Math.round(outDur() * rate));
    let out;
    if (Wp.tab === 'Pitch') out = (Wp.semis || Wp.cents) ? await Engine.renderStretch(Wp.buf, 1, Wp.semis + Wp.cents / 100, outF, onProgress) : Wp.buf;
    else if (Wp.mode === 'Varispeed') out = Math.abs(Wp.speed - 1) < 1e-5 ? Wp.buf : await Engine.renderVarispeed(Wp.buf, Wp.speed, outF);
    else out = (Math.abs(Wp.speed - 1) < 1e-5 && !Wp.ssemis) ? Wp.buf : await Engine.renderStretch(Wp.buf, Wp.speed, Wp.ssemis, outF, onProgress);
    const beats = resultBeats(), frames = Math.max(1, Math.round(beats * spb() * rate));
    const fit = Engine.createBuffer(out.numberOfChannels, frames);
    for (let c = 0; c < out.numberOfChannels; c++) fit.getChannelData(c).set(out.getChannelData(c).subarray(0, Math.min(out.length, frames)));
    return { buf: fit, beats };
  }
  function buildWarp() {
    const box = $('warp'); box.innerHTML = '';
    const top = el('div', { class: 'mtop' });
    const bk = el('button', { class: 'back', text: '‹', 'aria-label': 'Back' }); bk.onclick = closeWarp;
    const rst = el('button', { class: 'c', text: 'Reset' });
    rst.onclick = () => { Object.assign(Wp, { semis: 0, cents: 0, speed: 1, ssemis: 0, mode: 'Varispeed', fit: 'Add silence', key: null }); wChanged(); };
    const ap = el('button', { class: 'c', style: 'background:#c3adff;color:#1a1030;border:0', text: 'Apply' }); ap.onclick = applyWarp;
    top.append(bk, el('h1', { text: `Warp · ${App.label(E.t)} · ${nameOf()} · ${App.barsTxt(E.w.start, E.w.start + E.w.len)}` }), rst, ap);
    const area = el('div', { class: 'icv' }); wcv = el('canvas'); area.append(wcv); wg = wcv.getContext('2d');
    Wp.r1 = el('div', { class: 'irow' }); Wp.r2 = el('div', { class: 'irow w' });
    box.append(top, area, Wp.r1, Wp.r2);
    wRefresh();
  }
  function wRefresh() {
    if (!Wp) return;
    const r1 = Wp.r1, r2 = Wp.r2; r1.innerHTML = '';
    const key = Wp.tab + '|' + Wp.mode + '|' + Wp.fit, rebuild = Wp.key !== key;
    if (rebuild) { r2.innerHTML = ''; Wp.key = key; Wp.v = {}; }
    Wp.playBtn = ibtn(Wp.player ? ICON.stop : ICON.play, Wp.player ? 'on2' : '', 'Play', () => Wp.player ? wStop() : wPlay());
    r1.append(Wp.playBtn, App.segBtns(['Pitch', 'Stretch'], Wp.tab, 'w', t => { Wp.tab = t; wChanged(); }));
    if (Wp.tab === 'Stretch') {
      r1.append(App.segBtns(['Varispeed', 'Stretch'], Wp.mode, 'w', m => { Wp.mode = m; wChanged(); }));
      const gb = el('button', { class: 'ib', text: 'Grid: ' + App.gridName(Wp.grid) + ' ▾' }); gb.onclick = () => App.gridMenu(Wp.grid, v => { Wp.grid = v; wChanged(); });
      r1.append(gb);
    }
    const pv = el('button', { class: 'ib pv' + (Wp.preview ? ' on2' : ''), style: 'margin-left:auto', text: Wp.rendering ? 'Rendering…' : Wp.preview ? 'Preview on' : 'Preview' });
    pv.onclick = () => { Wp.preview = !Wp.preview; wRefresh(); if (Wp.player) wPlay(); };
    r1.append(pv);
    const lab = t => el('span', { class: 'lab', text: t });
    const val = (k, t, on) => { const b = el('button', { class: 'ib', style: 'border-color:#c3adff;font-weight:700;min-width:76px;white-space:nowrap', text: t }); if (on) b.onclick = on; Wp.v[k] = b; return b; };
    const sg = v => (v >= 0 ? '+' : '−') + Math.abs(v), st = 12 * Math.log2(Wp.speed);
    const texts = { semis: sg(Wp.semis), cents: sg(Wp.cents), speed: (Wp.speed * 100).toFixed(1) + ' %', len: outDur().toFixed(2) + ' s', vpitch: `${st >= 0 ? '+' : '−'}${Math.abs(st).toFixed(2)} st`, spitch: fmtPitch(Wp.ssemis) };
    const pitchTap = () => pitchDialog(Wp.semis + Wp.cents / 100, v => { Wp.semis = Math.trunc(v); Wp.cents = Math.round((v - Wp.semis) * 100); wChanged(); });
    if (!rebuild) { for (const k in Wp.v) Wp.v[k].textContent = texts[k]; wDraw(); return; }
    if (Wp.tab === 'Pitch') {
      r2.append(lab('Semitones'), App.repeatBtn('−', 'Down a semitone', () => { Wp.semis = Math.max(-24, Wp.semis - 1); wChanged(); }), val('semis', texts.semis, pitchTap), App.repeatBtn('+', 'Up a semitone', () => { Wp.semis = Math.min(24, Wp.semis + 1); wChanged(); }),
        lab('Cents'), App.repeatBtn('−', 'Down 5 cents', () => { Wp.cents = Math.max(-95, Wp.cents - 5); wChanged(); }), val('cents', texts.cents, pitchTap), App.repeatBtn('+', 'Up 5 cents', () => { Wp.cents = Math.min(95, Wp.cents + 5); wChanged(); }),
        el('span', { class: 'info', text: 'Length stays the same' }));
    } else {
      const setSpeed = v => { Wp.speed = Math.min(4, Math.max(0.25, v)); wChanged(); };
      const lenStep = d => { const gr = Wp.grid, cur = Math.round(outDur() / spb() / gr), target = Math.max(1, cur + d) * gr; setSpeed(Wp.dur / (target * spb())); };
      r2.append(lab('Speed'), App.repeatBtn('−', 'Slower', () => setSpeed(Math.round(Wp.speed * 200 - 1) / 200)), val('speed', texts.speed, speedDialog), App.repeatBtn('+', 'Faster', () => setSpeed(Math.round(Wp.speed * 200 + 1) / 200)),
        lab('Length'), App.repeatBtn('−', 'One grid step shorter', () => lenStep(-1)), val('len', texts.len, lengthDialog), App.repeatBtn('+', 'One grid step longer', () => lenStep(1)), lab('Pitch'));
      if (Wp.mode === 'Varispeed') { const sp = el('span', { class: 'lab', style: 'border:1px dashed #4a3d52;border-radius:9px;padding:8px 10px', text: texts.vpitch }); Wp.v.vpitch = sp; r2.append(sp); }
      else r2.append(App.repeatBtn('−', 'Pitch down', () => { Wp.ssemis = Math.max(-24, Math.round(Wp.ssemis) - 1); wChanged(); }), val('spitch', texts.spitch, () => pitchDialog(Wp.ssemis, v => { Wp.ssemis = v; wChanged(); })), App.repeatBtn('+', 'Pitch up', () => { Wp.ssemis = Math.min(24, Math.round(Wp.ssemis) + 1); wChanged(); }));
      const fitSeg = App.segBtns(['Add silence', 'Cut shorter'], Wp.fit, 'w', f => { Wp.fit = f; wChanged(); }); fitSeg.style.marginLeft = 'auto';
      r2.append(fitSeg);
    }
    wDraw();
  }
  const fmtPitch = v => { const s0 = Math.trunc(v), ct = Math.round((v - s0) * 100); return `${v < 0 ? '−' : '+'}${Math.abs(s0)} st${ct ? ' ' + Math.abs(ct) + ' ct' : ''}`; };
  function numDialog(title, note, value, ok, check) {
    App.dialog((d, close) => {
      const i = el('input', { type: 'text', inputmode: 'decimal', value, style: 'font-size:20px;font-weight:700;text-align:center' });
      i.addEventListener('focus', () => setTimeout(() => i.select(), 0));
      const b = el('button', { class: 'primary', text: 'Set' });
      const apply = () => { const v = parseFloat(i.value.replace(',', '.').replace('−', '-')); const msg = check(v); if (msg) { App.toast(msg); return; } close(); ok(v); };
      b.onclick = apply; i.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); apply(); } });
      const c = el('button', { text: 'Cancel' }); c.onclick = close;
      d.append(el('h3', { text: title }), i, el('p', { class: 'note', text: note }), el('div', { class: 'btnrow' }, c, b));
      setTimeout(() => i.focus(), 60);
    });
  }
  function lengthDialog() {
    numDialog('Length in seconds', `The original is ${Wp.dur.toFixed(2)} s. The speed follows from this.`, outDur().toFixed(2), v => { Wp.speed = Wp.dur / v; wChanged(); },
      v => !(v >= Wp.dur / 4 && v <= Wp.dur * 4) ? `Between ${(Wp.dur / 4).toFixed(2)} and ${(Wp.dur * 4).toFixed(2)} s` : '');
  }
  function pitchDialog(cur, onSet) {
    App.dialog((d, close) => {
      let st = Math.trunc(cur), ct = Math.round((cur - st) * 100);
      const box = (label, get, set, min, max) => {
        const inp = el('input', { type: 'text', inputmode: 'decimal', style: 'width:80px;text-align:center;font-size:18px;font-weight:700' });
        const paint = () => { inp.value = String(get()); };
        inp.addEventListener('focus', () => setTimeout(() => inp.select(), 0));
        inp.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); inp.blur(); } });
        inp.onchange = () => { set(Math.max(min, Math.min(max, Math.round(parseFloat(inp.value.replace('−', '-')) || 0)))); paint(); };
        const r = (t, dl) => { const b = App.repeatBtn(t, label + (dl > 0 ? ' up' : ' down'), () => { set(Math.max(min, Math.min(max, get() + dl))); paint(); }); b.style.width = '48px'; return b; };
        const sign = el('button', { class: 'c', style: 'width:48px', text: '±' }); sign.onclick = () => { set(-get()); paint(); };
        paint();
        return el('div', { style: 'display:flex;align-items:center;gap:8px' }, el('span', { style: 'width:90px', text: label }), r('−', -1), inp, r('+', 1), sign);
      };
      const ok = el('button', { class: 'primary', text: 'Set pitch' }); ok.onclick = () => { close(); onSet(st + ct / 100); };
      const z = el('button', { text: 'Reset to 0' }); z.onclick = () => { close(); onSet(0); };
      const c = el('button', { text: 'Cancel' }); c.onclick = close;
      d.append(el('h3', { text: 'Pitch' }), box('Semitones', () => st, v => { st = v; }, -24, 24), box('Cents', () => ct, v => { ct = v; }, -99, 99), el('div', { class: 'btnrow' }, c, z, ok));
    });
  }
  function speedDialog() {
    App.dialog((d, close) => {
      const i = el('input', { type: 'text', inputmode: 'decimal', value: (Wp.speed * 100).toFixed(1), style: 'font-size:20px;font-weight:700;text-align:center' });
      i.addEventListener('focus', () => setTimeout(() => i.select(), 0));
      const ok = el('button', { class: 'primary', text: 'Set speed' });
      const apply = () => { const v = parseFloat(i.value.replace(',', '.')); if (!(v >= 25 && v <= 400)) { App.toast('Between 25 and 400 %'); return; } close(); Wp.speed = v / 100; wChanged(); };
      ok.onclick = apply; i.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); apply(); } });
      const c = el('button', { text: 'Cancel' }); c.onclick = close;
      d.append(el('h3', { text: 'Speed in %' }), i, el('p', { class: 'note', text: '100 % = unchanged. Lower is slower and longer.' }), el('div', { class: 'btnrow' }, c, ok));
      setTimeout(() => i.focus(), 60);
    });
  }
  let wT = 0;
  function wChanged() {
    Wp.prev = null; Wp.ver++;
    wRefresh();
    if (Wp.player) { clearTimeout(wT); wT = setTimeout(wPlay, 350); }
  }
  async function wPlay() {
    if (!Wp) return;
    wStop(true);
    const my = ++tok;
    await Engine.resume();
    let buf = Wp.buf;
    if (Wp.preview) {
      if (!Wp.prev) {
        const v = Wp.ver; Wp.rendering = true; wRefresh();
        try { const r = await renderResult(); if (Wp && v === Wp.ver) Wp.prev = r.buf; } catch (e) { App.toast('Preview failed: ' + e.message); }
        if (!Wp) return; Wp.rendering = false;
        if (v !== Wp.ver || !Wp.prev) { wRefresh(); return; }
      }
      buf = Wp.prev;
    }
    if (!Wp || my !== tok) return;
    const ctx = Engine.context(), src = loopSrc(buf);
    const t0 = ctx.currentTime + 0.06; src.start(t0);
    Wp.player = { src, t0, dur: buf.duration, preview: Wp.preview };
    wRefresh();
    const anim = () => { if (Wp && Wp.player) { wDraw(); requestAnimationFrame(anim); } };
    requestAnimationFrame(anim);
  }
  function wStop(keep) {
    silenceAll();
    if (!Wp || !Wp.player) return;
    Wp.player = null;
    if (!keep) wRefresh();
  }
  async function applyWarp() {
    wStop();
    App.busy(true, 'Warping…');
    try {
      const r = await renderResult(p => { $('busyText').textContent = `Warping… ${Math.round(p * 100)}%`; });
      $('busyText').textContent = 'Saving…';
      const nm = nameOf().replace(/ \((aligned|warped)\)$/, '');
      const nf = await Media.fromAudioBuffer(r.buf, nm + ' (warped)', 'bounce');
      App.files.set(nf.id, nf); App.derive(E.w.file, nf.id);
      const w = E.w, ratio = Wp.tab === 'Pitch' ? 1 : (outDur() / spb()) / w.len;
      w.env = w.env ? App.envSlice(w.env.map(([x, v]) => [x * ratio, v]), 0, r.beats) : null;
      Object.assign(w, { file: nf.id, offset: 0, len: r.beats }); E.f = nf;
      App.busy(false); closeWarp(); changed(); App.toast('Warped. Tap Done to keep it.');
    } catch (e) { App.busy(false); App.toast('Warp failed: ' + e.message); }
  }
  function wResize() {
    if (!wcv) return;
    const r = wcv.getBoundingClientRect(); WW = r.width; WH = r.height; const d = window.devicePixelRatio || 1;
    wcv.width = Math.round(WW * d); wcv.height = Math.round(WH * d); wg.setTransform(d, 0, 0, d, 0, 0); wDraw();
  }
  function wDraw() {
    if (!Wp || !wg || !WW) return;
    const G = wg, s = spb(), bpb = P().bpb, orig = E.w.len, raw = outDur() / s, res = resultBeats();
    const span = Math.max(orig, raw, res) * 1.12, X = b => 10 + b / span * (WW - 170);
    G.fillStyle = '#140e17'; G.fillRect(0, 0, WW, WH);
    G.fillStyle = '#1d1521'; G.fillRect(0, 0, WW, RH);
    G.font = '700 13px system-ui, sans-serif'; G.textBaseline = 'top';
    const s0 = E.w.start;
    for (let b = Math.ceil(s0 / bpb) * bpb - s0; b <= span; b += bpb) {
      const x = X(b); G.fillStyle = '#4a3d52'; G.fillRect(Math.round(x), 24, 1, WH - 24);
      G.fillStyle = '#f2edf4'; G.fillText(String(Math.round((s0 + b) / bpb) + 1), x + 4, 6);
    }
    for (let b = 0; b <= span; b += Wp.grid) { const x = Math.round(X(b)) + .5; G.strokeStyle = '#2a2030'; G.beginPath(); G.moveTo(x, RH); G.lineTo(x, WH); G.stroke(); }
    const topY = RH + 8, oh = 18, y = topY + oh + 10, h = WH - y - 10, mid = y + h / 2, amp = h / 2 - 6;
    G.setLineDash([4, 4]); G.strokeStyle = '#8a7e91'; G.strokeRect(X(0) + .5, topY + .5, X(orig) - X(0), oh); G.setLineDash([]);
    G.fillStyle = '#ab9fb2'; G.font = '11px system-ui, sans-serif'; G.textBaseline = 'middle';
    G.fillText('original: ' + lenTxt(orig), X(0) + 6, topY + oh / 2 + 1);
    G.fillStyle = 'rgba(195,173,255,.12)'; G.fillRect(X(0), y, X(res) - X(0), h);
    G.strokeStyle = '#c3adff'; G.strokeRect(X(0) + .5, y + .5, X(res) - X(0) - 1, h - 1);
    const pk = Wp.peaks, rate = Wp.buf.sampleRate;
    G.fillStyle = '#c3adffb0';
    for (let x = Math.floor(X(0)); x < X(raw); x++) {
      const t0 = (x - X(0)) / (X(raw) - X(0)) * Wp.dur, t1 = (x + 1 - X(0)) / (X(raw) - X(0)) * Wp.dur;
      const i0 = Math.floor(t0 * rate / pk.step), i1 = Math.ceil(t1 * rate / pk.step);
      let lo = 0, hi = 0;
      for (let i = Math.max(0, i0); i < Math.min(pk.mn.length, Math.max(i0 + 1, i1)); i++) { if (pk.mn[i] < lo) lo = pk.mn[i]; if (pk.mx[i] > hi) hi = pk.mx[i]; }
      G.fillRect(x, mid - Math.min(1, hi) * amp, 1, Math.max(1, (Math.min(1, hi) - Math.max(-1, lo)) * amp));
    }
    G.textBaseline = 'middle'; G.font = '12px system-ui, sans-serif';
    if (res > raw + 1e-6) {
      G.save(); G.beginPath(); G.rect(X(raw), y, X(res) - X(raw), h); G.clip(); G.strokeStyle = '#c3adff55';
      G.beginPath(); for (let k = X(raw) - h; k < X(res); k += 8) { G.moveTo(k, y + h); G.lineTo(k + h, y); } G.stroke(); G.restore();
      G.fillStyle = '#e2d8ff'; G.fillText('+ silence to the grid', X(res) + 8, mid - 9);
    } else if (raw > res + 1e-6) {
      G.fillStyle = 'rgba(20,14,23,.7)'; G.fillRect(X(res), y, X(raw) - X(res), h);
      G.fillStyle = '#e2d8ff'; G.fillText('cut off', X(raw) + 8, mid - 9);
    }
    G.fillStyle = '#ab9fb2'; G.fillText('result: ' + lenTxt(res), X(Math.max(res, raw)) + 8, mid + 9);
    if (Wp.player) {
      const p = Wp.player, e2 = (Engine.context().currentTime - p.t0) % p.dur, x = X(e2 / s * (p.preview ? 1 : raw / Math.max(1e-6, Wp.dur / s)));
      G.fillStyle = '#f2edf4'; G.fillRect(x - 1, RH, 2, WH - RH);
    }
  }
  const lenTxt = n => { const bars = Math.floor(n / P().bpb + 1e-9), beats = +(n - bars * P().bpb).toFixed(3); return [bars ? `${bars} bar${bars === 1 ? '' : 's'}` : '', beats ? `${beats} beat${beats === 1 ? '' : 's'}` : ''].filter(Boolean).join(' ') || '0 beats'; };
  window.addEventListener('resize', () => { if (Wp) wResize(); });
  window.addEventListener('greddle-resize', () => { if (Wp) wResize(); });

  // leaving the app: nothing keeps looping
  function silence() { silenceAll(); if (E && E.player) { E.player = null; if (E.playBtn) { E.playBtn.innerHTML = ICON.play; E.playBtn.classList.remove('on2'); } } if (Wp && Wp.player) { Wp.player = null; wRefresh(); } }
  return { silence, open, restoreSaved, get state() { return E; } };
})();
