// Greddle audio engine.
// Everything that touches the phone's audio lives in this file. In the APK
// version this file gets a native twin with the same functions, so the rest
// of the app never needs to change.

const Engine = (() => {
  let ctx = null, master = null, clickBus = null;
  const trackNodes = new Map(); // track id -> { gain, pan }

  function init() {
    if (ctx) return ctx;
    // Big, safe buffers on purpose (Greddle philosophy): 0.1 s = "Large".
    ctx = new AudioContext({ latencyHint: 0.1 });
    master = ctx.createGain();
    master.connect(ctx.destination);
    clickBus = ctx.createGain();
    clickBus.gain.value = 0.6;
    clickBus.connect(master);
    return ctx;
  }

  async function resume() {
    init();
    if (ctx.state !== 'running') await ctx.resume();
  }

  const rate = () => init().sampleRate;
  const now = () => init().currentTime;
  const outLatency = () => (ctx ? (ctx.outputLatency || ctx.baseLatency || 0) : 0);

  function trackNode(id) {
    init();
    let n = trackNodes.get(id);
    if (!n) {
      const gain = ctx.createGain();
      const pan = ctx.createStereoPanner();
      gain.connect(pan);
      pan.connect(master);
      n = { gain, pan };
      trackNodes.set(id, n);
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

  async function decode(arrayBuffer) {
    init();
    return await ctx.decodeAudioData(arrayBuffer);
  }

  function createBuffer(channels, length) {
    init();
    return ctx.createBuffer(channels, length, ctx.sampleRate);
  }

  // Play part of a buffer on a track, with tiny automatic fades (3 ms) so cuts never click.
  function playSlice(buffer, trackId, when, offset, duration) {
    if (duration <= 0.004) return null;
    const src = ctx.createBufferSource();
    src.buffer = buffer;
    const g = ctx.createGain();
    const f = Math.min(0.003, duration / 4);
    g.gain.setValueAtTime(0, when);
    g.gain.linearRampToValueAtTime(1, when + f);
    g.gain.setValueAtTime(1, when + duration - f);
    g.gain.linearRampToValueAtTime(0, when + duration);
    src.connect(g);
    g.connect(trackNode(trackId).gain);
    src.start(when, offset, duration);
    return src;
  }

  function click(when, accent) {
    const o = ctx.createOscillator();
    o.frequency.value = accent ? 1600 : 1050;
    const g = ctx.createGain();
    g.gain.setValueAtTime(accent ? 0.9 : 0.55, when);
    g.gain.exponentialRampToValueAtTime(0.001, when + 0.035);
    o.connect(g);
    g.connect(clickBus);
    o.start(when);
    o.stop(when + 0.04);
    return o;
  }

  function stopAll(list) {
    for (const s of list) { try { s.stop(); } catch (e) {} }
  }

  return { init, resume, rate, now, outLatency, setTrack, setMaster, setClick, decode, createBuffer, playSlice, click, stopAll };
})();
