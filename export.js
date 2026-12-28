// Greddle export: a clip, a track, the full song or the full arrangement as WAV files,
// plus the cleanup of audio files that no project uses anymore.
'use strict';
const Export = (() => {
  const el = (...a) => App.el(...a);
  const P = () => App.P;
  const cfg = (() => { try { return Object.assign({ what: 'song', edits: true, bits: 16, rate: 0 }, JSON.parse(localStorage.getItem('greddle_export') || '{}')); } catch (e) { return { what: 'song', edits: true, bits: 16, rate: 0 }; } })();
  const saveCfg = () => { try { localStorage.setItem('greddle_export', JSON.stringify(cfg)); } catch (e) {} };
  const safe = s => (s || 'greddle').replace(/[^\p{L}\p{N} ._-]+/gu, '').trim() || 'greddle';
  const stamp = () => { const d = new Date(), z = n => String(n).padStart(2, '0'); return `${d.getFullYear()}-${z(d.getMonth() + 1)}-${z(d.getDate())} ${z(d.getHours())}${z(d.getMinutes())}`; };

  // ---------- the dialog ----------
  function open() {
    const p = P(), sel = App.selected();
    const selClip = sel.clip && sel.clip.clip ? sel.clip : null;
    const selTrack = sel.track && sel.track !== 'empty' && sel.track.kind !== 'G' ? sel.track : (selClip ? selClip.track : null);
    if (!cfg.rate) cfg.rate = p.rate;
    App.dialog((d, close) => {
      const body = el('div', { style: 'display:flex;flex-direction:column;gap:6px' });
      const seg = (opts, cur, on) => { const r = el('div', { class: 'btnrow', style: 'flex:1' }); opts.forEach(([v, t, ok = true]) => { const b = el('button', { class: v === cur ? 'primary' : '', text: t }); if (!ok) b.disabled = true; b.onclick = () => { on(v); paint(); }; r.append(b); }); return r; };
      const rowL = (t, x) => el('div', { class: 'row' }, el('span', { style: 'width:70px;flex:none', text: t }), x);
      const info = el('p', { class: 'note', style: 'margin:0' });
      const paint = () => {
        if (cfg.what === 'clip' && !selClip) cfg.what = 'song';
        if (cfg.what === 'track' && !selTrack) cfg.what = 'song';
        body.innerHTML = '';
        body.append(
          rowL('What', seg([['clip', 'Selected clip', !!selClip], ['track', 'Selected track', !!selTrack], ['song', 'Full song'], ['arr', 'Full arrangement']], cfg.what, v => { cfg.what = v; })),
          rowL('Edits', seg([[true, 'With edits'], [false, 'Raw clips']], cfg.edits, v => { cfg.edits = v; })),
          rowL('Format', seg([[16, '16 bit'], [24, '24 bit']], cfg.bits, v => { cfg.bits = v; })),
          rowL('Rate', seg([[44100, '44.1 kHz'], [48000, '48 kHz']], cfg.rate, v => { cfg.rate = v; })),
          info);
        const t = cfg.what;
        info.textContent = (t === 'clip' ? `${App.label(selClip.track)} · ${App.barsTxt(selClip.clip.start, selClip.clip.start + selClip.clip.len)}` :
          t === 'track' ? `${App.label(selTrack)} · ${selTrack.name}, from the song start to its last clip` :
          t === 'song' ? 'One mix of everything you hear, from the song start (S) to the end of the last clip' :
          'Every track as its own file, all the same length from the song start, packed in one .zip') +
          (cfg.edits ? '. With volumes, volume lines, mutes and pan.' : '. Raw: the clips as recorded or imported, without volumes, mutes or pan.') + ' The metronome is never in an export.';
      };
      paint();
      const go = el('button', { class: 'primary', text: 'Export' });
      go.onclick = () => { saveCfg(); close(); run(selClip, selTrack); };
      const c = el('button', { text: 'Cancel' }); c.onclick = close;
      d.append(el('h3', { text: 'Export audio' }), body, el('p', { class: 'note', text: 'Saved as WAV to your Downloads folder.' }), el('div', { class: 'btnrow' }, c, go));
    });
  }

  // ---------- rendering ----------
  // one track as stereo audio between song beats a and b; mix = apply the song's mute/solo
  async function renderTrack(t, a, b, edits, mix) {
    const buf = await App.renderRange(t.clips, a, b, !edits);
    const frames = buf.length, out = [new Float32Array(frames), new Float32Array(frames)];
    let gain = 1, pan = 0;
    if (edits) {
      const g = App.groupOf(t);
      gain = t.vol * (g ? g.vol : 1); pan = t.pan;
      if (mix && !App.heardInMix(t)) gain = 0;
    }
    if (!gain) return out;
    const ph = (pan + 1) * Math.PI / 4, gl = Math.cos(ph) * Math.SQRT2 * gain, gr = Math.sin(ph) * Math.SQRT2 * gain;
    const L = buf.getChannelData(0), R = buf.numberOfChannels > 1 ? buf.getChannelData(1) : L;
    for (let i = 0; i < frames; i++) { out[0][i] = L[i] * Math.min(gl, gain * 1.4143); out[1][i] = R[i] * Math.min(gr, gain * 1.4143); }
    return out;
  }
  async function resample(chs, from, to) {
    if (from === to) return chs;
    const len = chs[0].length, n = Math.max(1, Math.round(len * to / from));
    const oc = new OfflineAudioContext(chs.length, n, to), b = oc.createBuffer(chs.length, len, from);
    chs.forEach((c, k) => b.getChannelData(k).set(c));
    const s = oc.createBufferSource(); s.buffer = b; s.connect(oc.destination); s.start();
    const r = await oc.startRendering();
    return chs.map((_, k) => r.getChannelData(k));
  }
  const peakOf = chs => { let p = 0; for (const c of chs) for (let i = 0; i < c.length; i++) { const v = Math.abs(c[i]); if (v > p) p = v; } return p; };
  function wav(chs, rate, bits) {
    const n = chs[0].length, ch = chs.length, bps = bits / 8, data = n * ch * bps, buf = new ArrayBuffer(44 + data), v = new DataView(buf);
    const str = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
    str(0, 'RIFF'); v.setUint32(4, 36 + data, true); str(8, 'WAVE'); str(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, ch, true);
    v.setUint32(24, rate, true); v.setUint32(28, rate * ch * bps, true); v.setUint16(32, ch * bps, true); v.setUint16(34, bits, true); str(36, 'data'); v.setUint32(40, data, true);
    let o = 44;
    const max = bits === 16 ? 32767 : 8388607;
    for (let i = 0; i < n; i++) for (let k = 0; k < ch; k++) {
      let s = chs[k][i];
      if (bits === 16) s += (Math.random() - Math.random()) / 32768; // a little dither for 16 bit
      const q = Math.max(-max - 1, Math.min(max, Math.round(s * max)));
      if (bits === 16) { v.setInt16(o, q, true); o += 2; } else { v.setUint8(o, q & 255); v.setUint8(o + 1, (q >> 8) & 255); v.setUint8(o + 2, (q >> 16) & 255); o += 3; }
    }
    return new Uint8Array(buf);
  }
  // a zip without compression, for the full arrangement
  const CRC = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
  const crc32 = d => { let c = 0xFFFFFFFF; for (let i = 0; i < d.length; i++) c = CRC[(c ^ d[i]) & 255] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; };
  function zip(entries) {
    const enc = new TextEncoder(), parts = [], central = []; let off = 0;
    for (const { name, data } of entries) {
      const nm = enc.encode(name), crc = crc32(data), h = new DataView(new ArrayBuffer(30));
      h.setUint32(0, 0x04034b50, true); h.setUint16(4, 20, true); h.setUint16(6, 0x0800, true); h.setUint32(14, crc, true); h.setUint32(18, data.length, true); h.setUint32(22, data.length, true); h.setUint16(26, nm.length, true);
      parts.push(new Uint8Array(h.buffer), nm, data);
      const c = new DataView(new ArrayBuffer(46));
      c.setUint32(0, 0x02014b50, true); c.setUint16(4, 20, true); c.setUint16(6, 20, true); c.setUint16(8, 0x0800, true); c.setUint32(16, crc, true); c.setUint32(20, data.length, true); c.setUint32(24, data.length, true); c.setUint16(28, nm.length, true); c.setUint32(42, off, true);
      central.push(new Uint8Array(c.buffer), nm);
      off += 30 + nm.length + data.length;
    }
    const size = central.reduce((s, x) => s + x.length, 0), e = new DataView(new ArrayBuffer(22));
    e.setUint32(0, 0x06054b50, true); e.setUint16(8, entries.length, true); e.setUint16(10, entries.length, true); e.setUint32(12, size, true); e.setUint32(16, off, true);
    return new Blob([...parts, ...central, new Uint8Array(e.buffer)], { type: 'application/zip' });
  }
  function download(blob, name) {
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name;
    document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 60000);
  }
  // above 0 dB: ask before saving
  function clipCheck(pk) {
    if (pk <= 1.0001) return Promise.resolve('keep');
    const db = (20 * Math.log10(pk)).toFixed(1);
    return new Promise(res => App.dialog((d, close) => {
      const low = el('button', { class: 'primary', text: `Lower by ${db} dB` }); low.onclick = () => { close(); res('lower'); };
      const keep = el('button', { text: 'Export anyway' }); keep.onclick = () => { close(); res('keep'); };
      const c = el('button', { text: 'Cancel' }); c.onclick = () => { close(); res(null); };
      d.append(el('h3', { text: 'This export clips' }), el('p', { class: 'note', style: 'font-size:14px', text: `The loudest moment is +${db} dB above 0 dB, so it would be cut off (distorted) in the file. Lowering the whole export by ${db} dB keeps it clean. Playback in Greddle has a safety limiter; exports don't.` }), el('div', { class: 'btnrow' }, c, keep, low));
    }));
  }
  async function run(selClip, selTrack) {
    const p = P(), s = App.spb(), rate = Engine.rate(), what = cfg.what, edits = cfg.edits;
    const tracks = p.tracks.filter(t => t.kind !== 'G');
    const A = what === 'clip' ? selClip.clip.start : p.songStart;
    let B;
    if (what === 'clip') B = selClip.clip.start + selClip.clip.len;
    else if (what === 'track') B = Math.max(A + 1, ...selTrack.clips.map(c => c.start + c.len));
    else B = Math.max(A + 1, App.songEnd());
    if (B - A < 1e-6) { App.toast('Nothing to export'); return; }
    App.busy(true, 'Exporting…');
    try {
      const base = safe(p.name) + ' ' + stamp();
      let files = []; // [{ name, chs }]
      if (what === 'clip') {
        const one = { ...selTrack, clips: [selClip.clip] };
        files.push({ name: `${base} ${App.label(selTrack)} clip`, chs: await renderTrack(one, A, B, edits, false) });
      } else if (what === 'track') {
        files.push({ name: `${base} ${App.label(selTrack)} ${safe(selTrack.name)}`, chs: await renderTrack(selTrack, A, B, edits, false) });
      } else if (what === 'song') {
        const n = Math.round((B - A) * s * rate), mix = [new Float32Array(n), new Float32Array(n)];
        for (const t of tracks) {
          if (edits && !App.heardInMix(t)) continue;
          const ch = await renderTrack(t, A, B, edits, true);
          for (let k = 0; k < 2; k++) { const m = mix[k], c = ch[k]; for (let i = 0; i < n; i++) m[i] += c[i] || 0; }
        }
        files.push({ name: base + ' full song', chs: mix });
      } else {
        for (const t of tracks) { $busy(`Exporting ${App.label(t)}…`); files.push({ name: `${App.label(t)} ${safe(t.name)}`, chs: await renderTrack(t, A, B, edits, false) }); }
      }
      $busy('Checking the level…');
      for (const f of files) f.chs = await resample(f.chs, rate, cfg.rate);
      const pk = Math.max(...files.map(f => peakOf(f.chs)));
      App.busy(false);
      const choice = await clipCheck(pk);
      if (!choice) return;
      if (choice === 'lower') { const k = 0.999 / pk; files.forEach(f => f.chs.forEach(c => { for (let i = 0; i < c.length; i++) c[i] *= k; })); }
      App.busy(true, 'Writing the file…');
      await new Promise(r => setTimeout(r, 30));
      if (files.length === 1) download(new Blob([wav(files[0].chs, cfg.rate, cfg.bits)], { type: 'audio/wav' }), files[0].name + '.wav');
      else download(zip(files.map(f => ({ name: f.name + '.wav', data: wav(f.chs, cfg.rate, cfg.bits) }))), base + ' arrangement.zip');
      App.busy(false);
      App.toast(files.length === 1 ? 'Exported to your Downloads' : `${files.length} tracks exported as one .zip to your Downloads`);
    } catch (e) { App.busy(false); App.toast('Export failed: ' + e.message); }
  }
  const $busy = t => { const b = document.getElementById('busyText'); if (b) b.textContent = t; };

  // ---------- cleanup: audio files no project uses ----------
  async function usedFiles() {
    const used = new Set(), all = await DB.allProjects(), cur = P();
    const add = q => {
      const walk = t => { t.clips.forEach(c => used.add(c.file)); (t.fused || []).forEach(walk); };
      q.tracks.forEach(walk);
      (q.recordings || []).forEach(r => used.add(r.file));
      (q.imports || []).forEach(r => used.add(r.file)); // the Imports list keeps its originals
    };
    all.filter(q => !cur || q.id !== cur.id).forEach(add);
    if (cur) add(cur);
    return used;
  }
  async function cleanup() {
    App.busy(true, 'Looking for unused audio…');
    const used = await usedFiles(), files = await DB.allFiles();
    const unused = files.filter(f => !used.has(f.id));
    App.busy(false);
    if (!unused.length) { App.toast('No unused audio files. Everything is in use.'); return; }
    const mb = f => f.length * f.channels * 4 / 1048576, total = unused.reduce((s, f) => s + mb(f), 0);
    App.dialog((d, close) => {
      const list = el('div', { style: 'max-height:150px;overflow-y:auto;font-size:12px;color:#ab9fb2;display:flex;flex-direction:column;gap:2px' });
      unused.sort((a, b) => mb(b) - mb(a)).forEach(f => list.append(el('div', { text: `${f.name} · ${(f.length / f.rate).toFixed(1)} s · ${mb(f).toFixed(1)} MB` })));
      const del = el('button', { class: 'danger', text: `Delete ${unused.length} file${unused.length > 1 ? 's' : ''}` });
      del.onclick = async () => { close(); App.busy(true, 'Deleting…'); for (const f of unused) { await DB.deleteFile(f); App.files.delete(f.id); } App.busy(false); App.toast(`${unused.length} unused file${unused.length > 1 ? 's' : ''} deleted (${total.toFixed(1)} MB)`); };
      const c = el('button', { text: 'Cancel' }); c.onclick = close;
      d.append(el('h3', { text: 'Delete unused audio files' }),
        el('p', { class: 'note', style: 'font-size:14px', text: `${unused.length === 1 ? "This file is" : "These " + unused.length + " files are"} used by no clip, recording, import or fused original in any project (${total.toFixed(1)} MB). Leftovers from undone imports, old warps or bounces. They can't be brought back.` }),
        list, el('div', { class: 'btnrow' }, c, del));
    });
  }

  // one stored file, raw, as WAV (from Select recording or the Imports list), in the last export format
  async function exportFile(fileId, name) {
    const p = P(), f = App.files.get(fileId); if (!f) { App.toast('That file is missing'); return; }
    if (!cfg.rate) cfg.rate = p.rate;
    App.busy(true, 'Exporting ' + name + '…');
    try {
      const buf = await Media.readRange(f, 0, f.length);
      let chs = []; for (let c = 0; c < buf.numberOfChannels; c++) chs.push(buf.getChannelData(c));
      if (buf.sampleRate !== cfg.rate) chs = await resample(chs, buf.sampleRate, cfg.rate);
      download(new Blob([wav(chs, cfg.rate, cfg.bits)], { type: 'audio/wav' }), `${safe(p.name)} ${stamp()} ${safe(name)}.wav`);
      App.busy(false);
      App.toast(`Exported to your Downloads (${cfg.bits} bit, ${cfg.rate / 1000} kHz, as set in Export audio)`);
    } catch (e) { App.busy(false); App.toast('Export failed: ' + e.message); }
  }

  return { open, cleanup, usedFiles, exportFile };
})();
