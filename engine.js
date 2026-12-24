// Greddle audio engine.
// Everything that touches the phone's audio lives in this file. In the APK version this
// file gets a native twin with the same functions, so the rest of the app never changes.
'use strict';
const Engine = (() => {
  let ctx = null, master = null, clickBus = null, meter = null, meterBuf = null, limiter = null;
  let trackNodes = new Map();      // track id -> { gain, pan }
  const cache = new Map();         // "fileId:index" -> AudioBuffer (recently used chunks)
  const loading = new Map();       // "fileId:index" -> Promise
  const CACHE_MAX = 18;            // about 3 minutes of stereo audio in memory at most
  const XF = 256;                  // overlap at the joins between pieces (about 5 ms), crossfaded

  function init(rate) {
    if (ctx && (!rate || ctx.sampleRate === rate)) return ctx;
    if (ctx) { try { ctx.close(); } catch (e) {} trackNodes = new Map(); cache.clear(); loading.clear(); }
    // Big, safe buffers on purpose (Greddle philosophy): 0.1 s = "Large".
    const opts = { latencyHint: 0.1 };
    if (rate) opts.sampleRate = rate;
    try { ctx = new AudioContext(opts); } catch (e) { ctx = new AudioContext({ latencyHint: 0.1 }); }
    master = ctx.createGain();
    // one meter (before the limiter) and a safety limiter for playback only
    meter = ctx.createAnalyser(); meter.fftSize = 1024; meterBuf = new Float32Array(meter.fftSize);
    limiter = ctx.createDynamicsCompressor();
    limiter.threshold.value = -1; limiter.knee.value = 0; limiter.ratio.value = 20; limiter.attack.value = 0.001; limiter.release.value = 0.12;
    master.connect(meter); master.connect(limiter); limiter.connect(ctx.destination);
    clickBus = ctx.createGain(); clickBus.gain.value = 0; clickBus.connect(master);
    return ctx;
  }
  async function resume() { init(); if (ctx.state !== 'running') await ctx.resume(); }
  const rate = () => init().sampleRate;
  const now = () => init().currentTime;
  const outLatency = () => (ctx ? (ctx.outputLatency || ctx.baseLatency || 0) : 0);
  const context = () => init();

  function trackNode(id) {
    init();
    let n = trackNodes.get(id);
    if (!n) {
      const gain = ctx.createGain(), pan = ctx.createStereoPanner();
      gain.connect(pan); pan.connect(master);
      n = { gain, pan }; trackNodes.set(id, n);
    }
    return n;
  }
  function setTrack(id, volume, pan) {
    const n = trackNode(id);
    n.gain.gain.setTargetAtTime(volume, ctx.currentTime, 0.015);
    n.pan.pan.setTargetAtTime(pan, ctx.currentTime, 0.015);
  }
  function setMaster(v) { init(); master.gain.setTargetAtTime(v, ctx.currentTime, 0.015); }
  function setClick(v) { init(); clickBus.gain.setTargetAtTime(v, ctx.currentTime, 0.01); }

  // ---- chunks: audio is stored in pieces, only the pieces near the playhead are in memory ----
  function chunkKey(f, i) { return f.id + ':' + i; }
  function cached(f, i) {
    const k = chunkKey(f, i), b = cache.get(k);
    if (b) { cache.delete(k); cache.set(k, b); }
    return b || null;
  }
  function load(f, i) {
    const k = chunkKey(f, i);
    if (cache.has(k)) return Promise.resolve(cached(f, i));
    if (loading.has(k)) return loading.get(k);
    const p = (async () => {
      const d = await DB.getChunk(f.id, i);
      if (!d) return null;
      // add the first few ms of the next piece, so joins can be crossfaded
      let head = null;
      if (i + 1 < f.chunks) {
        const nb = cache.get(chunkKey(f, i + 1));
        if (nb) head = Array.from({ length: d.length }, (_, c) => nb.getChannelData(Math.min(c, nb.numberOfChannels - 1)).subarray(0, XF));
        else { const d2 = await DB.getChunk(f.id, i + 1); if (d2) head = d2.map(ch => ch.subarray(0, XF)); }
      }
      const len = d[0].length, extra = head ? head[0].length : 0;
      const b = ctx.createBuffer(d.length, len + extra, f.rate);
      d.forEach((ch, c) => { const o = b.getChannelData(c); o.set(ch); if (head) o.set(head[Math.min(c, head.length - 1)], len); });
      b.main = len / f.rate; b.extra = extra / f.rate;
      cache.set(k, b);
      while (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value);
      return b;
    })().then(b => { loading.delete(k); return b; }, () => { loading.delete(k); return null; });
    loading.set(k, p);
    return p;
  }
  function dropFile(fileId) { for (const k of [...cache.keys()]) if (k.startsWith(fileId + ':')) cache.delete(k); }

  // Play part of a piece on a track. fadeIn/fadeOut are lengths in seconds (0 = none):
  // 3 ms where a clip starts or ends, a 5 ms crossfade where two pieces join.
  // vol: [[time, gain], ...] in context time = the clip volume and volume line for this piece.
  function playSlice(buffer, trackId, when, offset, duration, fadeIn, fadeOut, vol) {
    if (duration <= 0.0005) return null;
    const src = ctx.createBufferSource();
    src.buffer = buffer;
    let out = src;
    if (fadeIn || fadeOut) {
      const g = ctx.createGain();
      g.gain.setValueAtTime(fadeIn ? 0 : 1, when);
      if (fadeIn) g.gain.linearRampToValueAtTime(1, when + Math.min(fadeIn, duration / 2));
      if (fadeOut) { g.gain.setValueAtTime(1, when + duration - Math.min(fadeOut, duration / 2)); g.gain.linearRampToValueAtTime(0, when + duration); }
      out.connect(g); out = g;
    }
    if (vol && vol.length) {
      const v = ctx.createGain();
      v.gain.setValueAtTime(vol[0][1], Math.max(0, vol[0][0]));
      for (let k = 1; k < vol.length; k++) v.gain.linearRampToValueAtTime(vol[k][1], vol[k][0]);
      out.connect(v); out = v;
    }
    out.connect(trackNode(trackId).gain);
    src.start(when, offset, duration);
    return src;
  }
  // peak level before the limiter (0..1+) and how much the limiter is pulling down (dB)
  function level() {
    if (!meter) return { peak: 0, reduction: 0 };
    meter.getFloatTimeDomainData(meterBuf);
    let pk = 0; for (let i = 0; i < meterBuf.length; i++) { const v = Math.abs(meterBuf[i]); if (v > pk) pk = v; }
    return { peak: pk, reduction: limiter.reduction || 0 };
  }
  function click(when, accent, bus) {
    const o = ctx.createOscillator();
    o.frequency.value = accent ? 1600 : 1050;
    const g = ctx.createGain();
    g.gain.setValueAtTime(accent ? 0.9 : 0.55, when);
    g.gain.exponentialRampToValueAtTime(0.001, when + 0.035);
    o.connect(g); g.connect(bus || clickBus);
    o.start(when); o.stop(when + 0.04);
    return o;
  }
  function stopAll(list) { for (const s of list) { try { s.stop(); } catch (e) {} } }

  async function decode(arrayBuffer) { init(); return await ctx.decodeAudioData(arrayBuffer); }
  function createBuffer(channels, length) { init(); return ctx.createBuffer(channels, Math.max(1, length), ctx.sampleRate); }

  // Varispeed: play the buffer faster or slower (pitch moves with it), rendered offline.
  async function renderVarispeed(buffer, speed, outFrames) {
    const off = new OfflineAudioContext(buffer.numberOfChannels, Math.max(1, outFrames), rate());
    const s = off.createBufferSource(); s.buffer = buffer; s.playbackRate.value = speed;
    s.connect(off.destination); s.start(0);
    return await off.startRendering();
  }

  // Stretch: change tempo without changing pitch, and/or shift pitch (SoundTouch), rendered offline.
  async function renderStretch(buffer, tempo, semitones, outFrames, onProgress) {
    const st = new ST.SoundTouch();
    // short windows keep drum hits tight in time
    st.stretch.setParameters(buffer.sampleRate, 40, 15, 8);
    st.tempo = tempo; st.pitchSemitones = semitones;
    const L = buffer.getChannelData(0), R = buffer.numberOfChannels > 1 ? buffer.getChannelData(1) : L;
    const pad = Math.round(buffer.sampleRate * 0.5), total = L.length + pad;
    const src = { extract(target, n, pos) { const m = Math.max(0, Math.min(n, total - pos)); for (let i = 0; i < m; i++) { const j = pos + i; target[2 * i] = j < L.length ? L[j] : 0; target[2 * i + 1] = j < R.length ? R[j] : 0; } return m; } };
    const filter = new ST.SimpleFilter(src, st);
    const out = createBuffer(buffer.numberOfChannels, outFrames);
    const oL = out.getChannelData(0), oR = out.numberOfChannels > 1 ? out.getChannelData(1) : null;
    const tmp = new Float32Array(8192 * 2);
    let w = 0, loops = 0;
    while (w < outFrames) {
      const n = filter.extract(tmp, 8192);
      if (!n) break;
      const m = Math.min(n, outFrames - w);
      for (let i = 0; i < m; i++) { oL[w + i] = tmp[2 * i]; if (oR) oR[w + i] = tmp[2 * i + 1]; }
      w += m;
      if (++loops % 8 === 0) { if (onProgress) onProgress(w / outFrames); await new Promise(r => setTimeout(r, 0)); }
    }
    return out;
  }

  return { init, level, renderStretch, XF: () => XF, resume, rate, now, outLatency, context, setTrack, setMaster, setClick, cached, load, dropFile, playSlice, click, stopAll, decode, createBuffer, renderVarispeed };
})();
