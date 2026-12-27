// Greddle "Select recording": every recording as a lane, newest on top. Only the selected one plays.
'use strict';
const Recs = (() => {
  const $ = id => document.getElementById(id);
  const el = (...a) => App.el(...a);
  const P = () => App.P, spb = () => App.spb();
  const RH = 46, LANE = 52;
  let S = null, cv = null, g = null, W = 0, H = 0, dpr = 1, numTap = {}; // numTap lives outside the list: a tap repaints the list
  const DD = '<svg viewBox="0 0 12 12"><path d="M2 4l4 4 4-4"/></svg>';
  const ICON = { play: '<svg viewBox="0 0 18 18"><path d="M5 3l10 6-10 6z"/></svg>', pause: '<svg viewBox="0 0 18 18"><rect x="4" y="3" width="3.5" height="12" rx="1"/><rect x="10.5" y="3" width="3.5" height="12" rx="1"/></svg>', stop: '<svg viewBox="0 0 18 18"><rect x="4" y="4" width="10" height="10" rx="1.5"/></svg>' };

  function list() {
    const p = P();
    let l = p.recordings.filter(r => r.status !== 'recording' && (S.archived || (!r.archived && !r.trashed)) && (S.tag === 'all' || (S.tag === 'none' ? !r.tag : r.tag === S.tag)));
    if (S.sort === 'newest') l.sort((a, b) => b.created - a.created);
    else if (S.sort === 'oldest') l.sort((a, b) => a.created - b.created);
    else l.sort((a, b) => (a.name || App.label(a)).localeCompare(b.name || App.label(b)));
    return l;
  }
  const selRec = () => P().recordings.find(r => r.id === P().rec.shown) || null;

  function open() {
    const p = P();
    if (!p.recordings.some(r => r.status !== 'recording')) { App.toast('No recordings yet. Press record: every take is kept here.'); return; }
    App.stop();
    S = { tag: 'all', sort: 'newest', archived: false, sel: null, marker: p.marker, ppb: App.V.ppb, sx: App.V.sx, sy: 0, songMute: true, songVol: 0.5 };
    if (!selRec()) p.rec.shown = list()[0] && list()[0].id;
    build();
    $('recs').classList.remove('hidden');
    App.setRecsMode(true); applySong();
    requestAnimationFrame(resize);
  }
  function close() {
    App.stop(); App.setSongGain(1); App.setRecsMode(false); closeMenu();
    $('recs').classList.add('hidden'); $('recs').innerHTML = ''; S = null;
    App.renderHeads(); App.draw(); App.dirty();
  }
  const applySong = () => App.setSongGain(S.songMute ? 0 : S.songVol);

  function build() {
    const box = $('recs'); box.innerHTML = '';
    // open top: the ruler starts right at the top; options at the bottom, transport and volumes above them
    const bk = el('button', { class: 'ib back', style: 'width:42px', 'aria-label': 'Back', html: '<svg viewBox="0 0 16 16" style="width:16px;height:16px;fill:none;stroke:currentColor;stroke-width:1.8"><path d="M10 3L5 8l5 5"/></svg>' }); bk.onclick = close;
    S.tagBtn = el('button', { class: 'ib' }); S.tagBtn.onclick = tagMenu;
    S.sortBtn = el('button', { class: 'ib' }); S.sortBtn.onclick = sortMenu;
    const body = el('div', { class: 'rbody' });
    S.heads = el('div', { class: 'inner' });
    S.count = el('div', { style: 'position:absolute;left:0;right:0;top:0;height:46px;display:flex;align-items:center;padding:0 10px;font-size:12px;color:#ab9fb2;border-bottom:1px solid var(--line);background:var(--side);z-index:1' });
    const hw = el('div', { class: 'rheads' }, S.heads, S.count);
    const area = el('div', { class: 'rcv' }); cv = el('canvas'); area.append(cv); g = cv.getContext('2d');
    body.append(hw, area);
    const bar = el('div', { class: 'irow w' }), faders = el('div', { class: 'irow' });
    S.playBtn = el('button', { class: 'ib', html: ICON.play, 'aria-label': 'Play or pause' });
    S.playBtn.onclick = async () => { if (App.T.playing) App.pause(); else { await App.play(S.sel ? S.sel.a : S.marker, null, true); anim(); } paintBar(); };
    const st = el('button', { class: 'ib', html: ICON.stop, 'aria-label': 'Stop' }); st.onclick = () => { App.stop(); paintBar(); draw(); };
    S.mBtn = el('button', { class: 'ib', style: 'width:44px;font-weight:800', 'aria-label': 'Mute the song' }); S.mBtn.onclick = () => { S.songMute = !S.songMute; applySong(); paintBar(); };
    const song = App.fader('Song', S.songVol, v => { S.songVol = v; if (S.songMute) { S.songMute = false; paintBar(); } applySong(); });
    song.className = 'sl2';
    S.recVol = el('div', { class: 'sl2' });
    const place = el('button', { class: 'ib danger', style: 'white-space:nowrap;display:inline-flex;align-items:center;gap:6px', html: '<svg viewBox="0 0 18 18" style="width:18px;height:18px;fill:none;stroke:currentColor;stroke-width:2;stroke-linecap:round;stroke-linejoin:round;vertical-align:-4px"><path d="M9 3v10M4.5 8.5L9 13l4.5-4.5M4 15.5h10"/></svg> Place' });
    place.onclick = () => { const r = selRec(); if (!r) return; const t = App.placeRec(r, S.sel); if (t) App.toast(`${App.label(r)} placed on ${App.label(t)}. Close this screen to see it.`); };
    S.clickBtn = el('button', { class: 'ib', html: '<svg viewBox="0 0 18 18" style="width:20px;height:20px;fill:none;stroke:currentColor;stroke-width:1.6"><path d="M6 16h6L10 3H8zM9 11l5-6"/></svg>', 'aria-label': 'Metronome on or off' });
    S.clickBtn.onclick = () => { App.toggleClick(); paintBar(); };
    place.style.marginLeft = 'auto';
    faders.append(S.playBtn, st, S.clickBtn, el('span', { style: 'width:8px' }), S.mBtn, song, S.recVol);
    bar.append(bk, S.tagBtn, S.sortBtn, place);
    box.append(body, faders, bar);
    gestures();
    paint();
  }
  function paint() {
    if (!S) return;
    const tg = S.tag === 'all' ? 'all' : S.tag === 'none' ? 'no tag' : ((P().tags.find(t => t.id === S.tag) || {}).name || '?');
    S.tagBtn.textContent = `Tag: ${tg}${S.archived ? ' + archived, trash' : ''} ▾`;
    S.sortBtn.textContent = `Sort: ${S.sort} ▾`;
    S.heads.innerHTML = '';
    S.heads.style.transform = `translateY(${-S.sy}px)`;
    S.count.textContent = list().length + ' recordings';
    const cur = P().rec.shown;
    for (const r of list()) {
      const tag = App.tagOf(r), col = tag ? tag.color : '#ab9fb2';
      const row = el('div', { class: 'rhead' + (r.id === cur ? ' sel' : '') });
      const left = r.trashed ? Math.max(0, 7 - Math.floor((Date.now() - r.trashed) / 864e5)) : 0;
      const num = el('button', { class: 'num', style: `color:${r.id === cur ? App.REC_COLOR : '#f2edf4'}` }, App.label(r) + (r.trashed ? ` · trash, ${left} d` : r.archived ? ' · archived' : ''), el('small', { style: 'color:' + col, text: r.name || (tag ? tag.name : 'no tag') }));
      num.onclick = () => { const n = performance.now(); if (numTap.id === r.id && n - numTap.t < 350) { numTap = {}; jumpTo(r); return; } numTap = { id: r.id, t: n }; choose(r); };
      const dd = el('button', { class: 'dd', html: DD, 'aria-label': 'Recording menu' }); dd.onclick = () => recMenu(r, dd);
      row.append(num, dd); S.heads.append(row);
    }
    paintBar(); draw();
  }
  function paintBar() {
    if (!S) return;
    S.playBtn.innerHTML = App.T.playing ? ICON.pause : ICON.play;
    S.mBtn.textContent = 'M'; S.mBtn.classList.toggle('on2', S.songMute);
    S.clickBtn.style.cssText = App.clickOn() ? 'border-color:#ffcf5a;color:#ffcf5a;background:#3a3018' : '';
    S.mBtn.style.cssText = 'width:44px;font-weight:800;' + (S.songMute ? 'background:#ffcf5a;color:#241b05;border:0' : '');
    S.recVol.innerHTML = '';
    const r = selRec();
    if (r) { const f = App.fader('Recording', r.vol ?? 1, v => { r.vol = v; App.applyAll(); App.dirty(); }); f.className = 'sl2'; S.recVol.append(...f.childNodes); }
  }
  function choose(r) { P().rec.shown = r.id; App.applyAll(); closeMenu(); paint(); if (App.T.playing) { App.pause(); App.play(null, null, true); } }
  // double tap: view and marker to the start of that recording
  function jumpTo(r) { S.sx = Math.max(0, r.start * S.ppb - 40); S.marker = r.start; S.sel = null; if (App.T.playing) App.stop(); choose(r); }

  // ---------- menus ----------
  function pick(title, items) {
    App.dialog((d, close) => {
      d.append(el('h3', { text: title }));
      items.forEach(([t, on, f]) => { const b = el('button', { class: on ? 'primary' : '', text: t }); b.onclick = () => { close(); f(); }; d.append(b); });
    });
  }
  function tagMenu() {
    pick('Show recordings with tag', [
      ['All', S.tag === 'all', () => { S.tag = 'all'; paint(); }],
      ['No tag', S.tag === 'none', () => { S.tag = 'none'; paint(); }],
      ...P().tags.map(t => [t.name, S.tag === t.id, () => { S.tag = t.id; paint(); }]),
      [S.archived ? 'Hide archived and trash' : 'Also show archived and trash', false, () => { S.archived = !S.archived; paint(); }]]);
  }
  function sortMenu() { pick('Sort', [['newest', S.sort === 'newest', () => { S.sort = 'newest'; paint(); }], ['oldest', S.sort === 'oldest', () => { S.sort = 'oldest'; paint(); }], ['name', S.sort === 'name', () => { S.sort = 'name'; paint(); }]]); }
  let menu = null;
  function closeMenu() { if (menu) { menu.remove(); menu = null; } }
  function recMenu(r, anchor, fx, fy) {
    if (menu && menu.dataset.id === r.id) { closeMenu(); return; }
    closeMenu();
    menu = el('div', { class: 'rmenu' }); menu.dataset.id = r.id;
    const f = App.files.get(r.file);
    menu.append(el('div', { class: 'thead' }, el('span', { class: 'tn', style: 'color:' + App.REC_COLOR, text: App.recName(r) }), el('span', { class: 'note', text: f ? (f.length / f.rate).toFixed(1) + ' s' : '' })));
    menu.append(App.fader('Volume', r.vol ?? 1, v => { r.vol = v; App.applyAll(); App.dirty(); paintBar(); }));
    if (r.loop) {
      const v = el('b', { style: 'flex:1;text-align:center', text: `take ${r.loop.take + 1} of ${r.loop.n}` });
      const step = d => { r.loop.take = Math.max(0, Math.min(r.loop.n - 1, r.loop.take + d)); v.textContent = `take ${r.loop.take + 1} of ${r.loop.n}`; App.applyAll(); App.dirty(); draw(); if (App.T.playing && r.id === P().rec.shown) { App.pause(); App.play(); } };
      const mk = (t, d) => { const b = el('button', { class: 'c', style: 'width:48px', text: t }); b.onclick = () => step(d); return b; };
      menu.append(el('div', { class: 'row' }, el('span', { class: 'lbl', text: 'Take' }), mk('−', -1), v, mk('+', 1)));
    }
    const b = (t, fn, cls) => { const e = el('button', { text: t, class: cls || '' }); e.onclick = fn; return e; };
    menu.append(el('div', { class: 'grid2' },
      b('Name and tag…', () => { closeMenu(); App.renameTagDialog(r, null, paint); }),
      b('Place on track', () => { closeMenu(); const t = App.placeRec(r, S.sel); if (t) App.toast(`${App.label(r)} placed on ${App.label(t)}`); }),
      r.trashed ? b('Restore from trash', () => { closeMenu(); delete r.trashed; App.applyAll(); App.dirty(); paint(); App.toast(`${App.label(r)} is back`); }) :
        b('Move to trash', () => { closeMenu(); App.trashRec(r); paint(); }, 'danger'),
      (r.archived || r.trashed) ? b('Delete for good…', () => { closeMenu(); deleteForGood(r); }, 'danger') : null,
      b(r.archived ? 'Unarchive' : 'Archive', () => { closeMenu(); r.archived = !r.archived; if (r.archived && P().rec.shown === r.id) { const n = list()[0]; P().rec.shown = n ? n.id : null; } App.applyAll(); App.dirty(); paint(); App.toast(r.archived ? `${App.label(r)} archived. It is never deleted; “Also show archived” brings it back.` : `${App.label(r)} is back`); })));
    const ar = anchor ? anchor.getBoundingClientRect() : { right: fx + 10, top: fy - 30 };
    let left = ar.right + 6; if (!anchor && left + 330 > window.innerWidth) left = fx - 340;
    menu.style.left = Math.max(4, Math.min(window.innerWidth - 330, left)) + 'px';
    menu.style.top = Math.max(4, Math.min(window.innerHeight - 260, ar.top)) + 'px';
    $('recs').append(menu);
  }

  // archived or trashed recording, deleted now: if clips still use it, they are listed and it asks twice
  async function deleteForGood(r) {
    const p = P(), all = await DB.allProjects(), users = [];
    for (const q of [...all.filter(q => q.id !== p.id), p]) {
      const walk = (t, fused) => { if (t.clips.some(c => c.file === r.file)) users.push(`${q.id === p.id ? '' : q.name + ': '}${App.label(t)} ${t.name}${fused ? ' (fused original)' : ''}`); (t.fused || []).forEach(x => walk(x, true)); };
      q.tracks.forEach(t => walk(t, false));
    }
    const doIt = async () => {
      p.recordings = p.recordings.filter(x => x !== r);
      if (p.rec.shown === r.id) p.rec.shown = null;
      const f = await DB.getFile(r.file); if (f) await DB.deleteFile(f);
      App.files.delete(r.file); App.applyAll(); App.dirty(); App.draw(); paint();
      App.toast(`${App.label(r)} deleted for good`);
    };
    const ask = (title, text, btn, then) => App.dialog((d, close) => {
      const y = el('button', { class: 'danger', text: btn }); y.onclick = () => { close(); then(); };
      const c = el('button', { text: 'Cancel' }); c.onclick = close;
      d.append(el('h3', { text: title }), el('p', { class: 'note', style: 'font-size:14px', text }), el('div', { class: 'btnrow' }, c, y));
    });
    if (!users.length) { ask(`Delete ${App.label(r)} for good?`, 'No clip uses this recording. It is gone for good after this.', 'Delete', doIt); return; }
    ask(`${App.label(r)} is still used`, `These clips play it and will go silent: ${users.join(', ')}.`, 'Delete anyway…',
      () => ask('Are you sure?', `${users.length} clip${users.length > 1 ? 's' : ''} will be silent from now on. This can't be undone.`, 'Yes, delete it', doIt));
  }

  // ---------- drawing ----------
  function resize() {
    if (!cv) return;
    const r = cv.getBoundingClientRect(); dpr = window.devicePixelRatio || 1; W = r.width; H = r.height;
    cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr); draw();
  }
  const bx = b => b * S.ppb - S.sx, xb = x => (x + S.sx) / S.ppb;
  function rr(x, y, w, h, r) { r = Math.max(0, Math.min(r, w / 2, h / 2)); g.beginPath(); g.moveTo(x + r, y); g.arcTo(x + w, y, x + w, y + h, r); g.arcTo(x + w, y + h, x, y + h, r); g.arcTo(x, y + h, x, y, r); g.arcTo(x, y, x + w, y, r); g.closePath(); }
  function draw() {
    if (!S || !g || !W) return;
    const p = P(), bpb = p.bpb, s = spb(), recs = list(), cur = p.rec.shown;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.fillStyle = '#17111a'; g.fillRect(0, 0, W, H);
    const b0 = xb(0), b1 = xb(W);
    for (let bar = Math.max(0, Math.floor(b0 / bpb)); bar * bpb <= b1; bar++) { const x = Math.round(bx(bar * bpb)) + .5; g.strokeStyle = '#2c2232'; g.beginPath(); g.moveTo(x, RH); g.lineTo(x, H); g.stroke(); }
    g.save(); g.beginPath(); g.rect(0, RH, W, H - RH); g.clip();
    recs.forEach((r, i) => {
      const y = RH + i * LANE - S.sy; if (y > H || y + LANE < RH) return;
      if (r.id === cur) { g.fillStyle = 'rgba(255,138,128,.08)'; g.fillRect(0, y, W, LANE); }
      const c = App.recClip(r), f = App.files.get(r.file), tag = App.tagOf(r), col = r.id === cur ? App.REC_COLOR : tag ? tag.color : '#b8aec0';
      const x1 = bx(c.start), x2 = bx(c.start + c.len), py = y + 5, ph = LANE - 10;
      if (x2 < 0 || x1 > W) { g.strokeStyle = '#3b3042'; g.beginPath(); g.moveTo(0, y + LANE - .5); g.lineTo(W, y + LANE - .5); g.stroke(); return; } // off screen: no name pinned to the edge
      g.globalAlpha = r.id === cur ? 1 : 0.6;
      g.fillStyle = col + '2e'; rr(x1 + 1, py, x2 - x1 - 2, ph, 6); g.fill();
      if (f && f.peaks) {
        const pk = f.peaks, mid = py + ph / 2 + 5, amp = (ph - 16) / 2; g.fillStyle = col + 'b0';
        for (let x = Math.max(0, Math.floor(x1 + 2)); x < Math.min(W, x2 - 2); x++) {
          const ta = c.offset + (xb(x) - c.start) * s, tb = c.offset + (xb(x + 1) - c.start) * s;
          const i0 = Math.floor(ta * f.rate / Media.PEAK), i1 = Math.ceil(tb * f.rate / Media.PEAK);
          let lo = 0, hi = 0; for (let k = Math.max(0, i0); k < Math.min(pk.mn.length, Math.max(i0 + 1, i1)); k++) { if (pk.mn[k] < lo) lo = pk.mn[k]; if (pk.mx[k] > hi) hi = pk.mx[k]; }
          g.fillRect(x, mid - Math.min(1, hi) * amp, 1, Math.max(1, (Math.min(1, hi) - Math.max(-1, lo)) * amp));
        }
      }
      g.strokeStyle = col; g.lineWidth = r.id === cur ? 2 : 1; rr(x1 + 1.5, py + .5, x2 - x1 - 3, ph - 1, 6); g.stroke(); g.lineWidth = 1;
      g.save(); g.beginPath(); g.rect(x1, py, x2 - x1 - 4, ph); g.clip();
      g.fillStyle = '#f2edf4'; g.font = '600 11px system-ui, sans-serif'; g.textBaseline = 'top';
      g.fillText((r.loop ? `loop · take ${r.loop.take + 1} of ${r.loop.n}${r.loop.partial && r.loop.take === r.loop.n - 1 ? ' (unfinished)' : ''}` : f ? f.name : '') + (r.trashed ? ' · in trash' : r.archived ? ' · archived' : ''), Math.max(x1, 0) + 6, py + 3);
      g.restore();
      g.globalAlpha = 1;
      g.strokeStyle = '#3b3042'; g.beginPath(); g.moveTo(0, y + LANE - .5); g.lineTo(W, y + LANE - .5); g.stroke();
    });
    g.restore();
    if (S.sel) { const a = bx(S.sel.a), b = bx(S.sel.b); g.fillStyle = 'rgba(127,212,224,.10)'; g.fillRect(a, RH, b - a, H); }
    // ruler
    g.fillStyle = '#1d1521'; g.fillRect(0, 0, W, RH);
    if (S.sel) { const a = bx(S.sel.a), b = bx(S.sel.b); g.fillStyle = 'rgba(127,212,224,.30)'; g.fillRect(a, 0, b - a, RH); }
    let every = 1; while (every * bpb * S.ppb < 30) every *= 2;
    g.font = '700 14px system-ui, sans-serif'; g.textBaseline = 'top';
    for (let bar = Math.max(0, Math.floor(b0 / bpb)); bar * bpb <= b1; bar++) {
      const x = bx(bar * bpb); g.fillStyle = '#4a3d52'; g.fillRect(Math.round(x), 24, 1, RH - 24);
      if (bar % every === 0) { g.fillStyle = '#f2edf4'; g.fillText(String(bar + 1), x + 4, 5); }
    }
    const mx = bx(S.marker); g.fillStyle = '#f2edf4'; g.beginPath(); g.moveTo(mx - 7, RH); g.lineTo(mx + 7, RH); g.lineTo(mx, RH - 10); g.closePath(); g.fill();
    g.strokeStyle = '#3b3042'; g.beginPath(); g.moveTo(0, RH - .5); g.lineTo(W, RH - .5); g.stroke();
    const x = bx(App.T.playing ? App.currentBeat() : (S.sel ? S.sel.a : S.marker));
    g.fillStyle = App.T.playing ? '#f2edf4' : 'rgba(242,237,244,.75)'; g.fillRect(Math.round(x) - 1, 0, 2, H);
  }
  function anim() { const step = () => { if (!S) return; draw(); if (App.T.playing) requestAnimationFrame(step); else paintBar(); }; requestAnimationFrame(step); }

  // ---------- gestures ----------
  function gestures() {
    const pts = new Map(); let gs = null, lastTap = {};
    const snap = b => Math.max(0, Math.round(b) );
    cv.addEventListener('pointerdown', e => {
      cv.setPointerCapture(e.pointerId); closeMenu();
      pts.set(e.pointerId, { x: e.offsetX, y: e.offsetY });
      if (pts.size === 2) { const [p1, p2] = [...pts.values()]; gs = { k: 'pinch', d0: Math.abs(p1.x - p2.x) || 1, ppb0: S.ppb, b: xb((p1.x + p2.x) / 2), mx: (p1.x + p2.x) / 2 }; return; }
      const x = e.offsetX, y = e.offsetY;
      gs = { k: y < RH ? 'rpend' : 'tpend', x0: x, y0: y, sx0: S.sx, sy0: S.sy };
      if (y >= RH) { const g0 = gs; gs.long = setTimeout(() => { if (gs === g0 && gs.k === 'tpend') { const r = list()[Math.floor((y - RH + S.sy) / LANE)]; if (r) { if (navigator.vibrate) navigator.vibrate(15); const rr = cv.getBoundingClientRect(); recMenu(r, null, rr.left + x, rr.top + y); } gs.k = 'done'; } }, 500); }
    });
    cv.addEventListener('pointermove', e => {
      if (!pts.has(e.pointerId) || !gs) return;
      pts.set(e.pointerId, { x: e.offsetX, y: e.offsetY });
      const x = e.offsetX, y = e.offsetY, far = Math.hypot(x - gs.x0, y - gs.y0) > 10;
      if (gs.k === 'pinch') { const [p1, p2] = [...pts.values()]; if (!p2) return; S.ppb = Math.min(400, Math.max(0.6, gs.ppb0 * (Math.abs(p1.x - p2.x) || 1) / gs.d0)); S.sx = Math.max(0, gs.b * S.ppb - gs.mx); draw(); return; }
      if (gs.k === 'rpend' && far) { gs.k = 'select'; gs.anchor = snap(xb(gs.x0)); }
      if (gs.k === 'select') { const b = snap(xb(x)); S.sel = b === gs.anchor ? null : { a: Math.min(b, gs.anchor), b: Math.max(b, gs.anchor) }; if (S.sel) S.marker = S.sel.a; draw(); return; }
      if (gs.k === 'tpend' && far) { gs.k = 'scroll'; clearTimeout(gs.long); }
      if (gs.k === 'scroll') {
        S.sx = Math.max(0, gs.sx0 - (x - gs.x0));
        S.sy = Math.max(0, Math.min(Math.max(0, list().length * LANE - (H - RH) + 20), gs.sy0 - (y - gs.y0)));
        S.heads.style.transform = `translateY(${-S.sy}px)`; draw();
      }
    });
    const end = e => {
      pts.delete(e.pointerId);
      if (!gs) return;
      if (gs.k === 'pinch') { if (!pts.size) gs = null; return; }
      if (gs.k === 'rpend') { S.marker = snap(xb(gs.x0)); S.sel = null; draw(); }
      clearTimeout(gs.long);
      if (gs.k === 'tpend') {
        const r = list()[Math.floor((gs.y0 - RH + S.sy) / LANE)];
        if (r) { const n = performance.now(); if (lastTap.id === r.id && n - lastTap.t < 300) { jumpTo(r); lastTap = {}; } else { lastTap = { id: r.id, t: n }; choose(r); } }
      }
      gs = null;
    };
    cv.addEventListener('pointerup', end); cv.addEventListener('pointercancel', end);
    window.addEventListener('resize', () => { if (S) resize(); });
    window.addEventListener('greddle-resize', () => { if (S) resize(); });
  }

  return { open, get state() { return S; } };
})();
