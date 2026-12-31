// Greddle mixer view: the same track heads, every lane becomes its volume slider (or pan, with the toggle).
// Headphones at the far left of a lane: hold to hear only that track or group. Master: the vertical fader on the right.
// A slider moves only when you start on its head; anywhere else a swipe scrolls the view.
'use strict';
const Mixer = (() => {
  const $ = id => document.getElementById(id);
  const el = (...a) => App.el(...a);
  const P = () => App.P;
  const M = { on: false, listen: null, pan: false, active: 0, sig: '' };
  const MW = 96;          // the Master column
  const FINE = 0.75;      // a slider moves a little less than the finger
  const HP = '<svg viewBox="0 0 20 20"><path d="M3 12V10a7 7 0 0 1 14 0v2"/><rect x="2.5" y="11.5" width="4" height="6" rx="1.5" class="fill"/><rect x="13.5" y="11.5" width="4" height="6" rx="1.5" class="fill"/></svg>';
  let box = null;

  function set(on) {
    if (on && App.Rec && App.Rec.live && App.Rec.live()) return;
    if (typeof Rec !== 'undefined' && Rec.live && Rec.live()) { App.toast('Stop recording first'); return; }
    M.on = on; M.listen = null;
    App.closePop();
    document.body.classList.toggle('mixing', on);
    $('bMix').classList.toggle('on', on);
    $('mix').classList.toggle('hidden', !on);
    M.sig = ''; App.applyAll(); App.clampScroll(); App.renderHeads(); App.draw();
    if (on) meters();
    if (on && !localStorage.getItem('greddle_mixhint')) { App.toast('Mixer: drag a slider by its head. Hold 🎧 to hear only that one.'); try { localStorage.setItem('greddle_mixhint', '1'); } catch (e) {} }
  }

  // ---------- the scale: one position for the lane sliders and Master ----------
  const posOf = x => M.pan ? ((x.pan ?? 0) + 1) / 2 : App.volPos(x.vol ?? 1);
  const valFmt = x => M.pan ? App.panFmt(x.pan ?? 0) : App.dbFmt(x.vol ?? 1);
  function setPos(x, p) {
    p = Math.min(1, Math.max(0, p));
    if (M.pan) { let v = p * 2 - 1; if (Math.abs(v) < 0.03) v = 0; x.pan = Math.round(v * 100) / 100; }
    else { let g = App.fromPos(p); if (Math.abs(20 * Math.log10(Math.max(g, 1e-9))) < 0.15) g = 1; x.vol = g; }
  }
  const SCALE_VOL = [[-Infinity, '−∞'], [-24, '−24'], [-6, '−6'], [0, '0'], [6, '+6']];
  const SCALE_PAN = [[0, 'L100'], [0.25, 'L50'], [0.5, 'C'], [0.75, 'R50'], [1, 'R100']];
  const marks = () => M.pan ? SCALE_PAN.map(([p, t]) => [p, t, t === 'C']) : SCALE_VOL.map(([d, t]) => [App.dbToPos(d), t, d === 0]);
  // the slider area of a lane: from after the headphones to before the right padding
  const SL_L = 8 + 40 + 10, SL_R = 16;

  // ---------- one lane ----------
  // x: the thing the slider sets (a track, a group, or the shown recording), id: what the headphones hear
  function lane(x, id, col, cls, top, h) {
    const row = el('div', { class: 'mxRow' + (cls ? ' ' + cls : ''), style: `top:${top}px;height:${h}px` });
    row.dataset.id = id || ''; row.dataset.col = col; row.dataset.top = top;
    const held = !!id && M.listen === id;
    const hp = el('button', { class: 'hp' + (held ? ' on' : ''), 'aria-label': 'Hold to hear only this', html: HP });
    if (held) { hp.style.background = col; row.classList.add('held'); }
    if (id) holdToHear(hp, id); else hp.disabled = true;
    const sl = el('div', { class: 'mxSl' + (x ? '' : ' off') });
    if (x) {
      const p = posOf(x) * 100;
      sl.append(el('div', { class: 'tr' }));
      const fl = el('div', { class: 'fl', style: `width:${M.pan ? Math.abs(p - 50) : p}%;left:${M.pan ? Math.min(p, 50) : 0}%;background:${col}` });
      const zero = el('div', { class: 'zero', style: `left:${M.pan ? 50 : App.volPos(1) * 100}%` });
      const th = el('div', { class: 'th', style: `left:${p}%;background:${col}`, 'aria-label': 'Drag to set' });
      const lb = el('div', { class: 'lb', style: `left:calc(${p}% + 14px)`, text: valFmt(x) });
      if (p > 82) lb.style.left = `calc(${p}% - 14px)`, lb.style.transform = 'translateX(-100%)';
      const mt = el('div', { class: 'mt', style: 'color:' + col }, el('i'), el('b'));
      sl.append(fl, zero, th, lb, mt);
      row._meter = mt;
      const upd = () => { fl.style.width = (M.pan ? Math.abs(posOf(x) * 100 - 50) : posOf(x) * 100) + '%'; fl.style.left = (M.pan ? Math.min(posOf(x) * 100, 50) : 0) + '%'; th.style.left = posOf(x) * 100 + '%'; const q = posOf(x) * 100; lb.textContent = valFmt(x); if (q > 82) { lb.style.left = `calc(${q}% - 14px)`; lb.style.transform = 'translateX(-100%)'; } else { lb.style.left = `calc(${q}% + 14px)`; lb.style.transform = ''; } };
      row._update = upd;
      grabH(th, sl, x, upd);
    } else sl.append(el('div', { class: 'mxNote', style: 'position:absolute;top:50%;transform:translateY(-50%)', text: 'No recording shown' }));
    row.append(hp, sl);
    return row;
  }
  // drag a lane slider: only from its head, relative, a little finer than the finger; the finger may wander up or down
  function grabH(th, sl, x, show) {
    th.addEventListener('pointerdown', e => {
      e.preventDefault(); e.stopPropagation();
      const w = sl.getBoundingClientRect().width, p0 = posOf(x), x0 = e.clientX, id = e.pointerId;
      try { th.setPointerCapture(id); } catch (er) {}
      App.remember(); M.active++;
      const move = ev => {
        if (ev.pointerId !== id) return;
        setPos(x, p0 + (ev.clientX - x0) / Math.max(1, w) * FINE); App.applyAll(); show();
        if (!M.pan && P().tracks.includes(x)) x.mixVol = x.vol; // a double tap on Vol in the dropdown goes back to this
        App.dirty();
      };
      const up = ev => {
        if (ev.pointerId !== id) return;
        M.active = Math.max(0, M.active - 1);
        th.removeEventListener('pointermove', move); th.removeEventListener('pointerup', up); th.removeEventListener('pointercancel', up);
      };
      th.addEventListener('pointermove', move); th.addEventListener('pointerup', up); th.addEventListener('pointercancel', up);
    });
  }
  // headphones: hear only this while held
  function holdToHear(b, id) {
    b.addEventListener('pointerdown', e => {
      e.preventDefault(); e.stopPropagation();
      try { b.setPointerCapture(e.pointerId); } catch (er) {}
      M.listen = id; M.active++; App.applyAll(); marks2();
      const end = () => { b.removeEventListener('pointerup', end); b.removeEventListener('pointercancel', end); M.active = Math.max(0, M.active - 1); if (M.listen === id) { M.listen = null; App.applyAll(); marks2(); } };
      b.addEventListener('pointerup', end); b.addEventListener('pointercancel', end);
    });
    b.addEventListener('contextmenu', e => e.preventDefault());
  }

  // who's held: light that lane, dim the others (no rebuild, so the held button keeps its finger)
  function marks2() {
    const mix = $('mix'); if (!mix) return;
    for (const row of mix.querySelectorAll('.mxRow')) {
      const id = row.dataset.id, t = id && id !== 'R' ? P().tracks.find(x => x.id === id) : null;
      const held = M.listen && M.listen === id, dim = M.listen && !held && !(t && t.group && t.group === M.listen);
      row.classList.toggle('held', !!held); row.classList.toggle('dim', !!dim);
      const hp = row.querySelector('.hp'); hp.classList.toggle('on', !!held); hp.style.background = held ? row.dataset.col : '';
    }
  }
  // while you swipe the lanes: only move them
  function reposition() {
    const ln = $('mix').querySelector('.mxLanes'); if (!ln) return;
    for (const row of ln.querySelectorAll('.mxRow')) row.style.top = (+row.dataset.top - App.V.sy) + 'px';
  }
  // ---------- meters: a thin line under each slider, on the same scale as the ruler; red at the end when it clips ----------
  function meters() {
    let last = 0;
    const tick = t => {
      if (!M.on) return;
      requestAnimationFrame(tick);
      if (t - last < 50) return; last = t; // about 20 times a second
      const playing = App.T.playing;
      for (const row of $('mix').querySelectorAll('.mxRow')) {
        const mt = row._meter; if (!mt) continue;
        const id = row.dataset.id; let lv = 0;
        if (playing && id) {
          const tr = id === 'R' ? null : P().tracks.find(x => x.id === id);
          const ids = id === 'R' ? ['R'] : tr && tr.kind === 'G' ? App.membersOf(tr).map(m => m.id) : [id];
          for (const k of ids) lv = Math.max(lv, Engine.trackLevel(k));
        }
        const q = lv > 1e-5 ? App.dbToPos(20 * Math.log10(lv)) : 0;
        mt.firstChild.style.width = (q * 100) + '%';
        if (lv >= 1) mt._clip = t;
        mt.lastChild.classList.toggle('on', !!mt._clip && t - mt._clip < 1500);
      }
    };
    requestAnimationFrame(tick);
  }

  // ---------- Master: the vertical fader ----------
  function master(h) {
    const c = el('div', { class: 'mxMaster' });
    const g = P().master ?? 1, p = App.volPos(g) * 100;
    const db = el('div', { class: 'db', text: App.dbFmt(g) });
    const v = el('div', { class: 'mxV' });
    v.append(el('div', { class: 'tr' }));
    const fl = el('div', { class: 'fl' }), th = el('div', { class: 'th', 'aria-label': 'Master: drag to set' });
    const place = q => { fl.style.height = `calc(${q}% - ${q / 100 * 20}px)`; th.style.bottom = `calc(10px + ${q}% - ${q / 100 * 20}px)`; };
    place(p);
    M.masterUpd = () => { const gm = P().master ?? 1; place(App.volPos(gm) * 100); db.textContent = App.dbFmt(gm); };
    for (const [d, t] of SCALE_VOL) { const q = App.dbToPos(d) * 100; v.append(el('i', { style: `bottom:calc(10px + ${q}% - ${q / 100 * 20}px)` }), el('b', { class: d === 0 ? 'z' : '', style: `bottom:calc(10px + ${q}% - ${q / 100 * 20}px)`, text: t })); }
    v.append(fl, th);
    th.addEventListener('pointerdown', e => {
      e.preventDefault(); e.stopPropagation();
      const hh = v.getBoundingClientRect().height - 20, p0 = App.volPos(P().master ?? 1), y0 = e.clientY, id = e.pointerId;
      try { th.setPointerCapture(id); } catch (er) {}
      App.remember(); M.active++;
      const move = ev => {
        if (ev.pointerId !== id) return;
        const q = Math.min(1, Math.max(0, p0 - (ev.clientY - y0) / Math.max(1, hh) * FINE));
        let gn = App.fromPos(q); if (Math.abs(20 * Math.log10(Math.max(gn, 1e-9))) < 0.15) gn = 1;
        P().master = gn; Engine.setMaster(gn); place(App.volPos(gn) * 100); db.textContent = App.dbFmt(gn); App.dirty();
      };
      const up = ev => { if (ev.pointerId !== id) return; M.active = Math.max(0, M.active - 1); th.removeEventListener('pointermove', move); th.removeEventListener('pointerup', up); th.removeEventListener('pointercancel', up); App.dirty(); };
      th.addEventListener('pointermove', move); th.addEventListener('pointerup', up); th.addEventListener('pointercancel', up);
    });
    const vp = el('div', { class: 'vp' });
    const bv = el('button', { class: M.pan ? '' : 'on', text: 'Vol' }), bp = el('button', { class: M.pan ? 'on' : '', text: 'Pan' });
    bv.onclick = () => { M.pan = false; paint(true); }; bp.onclick = () => { M.pan = true; paint(true); };
    vp.append(bv, bp);
    c.append(el('h4', { text: 'Master' }), db, v, vp);
    return c;
  }

  // ---------- the whole view ----------
  // what decides the layout; values (slider positions) are refreshed in place
  const sigOf = () => JSON.stringify([M.pan, App.shownRec() && App.shownRec().id, App.lanes().map(t => [t.id, t.kind, t.open, App.colorOf(t)]), App.V.trackH, App.lanesTop()]);
  function refresh() {
    const mix = $('mix');
    for (const row of mix.querySelectorAll('.mxRow')) if (row._update) row._update();
    if (M.masterUpd) M.masterUpd();
    reposition();
  }
  function paint(force) {
    if (!M.on || !App.P) return;
    if (M.scrolling || M.active) { reposition(); return; } // a finger is on something: never pull it away
    const sig = sigOf();
    if (!force && sig === M.sig && $('mix').firstChild) { refresh(); return; }
    M.sig = sig;
    const mix = $('mix'); mix.innerHTML = ''; mix.style.setProperty('--mxM', MW + 'px');
    const V = App.V, top = App.lanesTop(), RH = App.RULER_H, RR = App.R_H;
    const field = el('div', { class: 'mxField' });
    // the volume scale where the ruler was
    const sc = el('div', { class: 'mxScale', style: `height:${RH}px` });
    const inner = el('div', { style: `position:absolute;left:${SL_L}px;right:${SL_R}px;top:0;bottom:0` });
    for (const [p, t, z] of marks()) inner.append(el('b', { class: z ? 'z' : '', style: `left:${p * 100}%`, text: t }), el('i', { style: `left:${p * 100}%` }));
    sc.append(inner);
    field.append(sc);
    // R: the shown recording
    const r = App.shownRec();
    field.append(lane(r, r ? 'R' : null, '#d8d0dc', 'rec', RH, RR));
    // the lanes, scrolled like the heads
    const ln = el('div', { class: 'mxLanes', style: `top:${top}px` });
    const L = App.lanes();
    L.forEach((t, i) => {
      const dim = M.listen && M.listen !== t.id && !(t.group && t.group === M.listen);
      const row = lane(t, t.id, App.colorOf(t), (t.kind === 'G' ? 'grp' : '') + (dim ? ' dim' : ''), i * V.trackH, V.trackH);
      ln.append(row);
    });
    if (!L.length) ln.append(el('div', { class: 'mxNote', style: 'padding:14px', text: 'No tracks yet' }));
    field.append(ln);
    scrollBy(ln);
    mix.append(field, master());
    reposition();
  }
  // a swipe that doesn't start on a slider head or a button scrolls the lanes
  function scrollBy(ln) {
    ln.addEventListener('pointerdown', e => {
      if (e.target.closest('.th,.hp')) return;
      const y0 = e.clientY, s0 = App.V.sy, id = e.pointerId;
      try { ln.setPointerCapture(id); } catch (er) {}
      M.scrolling = true;
      const move = ev => { if (ev.pointerId !== id) return; App.V.sy = s0 - (ev.clientY - y0); App.clampScroll(); App.renderHeads(); };
      const up = ev => { if (ev.pointerId !== id) return; M.scrolling = false; ln.removeEventListener('pointermove', move); ln.removeEventListener('pointerup', up); ln.removeEventListener('pointercancel', up); };
      ln.addEventListener('pointermove', move); ln.addEventListener('pointerup', up); ln.addEventListener('pointercancel', up);
    });
    ln.addEventListener('wheel', e => { e.preventDefault(); M.scrolling = true; App.V.sy += e.deltaY; App.clampScroll(); App.renderHeads(); M.scrolling = false; }, { passive: false });
  }
  return { set, paint, on: () => M.on, listen: () => M.listen, M };
})();
