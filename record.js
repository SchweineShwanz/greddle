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
  const cfg = Object.assign({ dev: '', chans: 'Stereo', count: 1, everySession: false }, store.get('rec', {}));
  if (!store.get('timing_v2', false)) { cfg.everySession = false; store.set('timing_v2', true); store.set('rec', cfg); } // measured delays proved stable: reuse the last one
  const saveCfg = () => store.set('rec', cfg);
  // the delay is different every session but stable within one, so it is measured once per session
  let session = { lat: null, label: null };
  // saved per input and per buffer size (a bigger buffer means a longer delay)
  const latKey = label => 'lat_' + label + '|' + Engine.buffer();
  const lat = () => { const i = Engine.input(); return i && session.label === i.label ? session.lat : null; };
  const savedLat = () => { const i = Engine.input(); if (!i) return null; const v = store.get(latKey(i.label), null); return v != null ? v : Engine.buffer() === 'Large' ? store.get('lat_' + i.label, null) : null; };
  const pad2 = n => String(n).padStart(2, '0');
  const stamp = () => { const d = new Date(); return pad2(d.getHours()) + ':' + pad2(d.getMinutes()); };
  let L = null; // the recording in progress

  // which input to open now: device numbers change every time something is plugged in, so go by name
  // (the project's input first), and with nothing chosen prefer a plugged-in recorder over the phone mic
  async function devFor() {
    const devs = await Engine.listInputs(), want = App.P && App.P.input;
    let d = want ? devs.find(x => x.label === want) : null;
    if (!d && cfg.dev) d = devs.find(x => x.id === cfg.dev) || (cfg.devLabel ? devs.find(x => x.label === cfg.devLabel) : null);
    if (!d && !want && !cfg.dev && Engine.native()) d = devs.find(x => !/^phone mic/i.test(x.label)) || null;
    const id = d ? d.id : '';
    if (id !== cfg.dev || (d && d.label !== cfg.devLabel)) { cfg.dev = id; cfg.devLabel = d ? d.label : ''; saveCfg(); }
    return id;
  }
  async function ensureInput() {
    const i = Engine.input();
    if (i && !i.ended) return i;
    try { App.busy(true, 'Opening the input…'); const n = await Engine.openInput(await devFor()); App.busy(false); inMeter(); return n; }
    catch (e) { App.busy(false); App.toast('No input: ' + (e.message || e) + '. Allow the microphone for Greddle and plug in your recorder.'); return null; }
  }

  function press() { if (L) stop(); else start(); }

  async function start() {
    const inp = await ensureInput(); if (!inp) return;
    let ms = lat();
    // first time this session: measure the timing first; recording starts with the next press
    if (ms == null && !cfg.everySession && savedLat() != null) { ms = savedLat(); session = { lat: ms, label: inp.label }; App.toast(`Timing: ${ms} ms (last value for this input). Recalibrate in Audio settings if a take is off.`); }
    if (ms == null) { ms = await askTiming(); if (ms != null) App.toast(`Timing set (${ms} ms). Press record when you are ready.`); return; }
    const p = P(), rate = Engine.rate(), s = spb();
    App.halt();
    await Engine.resume();
    const startBeat = p.loop.on ? p.loop.start : (p.sel ? p.sel.a : p.marker);
    const beats = cfg.count * p.bpb, countDur = beats * s;
    const when = Engine.now() + 0.35 + countDur;
    for (let k = 0; k < beats; k++) Engine.countClick(when - countDur + k * s, k % p.bpb === 0);
    const Lf = Math.round(ms / 1000 * rate), chans = cfg.chans === 'Mono' ? 1 : 2, num = p.nextRec++;
    const w = new Media.Writer(`R${App.numStr(num)} ${stamp()}`, rate, chans, 'recording');
    const rec = { id: Media.uid('r'), kind: 'R', num, name: '', tag: null, file: w.f.id, start: startBeat, len: 1, offset: countDur, loop: null, vol: 1, created: Date.now(), status: 'recording', lat: ms, input: inp.label };
    p.recordings.push(rec);
    await App.save();
    const startF = Math.round((when - countDur) * rate) + Lf;
    const g0 = Engine.inputGaps();
    L = {
      g0, rec, w, when, rate, chans, Lf, startF, nextF: startF, stopF: Infinity, queue: Promise.resolve(),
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
        if (el2 < 0) return `R${App.numStr(num)} · count-in`;
        if (this.loopOn) return `R${App.numStr(num)} · recording take ${Math.floor(el2 / (this.loopLen * s)) + 1}`;
        return `R${App.numStr(num)} · recording`;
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
    const g1 = Engine.inputGaps(); rec.gaps = { n: g1.gaps - R.g0.gaps, ms: Math.round(g1.ms - R.g0.ms) };
    if (R.loopOn) {
      // complete passes, plus the unfinished last one as its own take (if it has at least a beat)
      const ld = R.loopLen * s, full = Math.floor(el2 / ld + 1e-6), partial = el2 - full * ld >= s;
      const n = full + (partial ? 1 : 0);
      if (n >= 1) { rec.loop = { n, take: full > 0 ? full - 1 : 0, len: R.loopLen, partial }; rec.len = R.loopLen; }
    }
    // whole beats only, so the clip is all sound; the file keeps the rest, so the edge can be pulled out later
    if (!rec.loop) rec.len = Math.max(1, Math.floor(el2 / s + 1e-6));
    rec.status = 'done';
    rec.normOn = !!App.setting('normRec'); // the R track's Normalize toggle
    p.rec.shown = rec.id;
    App.setRecording(false); App.renderHeads(); App.draw();
    await App.calcNorm(rec); App.applyAll();
    await App.save(); App.busy(false);
    const gt = rec.gaps.n ? ` · ${rec.gaps.n} input gap${rec.gaps.n > 1 ? 's' : ''} (${rec.gaps.ms} ms missing)` : '';
    App.toast((rec.loop ? `R${App.numStr(rec.num)} saved · take ${rec.loop.take + 1} of ${rec.loop.n}` : `R${App.numStr(rec.num)} saved`) + gt);
  }
  // after a crash or empty battery: keep what was stored
  // trashed recordings go for good after 7 days, unless a clip in any project still uses their audio
  async function purge(p) {
    const old = [...p.recordings, ...(p.imports || [])].filter(r => r.trashed && Date.now() - r.trashed > 7 * 864e5);
    if (!old.length) return;
    const used = new Set(), keep = new Set();
    const all = await DB.allProjects();
    for (const q of [...all.filter(q => q.id !== p.id), p]) {
      const walk = t => { t.clips.forEach(c => used.add(c.file)); (t.fused || []).forEach(walk); };
      q.tracks.forEach(walk);
      if (q.id !== p.id) [...(q.recordings || []), ...(q.imports || [])].forEach(r => keep.add(r.file));
    }
    for (const r of old) {
      const fs = [r.file, ...(r.derived || [])];
      if (fs.some(f => used.has(f))) { delete r.trashed; continue; } // in use again: back out of the trash
      if (r.kind === 'R') p.recordings = p.recordings.filter(x => x !== r); else p.imports = p.imports.filter(x => x !== r);
      for (const id of fs) { if (keep.has(id)) continue; const f = await DB.getFile(id); if (f) await DB.deleteFile(f); App.files.delete(id); }
    }
  }
  async function recover(p) {
    await purge(p);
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
          el('p', { class: 'note', text: 'Input: ' + Engine.input().label + ' · check that the bar moves when you tap the mic' }), levelBar(),
          el('div', { class: 'btnrow' }, c, last != null ? use : null, go));
      });
    });
  }
  // a level meter for dialogs: thin, like the output meter
  // meter movement: up at once, down 20 dB per second. The input arrives in pieces of ~40 ms,
  // so showing each screen frame's own value made the bar flicker.
  function smoothMeter() {
    let seq = 0, db = -60, t = performance.now(), hold = 0;
    return () => {
      const r = Engine.inputPeakSince(seq); seq = r.seq;
      const n = performance.now(), dt = Math.min(0.1, (n - t) / 1000); t = n;
      const vd = r.peak > 0 ? 20 * Math.log10(r.peak) : -60;
      db = Math.max(vd, db - 20 * dt);
      if (r.peak > 0.98) hold = n + 1500;
      return { db, pct: Math.max(0, Math.min(100, (db + 48) / 48 * 100)), clip: r.peak > 0.98, col: n < hold ? '#ff5a4e' : db > -6 ? '#ffcf5a' : '#9be39b' };
    };
  }
  function levelBar() {
    const m = el('div', { style: 'height:10px;border-radius:5px;background:#1d1521;overflow:hidden' }, el('div', { style: 'height:100%;width:0;background:#9be39b' }));
    const fill = m.firstChild;
    const sm = smoothMeter();
    const anim = () => { if (!m.isConnected) return; const k = sm(); fill.style.width = k.pct + '%'; fill.style.background = k.col; requestAnimationFrame(anim); };
    requestAnimationFrame(anim);
    return m;
  }
  async function calibrate() {
    const inp = await ensureInput(); if (!inp) return null;
    App.halt(); await Engine.resume();
    const j0 = Engine.nativeInfo() ? Engine.nativeInfo().jumps : 0;
    const rate = Engine.rate(), base = Engine.now() + 0.8, step = 1.2, times = [];
    let closeD = null; const prog = el('p', { style: 'font-size:15px;font-weight:600', text: 'Get ready…' });
    App.dialog((d, close) => { closeD = close; d.append(el('h3', { text: 'Calibrating' }), el('p', { class: 'note', text: 'Hold the headphones against the mic. The bar should jump at every click.' }), levelBar(), prog); });
    for (let i = 0; i < 8; i++) { const t = base + i * step; Engine.impulse(t); times.push(Math.round(t * rate)); }
    const endF = Math.round((base + 8 * step + 0.5) * rate), t0 = Date.now();
    while (Engine.inputEnd() < endF && Date.now() - t0 < 15000) {
      const k = Math.floor((Engine.now() - base) / step) + 1;
      prog.textContent = k < 1 ? 'Get ready…' : k > 8 ? 'Measuring…' : `Click ${k} of 8`;
      await sleep(60);
    }
    if (closeD) closeD();
    const win = Math.round(1.1 * rate), offs = [];
    for (const f of times) {
      const [a, b] = Engine.inputRange(f, win);
      let mx = 0; for (let i = 0; i < win; i++) { const v = Math.max(Math.abs(a[i]), Math.abs(b[i])); if (v > mx) mx = v; }
      if (mx < 0.01) continue;
      const th = mx * 0.5;
      for (let i = 0; i < win; i++) if (Math.max(Math.abs(a[i]), Math.abs(b[i])) >= th) { offs.push(i); break; }
    }
    if (offs.length < 5) { App.toast(`Calibration failed: ${offs.length} of 8 clicks heard. Hold the headphones closer to the mic or turn up the volume, then try again.`); return null; }
    // the input jumped during the measurement: the result can't be trusted, don't keep it
    if (Engine.nativeInfo() && Engine.nativeInfo().jumps > j0) { App.toast('The input stuttered during the measurement, so it wasn\'t kept. Press Reconnect input and calibrate again.'); return null; }
    offs.sort((x, y) => x - y);
    const med = offs[offs.length >> 1], spread = (offs[offs.length - 2] - offs[1]) / rate * 1000, ms = Math.round(med / rate * 10000) / 10;
    if (spread > 3) {
      // a high spread means the clicks didn't arrive steadily: better measure again
      const redo = await new Promise(res => App.dialog((d, close) => {
        const r = el('button', { class: 'primary', text: 'Measure again' }); r.onclick = () => { close(); res(true); };
        const k = el('button', { text: `Keep ${ms} ms` }); k.onclick = () => { close(); res(false); };
        d.append(el('h3', { text: 'Not a steady measurement' }), el('p', { class: 'note', style: 'font-size:14px', text: `The clicks came in ${spread.toFixed(1)} ms apart from each other (a good result is under 3 ms). Measuring again usually helps.` }), el('div', { class: 'btnrow' }, k, r));
      }));
      if (redo) return calibrate();
    }
    session = { lat: ms, label: inp.label }; store.set(latKey(inp.label), ms);
    App.toast(`Timing: ${ms} ms (spread ${spread.toFixed(1)} ms, ${offs.length}/8 clicks)`);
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
    Engine.resume(); // the level meter should move right away
    const inp = await ensureInput();
    const devs = await Engine.listInputs();
    App.dialog((d, close) => {
      const seg = (opts, cur, on) => { const r = el('div', { class: 'btnrow', style: 'flex:1' }); opts.forEach(([v, t]) => { const b = el('button', { class: v === cur ? 'primary' : '', text: t }); b.onclick = () => on(v); r.append(b); }); return r; };
      const sel = el('select');
      sel.append(el('option', { value: '', text: 'Default input' }));
      devs.forEach(dv => sel.append(el('option', { value: dv.id, text: dv.label })));
      sel.value = cfg.dev && devs.some(x => x.id === cfg.dev) ? cfg.dev : '';
      sel.onchange = async () => { cfg.dev = sel.value; const dv = devs.find(x => x.id === sel.value); cfg.devLabel = dv ? dv.label : ''; saveCfg(); App.P.input = dv ? dv.label || '' : ''; App.dirty(); Engine.closeInput(); await ensureInput(); paint(); };
      const body = el('div', { style: 'display:flex;flex-direction:column;gap:4px' });
      const meter = levelBar();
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
          el('div', { class: 'row' }, el('span', { style: 'width:90px', text: 'Every session' }), seg([[true, 'Check timing'], [false, 'Use last value']], cfg.everySession, v => { cfg.everySession = v; saveCfg(); paint(); })),
          el('div', { class: 'row' }, el('span', { style: 'width:90px', text: 'Buffer' }), seg(Engine.buffers().map(n => [n, n]), Engine.buffer(), async v => {
            if (v === Engine.buffer()) return;
            if (L) await stop();
            Engine.setBuffer(v); session = { lat: null, label: null }; App.audioRestart(); await ensureInput(); paint();
            App.toast(`Buffer: ${v}. The delay changed, so calibrate again before recording.`);
          })),
          el('div', { class: 'row' }, el('span', { style: 'width:90px', text: 'Input level' }), el('div', { style: 'flex:1' }, meter)),
          el('p', { class: 'note', style: 'margin:0', text: diag() }));
      };
      paint();
      const rc = el('button', { text: 'Reconnect input' }); rc.onclick = async () => { await reconnect(); paint(); };
      const ok = el('button', { class: 'primary', text: 'Done' }); ok.onclick = close;
      d.append(el('h3', { text: 'Recording settings' }), body,
        el('p', { class: 'note', text: 'You hear yourself through your recording device. Greddle doesn’t play the input back.' }), el('div', { class: 'btnrow' }, rc, ok));
    });
  }
  function diag() {
    const g = Engine.inputGaps(), ctx = Engine.context();
    const last = [...P().recordings].reverse().find(r => r.gaps);
    const ni = Engine.nativeInfo(), inp = Engine.input();
    return `Diagnostics · ${inp && inp.native ? `native input (${inp.source}, ${inp.nativeRate / 1000} kHz)${ni ? ` · lost-input jumps: ${ni.jumps} · clock drift ${ni.drift.toFixed(1)} ms` : ''} · ` : ''}playback pieces late this session: ${App.lateCount()} · input gaps this session: ${g.gaps}${g.gaps ? ` (${Math.round(g.ms)} ms missing)` : ''} · last take: ${last ? `${last.gaps.n} gaps` : '–'} · ${ctx ? Math.round(ctx.sampleRate / 100) / 10 + ' kHz, output delay ' + Math.round(Engine.outLatency() * 1000) + ' ms' : ''}`;
  }
  // thin input meter along the left edge of the track field, with its own clip light
  let inRun = false;
  function inMeter() {
    if (inRun) return; inRun = true;
    const box = $('inMeter'), fill = $('inFill'), sm = smoothMeter();
    const step = () => {
      const i = Engine.input();
      if (!i) { box.classList.add('hidden'); inRun = false; return; }
      box.classList.remove('hidden');
      const k = sm();
      fill.style.height = k.pct + '%';
      fill.style.background = k.col;
      if (k.clip) $('inClip').classList.remove('hidden');
      requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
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
  Engine.onDevices(() => {
    clearTimeout(dcT);
    // Android needs a moment before a plugged-in recorder can be opened
    dcT = setTimeout(async () => { await useProjectInput(); if (Engine.input() && !L) reconnect(true); }, 1500);
  });
  // each project remembers its input by name; when that device is there (also when plugged in later), use it
  async function useProjectInput() {
    const want = App.P && App.P.input; if (want == null) return false;
    const devs = await Engine.listInputs();
    const hit = want ? devs.find(d => d.label === want) : null, dev = hit ? hit.id : '';
    if (dev === cfg.dev) return false;
    cfg.dev = dev; saveCfg();
    if (Engine.input()) Engine.closeInput();
    if (hit) App.toast('Input: ' + want);
    return true;
  }

  return { press, stop, live: () => L, recover, settings, reconnect, calibrate, useProjectInput };
})();
