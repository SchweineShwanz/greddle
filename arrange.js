// Greddle "Arrange tracks": move tracks by dragging their number. Playback and mute/solo keep working.
'use strict';
const Arrange = (() => {
  const $ = id => document.getElementById(id);
  const el = (...a) => App.el(...a);
  const P = () => App.P;
  let S = null;
  const ICON = { play: '<svg viewBox="0 0 18 18" style="width:18px;height:18px;fill:currentColor"><path d="M5 3l10 6-10 6z"/></svg>', stop: '<svg viewBox="0 0 18 18" style="width:16px;height:16px;fill:currentColor"><rect x="3" y="3" width="12" height="12" rx="1.5"/></svg>' };

  function open() {
    if (!P().tracks.length) { App.toast('No tracks yet'); return; }
    S = { changed: false };
    build();
    $('arrange').classList.remove('hidden');
  }
  function close() {
    $('arrange').classList.add('hidden'); $('arrange').innerHTML = ''; S = null;
    App.afterEdit();
  }
  const units = () => P().tracks.filter(t => !t.group);
  function msBtn(t) {
    const b = el('button', { class: 'ms' + (t.ms ? ' ' + t.ms : ''), style: 'width:40px;height:34px;flex:none', text: t.ms === 'm' ? 'M' : t.ms === 's' ? 'S' : '–', 'aria-label': 'Normal, mute or solo' });
    b.onclick = () => { App.remember(); t.ms = t.ms === '' ? 'm' : t.ms === 'm' ? 's' : ''; App.applyAll(); App.dirty(); paint(); };
    return b;
  }
  function mini(t, end) {
    const box = el('div', { style: 'flex:1;position:relative;height:30px;min-width:0;background:#1d1521;border-radius:6px;overflow:hidden' });
    const col = App.colorOf(t);
    const list = t.kind === 'G' ? App.membersOf(t).flatMap(m => m.clips) : t.clips;
    for (const c of list) box.append(el('div', { style: `position:absolute;top:5px;bottom:5px;left:${c.start / end * 100}%;width:${Math.max(0.4, c.len / end * 100)}%;background:${col}66;border:1px solid ${col};border-radius:3px` }));
    return box;
  }
  function row(t, end, member) {
    const r = el('div', { class: 'arow', style: `display:flex;align-items:center;gap:8px;height:46px;padding:0 10px 0 26px;border-bottom:1px solid #3b3042;${member ? 'padding-left:44px;background:#1b1420;' : ''}` });
    r.dataset.id = t.id;
    const h = el('button', { class: 'ahandle', style: `width:76px;flex:none;height:36px;font-weight:800;white-space:nowrap;padding:0 4px;color:${App.colorOf(t)};touch-action:none;${member ? 'opacity:.7' : ''}`, text: (member ? '' : '⋮⋮ ') + App.label(t) });
    if (!member) grab(h, r);
    r.append(h, el('span', { style: 'width:110px;flex:none;font-size:13px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis', text: t.name + (t.kind === 'G' ? ` (${App.membersOf(t).length})` : '') }), msBtn(t), mini(t, end));
    return r;
  }
  function build() {
    const box = $('arrange'); box.innerHTML = '';
    const top = el('div', { class: 'mtop' });
    const bk = el('button', { class: 'back', text: '‹', 'aria-label': 'Back' }); bk.onclick = close;
    top.append(bk, el('h1', { text: 'Arrange tracks' }), el('span', { class: 'note', text: 'Drag a number to move a track. A group moves with its tracks.' }));
    S.list = el('div', { style: 'flex:1;overflow-y:auto;min-height:0;margin-right:14px;position:relative' });
    const bar = el('div', { class: 'irow' });
    S.play = el('button', { class: 'ib', html: ICON.play, 'aria-label': 'Play or pause' });
    S.play.onclick = async () => { if (App.T.playing) App.pause(); else await App.play(); paintBar(); };
    const st = el('button', { class: 'ib', html: ICON.stop, 'aria-label': 'Stop' }); st.onclick = () => { App.stop(); paintBar(); };
    bar.append(S.play, st);
    box.append(top, S.list, bar);
    paint();
  }
  function paintBar() { if (S) S.play.innerHTML = App.T.playing ? '<svg viewBox="0 0 18 18" style="width:18px;height:18px;fill:currentColor"><rect x="4" y="3" width="3.5" height="12" rx="1"/><rect x="10.5" y="3" width="3.5" height="12" rx="1"/></svg>' : ICON.play; }
  function paint() {
    if (!S) return;
    const sc = S.list.scrollTop; S.list.innerHTML = '';
    let end = 16; for (const t of P().tracks) for (const c of t.clips) end = Math.max(end, c.start + c.len);
    for (const u of units()) {
      const wrap = el('div', { class: 'aunit' }); wrap.dataset.id = u.id;
      wrap.append(row(u, end, false));
      if (u.kind === 'G') App.membersOf(u).forEach(m => wrap.append(row(m, end, true)));
      S.list.append(wrap);
    }
    S.list.scrollTop = sc;
    paintBar();
  }
  // dragging a unit (a track, or a group with its tracks) by its number
  // (moving the dragged row in the page would cancel a pointer capture, so the moves are followed on the window)
  function grab(handle, rowEl) {
    handle.addEventListener('pointerdown', e => {
      e.preventDefault();
      const unit = rowEl.parentElement;
      unit.style.opacity = '.6'; unit.style.background = '#2a2030';
      const move = ev => {
        const y = ev.clientY, list = S.list, others = [...list.children].filter(u => u !== unit);
        let before = null;
        for (const u of others) { const r = u.getBoundingClientRect(); if (y < r.top + r.height / 2) { before = u; break; } }
        if (before !== unit.nextSibling) list.insertBefore(unit, before);
        const lr = list.getBoundingClientRect();
        if (y < lr.top + 30) list.scrollTop -= 8; else if (y > lr.bottom - 30) list.scrollTop += 8;
      };
      const up = () => {
        window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); window.removeEventListener('pointercancel', up);
        unit.style.opacity = ''; unit.style.background = '';
        const order = [...S.list.children].map(u => u.dataset.id), p = P();
        if (order.join() === units().map(u => u.id).join()) return;
        App.remember();
        const out = [];
        for (const id of order) { const u = p.tracks.find(t => t.id === id); out.push(u); if (u.kind === 'G') out.push(...App.membersOf(u)); }
        p.tracks = out; App.dirty(); App.applyAll();
      };
      window.addEventListener('pointermove', move); window.addEventListener('pointerup', up); window.addEventListener('pointercancel', up);
    });
  }
  return { open };
})();
