// Greddle audio engine.
// Everything that touches the phone's audio lives in this file. In the APK version this
// file gets a native twin with the same functions, so the rest of the app never changes.
'use strict';
const Engine = (() => {
  let ctx = null, master = null, clickBus = null;
  let trackNodes = new Map();      // track id -> { gain, pan }
  const cache = new Map();         // "fileId:index" -> AudioBuffer (recently used chunks)
  const loading = new Map();       // "fileId:index" -> Promise
  const CACHE_MAX = 18;            // about 3 minutes of stereo audio in memory at most

  function init(rate) {
    if (ctx && (!rate || ctx.sampleRate === rate)) return ctx;
    if (ctx) { try { ctx.close(); } catch (e) {} trackNodes = new Map(); cache.clear(); loading.clear(); }
    // Big, safe buffers on purpose (Greddle philosophy): 0.1 s = "Large".
    const opts = { latencyHint: 0.1 };
    if (rate) opts.sampleRate = rate;
    try { ctx = new AudioContext(opts); } catch (e) { ctx = new AudioContext({ latencyHint: 0.1 }); }
    master = ctx.createGain(); master.connect(ctx.destination);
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
    const p = DB.getChunk(f.id, i).then(d => {
      loading.delete(k);
      if (!d) return null;
      const len = d[0].length;
      const b = ctx.createBuffer(d.length, len, f.rate);
      d.forEach((ch, c) => b.copyToChannel(ch, c));
      cache.set(k, b);
      while (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value);
      return b;
    }).catch(() => { loading.delete(k); return null; });
    loading.set(k, p);
    return p;
  }
  function dropFile(fileId) { for (const k of [...cache.keys()]) if (k.startsWith(fileId + ':')) cache.delete(k); }

  // Play part of a chunk on a track. Tiny automatic fades (3 ms) only where a clip starts or ends.
  function playSlice(buffer, trackId, when, offset, duration, fadeIn, fadeOut) {
    if (duration <= 0.0005) return null;
    const src = ctx.createBufferSource();
    src.buffer = buffer;
    let out = src;
    if (fadeIn || fadeOut) {
      const g = ctx.createGain(), f = Math.min(0.003, duration / 3);
      if (fadeIn) { g.gain.setValueAtTime(0, when); g.gain.linearRampToValueAtTime(1, when + f); }
      if (fadeOut) { g.gain.setValueAtTime(1, when + duration - f); g.gain.linearRampToValueAtTime(0, when + duration); }
      src.connect(g); out = g;
    }
    out.connect(trackNode(trackId).gain);
    src.start(Math.max(when, ctx.currentTime), offset, duration);
    return src;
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

  return { init, resume, rate, now, outLatency, context, setTrack, setMaster, setClick, cached, load, dropFile, playSlice, click, stopAll, decode, createBuffer, renderVarispeed };
})();
