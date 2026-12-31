// Greddle audio engine.
// Everything that touches the phone's audio lives in this file. In the APK version this
// file gets a native twin with the same functions, so the rest of the app never changes.
'use strict';
const Engine = (() => {
  let countBus = null;
  let bus = null, ctx = null, master = null, clickBus = null, meter = null, meterBuf = null, limiter = null;
  let trackNodes = new Map();      // track id -> { gain, pan }
  const cache = new Map();         // "fileId:index" -> AudioBuffer (recently used chunks)
  const loading = new Map();       // "fileId:index" -> Promise
  const CACHE_MAX = 18;            // about 3 minutes of stereo audio in memory at most
  const XF = 256;                  // overlap at the joins between pieces (about 5 ms), crossfaded

  // buffer size: bigger = more delay but more slack before the phone drops audio
  const BUFFERS = { 'Large': 0.1, 'Extra large': 0.25, 'Huge': 0.5 };
  let bufName = (() => { try { return JSON.parse(localStorage.getItem('greddle_buffer')) || 'Large'; } catch (e) { return 'Large'; } })();
  function init(rate, force) {
    if (ctx && !force && (!rate || ctx.sampleRate === rate)) return ctx;
    if (force && !rate && ctx) rate = ctx.sampleRate;
    if (ctx) { closeInput(); try { ctx.close(); } catch (e) {} trackNodes = new Map(); cache.clear(); loading.clear(); }
    // Big, safe buffers on purpose (Greddle philosophy): 0.1 s = "Large".
    const opts = { latencyHint: BUFFERS[bufName] || 0.1 };
    if (rate) opts.sampleRate = rate;
    try { ctx = new AudioContext(opts); } catch (e) { ctx = new AudioContext({ latencyHint: 0.1 }); }
    master = ctx.createGain();
    bus = ctx.createGain(); bus.connect(master); // all tracks: faded out briefly on stop, so stopping never clicks
    // one meter (before the limiter) and a safety limiter for playback only
    meter = ctx.createAnalyser(); meter.fftSize = 1024; meterBuf = new Float32Array(meter.fftSize);
    limiter = ctx.createDynamicsCompressor();
    limiter.threshold.value = -1; limiter.knee.value = 0; limiter.ratio.value = 20; limiter.attack.value = 0.001; limiter.release.value = 0.12;
    master.connect(meter); master.connect(limiter); limiter.connect(ctx.destination);
    clickBus = ctx.createGain(); clickBus.gain.value = 0; clickBus.connect(ctx.destination); // the click stays out of the mix, its meter and exports
    countBus = ctx.createGain(); countBus.gain.value = 0.8; countBus.connect(ctx.destination);
    return ctx;
  }
  // the app went to the background: no sound keeps going
  async function suspend() { try { if (ctx && ctx.state === 'running') await ctx.suspend(); } catch (e) {} }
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
      gain.connect(pan); pan.connect(bus);
      n = { gain, pan }; trackNodes.set(id, n);
    }
    return n;
  }
  function setTrack(id, volume, pan) {
    const n = trackNode(id);
    n.gain.gain.setTargetAtTime(volume, ctx.currentTime, 0.015);
    n.pan.pan.setTargetAtTime(pan, ctx.currentTime, 0.015);
  }
  // meters for the mixer view: a small listener after a track's fader and pan, made only when asked
  const trackBuf = new Float32Array(1024);
  function trackLevel(id) {
    const n = trackNodes.get(id); if (!n) return 0;
    if (!n.an) { n.an = ctx.createAnalyser(); n.an.fftSize = 1024; n.pan.connect(n.an); }
    n.an.getFloatTimeDomainData(trackBuf);
    let m = 0; for (let i = 0; i < trackBuf.length; i++) { const v = Math.abs(trackBuf[i]); if (v > m) m = v; }
    return m;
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
  const S_IN = Float32Array.from({ length: 33 }, (_, i) => 0.5 - 0.5 * Math.cos(Math.PI * i / 32)), S_OUT = S_IN.slice().reverse();
  function playSlice(buffer, trackId, when, offset, duration, fadeIn, fadeOut, vol) {
    if (duration <= 0.0005) return null;
    const src = ctx.createBufferSource();
    src.buffer = buffer;
    let out = src;
    // a fade is a length in seconds (straight) or { len, s: true } (S-shaped, gentler)
    const fi = typeof fadeIn === 'object' && fadeIn ? fadeIn : { len: fadeIn || 0 }, fo = typeof fadeOut === 'object' && fadeOut ? fadeOut : { len: fadeOut || 0 };
    if (fi.len || fo.len) {
      const g = ctx.createGain(), li = Math.max(0, Math.min(fi.len, duration / 2 - 2e-4)), lo = Math.max(0, Math.min(fo.len, duration / 2 - 2e-4));
      g.gain.setValueAtTime(li ? 0 : 1, when);
      if (li) { if (fi.s) g.gain.setValueCurveAtTime(S_IN, when, li); else g.gain.linearRampToValueAtTime(1, when + li); }
      if (lo) { g.gain.setValueAtTime(1, when + duration - lo); if (fo.s) g.gain.setValueCurveAtTime(S_OUT, when + duration - lo + 1e-6, lo - 1e-6); else g.gain.linearRampToValueAtTime(0, when + duration); }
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
  // stop with a short S-shaped fade (8 ms), then the sources end; the bus comes back up right after
  function stopAll(list) {
    if (!ctx || !bus) { for (const s of list) { try { s.stop(); } catch (e) {} } return; }
    const t = ctx.currentTime, F = 0.008;
    bus.gain.cancelScheduledValues(t); bus.gain.setValueAtTime(1, t); bus.gain.setValueCurveAtTime(S_OUT, t + 1e-4, F);
    for (const s of list) { try { s.stop(t + F + 0.001); } catch (e) {} }
    bus.gain.setValueAtTime(1, t + F + 0.003);
  }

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

  // ---- input for recording: an AudioWorklet hands over the incoming audio with its frame number ----
  const CAP = `class Cap extends AudioWorkletProcessor {
    constructor() { super(); this.size = 2048; this.a = new Float32Array(this.size); this.b = new Float32Array(this.size); this.n = 0; this.start = 0; }
    flush() { if (this.n) { this.port.postMessage({ f: this.start, a: this.a.slice(0, this.n), b: this.b.slice(0, this.n) }); this.n = 0; } }
    process(inputs) {
      const inp = inputs[0];
      if (inp && inp.length && inp[0]) {
        const L = inp[0], R = inp[1] || inp[0];
        if (this.n && currentFrame !== this.start + this.n) this.flush();
        if (!this.n) this.start = currentFrame;
        for (let i = 0; i < L.length; i++) { this.a[this.n] = L[i]; this.b[this.n] = R[i]; this.n++; }
        if (this.n >= this.size - 128) this.flush();
      }
      return true;
    }
  }
  registerProcessor('greddle-cap', Cap);`;
  let inp = null, workletCtx = null, onCap = null, inPeak = 0, ringEnd = 0, gaps = 0, gapFrames = 0, inPeakHold = 0;
  const ring = [], pkList = []; let pkSeq = 0;
  // the loudest input since a meter last looked (each meter keeps its own place)
  function inputPeakSince(seq) { let m = 0; for (const [q, v] of pkList) if (q > seq && v > m) m = v; return { peak: m, seq: pkSeq }; }
  // ---------- native input (the Android app): Android's own recorder on its own thread ----------
  const NA = () => window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.GreddleAudio;
  const nativeOn = () => !!NA(); // the app always records natively
  let nListen = null, nState = null;
  // native capture time (nanoseconds) -> context time, through performance.now (both monotonic clocks)
  async function clockOffset() {
    let best = null;
    for (let k = 0; k < 7; k++) { const t0 = performance.now(), r = await NA().clock(), t1 = performance.now(); if (!best || t1 - t0 < best.rt) best = { rt: t1 - t0, off: r.nanos / 1e6 - (t0 + t1) / 2 }; }
    return best.off; // ms to subtract from native time to get performance.now time
  }
  function perfToCtx(perfMs) {
    const ts = ctx.getOutputTimestamp ? ctx.getOutputTimestamp() : null;
    if (ts && ts.performanceTime) return ts.contextTime + (perfMs - ts.performanceTime) / 1000;
    return ctx.currentTime - outLatency() + (perfMs - performance.now()) / 1000;
  }
  async function openNative(deviceId) {
    const off = await clockOffset();
    const st = { anchor: null, last: 0, jumps: 0, drift: 0, off };
    const rate = ctx.sampleRate;
    if (nListen) { try { await nListen.remove(); } catch (e) {} nListen = null; }
    nListen = await NA().addListener('input', ev => {
      if (!inp || !inp.native) return;
      // while the audio engine is paused (Greddle in the background) its clock stands still: drop the input,
      // and line up again from scratch once it runs (otherwise recordings drift and get gaps)
      if (ctx.state !== 'running') { st.anchor = null; st.first = null; st.recent = []; st.lost = true; st.runAt = 0; return; }
      // just (re)started: its clock report lags for a moment. Lining up then would leave the whole session off
      // by tens of ms (and that error later looks like lost input). So wait until the clock really runs.
      if (st.anchor == null) {
        const now = performance.now(), ts = ctx.getOutputTimestamp ? ctx.getOutputTimestamp() : null;
        if (!st.runAt) st.runAt = now;
        if (now - st.runAt < 400 || (ts && ts.performanceTime && now - ts.performanceTime > 250)) return;
      }
      if (st.lost) { st.lost = false; ring.length = 0; ringEnd = 0; }
      const raw = atob(ev.data), u = new Uint8Array(raw.length); for (let i = 0; i < raw.length; i++) u[i] = raw.charCodeAt(i);
      const f32 = new Float32Array(u.buffer), n = ev.n, ch = ev.ch, a = new Float32Array(n), b = new Float32Array(n);
      for (let i = 0; i < n; i++) { a[i] = f32[i * ch]; b[i] = ch > 1 ? f32[i * ch + 1] : a[i]; }
      // where this block sits on the playback timeline. Lined up once with the engine's clock (the middle value of
      // several readings, its report is coarse), then counted sample by sample. Lost input is found with Android's
      // own clock only (its sample count against its timestamps), so a coarse engine clock can't make gaps.
      let f;
      if (ev.nanos > 0) {
        if (st.anchor == null) {
          const ctxT = perfToCtx(ev.nanos / 1e6 - st.off);
          (st.first = st.first || []).push([Math.round(ctxT * rate) - ev.frame, ev.nanos - ev.frame / rate * 1e9]);
          if (st.first.length < 16) return; // still lining up: about two thirds of a second
          const mid = k => st.first.map(x => x[k]).sort((x, y) => x - y)[st.first.length >> 1];
          st.anchor = mid(0); st.ref = mid(1); st.first = null; st.recent = [];
        }
        const dNs = ev.nanos - (st.ref + ev.frame / rate * 1e9); // >0: the hardware moved on without us
        const rec = st.recent, base = rec.length ? rec.slice().sort((x, y) => x - y)[rec.length >> 1] : 0;
        if (rec.length >= 4 && dNs - base > 15e6) {
          const lost = Math.round((dNs - base) / 1e9 * rate);
          st.anchor += lost; st.ref += lost / rate * 1e9; st.jumps++; st.recent = [];
        } else { rec.push(dNs); if (rec.length > 9) rec.shift(); }
        // for the diagnostics only: how far the engine's clock and the count have moved apart
        if ((st.n = (st.n || 0) + 1) % 25 === 0) st.drift = (perfToCtx(ev.nanos / 1e6 - st.off) * rate - (st.anchor + ev.frame)) / rate * 1000;
        f = st.anchor + ev.frame;
      } else { if (st.anchor == null) st.anchor = Math.round((ctx.currentTime - outLatency()) * rate) - ev.frame; f = st.anchor + ev.frame; }
      feed(f, a, b);
    });
    const r = await NA().start({ rate, channels: 2, device: deviceId ? +deviceId : 0 });
    nState = st;
    inp = { native: true, label: r.label, deviceId: String(r.device || deviceId || ''), source: r.source, nativeRate: r.rate };
    return inp;
  }
  // one block of input, wherever it came from: into the 40 s ring, the meters and the recorder
  function feed(f, a, b) {
    if (ringEnd && f > ringEnd) { gaps++; gapFrames += f - ringEnd; } // input that never arrived
    ring.push({ f, a, b }); ringEnd = f + a.length;
    let pk = 0; for (let i = 0; i < a.length; i += 4) { const v = Math.max(Math.abs(a[i]), Math.abs(b[i])); if (v > pk) pk = v; }
    inPeak = Math.max(pk, inPeak * 0.8); if (pk > inPeakHold) inPeakHold = pk;
    pkSeq++; pkList.push([pkSeq, pk]); if (pkList.length > 64) pkList.shift();
    const keep = ctx.sampleRate * 40;
    while (ring.length && ring[0].f + ring[0].a.length < ringEnd - keep) ring.shift();
    if (onCap) onCap(f, a, b);
  }
  // the inputs to choose from: Android's own list in the app, the browser's otherwise
  async function listInputs() {
    if (nativeOn()) { try { const r = await NA().devices(); return r.devices.map(d => ({ id: String(d.id), label: d.label })); } catch (e) {} }
    try { return (await navigator.mediaDevices.enumerateDevices()).filter(d => d.kind === 'audioinput').map((d, k) => ({ id: d.deviceId, label: d.label || 'Input ' + (k + 1) })); } catch (e) { return []; }
  }
  function onDevices(cb) {
    if (NA()) NA().addListener('devices', () => cb());
    if (navigator.mediaDevices && navigator.mediaDevices.addEventListener) navigator.mediaDevices.addEventListener('devicechange', () => cb());
  }

  async function openInput(deviceId) {
    init(); await resume();
    closeInput();
    ring.length = 0; ringEnd = 0; gaps = 0; gapFrames = 0;
    if (nativeOn()) return openNative(deviceId);
    const c = { audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: { ideal: 2 } } };
    if (deviceId) c.audio.deviceId = { exact: deviceId };
    let stream;
    try { stream = await navigator.mediaDevices.getUserMedia(c); }
    catch (e) { if (!deviceId) throw e; delete c.audio.deviceId; stream = await navigator.mediaDevices.getUserMedia(c); }
    if (workletCtx !== ctx) { await ctx.audioWorklet.addModule(URL.createObjectURL(new Blob([CAP], { type: 'application/javascript' }))); workletCtx = ctx; }
    const node = new AudioWorkletNode(ctx, 'greddle-cap', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1], channelCount: 2, channelCountMode: 'explicit' });
    const sink = ctx.createGain(); sink.gain.value = 0; node.connect(sink); sink.connect(ctx.destination);
    const src = ctx.createMediaStreamSource(stream); src.connect(node);
    node.port.onmessage = ev => { const { f, a, b } = ev.data; feed(f, a, b); };
    const tr = stream.getAudioTracks()[0], st = tr.getSettings ? tr.getSettings() : {};
    inp = { stream, src, node, sink, label: tr.label || 'Default input', deviceId: st.deviceId || deviceId || '' };
    tr.onended = () => { if (inp && inp.stream === stream) inp.ended = true; };
    return inp;
  }
  function closeInput() {
    if (!inp) return;
    if (inp.native) { try { NA().stop(); } catch (e) {} inp = null; inPeak = 0; return; }
    try { inp.src.disconnect(); inp.node.disconnect(); inp.sink.disconnect(); } catch (e) {}
    try { inp.stream.getTracks().forEach(t => t.stop()); } catch (e) {}
    inp = null; inPeak = 0;
  }
  // samples between context frames [start, start+len) from the last 40 s of input
  function inputRange(start, len) {
    const L = new Float32Array(len), R = new Float32Array(len), end = start + len;
    for (const c of ring) {
      const cs = c.f, ce = c.f + c.a.length; if (ce <= start || cs >= end) continue;
      const a = Math.max(cs, start), b = Math.min(ce, end);
      L.set(c.a.subarray(a - cs, b - cs), a - start); R.set(c.b.subarray(a - cs, b - cs), a - start);
    }
    return [L, R];
  }
  function impulse(when) {
    const r = ctx.sampleRate, b = ctx.createBuffer(1, Math.round(r * 0.006), r), d = b.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.cos(2 * Math.PI * 2500 * i / r) * Math.exp(-i / (r * 0.0015)) * 0.95;
    const s = ctx.createBufferSource(); s.buffer = b; s.connect(master); s.start(when); return s; // same path as the music
  }
  const countClick = (when, accent) => click(when, accent, countBus);

  return { buffers: () => Object.keys(BUFFERS), buffer: () => bufName, setBuffer(n) { bufName = n; try { localStorage.setItem('greddle_buffer', JSON.stringify(n)); } catch (e) {} },
    inputPeakSince,
    inputGaps: () => ({ gaps, ms: gapFrames / (ctx ? ctx.sampleRate : 48000) * 1000 }), inputPeakHold: () => { const v = inPeakHold; inPeakHold = 0; return v; },
    trackLevel, suspend, listInputs, onDevices, nativeOn, native: () => !!NA(), nativeInfo: () => nState ? { jumps: nState.jumps, drift: nState.drift } : null,
    openInput, closeInput, input: () => inp, inputLevel: () => { const v = inPeak; inPeak *= 0.9; return v; }, inputEnd: () => ringEnd, inputRange, onInput: cb => { onCap = cb; }, impulse, countClick,
    init, level, renderStretch, XF: () => XF, resume, rate, now, outLatency, context, setTrack, setMaster, setClick, cached, load, dropFile, playSlice, click, stopAll, decode, createBuffer, renderVarispeed };
})();
