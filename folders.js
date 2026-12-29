// Greddle in the Android app: projects live in real folders (phone or SD card), chosen once with
// Android's folder picker. Same calls as the browser storage (db.js), so the rest of Greddle doesn't care.
//
//   <chosen folder>/<project name>/
//     .project.json                 project data, saved often (tracks, clips, edits, tags, files list)
//     Recordings/  Imports/  Bounces/   audio as 32-bit float WAV at the project rate
//     Exports/                      what you export from this project
//   <chosen folder>/Backups/        dated backups
//
// Waveform pictures are kept inside the app (fast start) and rebuilt from the audio if missing.
'use strict';
const Folders = (() => {
  const FS = () => window.Capacitor.Plugins.GreddleFS;
  const HDR = 44;
  let IDB = null;                 // the browser storage underneath: cache for waveform pictures
  const projects = new Map();     // project id -> { p (project data), dir (folder name) }
  const files = new Map();        // file id -> { meta, proj (project id), path }
  let current = null;             // project id that new audio files belong to
  const pending = new Map();      // file id -> meta declared by a Writer, not yet on disk

  const safeName = s => (s || 'Project').replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60) || 'Project';
  const folderFor = src => src === 'recording' ? 'Recordings' : (src === 'import' || src === 'original' || src === 'demo') ? 'Imports' : 'Bounces';

  // ---------- base64 in and out of the native side ----------
  function toB64(u8) { let s = ''; for (let i = 0; i < u8.length; i += 32768) s += String.fromCharCode.apply(null, u8.subarray(i, i + 32768)); return btoa(s); }
  function fromB64(b) { const s = atob(b), u = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i); return u; }

  // ---------- WAV (32-bit float) ----------
  function wavHeader(rate, ch, frames) {
    const data = frames * ch * 4, v = new DataView(new ArrayBuffer(HDR)), str = (o, t) => { for (let i = 0; i < t.length; i++) v.setUint8(o + i, t.charCodeAt(i)); };
    str(0, 'RIFF'); v.setUint32(4, 36 + data, true); str(8, 'WAVE'); str(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 3, true); v.setUint16(22, ch, true);
    v.setUint32(24, rate, true); v.setUint32(28, rate * ch * 4, true); v.setUint16(32, ch * 4, true); v.setUint16(34, 32, true); str(36, 'data'); v.setUint32(40, data, true);
    return new Uint8Array(v.buffer);
  }
  function interleave(chs) {
    const n = chs[0].length, c = chs.length, out = new Float32Array(n * c);
    for (let i = 0; i < n; i++) for (let k = 0; k < c; k++) out[i * c + k] = chs[k][i];
    return new Uint8Array(out.buffer);
  }
  function deinterleave(u8, c) {
    const f = new Float32Array(u8.buffer, u8.byteOffset, Math.floor(u8.byteLength / 4)), n = Math.floor(f.length / c), out = [];
    for (let k = 0; k < c; k++) { const ch = new Float32Array(n); for (let i = 0; i < n; i++) ch[i] = f[i * c + k]; out.push(ch); }
    return out;
  }

  // ---------- project data ----------
  function metaOf(f) { const m = { ...f }; delete m.peaks; return m; }
  async function saveJson(id) {
    const e = projects.get(id); if (!e) return;
    const list = {}; for (const [fid, x] of files) if (x.proj === id) list[fid] = { ...x.meta, path: x.path };
    const body = JSON.stringify({ greddle: 1, project: e.p, files: list });
    await FS().writeFile({ path: `${e.dir}/.project.json`, data: toB64(new TextEncoder().encode(body)) });
  }
  const saveSoon = (() => { const t = new Map(); return id => { clearTimeout(t.get(id)); t.set(id, setTimeout(() => saveJson(id).catch(() => {}), 400)); }; })();

  async function uniqueDir(name, id) {
    let base = safeName(name), dir = base, k = 2;
    const taken = new Set([...projects.values()].filter(x => x.p.id !== id).map(x => x.dir.toLowerCase()));
    while (taken.has(dir.toLowerCase())) dir = `${base} (${k++})`;
    return dir;
  }
  async function uniquePath(proj, folder, name) {
    const dir = projects.get(proj).dir, base = safeName(name).replace(/\.(wav|mp3|m4a|flac|ogg|aac)$/i, '');
    const taken = new Set([...files.values()].filter(x => x.proj === proj).map(x => x.path.toLowerCase()));
    let p = `${folder}/${base}.wav`, k = 2;
    while (taken.has(`${dir}/${p}`.toLowerCase()) || taken.has(p.toLowerCase())) p = `${folder}/${base} (${k++}).wav`;
    return p;
  }
  const full = x => `${projects.get(x.proj).dir}/${x.path}`;

  // ---------- start: read every project folder ----------
  async function load() {
    projects.clear(); files.clear();
    const { entries } = await FS().list({ path: '' });
    for (const d of entries.filter(e => e.dir && e.name !== 'Backups' && !e.name.startsWith('.'))) {
      try {
        const r = await FS().readFile({ path: `${d.name}/.project.json` });
        const j = JSON.parse(new TextDecoder().decode(fromB64(r.data)));
        if (!j || !j.project || !j.project.id) continue;
        projects.set(j.project.id, { p: j.project, dir: d.name });
        for (const [fid, m] of Object.entries(j.files || {})) { const path = m.path; delete m.path; files.set(fid, { meta: m, proj: j.project.id, path }); }
      } catch (e) { /* not a Greddle project folder */ }
    }
  }

  const store = {
    isFolders: true,
    open: async () => true,
    persist: async () => true,
    setCurrent(id) { current = id; },
    async allProjects() { return [...projects.values()].map(x => x.p); },
    async getProject(id) { const e = projects.get(id); return e ? e.p : undefined; },
    async putProject(p) {
      let e = projects.get(p.id);
      if (!e) { const dir = await uniqueDir(p.name, p.id); await FS().mkdirs({ path: dir }); e = { p, dir }; projects.set(p.id, e); }
      else if (safeName(p.name) !== safeName(e.p.name) && !e.dir.startsWith(safeName(p.name))) {
        const dir = await uniqueDir(p.name, p.id);
        try { await FS().rename({ path: e.dir, name: dir }); e.dir = dir; } catch (er) { /* keep the old folder name */ }
      }
      e.p = p; if (!current) current = p.id;
      saveSoon(p.id);
    },
    async deleteProject(id) {
      const e = projects.get(id); if (!e) return;
      await FS().remove({ path: e.dir });
      projects.delete(id); for (const [fid, x] of [...files]) if (x.proj === id) files.delete(fid);
    },
    // a Writer announces a new file before its first piece
    declareFile(f) { pending.set(f.id, { ...f }); },
    async getFile(id) {
      const x = files.get(id); if (!x) return undefined;
      let cached = null; try { cached = await IDB.getFile(id); } catch (e) {}
      if (cached && cached.peaks && cached.length === x.meta.length) return { ...x.meta, peaks: cached.peaks };
      // waveform picture missing (new phone, cleared cache): rebuild it from the audio
      const f = { ...x.meta, peaks: await rebuildPeaks(x) };
      try { await IDB.putFile(f); } catch (e) {}
      return f;
    },
    async allFiles() { return [...files.values()].map(x => ({ ...x.meta })); },
    async putFile(f) {
      let x = files.get(f.id);
      if (!x) {
        const proj = current || [...projects.keys()][0]; if (!proj) throw new Error('No project to store audio in');
        x = { meta: metaOf(f), proj, path: await uniquePath(proj, folderFor(f.source), f.name) };
        files.set(f.id, x);
        await FS().writeFile({ path: full(x), data: toB64(wavHeader(f.rate, f.channels, f.length)) });
      } else x.meta = metaOf(f);
      pending.delete(f.id);
      await FS().writeAt({ path: full(x), offset: 0, data: toB64(wavHeader(f.rate, f.channels, f.length)) });
      try { await IDB.putFile(f); } catch (e) {}
      saveSoon(x.proj);
    },
    async putChunk(fileId, i, data) {
      let x = files.get(fileId);
      if (!x) {
        const f = pending.get(fileId) || { id: fileId, name: 'audio', rate: Engine.rate(), channels: data.length, chunkFrames: data[0].length, source: 'bounce', length: 0, chunks: 0 };
        const proj = current || [...projects.keys()][0];
        x = { meta: metaOf(f), proj, path: await uniquePath(proj, folderFor(f.source), f.name) };
        files.set(fileId, x);
        await FS().writeFile({ path: full(x), data: toB64(wavHeader(f.rate, f.channels, 0)) });
      }
      const m = x.meta, off = HDR + i * m.chunkFrames * m.channels * 4;
      await FS().writeAt({ path: full(x), offset: off, data: toB64(interleave(data)) });
    },
    async getChunk(fileId, i) {
      const x = files.get(fileId); if (!x) return undefined;
      const m = x.meta, frames = Math.min(m.chunkFrames, m.length - i * m.chunkFrames); if (frames <= 0) return undefined;
      const r = await FS().readRange({ path: full(x), offset: HDR + i * m.chunkFrames * m.channels * 4, length: frames * m.channels * 4 });
      return deinterleave(fromB64(r.data), m.channels);
    },
    async deleteFile(f) {
      const x = files.get(f.id); if (!x) return;
      try { await FS().remove({ path: full(x) }); } catch (e) {}
      files.delete(f.id); saveSoon(x.proj);
    },
    async estimate() {
      let usage = 0; for (const x of files.values()) usage += HDR + x.meta.length * x.meta.channels * 4;
      try { const r = await FS().freeSpace(); return { usage, quota: usage + r.free, free: r.free, folder: r.name }; } catch (e) { return { usage, quota: 0 }; }
    },
    // where an export of this project goes
    exportPath: (proj, name) => { const e = projects.get(proj); return e ? `${e.dir}/Exports/${name}` : `Exports/${name}`; },
    backupPath: name => `Backups/${name}`,
    projectDir: id => (projects.get(id) || {}).dir,
  };

  async function rebuildPeaks(x) {
    const m = x.meta, mn = [], mx = [], P = Media.PEAK;
    let lo = 0, hi = 0, c = 0;
    for (let i = 0; i < m.chunks; i++) {
      const d = await store.getChunk(m.id, i); if (!d) break;
      for (let k = 0; k < d[0].length; k++) { for (const ch of d) { const v = ch[k]; if (v < lo) lo = v; if (v > hi) hi = v; } if (++c === P) { mn.push(lo); mx.push(hi); lo = hi = 0; c = 0; } }
    }
    if (c) { mn.push(lo); mx.push(hi); }
    return { mn: Float32Array.from(mn), mx: Float32Array.from(mx) };
  }

  // copy one file into a project's folder (under a new id if needed), from the browser storage or another folder
  async function copyIn(projId, f, newId, fromFolder) {
    const g = { ...f, id: newId || f.id };
    delete g.peaks;
    store.setCurrent(projId); store.declareFile(g);
    for (let i = 0; i < f.chunks; i++) { const d = fromFolder ? await store.getChunk(f.id, i) : await IDB.getChunk(f.id, i); if (d) await store.putChunk(g.id, i, d); }
    await store.putFile(f.peaks ? { ...g, peaks: f.peaks } : g);
  }
  // ---------- moving the browser-storage projects into folders, once ----------
  // Every file a project uses is copied into that project's own folder. Audio shared by two projects
  // (a restored backup, for example) gets a copy in each, with its own id. Nothing is skipped silently.
  const report = { moved: 0, missing: [] };
  async function migrate() {
    const old = await IDB.allProjects();
    let n = 0;
    for (const p of old) {
      if (projects.has(p.id)) { await IDB.deleteProject(p.id); continue; }
      App.busy(true, `Moving "${p.name}" into its folder…`);
      store.setCurrent(p.id);
      await store.putProject(p);
      const map = new Map();
      for (const id of Media.filesOf(p)) {
        const f = await IDB.getFile(id);
        if (!f) { report.missing.push(`${p.name}: ${id}`); continue; }
        const owner = files.get(id);
        const newId = owner && owner.proj !== p.id ? Media.uid('f') : null;
        if (newId) map.set(id, newId);
        if (!owner || newId) await copyIn(p.id, f, newId);
      }
      if (map.size) Media.remapFiles(p, map);
      await store.putProject(p); await saveJson(p.id);
      const r = await FS().readFile({ path: `${projects.get(p.id).dir}/.project.json` });
      const j = JSON.parse(new TextDecoder().decode(fromB64(r.data)));
      if (j.project.id === p.id) { await IDB.deleteProject(p.id); n++; } // the old audio stays in the browser storage as a spare
    }
    App.busy(false);
    report.moved = n;
    return n;
  }
  // on opening a project: audio it uses that isn't in its own folder comes over (from the old browser
  // storage, or as a copy from another project's folder). Returns what changed, so the project can be saved.
  async function repair(p) {
    let restored = 0; const missing = [], map = new Map();
    // what is really on disk (a file can be listed but deleted outside Greddle)
    const onDisk = new Set(), dir = (projects.get(p.id) || {}).dir;
    if (dir) for (const sub of ['Imports', 'Recordings', 'Bounces']) { try { (await FS().list({ path: `${dir}/${sub}` })).entries.forEach(e => onDisk.add(`${sub}/${e.name}`.toLowerCase())); } catch (e) {} }
    for (const id of Media.filesOf(p)) {
      let x = files.get(id);
      if (x && x.proj === p.id && !onDisk.has(x.path.toLowerCase())) {
        const f = await IDB.getFile(id);
        if (f && f.chunks) { App.busy(true, 'Bringing back missing audio…'); files.delete(id); await copyIn(p.id, f, null, false); restored++; }
        else { files.delete(id); missing.push(id); }
        continue;
      }
      if (x && x.proj === p.id) continue;
      if (x) { const f = { ...x.meta, id }; const nid = Media.uid('f'); App.busy(true, 'Copying audio into this project…'); await copyIn(p.id, f, nid, true); map.set(id, nid); restored++; continue; }
      const f = await IDB.getFile(id);
      if (f) { App.busy(true, 'Bringing over audio…'); await copyIn(p.id, f, null, false); restored++; }
      else missing.push(id);
    }
    App.busy(false);
    if (map.size) Media.remapFiles(p, map);
    store.setCurrent(p.id);
    return { restored, missing, changed: restored > 0 };
  }

  // ---------- first start: choose the folder ----------
  function chooseDialog(again) {
    return new Promise(res => App.dialog((d, close) => {
      const go = App.el('button', { class: 'primary', text: 'Choose folder' });
      go.onclick = async () => { try { const r = await FS().pickFolder(); close(); res(r); } catch (e) { App.toast('No folder chosen'); } };
      d.append(App.el('h3', { text: again ? 'Greddle can\'t reach its folder' : 'Where should Greddle keep your projects?' }),
        App.el('p', { class: 'note', style: 'font-size:14px', text: (again ? 'The folder was moved, removed, or the SD card is out. ' : '') + 'Pick or create a folder, for example "Greddle" in Documents on your phone, or on your SD card. Every project gets its own folder there, with its audio as WAV files you can copy to your PC.' }),
        App.el('div', { class: 'btnrow' }, go));
    }));
  }

  async function start(idb) {
    IDB = idb;
    let root = null;
    try { root = await FS().getRoot(); } catch (e) {}
    if (!root || !root.ok) { App.busy(false); await chooseDialog(root && root.uri); App.busy(true, 'Opening your projects…'); }
    await load();
    const moved = await migrate();
    if (moved) App.toast(`${moved} project${moved > 1 ? 's' : ''} moved into folders` + (report.missing.length ? ` · ${report.missing.length} audio file${report.missing.length > 1 ? 's were' : ' was'} already gone before the move` : ''));
    return store;
  }
  async function changeFolder() { await chooseDialog(false); await load(); }

  return { start, changeFolder, store, repair, report };
})();
