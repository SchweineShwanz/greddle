// Greddle lists: "Select recording" (every recording, at its place in the song) and the Imports list
// (every imported file, all starting at 0:00). Same screen, a switch between the two.
// Folders: Active = used on a track, Archive = not used, Trash = deleted for good after 7 days.
'use strict';
const Recs = (() => {
  const $ = id => document.getElementById(id);
  const el = (...a) => App.el(...a);
  const P = () => App.P, spb = () => App.spb();
  const RH = 46, LANE = 52;
  let S = null, cv = null, g = null, W = 0, H = 0, dpr = 1, numTap = {}; // numTap lives outside the list: a tap repaints the list
  const mem = { rec: { folder: null, tag: 'all', sort: 'newest' }, imp: { folder: null, tag: 'all', sort: 'newest' } };
  const DD = '<svg viewBox="0 0 12 12"><path d="M2 4l4 4 4-4"/></svg>';
  const ICON = {
    play: '<svg viewBox="0 0 18 18"><path d="M5 3l10 6-10 6z"/></svg>',
    pause: '<svg viewBox="0 0 18 18"><rect x="4" y="3" width="3.5" height="12" rx="1"/><rect x="10.5" y="3" width="3.5" height="12" rx="1"/></svg>',
    stop: '<svg viewBox="0 0 18 18"><rect x="4" y="4" width="10" height="10" rx="1.5"/></svg>',
    start: '<svg viewBox="0 0 18 18"><path d="M4 3h2v12H4zM15 3L7 9l8 6z"/></svg>',
    rec: '<svg viewBox="0 0 18 18" style="width:14px;height:14px"><circle cx="9" cy="9" r="6" fill="#ff8a80"/></svg>',
    folder: '<svg viewBox="0 0 18 18" class="pl"><path d="M2 5h5l1.5 2H16v7.5H2z"/></svg>',
    trash: '<svg viewBox="0 0 18 18" style="width:16px;height:16px;fill:none;stroke:currentColor;stroke-width:1.5"><path d="M3.5 5h11M7 5V3h4v2M5 5l.8 10h6.4L13 5M7.5 8v5M10.5 8v5"/></svg>',
    add: '<svg viewBox="0 0 16 16" class="pl"><path d="M8 3v10M3 8h10"/></svg>',
  };
  const FOLDERS = [['active', 'Active'], ['archive', 'Archive'], ['trash', 'Trash']];
  const isRec = () => S && S.mode === 'rec';
  const fileOf = it => App.files.get(it.file);
  const durOf = it => { const f = fileOf(it); return f ? f.length / f.rate : 0; };
  const daysLeft = it => Math.max(0, 7 - Math.floor((Date.now() - it.trashed) / 864e5));
  const nameOf = it => isRec() ? App.recName(it) : App.label(it) + ' · ' + it.name;

  // ---------- what is listed ----------
  function all() { const p = P(); return S.mode === 'rec' ? p.recordings.filter(r => r.status !== 'recording') : p.imports; }
  function list() {
    const u = App.usedSet();
    let l = all().filter(r => App.folderOf(r, u) === S.folder && (S.tag === 'all' || (S.tag === 'none' ? !r.tag : r.tag === S.tag)));
    if (S.sort === 'newest') l.sort((a, b) => b.created - a.created);
    else if (S.sort === 'oldest') l.sort((a, b) => a.created - b.created);
    else l.sort((a, b) => (a.name || App.label(a)).localeCompare(b.name || App.label(b)));
    return l;
  }
  const cur = () => isRec() ? P().recordings.find(r => r.id === P().rec.shown) || null : P().imports.find(r => r.id === S.cur) || null;

  // ---------- open, switch, close ----------
  function open(mode = 'rec') {
    if (typeof Rec !== 'undefined' && Rec.live && Rec.live()) { App.toast('Stop recording first'); return; }
    const p = P();
    if (mode === 'rec' && !p.recordings.some(r => r.status !== 'recording')) { App.toast('No recordings yet. Press record: every take is kept here.'); return; }
    App.stop();
    const m = mem[mode], u = App.usedSet();
    S = { mode, folder: m.folder, tag: m.tag, sort: m.sort, sel: null, sy: 0, songMute: true, songVol: 0.5, cur: null };
    if (mode === 'rec') {
      Object.assign(S, { marker: p.marker, ppb: App.V.ppb, sx: App.V.sx });
      const r = cur(); if (r) S.folder = App.folderOf(r, u);
      App.setRecsMode(true);
    } else {
      Object.assign(S, { marker: 0, ppb: App.V.ppb, sx: 0 }); // every import starts at bar 1
      App.setPreview(null);
    }
    if (!S.folder) S.folder = all().some(r => App.folderOf(r, u) === 'archive') ? 'archive' : all().some(r => App.folderOf(r, u) === 'active') ? 'active' : 'archive';
    if (mode === 'rec' && !cur()) p.rec.shown = list()[0] && list()[0].id;
    if (mode === 'imp') { const l = list(); S.cur = l[0] ? l[0].id : null; }
    build();
    $('recs').classList.remove('hidden');
    applySong();
    requestAnimationFrame(resize);
  }
  function leave() {
    App.stop(); App.setSongGain(1); App.setRecsMode(false); App.setPreview(null); closeMenu();
    mem[S.mode] = { folder: S.folder, tag: S.tag, sort: S.sort };
  }
  function close() {
    leave();
    $('recs').classList.add('hidden'); $('recs').innerHTML = ''; S = null;
    App.renderHeads(); App.draw(); App.dirty();
  }
  function switchMode() {
    const to = isRec() ? 'imp' : 'rec';
    if (to === 'rec' && !P().recordings.some(r => r.status !== 'recording')) { App.toast('No recordings yet'); return; }
    leave(); $('recs').innerHTML = ''; S = null; open(to);
  }
  const applySong = () => { if (isRec()) App.setSongGain(S.songMute ? 0 : S.songVol); };

  // ---------- the screen ----------
  function build() {
    const box = $('recs'); box.innerHTML = '';
    const bk = el('button', { class: 'ib back', style: 'width:42px', 'aria-label': 'Back', html: '<svg viewBox="0 0 16 16" style="width:16px;height:16px;fill:none;stroke:currentColor;stroke-width:1.8"><path d="M10 3L5 8l5 5"/></svg>' }); bk.onclick = close;
    S.folderBtn = el('button', { class: 'ib' }); S.folderBtn.onclick = folderMenu;
    S.tagBtn = el('button', { class: 'ib' }); S.tagBtn.onclick = tagMenu;
    S.sortBtn = el('button', { class: 'ib' }); S.sortBtn.onclick = sortMenu;
    const body = el('div', { class: 'rbody' });
    S.heads = el('div', { class: 'inner' });
    S.count = el('div', { style: 'position:absolute;left:0;right:0;top:0;height:46px;display:flex;align-items:center;padding:0 10px;font-size:12px;color:#ab9fb2;border-bottom:1px solid var(--line);background:var(--side);z-index:1' });
    const hw = el('div', { class: 'rheads' }, S.heads, S.count);
    const area = el('div', { class: 'rcv' }); cv = el('canvas'); area.append(cv); g = cv.getContext('2d');
    body.append(hw, area);
    const bar = el('div', { class: 'irow w' }), top = el('div', { class: 'irow' });
    // switch between the two lists, left of Play
    const sw = el('button', { class: 'ib swt', html: (isRec() ? ICON.folder + ' Imports' : ICON.rec + ' Recordings') });
    sw.onclick = switchMode;
    S.playBtn = el('button', { class: 'ib', style: 'width:84px', html: ICON.play, 'aria-label': 'Play or stop' });
    S.playBtn.onclick = togglePlay;
    const st = el('button', { class: 'ib', style: 'width:52px', html: ICON.start, 'aria-label': 'Back to the start' }); st.onclick = () => { S.marker = 0; S.sx = 0; if (App.T.playing) { App.stop(); play(); } draw(); };
    S.vol = el('div', { class: 'sl2' });
    if (isRec()) {
      S.mBtn = el('button', { class: 'ib', style: 'width:44px;font-weight:800', 'aria-label': 'Mute the song' }); S.mBtn.onclick = () => { S.songMute = !S.songMute; applySong(); paintBar(); };
      const song = App.fader('Song', S.songVol, v => { S.songVol = v; if (S.songMute) { S.songMute = false; paintBar(); } applySong(); });
      song.className = 'sl2';
      S.clickBtn = el('button', { class: 'ib', html: '<svg viewBox="0 0 18 18" style="width:20px;height:20px;fill:none;stroke:currentColor;stroke-width:1.6"><path d="M6 16h6L10 3H8zM9 11l5-6"/></svg>', 'aria-label': 'Metronome on or off' });
      S.clickBtn.onclick = () => { App.toggleClick(); paintBar(); };
      top.append(sw, S.playBtn, S.clickBtn, S.mBtn, song, S.vol);
    } else top.append(sw, S.playBtn, st, S.vol);
    S.placeBtn = el('button', { class: 'ib place', html: App.PLACE_ICON + ' Place' + (isRec() ? '' : ' ▾') });
    S.placeBtn.onclick = () => { const r = cur(); if (!r) { App.toast('Choose one first'); return; } if (isRec()) placeRec(r); else placeMenu(r, S.placeBtn); };
    const spacer = el('span', { style: 'flex:1' });
    S.emptyBtn = el('button', { class: 'ib', style: 'color:#ff8a80;border-color:#ff8a8055', html: ICON.trash + ' Empty trash' });
    S.emptyBtn.onclick = () => emptyTrash();
    if (isRec()) bar.append(bk, S.folderBtn, S.tagBtn, S.sortBtn, spacer, S.placeBtn, S.emptyBtn);
    else {
      const add = el('button', { class: 'ib', html: ICON.add + ' Add files' });
      const inp = el('input', { type: 'file', accept: 'audio/*,.wav,.mp3,.m4a,.ogg,.flac,.aac', multiple: true, hidden: true });
      add.onclick = () => inp.click();
      inp.onchange = () => { const l = [...inp.files]; inp.value = ''; if (l.length) addFiles(l); };
      bar.append(bk, S.folderBtn, S.tagBtn, S.sortBtn, spacer, add, inp, S.placeBtn, S.emptyBtn);
    }
    box.append(body, top, bar);
    gestures();
    paint();
  }
  function paint() {
    if (!S) return;
    const tg = S.tag === 'all' ? 'all' : S.tag === 'none' ? 'no tag' : ((P().tags.find(t => t.id === S.tag) || {}).name || '?');
    S.folderBtn.innerHTML = `Folder: <b>${FOLDERS.find(f => f[0] === S.folder)[1]}</b> ▾`;
    S.tagBtn.textContent = `Tag: ${tg} ▾`;
    S.sortBtn.textContent = `Sort: ${S.sort} ▾`;
    S.placeBtn.style.display = S.folder === 'trash' ? 'none' : '';
    S.emptyBtn.style.display = S.folder === 'trash' && list().length ? '' : 'none';
    S.heads.innerHTML = '';
    S.heads.style.transform = `translateY(${-S.sy}px)`;
    const l = list(), n = l.length;
    S.count.textContent = isRec() ? `${n} recording${n === 1 ? '' : 's'}` : `${n} import${n === 1 ? '' : 's'}`;
    const c = cur();
    for (const r of l) {
      const tag = App.tagOf(r), col = tag ? tag.color : '#ab9fb2', on = c && r.id === c.id;
      const row = el('div', { class: 'rhead' + (on ? ' sel' : '') + (isRec() ? '' : ' imp') });
      const num = el('button', { class: 'num', style: `color:${on ? (isRec() ? App.REC_COLOR : '#7fd4e0') : '#f2edf4'}` }, App.label(r) + (r.trashed ? ` · ${daysLeft(r)} d` : ''), el('small', { style: 'color:' + col, text: r.name || (tag ? tag.name : 'no tag') }));
      num.onclick = () => { const t = performance.now(); if (numTap.id === r.id && t - numTap.t < 350) { numTap = {}; jumpTo(r); return; } numTap = { id: r.id, t }; choose(r); };
      const dd = el('button', { class: 'dd', html: DD, 'aria-label': 'Menu' }); dd.onclick = () => itemMenu(r, dd);
      row.append(num, dd); S.heads.append(row);
    }
    if (!n) S.heads.append(el('div', { style: 'padding:12px 10px;font-size:12px;color:#8a7e91', text: S.folder === 'trash' ? 'The trash is empty' : S.folder === 'active' ? 'Nothing here is used on a track yet' : isRec() ? 'Nothing in the Archive' : 'Nothing here yet. Add files puts them in the Archive.' }));
    paintBar(); draw();
  }
  function paintBar() {
    if (!S) return;
    S.playBtn.innerHTML = App.T.playing ? ICON.stop : ICON.play;
    if (isRec()) {
      S.clickBtn.style.cssText = App.clickOn() ? 'border-color:#ffcf5a;color:#ffcf5a;background:#3a3018' : '';
      S.mBtn.textContent = 'M';
      S.mBtn.style.cssText = 'width:44px;font-weight:800;' + (S.songMute ? 'background:#ffcf5a;color:#241b05;border:0' : '');
    }
    S.vol.innerHTML = '';
    const r = cur();
    if (r) { const f = App.fader(isRec() ? 'Rec' : 'Vol', r.vol ?? 1, v => setVol(r, v)); S.vol.append(...f.childNodes); }
  }
  function setVol(r, v) { r.vol = v; if (!isRec() && S.preview && S.preview.item === r.id) S.preview.vol = v * App.normOf(r); App.applyAll(); App.dirty(); }
  function choose(r) {
    if (isRec()) P().rec.shown = r.id; else S.cur = r.id;
    App.applyAll(); closeMenu(); paint();
    if (App.T.playing) { App.stop(); play(); }
  }
  // double tap: view and marker to the start
  function jumpTo(r) {
    if (isRec()) { S.sx = Math.max(0, r.start * S.ppb - 40); S.marker = r.start; } else { S.sx = 0; S.marker = 0; }
    S.sel = null; if (App.T.playing) App.stop(); choose(r);
  }

  // ---------- playback ----------
  function previewTrack(r) {
    const f = fileOf(r); if (!f) return null;
    return { id: 'P', item: r.id, vol: (r.vol ?? 1) * App.normOf(r), clips: [{ id: 'p' + r.id, file: r.file, start: 0, len: (f.length / f.rate) / spb(), offset: 0, gain: 1, env: null, mute: false }] };
  }
  async function play() {
    if (isRec()) { await App.play(S.sel ? S.sel.a : S.marker, null, true); anim(); return; }
    const r = cur(); if (!r) return;
    S.preview = previewTrack(r); App.setPreview(S.preview);
    if (S.marker >= durOf(r) / spb()) S.marker = 0;
    await App.play(S.marker, null, true); anim();
  }
  async function togglePlay() { if (App.T.playing) App.stop(); else await play(); paintBar(); draw(); }
  const nowSec = () => App.currentBeat() * spb();
  function anim() {
    const step = () => {
      if (!S) return;
      if (!isRec() && App.T.playing) { const r = cur(); if (r && App.currentBeat() >= durOf(r) / spb()) { App.stop(); paintBar(); } } // a file ends: stop
      draw(); if (App.T.playing) requestAnimationFrame(step); else paintBar();
    };
    requestAnimationFrame(step);
  }

  // ---------- placing ----------
  function placeRec(r) { const t = App.placeRec(r, S.sel); if (t) { App.toast(`${App.label(r)} placed on ${App.label(t)}, now in Active. Close this screen to see it.`); paint(); } }
  function placeMenu(r, anchor) {
    pick(`Place ${App.label(r)} · new track at the bottom`, [
      ['Place at start', false, () => { if (App.placeImport(r, 'start')) paint(); }],
      ['Place at marker', false, () => { if (App.placeImport(r, 'marker')) paint(); }],
      ['Place advanced…', false, () => { App.stop(); AdvImport.openStored(r).then(() => {}); }]]);
  }
  async function addFiles(l) {
    if (!(await App.longOk(l))) return;
    let n = 0;
    for (const file of l) {
      try {
        App.busy(true, `Adding ${file.name}…`);
        const f = await Media.importFile(file, q => { $('busyText').textContent = `Adding ${file.name}… ${Math.round(q * 100)}%`; });
        App.files.set(f.id, f);
        const im = App.newImport(f); S.cur = im.id; n++;
      } catch (e) { App.toast(`Could not read ${file.name}: ${e.message}`); }
    }
    App.busy(false); App.dirty();
    if (n) { S.folder = 'archive'; paint(); App.toast(`${n} file${n > 1 ? 's' : ''} added to the Archive. Place puts ${n > 1 ? 'one' : 'it'} on a track.`); }
  }

  // ---------- menus ----------
  function pick(title, items) {
    App.dialog((d, close) => {
      d.append(el('h3', { text: title }));
      items.forEach(([t, on, f]) => { const b = el('button', { class: on ? 'primary' : '', text: t }); b.onclick = () => { close(); f(); }; d.append(b); });
    }, true);
  }
  function folderMenu() {
    const u = App.usedSet(), cnt = k => all().filter(r => App.folderOf(r, u) === k).length;
    pick('Folder', [
      [`Active · used on a track (${cnt('active')})`, S.folder === 'active', () => setFolder('active')],
      [`Archive · not used (${cnt('archive')})`, S.folder === 'archive', () => setFolder('archive')],
      [`Trash · deleted for good after 7 days (${cnt('trash')})`, S.folder === 'trash', () => setFolder('trash')]]);
  }
  function setFolder(k) { S.folder = k; S.sy = 0; const l = list(); if (!isRec() && !l.some(r => r.id === S.cur)) S.cur = l[0] ? l[0].id : null; paint(); }
  function tagMenu() {
    pick('Show with tag', [
      ['All', S.tag === 'all', () => { S.tag = 'all'; paint(); }],
      ['No tag', S.tag === 'none', () => { S.tag = 'none'; paint(); }],
      ...P().tags.map(t => [t.name, S.tag === t.id, () => { S.tag = t.id; paint(); }])]);
  }
  function sortMenu() { pick('Sort', [['newest', S.sort === 'newest', () => { S.sort = 'newest'; paint(); }], ['oldest', S.sort === 'oldest', () => { S.sort = 'oldest'; paint(); }], ['name', S.sort === 'name', () => { S.sort = 'name'; paint(); }]]); }

  let menu = null, menuAt = null;
  function closeMenu() { if (menu) { menu.remove(); menu = null; } }
  // the dropdown: what it offers depends on the folder
  function itemMenu(r, anchor, fx, fy) {
    if (menu && menu.dataset.id === r.id && !fx) { closeMenu(); return; }
    closeMenu();
    menuAt = { r, anchor, fx, fy };
    const folder = App.folderOf(r);
    menu = el('div', { class: 'rmenu' }); menu.dataset.id = r.id;
    const f = fileOf(r), col = isRec() ? App.REC_COLOR : '#7fd4e0';
    const head = el('div', { class: 'thead' }, el('span', { class: 'tn', style: 'color:' + col, text: `${App.label(r)} · ${FOLDERS.find(x => x[0] === folder)[1]}` }), el('span', { class: 'note', text: f ? (f.length / f.rate).toFixed(1) + ' s' : '' }));
    if (folder === 'archive') {
      const bin = el('button', { class: 'pen', style: 'color:#ff8a80;border-color:#ff8a8055', 'aria-label': 'Move to trash', html: ICON.trash });
      bin.onclick = () => { closeMenu(); askTrash(r); };
      head.append(bin);
    }
    menu.append(head);
    if (folder !== 'trash') {
      // name and tag right here; empty name = the default name
      const nm = el('input', { type: 'text', value: r.name || '', maxlength: 40, placeholder: App.label(r) + ' · name', style: 'flex:1;min-width:0' });
      nm.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); nm.blur(); } });
      nm.oninput = () => { r.name = nm.value.trim() || (isRec() ? '' : r.name); App.dirty(); };
      nm.onblur = () => paint();
      const tg = App.tagPicker(() => r.tag, v => { r.tag = v; App.dirty(); paint(); });
      menu.append(el('div', { class: 'row', style: 'gap:6px' }, nm, tg));
    } else menu.append(el('div', { style: 'font-size:13px', text: (r.name || '') + (App.tagOf(r) ? ' · ' + App.tagOf(r).name : '') }));
    menu.append(App.fader('Vol', r.vol ?? 1, v => { setVol(r, v); paintBar(); }));
    // Normalize: worked out when it came into the list; this says whether it's used (here, and when placing)
    menu.append(App.toggleRow('Normalize', null, !!r.normOn, async on => { r.normOn = on; await App.calcNorm(r); setVol(r, r.vol ?? 1); }));
    if (isRec() && r.loop && folder !== 'trash') {
      const v = el('b', { style: 'flex:1;text-align:center', text: `take ${r.loop.take + 1} of ${r.loop.n}` });
      const step = d => { r.loop.take = Math.max(0, Math.min(r.loop.n - 1, r.loop.take + d)); v.textContent = `take ${r.loop.take + 1} of ${r.loop.n}`; App.applyAll(); App.dirty(); draw(); if (App.T.playing && r.id === P().rec.shown) { App.pause(); play(); } };
      const mk = (t, d) => { const b = el('button', { class: 'c', style: 'width:48px', text: t }); b.onclick = () => step(d); return b; };
      menu.append(el('div', { class: 'row' }, el('span', { class: 'lbl', text: 'Take' }), mk('−', -1), v, mk('+', 1)));
    }
    const b = (html, fn, cls) => { const e = el('button', { html, class: cls || '' }); e.onclick = fn; return e; };
    if (!f) { // the audio is gone: the entry can only be removed
      menu.append(el('div', { class: 'note', style: 'font-size:12px;color:#ff8a80', text: 'The audio file of this entry is missing.' }));
      menu.append(b('Remove this entry', () => { closeMenu(); App.remember(); if (r.kind === 'R') { P().recordings = P().recordings.filter(x => x !== r); if (P().rec.shown === r.id) P().rec.shown = null; } else P().imports = P().imports.filter(x => x !== r); App.applyAll(); App.dirty(); paint(); App.toast(App.label(r) + ' removed'); }, 'danger'));
    }
    const place = () => { closeMenu(); if (isRec()) placeRec(r); else placeMenu(r); };
    const exp = () => { closeMenu(); Export.exportFile(r.file, r.name || App.label(r), isRec() ? r.offset : 0); }; // a recording: from its official start
    if (folder === 'active') {
      menu.append(el('div', { class: 'note', style: 'font-size:12px', text: 'Used on ' + App.usersOf(r).join(', ') + '. In use, so no trash.' }));
      menu.append(el('div', { class: 'grid2' }, b(App.PLACE_ICON + ' Place again' + (isRec() ? '' : '…'), place), b(App.EXPORT_ICON + ' Export', exp)));
    } else if (folder === 'archive') {
      menu.append(el('div', { class: 'grid2' }, b(App.PLACE_ICON + ' Place' + (isRec() ? '' : '…'), place), b(App.EXPORT_ICON + ' Export', exp)));
    } else {
      menu.append(el('div', { class: 'note', style: 'font-size:12px', text: `Deleted for good in ${daysLeft(r)} day${daysLeft(r) === 1 ? '' : 's'}.` }));
      menu.append(el('div', { class: 'grid2' },
        b('Restore', () => { closeMenu(); App.remember(); delete r.trashed; App.applyAll(); App.dirty(); paint(); App.toast(`${App.label(r)} is back in the Archive`); }, 'primary'),
        b('Delete for good…', () => { closeMenu(); deleteForGood(r); }, 'danger')));
    }
    const ar = anchor ? anchor.getBoundingClientRect() : { right: fx + 10, top: fy - 30 };
    let left = ar.right + 6; if (!anchor && left + 330 > window.innerWidth) left = fx - 340;
    menu.style.left = Math.max(4, Math.min(window.innerWidth - 330, left)) + 'px';
    $('recs').append(menu);
    menu.style.top = Math.max(4, Math.min(window.innerHeight - menu.offsetHeight - 8, ar.top)) + 'px';
  }
  function askTrash(r) {
    App.dialog((d, close) => {
      const y = el('button', { class: 'danger', text: 'Move to trash' }); y.onclick = () => { close(); App.trashItem(r); paint(); };
      const c = el('button', { text: 'Cancel' }); c.onclick = close;
      d.append(el('h3', { text: `Move ${App.label(r)} to the trash?` }), el('p', { class: 'note', style: 'font-size:14px', text: 'It is deleted for good after 7 days, unless you restore it from Folder: Trash.' }), el('div', { class: 'btnrow' }, c, y));
    });
  }
  // from the trash, now: gone for good. Files another project still uses stay for that project.
  const WALL = 'Can\'t undo past emptying the trash: that audio is gone.';
  async function goneForGood(items) {
    const p = P(), all = (await DB.allProjects()).filter(q => q.id !== p.id), ids = new Set(items.map(r => r.id));
    p.recordings = p.recordings.filter(x => !ids.has(x.id)); p.imports = (p.imports || []).filter(x => !ids.has(x.id));
    if (p.rec.shown && ids.has(p.rec.shown)) p.rec.shown = null;
    const inUse = new Set(); for (const q of all) Media.filesOf(q).forEach(id => inUse.add(id));
    Media.filesOf(p).forEach(id => inUse.add(id)); // the same audio under another entry here
    let bytes = 0;
    for (const r of items) for (const id of [r.file, ...(r.derived || [])]) {
      if (inUse.has(id)) continue;
      const f = await DB.getFile(id); if (f) { bytes += f.length * f.channels * 4; await DB.deleteFile(f); }
      App.files.delete(id);
    }
    App.undoWall(WALL);
    if (ids.has(S.cur)) S.cur = null;
    App.applyAll(); App.dirty(); App.draw(); paint();
    return bytes;
  }
  const sizeOf = async items => { let b = 0; for (const r of items) for (const id of [r.file, ...(r.derived || [])]) { const f = App.files.get(id) || await DB.getFile(id); if (f) b += f.length * f.channels * 4; } return b; };
  const mb = b => (b / 1048576).toFixed(b < 1e7 ? 1 : 0) + ' MB';
  async function deleteForGood(r) {
    const n = await sizeOf([r]);
    App.dialog((d, close) => {
      const y = el('button', { class: 'danger', text: 'Delete for good' });
      y.onclick = async () => { close(); await goneForGood([r]); App.toast(`${App.label(r)} deleted for good`); };
      const c = el('button', { text: 'Cancel' }); c.onclick = close;
      d.append(el('h3', { text: `Delete ${App.label(r)} for good?` }),
        el('p', { class: 'note', style: 'font-size:14px;margin:0 0 8px', text: `Its audio is deleted (${mb(n)}). This can't be undone, and Undo can't go back past this point anymore.` }),
        el('div', { class: 'btnrow' }, c, y));
    });
  }
  async function emptyTrash() {
    const items = all().filter(r => r.trashed);
    if (!items.length) return;
    const n = await sizeOf(items), what = isRec() ? 'recording' : 'import';
    App.dialog((d, close) => {
      const y = el('button', { class: 'danger', text: 'Empty trash' });
      y.onclick = async () => { close(); App.busy(true, 'Emptying the trash…'); await goneForGood(items); App.busy(false); App.toast(`Trash emptied: ${items.length} ${what}${items.length > 1 ? 's' : ''} deleted for good`); };
      const c = el('button', { text: 'Cancel' }); c.onclick = close;
      const p = t => el('p', { class: 'note', style: 'font-size:14px;margin:0 0 8px', text: t });
      d.append(el('h3', { text: 'Empty the trash?' }),
        p(`${items.length} ${what}${items.length > 1 ? 's' : ''} in this trash ${items.length > 1 ? 'are' : 'is'} deleted for good, with ${items.length > 1 ? 'their' : 'its'} audio (${mb(n)}).`),
        p('This can\'t be undone. Undo can\'t go back past this point anymore: steps from before emptying the trash are gone too.'),
        el('div', { class: 'btnrow' }, c, y));
    });
  }

  // ---------- drawing ----------
  function resize() {
    if (!cv) return;
    const r = cv.getBoundingClientRect(); dpr = window.devicePixelRatio || 1; W = r.width; H = r.height;
    cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr); draw();
  }
  // x axis: beats for recordings, seconds for imports
  const bx = b => b * S.ppb - S.sx, xb = x => (x + S.sx) / S.ppb;
  function rr(x, y, w, h, r) { r = Math.max(0, Math.min(r, w / 2, h / 2)); g.beginPath(); g.moveTo(x + r, y); g.arcTo(x + w, y, x + w, y + h, r); g.arcTo(x + w, y + h, x, y + h, r); g.arcTo(x, y + h, x, y, r); g.arcTo(x, y, x + w, y, r); g.closePath(); }
  function clipOf(r) {
    if (isRec()) { const c = App.recClip(r); return { start: c.start, len: c.len, tAt: u => c.offset + (u - c.start) * spb() }; }
    return { start: 0, len: durOf(r) / spb(), tAt: u => u * spb() };
  }
  function gridLines() {
    const bpb = P().bpb; let every = 1; while (every * bpb * S.ppb < 30) every *= 2; return { step: bpb, every, lab: k => String(k + 1) };
  }
  function draw() {
    if (!S || !g || !W) return;
    const items = list(), c0 = cur(), on = r => c0 && r.id === c0.id;
    const hi = isRec() ? App.REC_COLOR : '#7fd4e0';
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.fillStyle = '#17111a'; g.fillRect(0, 0, W, H);
    const u0 = xb(0), u1 = xb(W), gl = gridLines();
    for (let k = Math.max(0, Math.floor(u0 / gl.step)); k * gl.step <= u1; k++) { const x = Math.round(bx(k * gl.step)) + .5; g.strokeStyle = '#2c2232'; g.beginPath(); g.moveTo(x, RH); g.lineTo(x, H); g.stroke(); }
    g.save(); g.beginPath(); g.rect(0, RH, W, H - RH); g.clip();
    items.forEach((r, i) => {
      const y = RH + i * LANE - S.sy; if (y > H || y + LANE < RH) return;
      if (on(r)) { g.fillStyle = isRec() ? 'rgba(255,138,128,.08)' : 'rgba(127,212,224,.08)'; g.fillRect(0, y, W, LANE); }
      const c = clipOf(r), f = fileOf(r), tag = App.tagOf(r), col = on(r) ? hi : tag ? tag.color : '#b8aec0';
      const x1 = bx(c.start), x2 = bx(c.start + c.len), py = y + 5, ph = LANE - 10;
      if (!f) { g.fillStyle = '#ff8a80'; g.font = '600 12px system-ui, sans-serif'; g.textBaseline = 'top'; g.fillText('file missing: the audio of this entry is gone (dropdown → Remove this entry)', 8, py + 12); g.strokeStyle = '#3b3042'; g.beginPath(); g.moveTo(0, y + LANE - .5); g.lineTo(W, y + LANE - .5); g.stroke(); return; }
      if (x2 < 0 || x1 > W) { g.strokeStyle = '#3b3042'; g.beginPath(); g.moveTo(0, y + LANE - .5); g.lineTo(W, y + LANE - .5); g.stroke(); return; } // off screen: no name pinned to the edge
      g.globalAlpha = on(r) ? 1 : 0.6;
      g.fillStyle = col + '2e'; rr(x1 + 1, py, x2 - x1 - 2, ph, 6); g.fill();
      if (f && f.peaks) {
        const pk = f.peaks, mid = py + ph / 2 + 5, amp = (ph - 16) / 2; g.fillStyle = col + 'b0';
        for (let x = Math.max(0, Math.floor(x1 + 2)); x < Math.min(W, x2 - 2); x++) {
          const ta = c.tAt(xb(x)), tb = c.tAt(xb(x + 1));
          const i0 = Math.floor(ta * f.rate / Media.PEAK), i1 = Math.ceil(tb * f.rate / Media.PEAK);
          let lo = 0, hi2 = 0; for (let k = Math.max(0, i0); k < Math.min(pk.mn.length, Math.max(i0 + 1, i1)); k++) { if (pk.mn[k] < lo) lo = pk.mn[k]; if (pk.mx[k] > hi2) hi2 = pk.mx[k]; }
          g.fillRect(x, mid - Math.min(1, hi2) * amp, 1, Math.max(1, (Math.min(1, hi2) - Math.max(-1, lo)) * amp));
        }
      }
      g.strokeStyle = col; g.lineWidth = on(r) ? 2 : 1; rr(x1 + 1.5, py + .5, x2 - x1 - 3, ph - 1, 6); g.stroke(); g.lineWidth = 1;
      g.save(); g.beginPath(); g.rect(x1, py, x2 - x1 - 4, ph); g.clip();
      g.fillStyle = '#f2edf4'; g.font = '600 11px system-ui, sans-serif'; g.textBaseline = 'top';
      const txt = isRec() ? (r.loop ? `loop · take ${r.loop.take + 1} of ${r.loop.n}${r.loop.partial && r.loop.take === r.loop.n - 1 ? ' (unfinished)' : ''}` : f ? f.name : '') : `${r.name} · ${App.timeFmt(durOf(r))}`;
      g.fillText(txt, Math.max(x1, 0) + 6, py + 3);
      g.restore();
      g.globalAlpha = 1;
      g.strokeStyle = '#3b3042'; g.beginPath(); g.moveTo(0, y + LANE - .5); g.lineTo(W, y + LANE - .5); g.stroke();
    });
    g.restore();
    if (S.sel) { const a = bx(S.sel.a), b = bx(S.sel.b); g.fillStyle = 'rgba(127,212,224,.10)'; g.fillRect(a, RH, b - a, H); }
    // ruler
    g.fillStyle = '#1d1521'; g.fillRect(0, 0, W, RH);
    if (S.sel) { const a = bx(S.sel.a), b = bx(S.sel.b); g.fillStyle = 'rgba(127,212,224,.30)'; g.fillRect(a, 0, b - a, RH); }
    g.font = '700 14px system-ui, sans-serif'; g.textBaseline = 'top';
    for (let k = Math.max(0, Math.floor(u0 / gl.step)); k * gl.step <= u1; k++) {
      const x = bx(k * gl.step); g.fillStyle = '#4a3d52'; g.fillRect(Math.round(x), 24, 1, RH - 24);
      if (k % gl.every === 0) { g.fillStyle = '#f2edf4'; g.fillText(gl.lab(k), x + 4, 5); }
    }
    const mx = bx(S.marker); g.fillStyle = '#f2edf4'; g.beginPath(); g.moveTo(mx - 7, RH); g.lineTo(mx + 7, RH); g.lineTo(mx, RH - 10); g.closePath(); g.fill();
    g.strokeStyle = '#3b3042'; g.beginPath(); g.moveTo(0, RH - .5); g.lineTo(W, RH - .5); g.stroke();
    const pos = App.T.playing ? App.currentBeat() : (S.sel ? S.sel.a : S.marker);
    const x = bx(pos);
    g.fillStyle = App.T.playing ? '#f2edf4' : 'rgba(242,237,244,.75)'; g.fillRect(Math.round(x) - 1, 0, 2, H);
    App.drawCounter(g, W, pos, true);
  }

  // ---------- gestures ----------
  function gestures() {
    const pts = new Map(); let gs = null, lastTap = {};
    const snap = b => Math.max(0, Math.round(b)); // the marker sits on the grid in both lists
    cv.addEventListener('pointerdown', e => {
      cv.setPointerCapture(e.pointerId); closeMenu();
      pts.set(e.pointerId, { x: e.offsetX, y: e.offsetY });
      if (pts.size === 2) { const [p1, p2] = [...pts.values()]; if (gs) clearTimeout(gs.long); gs = { k: 'pinch', d0: Math.abs(p1.x - p2.x) || 1, ppb0: S.ppb, b: xb((p1.x + p2.x) / 2), mx: (p1.x + p2.x) / 2 }; return; }
      const x = e.offsetX, y = e.offsetY;
      gs = { k: y < RH ? 'rpend' : 'tpend', x0: x, y0: y, sx0: S.sx, sy0: S.sy };
      if (y >= RH) { const g0 = gs; gs.long = setTimeout(() => { if (gs === g0 && gs.k === 'tpend') { const r = list()[Math.floor((y - RH + S.sy) / LANE)]; if (r) { if (navigator.vibrate) navigator.vibrate(15); const rc = cv.getBoundingClientRect(); itemMenu(r, null, rc.left + x, rc.top + y); } gs.k = 'done'; } }, 500); }
    });
    cv.addEventListener('pointermove', e => {
      if (!pts.has(e.pointerId) || !gs) return;
      pts.set(e.pointerId, { x: e.offsetX, y: e.offsetY });
      const x = e.offsetX, y = e.offsetY, far = Math.hypot(x - gs.x0, y - gs.y0) > 10;
      if (gs.k === 'pinch') { const [p1, p2] = [...pts.values()]; if (!p2) return; const [lo, hi] = [0.6, 400]; S.ppb = Math.min(hi, Math.max(lo, gs.ppb0 * (Math.abs(p1.x - p2.x) || 1) / gs.d0)); S.sx = Math.max(0, gs.b * S.ppb - gs.mx); draw(); return; }
      if (gs.k === 'rpend' && far && isRec()) { gs.k = 'select'; gs.anchor = snap(xb(gs.x0)); }
      if (gs.k === 'select') { const b = snap(xb(x)); S.sel = b === gs.anchor ? null : { a: Math.min(b, gs.anchor), b: Math.max(b, gs.anchor) }; if (S.sel) S.marker = S.sel.a; draw(); return; }
      if ((gs.k === 'tpend' || gs.k === 'rpend') && far) { gs.k = 'scroll'; clearTimeout(gs.long); }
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
      if (gs.k === 'rpend') { S.marker = snap(xb(gs.x0)); S.sel = null; if (App.T.playing) { App.stop(); play(); } draw(); }
      clearTimeout(gs.long);
      if (gs.k === 'tpend') {
        const r = list()[Math.floor((gs.y0 - RH + S.sy) / LANE)];
        if (r) { const n = performance.now(); if (lastTap.id === r.id && n - lastTap.t < 300) { jumpTo(r); lastTap = {}; } else { lastTap = { id: r.id, t: n }; choose(r); } }
      }
      gs = null;
    };
    cv.addEventListener('pointerup', end); cv.addEventListener('pointercancel', end);
  }
  document.addEventListener('pointerdown', e => { if (menu && !menu.contains(e.target) && !e.target.closest('.dd') && !e.target.closest('#dlg') && !e.target.closest('#dim')) closeMenu(); }, true);
  window.addEventListener('resize', () => { if (S) resize(); });
  window.addEventListener('greddle-resize', () => { if (S) resize(); });

  return { open, close: () => { if (S) close(); }, get state() { return S; } };
})();
