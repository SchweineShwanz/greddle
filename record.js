// Greddle recording: input, timing calibration, count-in, recording onto the R track.
// Big safe buffers on purpose: the delay is measured and corrected, not chased.
'use strict';
const Rec = (() => {
  const $ = id => document.getElementById(id);
  const el = (...a) => App.el(...a);
  const P = () => App.P, spb = () => App.spb();
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const store = {
    get(k, d) { try { const v = localStorage.getItem('greddle_' + k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } },
    set(k, v) { try { localStorage.setItem('greddle_' + k, JSON.stringify(v)); } catch (e) {} },
  };
  const cfg = Object.assign({ dev: '', chans: 'Stereo', count: 1 }, store.get('rec', {}));
  const saveCfg = () => store.set('rec', cfg);
  // the delay is different every session but stable within one, so it is measured once per session
  let session = { lat: null, label: null };
  const latKey = label => 'lat_' + label;
  const lat = () => { const i = Engine.input(); return i && session.label === i.label ? session.lat : null; };
  const savedLat = () => { const i = Engine.input(); return i ? store.get(latKey(i.label), null) : null; };
  const pad2 = n => String(n).padStart(2, '0');
  const stamp = () => { const d = new Date(); return pad2(d.getHours()) + ':' + pad2(d.getMinutes()); };
  let L = null; // the recording in progress

  async function ensureInput() {
    const i = Engine.input();
    if (i && !i.ended) return i;
    try { App.busy(true, 'Opening the input…'); const n = await Engine.openInput(cfg.dev); App.busy(false); return n; }
    catch (e) { App.busy(false); App.toast('No input: ' + (e.message || e) + '. Allow the microphone for Greddle and plug in your recorder.'); return null; }
  }

  function press() { if (L) stop(); else start(); }

  async function start() {
    const inp = await ensureInput(); if (!inp) return;
    let ms = lat();
    // first time this session: measure the timing first; recording starts with the next press
    if (ms == null) { ms = await askTiming(); if (ms != null) App.toast(`Timing set (${ms} ms). Press record when you are ready.`); return; }
    const p = P(), rate = Engine.rate(), s = spb();
    App.halt();
    await Engine.resume();
    const startBeat = p.loop.on ? p.loop.start : (p.sel ? p.sel.a : p.marker);
    const beats = cfg.count * p.bpb, countDur = beats * s;
    const when = Engine.now() + 0.35 + countDur;
    for (let k = 0; k < beats; k++) Engine.countClick(when - countDur + k * s, k % p.bpb === 0);
    const Lf = Math.round(ms / 1000 * rate), chans = cfg.chans === 'Mono' ? 1 : 2, num = p.nextRec++;
    const w = new Media.Writer(`R${pad2(num)} ${stamp()}`, rate, chans, 'recording');
    const rec = { id: Media.uid('r'), kind: 'R', num, name: '', tag: null, file: w.f.id, start: startBeat, len: 1, offset: countDur, loop: null, vol: 1, archived: false, created: Date.now(), status: 'recording', lat: ms, input: inp.label };
    p.recordings.push(rec);
    await App.save();
    const startF = Math.round((when - countDur) * rate) + Lf;
    L = {
      rec, w, when, rate, chans, Lf, startF, nextF: startF, stopF: Infinity, queue: Promise.resolve(),
      start: startBeat, preroll: countDur, loopOn: p.loop.on, loopLen: p.loop.end - p.loop.start,
      peaks: () => ({ mn: w.mn, mx: w.mx }),
      // where in the file the sound for song beat b of the current pass is
      timeAt(b) {
        const el2 = Engine.now() - Engine.outLatency() - when, ld = this.loopLen * s;
        const k = this.loopOn && el2 > 0 ? Math.floor(el2 / ld) : 0;
        return this.preroll + k * ld + (b - this.start) * s;
      },
      get label() {
        const el2 = Engine.now() - when;
        if (el2 < 0) return `R${pad2(num)} · count-in`;
        if (this.loopOn) return `R${pad2(num)} · recording take ${Math.floor(el2 / (this.loopLen * s)) + 1}`;
        return `R${pad2(num)} · recording`;
      },
    };
    Engine.onInput(onInput);
    App.setRecording(true);
    $('bRec').classList.add('recon');
    await App.play(startBeat, when);
  }
  function onInput(f, a, b) {
    if (!L || L.done) return;
    const e = f + a.length;
    let s0 = Math.max(f, L.nextF); const s1 = Math.min(e, L.stopF);
    if (s1 <= s0) return;
    const jobs = [];
    if (s0 > L.nextF) { const gap = s0 - L.nextF; jobs.push([Array.from({ length: L.chans }, () => new Float32Array(gap)), gap]); } // keep the timing if audio went missing
    const i0 = s0 - f, i1 = s1 - f, n = i1 - i0;
    if (L.chans === 1) { const m = new Float32Array(n); for (let i = 0; i < n; i++) m[i] = (a[i0 + i] + b[i0 + i]) * 0.5; jobs.push([[m], n]); }
    else jobs.push([[a.subarray(i0, i1), b.subarray(i0, i1)], n]);
    L.nextF = s1;
    const w = L.w;
    L.queue = L.queue.then(async () => { for (const [chs, k] of jobs) { const before = w.f.chunks; await w.push(chs, k); if (w.f.chunks !== before) await w.checkpoint(); } }).catch(err => App.toast('Saving failed: ' + err.message));
  }
  async function stop() {
    if (!L || L.stopping) return;
    const R = L; R.stopping = true;
    const stopT = Engine.now(); R.stopF = Math.round(stopT * R.rate) + R.Lf;
    App.stop();
    $('bRec').classList.remove('recon');
    App.busy(true, 'Saving the recording…');
    const t0 = Date.now();
    while (Engine.inputEnd() < R.stopF && Date.now() - t0 < 4000) await sleep(40);
    R.done = true; Engine.onInput(null);
    await R.queue;
    const f = await R.w.finish();
    App.files.set(f.id, f);
    L = null;
    const p = P(), s = spb(), el2 = stopT - Engine.outLatency() - R.when, rec = R.rec;
    if (el2 < 0.15) {
      p.recordings = p.recordings.filter(x => x !== rec); await DB.deleteFile(f);
      App.setRecording(false); App.busy(false); await App.save(); App.draw(); App.toast('Nothing recorded (stopped during the count-in)');
      return;
    }
    if (R.loopOn) { const n = Math.floor(el2 / (R.loopLen * s) + 1e-6); if (n >= 1) { rec.loop = { n, take: n - 1, len: R.loopLen }; rec.len = R.loopLen; } }
    // whole beats only, so the clip is all sound; the file keeps the rest, so the edge can be pulled out later
    if (!rec.loop) rec.len = Math.max(1, Math.floor(el2 / s + 1e-6));
    rec.status = 'done';
    p.rec.shown = rec.id;
    App.setRecording(false); App.renderHeads(); App.draw();
    await App.save(); App.busy(false);
    App.toast(rec.loop ? `R${pad2(rec.num)} saved · ${rec.loop.n} take${rec.loop.n > 1 ? 's' : ''}` : `R${pad2(rec.num)} saved`);
  }
  // after a crash or empty battery: keep what was stored
  async function recover(p) {
    for (const r of [...p.recordings]) {
      if (r.status !== 'recording') continue;
      const f = await DB.getFile(r.file);
      if (!f || !f.length) { p.recordings = p.recordings.filter(x => x !== r); continue; }
      App.files.set(f.id, f);
      r.status = 'done'; r.len = Math.max(1, Math.floor((f.length / f.rate - r.offset) / (60 / p.bpm)));
      r.name = r.name || 'recovered';
      p.rec.shown = r.id;
    }
  }

  // ---------- timing ----------
  function askTiming() {
    return new Promise(resolve => {
      const last = savedLat();
      App.dialog((d, close) => {
        const go = el('button', { class: 'primary', text: 'Calibrate' });
        go.onclick = async () => { close(); resolve(await calibrate()); };
        const use = el('button', { text: `Use last (${last} ms)` }); use.onclick = () => { close(); session = { lat: last, label: Engine.input().label }; resolve(last); };
        const c = el('button', { text: 'Cancel' }); c.onclick = () => { close(); resolve(null); };
        d.append(el('h3', { text: 'Timing check for this session' }),
          el('p', { class: 'note', style: 'font-size:14px', text: 'The phone delays sound by a different amount each session. Greddle measures it once: hold your headphones against the mic of your recorder, then tap Calibrate. You hear 8 clicks, about 10 seconds.' }),
          el('p', { class: 'note', text: 'Input: ' + Engine.input().label }),
          el('div', { class: 'btnrow' }, c, last != null ? use : null, go));
      });
    });
  }
  async function calibrate() {
    const inp = await ensureInput(); if (!inp) return null;
    App.halt(); await Engine.resume();
    App.busy(true, 'Calibrating: listen for 8 clicks…');
    const rate = Engine.rate(), base = Engine.now() + 0.6, step = 1.2, times = [];
    for (let i = 0; i < 8; i++) { const t = base + i * step; Engine.impulse(t); times.push(Math.round(t * rate)); }
    const endF = Math.round((base + 8 * step + 0.5) * rate), t0 = Date.now();
    while (Engine.inputEnd() < endF && Date.now() - t0 < 15000) await sleep(50);
    App.busy(false);
    const win = Math.round(1.1 * rate), offs = [];
    for (const f of times) {
      const [a, b] = Engine.inputRange(f, win);
      let mx = 0; for (let i = 0; i < win; i++) { const v = Math.max(Math.abs(a[i]), Math.abs(b[i])); if (v > mx) mx = v; }
      if (mx < 0.01) continue;
      const th = mx * 0.5;
      for (let i = 0; i < win; i++) if (Math.max(Math.abs(a[i]), Math.abs(b[i])) >= th) { offs.push(i); break; }
    }
    if (offs.length < 5) { App.toast(`Calibration failed: ${offs.length} of 8 clicks heard. Hold the headphones closer to the mic or turn up the volume, then try again.`); return null; }
    offs.sort((x, y) => x - y);
    const med = offs[offs.length >> 1], spread = (offs[offs.length - 2] - offs[1]) / rate * 1000, ms = Math.round(med / rate * 10000) / 10;
    session = { lat: ms, label: inp.label }; store.set(latKey(inp.label), ms);
    App.toast(`Timing: ${ms} ms (spread ${spread.toFixed(1)} ms, ${offs.length}/8 clicks)` + (spread > 3 ? '. The spread is high, maybe try again.' : ''));
    return ms;
  }
  function typeTiming(after) {
    App.dialog((d, close) => {
      const i = el('input', { type: 'text', inputmode: 'decimal', value: String(lat() ?? savedLat() ?? ''), style: 'font-size:20px;font-weight:700;text-align:center' });
      const ok = el('button', { class: 'primary', text: 'Set' });
      ok.onclick = () => { const v = parseFloat(i.value.replace(',', '.')); if (!(v >= 0 && v <= 3000)) { App.toast('Between 0 and 3000 ms'); return; } const inp = Engine.input(); session = { lat: v, label: inp ? inp.label : null }; if (inp) store.set(latKey(inp.label), v); close(); if (after) after(); };
      const c = el('button', { text: 'Cancel' }); c.onclick = close;
      d.append(el('h3', { text: 'Timing in ms' }), i, el('p', { class: 'note', text: 'Only if you know the value. Calibrate measures it for you.' }), el('div', { class: 'btnrow' }, c, ok));
    });
  }

  // ---------- settings ----------
  async function settings() {
    const inp = await ensureInput();
    let devs = [];
    try { devs = (await navigator.mediaDevices.enumerateDevices()).filter(d => d.kind === 'audioinput'); } catch (e) {}
    App.dialog((d, close) => {
      const seg = (opts, cur, on) => { const r = el('div', { class: 'btnrow', style: 'flex:1' }); opts.forEach(([v, t]) => { const b = el('button', { class: v === cur ? 'primary' : '', text: t }); b.onclick = () => on(v); r.append(b); }); return r; };
      const sel = el('select');
      sel.append(el('option', { value: '', text: 'Default input' }));
      devs.forEach((dv, k) => sel.append(el('option', { value: dv.deviceId, text: dv.label || 'Input ' + (k + 1) })));
      sel.value = cfg.dev && devs.some(x => x.deviceId === cfg.dev) ? cfg.dev : '';
      sel.onchange = async () => { cfg.dev = sel.value; saveCfg(); Engine.closeInput(); await ensureInput(); paint(); };
      const body = el('div', { style: 'display:flex;flex-direction:column;gap:4px' });
      const meter = el('div', { style: 'height:10px;border-radius:5px;background:#1d1521;overflow:hidden' }, el('div', { style: 'height:100%;width:0;background:#9be39b' }));
      const paint = () => {
        body.innerHTML = '';
        const i = Engine.input(), cur = lat(), last = savedLat();
        const cal = el('button', { class: 'c', text: 'Calibrate' }); cal.onclick = async () => { close(); await calibrate(); settings(); };
        const typ = el('button', { class: 'c', text: 'Type' }); typ.onclick = () => { close(); typeTiming(settings); };
        body.append(
          el('label', { class: 'f' }, 'Input' + (i ? ' · now: ' + i.label : ' · not open'), sel),
          el('div', { class: 'row' }, el('span', { style: 'width:90px', text: 'Channels' }), seg([['Stereo', 'Stereo'], ['Mono', 'Mono']], cfg.chans, v => { cfg.chans = v; saveCfg(); paint(); })),
          el('div', { class: 'row' }, el('span', { style: 'width:90px', text: 'Count-in' }), seg([[0, 'Off'], [1, '1 bar'], [2, '2 bars']], cfg.count, v => { cfg.count = v; saveCfg(); paint(); })),
          el('div', { class: 'row' }, el('span', { style: 'width:90px', text: 'Timing' }),
            el('span', { style: 'flex:1;font-size:13px', text: cur != null ? `${cur} ms · measured this session` : `not measured this session${last != null ? ' · last ' + last + ' ms' : ''}` }), typ, cal),
          el('div', { class: 'row' }, el('span', { style: 'width:90px', text: 'Input level' }), el('div', { style: 'flex:1' }, meter)));
      };
      paint();
      const rc = el('button', { text: 'Reconnect input' }); rc.onclick = async () => { await reconnect(); paint(); };
      const ok = el('button', { class: 'primary', text: 'Done' }); ok.onclick = close;
      d.append(el('h3', { text: 'Recording settings' }), body,
        el('p', { class: 'note', text: 'You hear yourself through your recording device. Greddle doesn’t play the input back.' }), el('div', { class: 'btnrow' }, rc, ok));
      const fill = meter.firstChild;
      const anim = () => { if (!meter.isConnected) return; const v = Engine.inputLevel(), db = v > 0 ? 20 * Math.log10(v) : -60; fill.style.width = Math.max(0, Math.min(100, (db + 48) / 48 * 100)) + '%'; fill.style.background = v > 0.98 ? '#ff5a4e' : db > -6 ? '#ffcf5a' : '#9be39b'; requestAnimationFrame(anim); };
      requestAnimationFrame(anim);
    });
  }
  async function reconnect(quiet) {
    if (L) await stop();
    const before = Engine.input() && Engine.input().label;
    Engine.closeInput();
    const i = await ensureInput();
    if (i && !quiet) App.toast('Input: ' + i.label + (i.label !== before && lat() == null ? ' · timing not measured yet' : ''));
    else if (i && quiet && i.label !== before) App.toast('Input changed: ' + i.label);
  }
  // plugging the recorder in or out
  let dcT = 0;
  if (navigator.mediaDevices && navigator.mediaDevices.addEventListener) navigator.mediaDevices.addEventListener('devicechange', () => {
    clearTimeout(dcT);
    dcT = setTimeout(() => { if (Engine.input()) reconnect(true); }, 700);
  });

  return { press, stop, live: () => L, recover, settings, reconnect, calibrate };
})();
