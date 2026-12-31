// Greddle in the Android app: projects live in real folders (phone or SD card), chosen once with
// Android's folder picker. Same calls as the browser storage (db.js), so the rest of Greddle doesn't care.
//
//   <chosen folder>/<project name>/
//     .project.json                 project data, saved often (tracks, clips, edits, tags, files list)
//     Recordings/  Imports/  Bounces/   audio as 32-bit float WAV at the project rate
//     Exports/                      what you export from this project
//     .project.greddle              hidden safety copy of the whole project (see "project file" below)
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
    if (!frozen) later(id);
  }
  function jsonBody(id) {
    const e = projects.get(id), list = {};
    for (const [fid, x] of files) if (x.proj === id) list[fid] = { ...x.meta, path: x.path };
    return JSON.stringify({ greddle: 1, project: e.p, files: list });
  }
  // while projects move to another folder nothing is written in the background
  let frozen = false;
  const saveTimers = new Map();
  const saveSoon = id => { if (frozen) return; clearTimeout(saveTimers.get(id)); saveTimers.set(id, setTimeout(() => { saveTimers.delete(id); saveJson(id).catch(() => {}); }, 400)); };
  async function quiet() {
    for (const [id, t] of [...saveTimers]) { clearTimeout(t); saveTimers.delete(id); await saveJson(id).catch(() => {}); }
    frozen = true;
    await Promise.all([...ms.values()].map(m => m.q));
  }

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
  async function newEntry(proj, f) {
    const x = { meta: metaOf(f), proj, path: await uniquePath(proj, folderFor(f.source), f.name) };
    files.set(f.id, x);
    await FS().writeFile({ path: full(x), data: toB64(wavHeader(f.rate, f.channels, f.length || 0)) });
    return x;
  }

  // ---------- start: read every project folder ----------
  const restoredJson = [];
  // a copied project folder next to its original: the copy gets its own ids (as a restored backup does)
  async function asCopy(dir, j) {
    const map = new Map(Object.keys(j.files || {}).map(fid => [fid, Media.uid('f')]));
    Media.remapFiles(j.project, map);
    const nf = {}; for (const [fid, m] of Object.entries(j.files || {})) nf[map.get(fid)] = m;
    j.files = nf;
    j.project.id = Media.uid('p'); j.project.name = (j.project.name || dir) + ' (copy)';
    while ([...projects.values()].some(e => e.p.name.toLowerCase() === j.project.name.toLowerCase())) j.project.name += ' (copy)';
    await FS().writeFile({ path: `${dir}/.project.json`, data: toB64(new TextEncoder().encode(JSON.stringify(j))) });
    try { await FS().remove({ path: `${dir}/${MF}` }); } catch (e) {} // its safety copy knows the old ids: made again
    return j;
  }
  async function load() {
    projects.clear(); files.clear(); ms.clear();
    const { entries } = await FS().list({ path: '' }), found = [];
    for (const d of entries.filter(e => e.dir && e.name !== 'Backups' && !e.name.startsWith('.'))) {
      try {
        let j = null;
        try { const r = await FS().readFile({ path: `${d.name}/.project.json` }); j = JSON.parse(new TextDecoder().decode(fromB64(r.data))); }
        catch (er) { j = await jsonFromMaster(d.name); if (j) restoredJson.push(d.name); } // project data lost: from the project file
        if (j && j.project && j.project.id) found.push({ dir: d.name, j });
      } catch (e) { /* not a Greddle project folder */ }
    }
    // the folder named after the project comes first, so a copy is the one that gets new ids
    found.sort((a, b) => (b.dir === safeName(b.j.project.name)) - (a.dir === safeName(a.j.project.name)));
    for (let { dir, j } of found) {
      try {
        if (projects.has(j.project.id) || Object.keys(j.files || {}).some(fid => files.has(fid))) j = await asCopy(dir, j);
        projects.set(j.project.id, { p: j.project, dir });
        for (const [fid, m] of Object.entries(j.files || {})) { const path = m.path; delete m.path; files.set(fid, { meta: m, proj: j.project.id, path }); }
      } catch (e) { console.warn('project folder', dir, e); }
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
      projects.delete(id); ms.delete(id); for (const [fid, x] of [...files]) if (x.proj === id) files.delete(fid);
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
        x = await newEntry(proj, f);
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
        x = await newEntry(proj, { ...f, length: 0 });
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
      for (const id of projects.keys()) { const m = ms.get(id); usage += m && m.ready ? m.size : Math.max(0, await fileSize(mpathOf(id))); }
      try { const r = await FS().freeSpace(); return { usage, quota: usage + r.free, free: r.free, folder: r.name }; } catch (e) { return { usage, quota: 0 }; }
    },
    // where an export of this project goes
    exportPath: (proj, name) => { const e = projects.get(proj); return e ? `${e.dir}/Exports/${name}` : `Exports/${name}`; },
    backupPath: name => `Backups/${name}`,
    projectDir: id => (projects.get(id) || {}).dir,
    keepOriginal: (fid, blob) => keepOriginal(fid, blob),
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

  // ---------- the project file: <project>/.project.greddle ----------
  // A hidden safety copy of everything a project needs, in one file: the project data now and then,
  // every recording and bounce piece, and every import as the original file you picked. Greddle only
  // adds to it, never changes what's in it, so a crash or empty battery can at most lose the last
  // unfinished addition. Audio files that go missing come back from it when you open the project.
  // "Tidy up project file" writes a fresh one without what's no longer used, and swaps only when
  // the new one checks out.
  //   file:   "GREDDLEM" + version (4) + 0 (4)
  //   record: "REC1" + json length (4) + payload length (8) + json + payload
  //     {k:'c', id, i, f, ch, rate, cf, name, src}  one 10-second piece, 32-bit float interleaved
  //     {k:'o', id, name, type, n}                   an import's original file
  //     {k:'p', at}                                  the project data (same as .project.json)
  const MF = '.project.greddle', RH = 16, BIG = 4294967296;
  const ms = new Map();   // project id -> project file state
  const enc = t => new TextEncoder().encode(t), dec = u => new TextDecoder().decode(u);
  const mpathOf = id => `${projects.get(id).dir}/${MF}`;
  function headerBytes() { const h = new Uint8Array(RH); h.set(enc('GREDDLEM')); new DataView(h.buffer).setUint32(8, 1, true); return h; }
  function recHead(json, plen) {
    const j = enc(JSON.stringify(json)), h = new Uint8Array(RH + j.length), v = new DataView(h.buffer);
    h.set(enc('REC1')); v.setUint32(4, j.length, true); v.setUint32(8, plen % BIG, true); v.setUint32(12, Math.floor(plen / BIG), true); h.set(j, RH);
    return h;
  }
  function blank(m) { m.chunks = new Map(); m.orig = new Map(); m.meta = new Map(); m.snap = null; m.size = 0; return m; }
  function addRec(m, r) {
    const j = r.j;
    if (j.k === 'c') { if (!m.chunks.has(j.id)) m.chunks.set(j.id, new Map()); m.chunks.get(j.id).set(j.i, r); m.meta.set(j.id, j); }
    else if (j.k === 'o') { m.orig.set(j.id, r); m.meta.set(j.id, j); }
    else if (j.k === 'p') m.snap = r;
  }
  async function fileSize(path) {
    const k = path.lastIndexOf('/'), dir = path.slice(0, k), name = path.slice(k + 1);
    try { const e = (await FS().list({ path: dir })).entries.find(x => x.name === name); return e ? e.size : -1; } catch (er) { return -1; }
  }
  // reads the record headers; stops at the first unfinished one
  async function scanFile(path, m) {
    blank(m);
    const size = await fileSize(path); m.fileSize = size;
    if (size < RH) return false;
    const h = fromB64((await FS().readRange({ path, offset: 0, length: RH })).data);
    if (dec(h.subarray(0, 8)) !== 'GREDDLEM') return false;
    let off = RH;
    while (off + RH <= size) {
      const u = fromB64((await FS().readRange({ path, offset: off, length: Math.min(4096, size - off) })).data);
      if (u.length < RH || dec(u.subarray(0, 4)) !== 'REC1') break;
      const v = new DataView(u.buffer, u.byteOffset, u.byteLength), jl = v.getUint32(4, true), pl = v.getUint32(8, true) + v.getUint32(12, true) * BIG;
      const end = off + RH + jl + pl; if (end > size) break;
      const jb = RH + jl <= u.length ? u.subarray(RH, RH + jl) : fromB64((await FS().readRange({ path, offset: off + RH, length: jl })).data);
      let j; try { j = JSON.parse(dec(jb)); } catch (e) { break; }
      addRec(m, { off, jl, pl, data: off + RH + jl, j });
      off = end;
    }
    m.size = off;
    return true;
  }
  // one job at a time per project file
  function job(id, fn) {
    let m = ms.get(id); if (!m) { m = blank({ q: Promise.resolve(), ready: false, snapAt: 0, snapText: '' }); ms.set(id, m); }
    const run = m.q.then(() => fn(m));
    m.q = run.catch(e => console.warn('project file:', e));
    return run;
  }
  // open the existing project file (after an interrupted tidy-up, put things right first)
  async function openM(m, id) {
    if (m.ready) return true;
    const dir = projects.get(id).dir;
    let names = new Set(); try { names = new Set((await FS().list({ path: dir })).entries.map(e => e.name)); } catch (e) {}
    if (!names.has(MF) && names.has(MF + '.old')) { try { await FS().rename({ path: `${dir}/${MF}.old`, name: MF }); names.add(MF); } catch (e) {} }
    if (names.has(MF + '.new')) { try { await FS().remove({ path: `${dir}/${MF}.new` }); } catch (e) {} }
    if (!names.has(MF)) return false;
    if (!(await scanFile(`${dir}/${MF}`, m))) return false;
    if (m.size < m.fileSize) { try { await FS().truncate({ path: `${dir}/${MF}`, size: m.size }); } catch (e) {} }
    m.ready = true;
    if (m.snap) try { m.snapText = dec(fromB64((await FS().readRange({ path: `${dir}/${MF}`, offset: m.snap.data, length: m.snap.pl })).data)); } catch (e) {}
    return true;
  }
  async function append(m, path, json, plen, put) {
    const h = recHead(json, plen), at = m.size;
    await FS().writeAt({ path, offset: at, data: toB64(h) });
    if (plen) await put(at + h.length);
    const r = { off: at, jl: h.length - RH, pl: plen, data: at + h.length, j: json };
    m.size = at + h.length + plen; addRec(m, r);
    return r;
  }
  const pieceBytes = (meta, i) => Math.min(meta.chunkFrames, meta.length - i * meta.chunkFrames) * meta.channels * 4;
  const pieceJson = (fid, meta, i) => ({ k: 'c', id: fid, i, f: Math.min(meta.chunkFrames, meta.length - i * meta.chunkFrames), ch: meta.channels, rate: meta.rate, cf: meta.chunkFrames, name: meta.name, src: meta.source });
  // a WAV piece goes into the project file without passing through the web side
  function pieceFromWav(m, path, fid, x, i) {
    const n = pieceBytes(x.meta, i);
    return append(m, path, pieceJson(fid, x.meta, i), n, at => FS().copyRange({ from: full(x), offset: HDR + i * x.meta.chunkFrames * x.meta.channels * 4, length: n, to: path, toOffset: at }));
  }
  async function bytesInto(path, at, blob) {
    const CH = 3 * 1024 * 1024;
    for (let o = 0; o < blob.size; o += CH) await FS().writeAt({ path, offset: at + o, data: toB64(new Uint8Array(await blob.slice(o, o + CH).arrayBuffer())) });
  }
  // what the project uses that the project file doesn't have yet
  function needed(id) {
    const e = projects.get(id); if (!e) return [];
    return [...Media.filesOf(e.p)].filter(fid => { const x = files.get(fid); return x && x.proj === id && x.meta.chunks > 0; });
  }
  async function syncNow(id, m) {
    if (!projects.has(id)) return;
    if (!(await openM(m, id))) {
      if (Date.now() - (m.failAt || 0) < 60000) return; // tried a moment ago: not again right away
      if (m.noRoom) return;
      const big = needed(id).length > 0;
      // enough room? the safety copy needs about as much as the project's audio
      let want = 0; for (const fid of needed(id)) { const x = files.get(fid); want += x.meta.length * x.meta.channels * 4; }
      try { const fr = (await FS().freeSpace()).free; if (fr && want > fr * 0.9) { m.noRoom = true; if (id === current) App.toast('Not enough room for this project\'s safety copy (project file). Free some space and open the project again.'); return; } } catch (er) {}
      if (big && id === current) App.toast('Making this project\'s safety copy in the background…');
      try { await rewrite(id, m, null, true); } catch (er) { m.failAt = Date.now(); throw er; }
      if (big && id === current) App.toast('Safety copy of this project is ready');
      return;
    }
    const path = mpathOf(id);
    for (const fid of needed(id)) {
      if (m.orig.has(fid)) continue;
      const x = files.get(fid), have = m.chunks.get(fid);
      for (let i = 0; i < x.meta.chunks; i++) if (!have || !have.has(i)) await pieceFromWav(m, path, fid, x, i);
    }
    // the project data, now and then (and whenever the app goes to the background)
    if (Date.now() - m.snapAt > 120000 || m.snapNow) await snapNow(id, m);
  }
  async function snapNow(id, m) {
    m.snapNow = false; m.snapAt = Date.now();
    const body = jsonBody(id); if (body === m.snapText) return;
    const u = enc(body);
    await append(m, mpathOf(id), { k: 'p', at: Date.now() }, u.length, at => FS().writeAt({ path: mpathOf(id), offset: at, data: toB64(u) }));
    m.snapText = body;
  }
  // keep the project file in step, a few seconds after changes (recordings: piece by piece while recording)
  const later = (() => { const t = new Map(); return (id, now) => { clearTimeout(t.get(id)); t.set(id, setTimeout(() => { if (!frozen) job(id, m => syncNow(id, m)); }, now ? 0 : 3000)); }; })();
  document.addEventListener('visibilitychange', () => { if (document.hidden && !frozen && current && projects.has(current)) job(current, m => { m.snapNow = true; return syncNow(current, m); }); });
  async function keepOriginal(fid, blob) {
    const x = files.get(fid); if (!x) return;
    const id = x.proj;
    await job(id, async m => {
      if (!(await openM(m, id))) return; // no project file yet: the next rewrite stores the audio itself
      const path = mpathOf(id);
      await append(m, path, { k: 'o', id: fid, name: blob.name || x.meta.name, type: blob.type || '', n: blob.size }, blob.size, at => bytesInto(path, at, blob));
    });
  }

  // writes a fresh project file from the old one (what's still used) and the WAV files, checks it, swaps
  // in the background it gives way: while you play or record it waits
  const calm = async () => { while (App.audioBusy && App.audioBusy()) await new Promise(r => setTimeout(r, 1000)); };
  async function rewrite(id, m, onProgress, background) {
    const e = projects.get(id), dir = e.dir, MAIN = `${dir}/${MF}`, NEW = `${dir}/${MF}.new`, OLD = `${dir}/${MF}.old`;
    const old = blank({}), hasOld = await scanFile(MAIN, old);
    const n = blank({}); n.size = RH;
    try { await FS().remove({ path: NEW }); } catch (er) {}
    await FS().writeFile({ path: NEW, data: toB64(headerBytes()) });
    const want = needed(id), copyRec = async r => {
      const len = RH + r.jl + r.pl;
      await FS().copyRange({ from: MAIN, offset: r.off, length: len, to: NEW, toOffset: n.size });
      addRec(n, { ...r, off: n.size, data: n.size + RH + r.jl }); n.size += len;
    };
    let total = 0, done = 0;
    for (const fid of want) total += files.get(fid).meta.length * files.get(fid).meta.channels * 4;
    const tick = b => { done += b; if (onProgress) onProgress(total ? Math.min(1, done / total) : 1); };
    for (const fid of want) {
      const x = files.get(fid);
      if (hasOld && old.orig.has(fid)) { await copyRec(old.orig.get(fid)); tick(x.meta.length * x.meta.channels * 4); continue; }
      const have = hasOld ? old.chunks.get(fid) : null;
      for (let i = 0; i < x.meta.chunks; i++) {
        if (background) await calm();
        const r = have && have.get(i);
        if (r && r.pl === pieceBytes(x.meta, i)) await copyRec(r); else await pieceFromWav(n, NEW, fid, x, i);
        tick(pieceBytes(x.meta, i));
      }
    }
    const body = jsonBody(id), u = enc(body);
    await append(n, NEW, { k: 'p', at: Date.now() }, u.length, at => FS().writeAt({ path: NEW, offset: at, data: toB64(u) }));
    // check the new file before it replaces the old one
    const v = blank({});
    if (!(await scanFile(NEW, v)) || v.size !== n.size) throw new Error('The new project file didn\'t check out. The old one is still in use.');
    for (const fid of want) {
      const x = files.get(fid);
      if (v.orig.has(fid)) continue;
      const c = v.chunks.get(fid);
      for (let i = 0; i < x.meta.chunks; i++) if (!c || !c.has(i) || c.get(i).pl !== pieceBytes(x.meta, i)) throw new Error('The new project file is missing audio. The old one is still in use.');
    }
    if (hasOld || (await fileSize(MAIN)) >= 0) { try { await FS().remove({ path: OLD }); } catch (er) {} await FS().rename({ path: MAIN, name: MF + '.old' }); }
    await FS().rename({ path: NEW, name: MF });
    try { await FS().remove({ path: OLD }); } catch (er) {}
    Object.assign(m, v, { ready: true, snapText: body, snapAt: Date.now() });
    return { before: hasOld ? old.size : 0, after: v.size };
  }
  // how much tidying would free
  async function tidyInfo(id) {
    return job(id, async m => {
      if (!(await openM(m, id))) return { size: 0, free: 0, none: true };
      let keep = RH + (m.snap ? RH + m.snap.jl + m.snap.pl : 0);
      for (const fid of needed(id)) {
        if (m.orig.has(fid)) { const r = m.orig.get(fid); keep += RH + r.jl + r.pl; continue; }
        const c = m.chunks.get(fid); if (c) for (const r of c.values()) keep += RH + r.jl + r.pl;
      }
      return { size: m.size, free: Math.max(0, m.size - keep) };
    });
  }
  const tidy = (id, onProgress) => job(id, m => rewrite(id, m, onProgress));
  // bring one audio file back from the project file
  async function fromMaster(p, fid) {
    return job(p.id, async m => {
      if (!(await openM(m, p.id))) return false;
      const path = mpathOf(p.id), o = m.orig.get(fid);
      if (o) {
        const parts = [], CH = 3 * 1024 * 1024;
        for (let k = 0; k < o.pl; k += CH) parts.push(fromB64((await FS().readRange({ path, offset: o.data + k, length: Math.min(CH, o.pl - k) })).data));
        store.setCurrent(p.id);
        await Media.importFile(new File(parts, o.j.name, { type: o.j.type }), null, fid);
        return true;
      }
      const c = m.chunks.get(fid); if (!c || !c.size) return false;
      const n = Math.max(...c.keys()) + 1, j = m.meta.get(fid);
      for (let i = 0; i < n; i++) if (!c.has(i)) return false; // a piece is gone: can't rebuild it whole
      let length = 0; for (let i = 0; i < n; i++) length += c.get(i).j.f;
      const f = { id: fid, name: j.name, rate: j.rate, channels: j.ch, chunkFrames: j.cf, length, chunks: n, created: Date.now(), source: j.src };
      const x = await newEntry(p.id, f);
      for (let i = 0; i < n; i++) { const r = c.get(i); await FS().copyRange({ from: path, offset: r.data, length: r.pl, to: full(x), toOffset: HDR + i * j.cf * j.ch * 4 }); }
      await store.putFile(f);
      return true;
    });
  }
  // a project folder whose .project.json is gone: take the last project data from the project file
  async function jsonFromMaster(dir) {
    const m = blank({});
    if (!(await scanFile(`${dir}/${MF}`, m)) || !m.snap) return null;
    const u = fromB64((await FS().readRange({ path: `${dir}/${MF}`, offset: m.snap.data, length: m.snap.pl })).data);
    await FS().writeFile({ path: `${dir}/.project.json`, data: toB64(u) });
    return JSON.parse(dec(u));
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
  // audio still in the old browser storage (from before the folders); the app keeps only waveform pictures there now
  async function idbAudio(id) { try { const f = await IDB.getFile(id); return f && f.chunks && (await IDB.getChunk(id, 0)) ? f : null; } catch (e) { return null; } }
  async function repair(p) {
    let restored = 0; const missing = [], map = new Map();
    // what is really on disk (a file can be listed but deleted outside Greddle)
    const onDisk = new Set(), dir = (projects.get(p.id) || {}).dir;
    if (dir) for (const sub of ['Imports', 'Recordings', 'Bounces']) { try { (await FS().list({ path: `${dir}/${sub}` })).entries.forEach(e => onDisk.add(`${sub}/${e.name}`.toLowerCase())); } catch (e) {} }
    for (const id of Media.filesOf(p)) {
      let x = files.get(id);
      if (x && x.proj === p.id && !onDisk.has(x.path.toLowerCase())) {
        files.delete(id);
        App.busy(true, 'Bringing back missing audio…');
        if (await fromMaster(p, id).catch(() => false)) restored++;
        else { const f = await idbAudio(id); if (f) { await copyIn(p.id, f, null, false); restored++; } else missing.push(id); }
        continue;
      }
      if (x && x.proj === p.id) continue;
      if (x) { const f = { ...x.meta, id }; const nid = Media.uid('f'); App.busy(true, 'Copying audio into this project…'); await copyIn(p.id, f, nid, true); map.set(id, nid); restored++; continue; }
      App.busy(true, 'Bringing over audio…');
      if (await fromMaster(p, id).catch(() => false)) restored++;
      else { const f = await idbAudio(id); if (f) { await copyIn(p.id, f, null, false); restored++; } else missing.push(id); }
    }
    App.busy(false);
    if (map.size) Media.remapFiles(p, map);
    store.setCurrent(p.id);
    later(p.id); // makes the project file if it isn't there yet, then keeps it in step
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
  // ---------- another projects folder (an SD card, for example), and taking the projects along ----------
  const mb = b => b >= 1e9 ? (b / 1e9).toFixed(1) + ' GB' : Math.max(1, Math.round(b / 1e6)) + ' MB';
  function ask(title, text, buttons) {
    return new Promise(res => App.dialog((d, close) => {
      const row = App.el('div', { class: 'btnrow' });
      buttons.forEach(([label, value, cls, off]) => { const b = App.el('button', { class: cls || '', text: label }); if (off) b.disabled = true; b.onclick = () => { close(); res(value); }; row.append(b); });
      d.append(App.el('h3', { text: title }), ...[].concat(text).map(t => App.el('p', { class: 'note', style: 'font-size:14px', text: t })), row);
    }));
  }
  // returns true when Greddle now uses another folder (the app then starts again)
  async function changeFolder() {
    const before = await FS().getRoot();
    const go = await ask('Choose another projects folder', ['Pick or create a folder, for example on your SD card. Greddle keeps its projects there from then on.',
      'Next, Greddle offers to move your projects along: it copies everything, checks every copy, and only then removes the old folders.'], [['Cancel', false], ['Choose folder', true, 'primary']]);
    if (!go) return false;
    App.busy(true, 'Saving…'); await quiet(); App.busy(false);
    let picked; try { picked = await FS().pickFolder(); } catch (e) { frozen = false; App.toast('No folder chosen'); return false; }
    const now = await FS().getRoot();
    if (!now.uri || now.uri === before.uri) { frozen = false; App.toast('That\'s the folder Greddle already uses'); return false; }
    const old = before.uri, oldName = before.name || 'the old folder', newName = now.name || 'the new folder';
    // what's in the old folder
    let entries = []; try { entries = (await FS().listIn({ root: old, path: '' })).entries; } catch (e) {}
    const dirs = [...projects.values()].map(x => x.dir).filter(d => entries.some(e => e.dir && e.name === d));
    const withBackups = entries.some(e => e.dir && e.name === 'Backups');
    if (!dirs.length && !withBackups) return true;
    const paths = withBackups ? [...dirs, 'Backups'] : dirs;
    let bytes = 0, free = 0;
    try { bytes = (await FS().measureIn({ root: old, paths })).bytes; } catch (e) {}
    try { free = (await FS().freeSpace()).free; } catch (e) {}
    const room = !free || bytes < free * 0.98;
    const what = `${dirs.length} project${dirs.length === 1 ? '' : 's'}${withBackups ? ' and your backups' : ''} (${mb(bytes)})`;
    const choice = await ask('Move your projects too?', [`${what} ${dirs.length === 1 && !withBackups ? 'is' : 'are'} in "${oldName}". Greddle can move them to "${newName}".`,
      room ? 'Every file is copied and checked first. The old folders are only removed when all copies are right.' : `There isn't enough room in "${newName}": ${mb(bytes)} needed, ${mb(free)} free. You can still leave them where they are.`],
      [['Leave them there', 'leave'], ['Move projects', 'move', 'primary', !room]]);
    if (choice !== 'move') { if (choice !== 'leave') { /* closed */ } return true; }
    // copy everything, then check, then remove the old folders
    let taken = new Set(); try { taken = new Set((await FS().list({ path: '' })).entries.map(e => e.name.toLowerCase())); } catch (e) {}
    const made = [];
    let base = 0;
    const sub = FS().addListener ? await FS().addListener('copy', e => { App.busy(true, `Moving projects… ${Math.round(Math.min(1, (base + e.done) / Math.max(1, bytes)) * 100)}%`); }) : null;
    try {
      for (const d of paths) {
        let name = d;
        if (d !== 'Backups') { let k = 2; while (taken.has(name.toLowerCase())) name = `${d} (${k++})`; taken.add(name.toLowerCase()); }
        App.busy(true, `Moving "${d}"…`);
        if (d !== 'Backups') made.push(name); // so a half copy goes again if this one fails
        const r = await FS().copyTree({ root: old, path: d, name, merge: d === 'Backups' });
        base += r.bytes;
      }
    } catch (e) {
      // something went wrong: nothing changes, Greddle stays with the old folder
      App.busy(true, 'Undoing the move…');
      for (const n of made) { try { await FS().remove({ path: n }); } catch (er) {} }
      try { await FS().useRoot({ uri: old }); } catch (er) {}
      if (sub) sub.remove();
      App.busy(false);
      await ask('Moving stopped', [`Greddle couldn't copy everything: ${e.message || e}.`, `Your projects are still in "${oldName}", and Greddle keeps using that folder.`], [['OK', true, 'primary']]);
      frozen = false;
      return false;
    }
    if (sub) sub.remove();
    App.busy(true, 'Removing the old folders…');
    for (const d of paths) { try { await FS().removeIn({ root: old, path: d }); } catch (e) {} }
    App.busy(false);
    App.toast(`${what} moved to "${newName}"`);
    return true;
  }

  return { start, changeFolder, store, repair, report, tidy, tidyInfo, restoredJson, idle: id => job(id, () => {}), settle: id => job(id, m => { m.snapNow = true; return syncNow(id, m); }), _ms: ms };
})();
