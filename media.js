// Greddle media: turning audio files into stored pieces (chunks), waveform peaks, backups.
'use strict';
const Media = (() => {
  const PEAK = 256, CHUNK_SEC = 10;
  const uid = p => p + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);

  // Writes audio into storage piece by piece, so even very long files never sit in memory whole.
  class Writer {
    constructor(name, rate, channels, source, id) {
      this.f = { id: id || uid('f'), name, rate, channels, length: 0, chunkFrames: Math.round(rate * CHUNK_SEC), chunks: 0, created: Date.now(), source: source || 'import' };
      this.buf = Array.from({ length: channels }, () => new Float32Array(this.f.chunkFrames));
      this.fill = 0;
      this.mn = []; this.mx = []; this.plo = 0; this.phi = 0; this.pc = 0;
      if (DB.declareFile) DB.declareFile(this.f);
    }
    async push(chs, n) {
      let i = 0;
      while (i < n) {
        const take = Math.min(n - i, this.f.chunkFrames - this.fill);
        for (let c = 0; c < this.f.channels; c++) this.buf[c].set(chs[Math.min(c, chs.length - 1)].subarray(i, i + take), this.fill);
        // peaks
        for (let k = 0; k < take; k++) {
          for (let c = 0; c < this.f.channels; c++) { const v = this.buf[c][this.fill + k]; if (v < this.plo) this.plo = v; if (v > this.phi) this.phi = v; }
          if (++this.pc === PEAK) { this.mn.push(this.plo); this.mx.push(this.phi); this.plo = this.phi = 0; this.pc = 0; }
        }
        this.fill += take; i += take;
        if (this.fill === this.f.chunkFrames) await this.flush();
      }
    }
    async flush() {
      if (!this.fill) return;
      const data = this.buf.map(b => b.slice(0, this.fill));
      await DB.putChunk(this.f.id, this.f.chunks, data);
      this.f.chunks++; this.f.length += this.fill; this.fill = 0;
    }
    // for recordings: store what we have so far, so a crash or empty battery loses at most the last piece
    async checkpoint() {
      const f = { ...this.f, peaks: { mn: Float32Array.from(this.mn), mx: Float32Array.from(this.mx) }, partial: true };
      await DB.putFile(f);
    }
    async finish() {
      await this.flush();
      delete this.f.partial;
      if (this.pc) { this.mn.push(this.plo); this.mx.push(this.phi); }
      this.f.peaks = { mn: Float32Array.from(this.mn), mx: Float32Array.from(this.mx) };
      await DB.putFile(this.f);
      return this.f;
    }
  }

  async function fromAudioBuffer(buf, name, source, forceMono, id) {
    const chs = forceMono ? 1 : Math.min(2, buf.numberOfChannels);
    const w = new Writer(name, buf.sampleRate, chs, source, id);
    const data = [];
    for (let c = 0; c < chs; c++) data.push(buf.getChannelData(c));
    const step = w.f.chunkFrames;
    for (let i = 0; i < buf.length; i += step) {
      const n = Math.min(step, buf.length - i);
      await w.push(data.map(d => d.subarray(i, i + n)), n);
    }
    return await w.finish();
  }

  // ---- WAV read straight from the file in pieces (any length) ----
  async function wavInfo(file) {
    const head = new DataView(await file.slice(0, Math.min(file.size, 1 << 16)).arrayBuffer());
    const str = (o, n) => String.fromCharCode(...Array.from({ length: n }, (_, i) => head.getUint8(o + i)));
    if (head.byteLength < 12 || str(0, 4) !== 'RIFF' || str(8, 4) !== 'WAVE') return null;
    let o = 12, fmt = null;
    while (o + 8 <= head.byteLength) {
      const id = str(o, 4), size = head.getUint32(o + 4, true);
      if (id === 'fmt ') {
        let format = head.getUint16(o + 8, true);
        const channels = head.getUint16(o + 10, true), rate = head.getUint32(o + 12, true), bits = head.getUint16(o + 22, true);
        if (format === 0xFFFE && size >= 26) format = head.getUint16(o + 32, true);
        fmt = { format, channels, rate, bits };
      } else if (id === 'data') {
        if (!fmt) return null;
        const dataSize = (size === 0 || size === 0xFFFFFFFF || o + 8 + size > file.size) ? file.size - (o + 8) : size;
        return { ...fmt, offset: o + 8, size: dataSize };
      }
      o += 8 + size + (size & 1);
    }
    return null;
  }
  function convert(ab, info, frames) {
    const dv = new DataView(ab), ch = info.channels, use = Math.min(2, ch), bps = info.bits / 8;
    const out = Array.from({ length: use }, () => new Float32Array(frames));
    for (let i = 0; i < frames; i++) {
      for (let c = 0; c < use; c++) {
        const p = (i * ch + c) * bps;
        let v;
        if (info.format === 3) v = bps === 8 ? dv.getFloat64(p, true) : dv.getFloat32(p, true);
        else if (bps === 2) v = dv.getInt16(p, true) / 32768;
        else if (bps === 3) { let x = dv.getUint8(p) | (dv.getUint8(p + 1) << 8) | (dv.getUint8(p + 2) << 16); if (x & 0x800000) x -= 0x1000000; v = x / 8388608; }
        else if (bps === 4) v = dv.getInt32(p, true) / 2147483648;
        else v = (dv.getUint8(p) - 128) / 128;
        out[c][i] = v;
      }
    }
    return out;
  }
  async function wavStream(file, info, name, onProgress, id) {
    const bpf = info.channels * info.bits / 8, total = Math.floor(info.size / bpf);
    const w = new Writer(name, info.rate, Math.min(2, info.channels), 'import', id);
    const block = info.rate * 5;
    for (let f = 0; f < total; f += block) {
      const n = Math.min(block, total - f);
      const ab = await file.slice(info.offset + f * bpf, info.offset + (f + n) * bpf).arrayBuffer();
      await w.push(convert(ab, info, n), n);
      if (onProgress) onProgress(f / total);
    }
    return await w.finish();
  }

  // Import any audio file the phone can read. Returns the stored file record. In the app the file you
  // picked is also kept as it is (an MP3 stays an MP3) in the project's hidden project file.
  // asId: bring an import back from that kept original, under its old id.
  async function importFile(file, onProgress, asId) {
    const name = file.name.replace(/\.[^.]+$/, '');
    const rate = Engine.rate();
    let f = null;
    try {
      const info = await wavInfo(file);
      if (info && info.rate === rate && [1, 3].includes(info.format) && [8, 16, 24, 32, 64].includes(info.bits)) f = await wavStream(file, info, name, onProgress, asId);
    } catch (e) { f = null; /* fall back to the phone's decoder */ }
    if (!f) {
      const buf = await Engine.decode(await file.arrayBuffer()); // converts to the project's sample rate
      f = await fromAudioBuffer(buf, name, 'import', false, asId);
    }
    if (!asId && DB.keepOriginal) { try { await DB.keepOriginal(f.id, file); } catch (e) { console.warn('original not kept', e); } }
    return f;
  }

  // Read a stored file (or part of it) back into one AudioBuffer, for editing screens.
  async function readRange(f, startFrame, frames) {
    const out = Engine.createBuffer(f.channels, frames);
    let pos = Math.max(0, startFrame);
    const end = Math.min(f.length, startFrame + frames);
    while (pos < end) {
      const i = Math.floor(pos / f.chunkFrames), within = pos - i * f.chunkFrames;
      const d = await DB.getChunk(f.id, i);
      if (!d) break;
      const n = Math.min(d[0].length - within, end - pos);
      for (let c = 0; c < f.channels; c++) out.getChannelData(c).set(d[c].subarray(within, within + n), pos - startFrame);
      pos += n;
    }
    return out;
  }

  // ---- backups: one file holding a project and all its audio ----
  async function exportBackup(project, fileList) {
    const parts = [], meta = { v: 1, project, files: [] };
    for (const f of fileList) {
      const m = { ...f, peaks: undefined, peakLen: f.peaks.mn.length, chunkLens: [] };
      parts.push(f.peaks.mn.buffer.slice(0), f.peaks.mx.buffer.slice(0));
      for (let i = 0; i < f.chunks; i++) {
        const d = await DB.getChunk(f.id, i);
        m.chunkLens.push(d[0].length);
        for (const ch of d) parts.push(ch.buffer.slice(ch.byteOffset, ch.byteOffset + ch.byteLength));
      }
      meta.files.push(m);
    }
    const json = new TextEncoder().encode(JSON.stringify(meta));
    const head = new Uint8Array(12);
    head.set(new TextEncoder().encode('GREDDLE1'));
    new DataView(head.buffer).setUint32(8, json.length, true);
    return new Blob([head, json, ...parts], { type: 'application/octet-stream' });
  }
  // all audio files a project uses (clips, fused originals, recordings, imports and their processed copies)
  function filesOf(p) {
    const ids = new Set(), walk = t => { t.clips.forEach(c => ids.add(c.file)); (t.fused || []).forEach(walk); };
    (p.tracks || []).forEach(walk); [...(p.recordings || []), ...(p.imports || [])].forEach(r => [r.file, ...(r.derived || [])].forEach(id => ids.add(id)));
    return ids;
  }
  function remapFiles(p, map) {
    const m = id => map.get(id) || id, walk = t => { t.clips.forEach(c => { c.file = m(c.file); }); (t.fused || []).forEach(walk); };
    (p.tracks || []).forEach(walk); [...(p.recordings || []), ...(p.imports || [])].forEach(r => { r.file = m(r.file); if (r.derived) r.derived = r.derived.map(m); });
  }
  async function importBackup(blob, beforeFiles) {
    const ab = await blob.arrayBuffer();
    if (new TextDecoder().decode(new Uint8Array(ab, 0, 8)) !== 'GREDDLE1') throw new Error('not a Greddle backup');
    const jl = new DataView(ab).getUint32(8, true);
    const meta = JSON.parse(new TextDecoder().decode(new Uint8Array(ab, 12, jl)));
    let o = 12 + jl;
    const map = new Map(meta.files.map(m => [m.id, uid('f')]));
    meta.files.forEach(m => { m.id = map.get(m.id); }); remapFiles(meta.project, map);
    if (beforeFiles) await beforeFiles(meta.project); // e.g. give it its own folder first
    const take = n => { const a = new Float32Array(ab.slice(o, o + n * 4)); o += n * 4; return a; };
    for (const m of meta.files) {
      const f = { ...m }; delete f.peakLen; delete f.chunkLens;
      f.peaks = { mn: take(m.peakLen), mx: take(m.peakLen) };
      for (let i = 0; i < m.chunkLens.length; i++) {
        const d = [];
        for (let c = 0; c < m.channels; c++) d.push(take(m.chunkLens[i]));
        await DB.putChunk(f.id, i, d);
      }
      await DB.putFile(f);
    }
    return meta.project;
  }

  // ---------- normalizing: how far to turn something up or down so its loudest moment is at −1 dB ----------
  // Looks at the loudest moment of each 10 ms. With ignorePeak, a single odd peak (one clap or hit: at most a
  // few such moments standing more than 6 dB above the loudest 1% of the rest) doesn't count. At most +24 dB.
  const TARGET = Math.pow(10, -1 / 20), MAXUP = Math.pow(10, 24 / 20);
  function gainFromBlocks(bl, ignorePeak) {
    if (!bl.length) return 1;
    const sorted = Float32Array.from(bl).sort();
    let pk = sorted[sorted.length - 1];
    if (ignorePeak && sorted.length > 50) {
      const q = sorted[Math.floor(sorted.length * 0.99) - 1];
      let k = sorted.length - 1; while (k > 0 && sorted[k] > q * 2) k--;
      const outliers = sorted.length - 1 - k;
      if (outliers > 0 && outliers <= 4) pk = sorted[k];
    }
    if (pk < 1e-5) return 1; // silent: leave it
    return Math.min(MAXUP, TARGET / pk);
  }
  function blocksOf(chs, rate, from = 0, to) {
    const n = to == null ? chs[0].length : to, step = Math.max(1, Math.round(rate / 100)), out = [];
    for (let i = from; i < n; i += step) { let m = 0; const e = Math.min(n, i + step); for (const d of chs) for (let j = i; j < e; j++) { const v = Math.abs(d[j]); if (v > m) m = v; } out.push(m); }
    return out;
  }
  async function normGainOfFile(fileId, ignorePeak) {
    const f = await DB.getFile(fileId); if (!f) return 1;
    const bl = [];
    for (let i = 0; i < f.chunks; i++) { const d = await DB.getChunk(fileId, i); if (d) for (const b of blocksOf(d, f.rate)) bl.push(b); }
    return gainFromBlocks(bl, ignorePeak);
  }
  function normGainOfBuffer(buf, ignorePeak) {
    const chs = []; for (let c = 0; c < buf.numberOfChannels; c++) chs.push(buf.getChannelData(c));
    return gainFromBlocks(blocksOf(chs, buf.sampleRate), ignorePeak);
  }
  return { normGainOfFile, normGainOfBuffer, gainFromBlocks, filesOf, remapFiles, PEAK, uid, Writer, fromAudioBuffer, importFile, readRange, exportBackup, importBackup };
})();
