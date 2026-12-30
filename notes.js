// Greddle notes: quick text notes for the next update, kept on this phone, shared as one list.
'use strict';
const Notes = (() => {
  const KEY = 'greddle_notes';
  const el = (...a) => App.el(...a);
  const load = () => { try { return JSON.parse(localStorage.getItem(KEY) || '[]'); } catch (e) { return []; } };
  const save = l => { try { localStorage.setItem(KEY, JSON.stringify(l)); } catch (e) {} };
  const when = t => new Date(t).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  function text(l) { return `Greddle notes (${App.VERSION})\n\n` + l.map((n, i) => `${i + 1}. ${n.text}  [${when(n.at)}${n.project ? ' · ' + n.project : ''}]`).join('\n'); }
  async function share(l) {
    const t = text(l), FS = window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.GreddleFS;
    try {
      if (FS && FS.share) { await FS.share({ text: t, title: 'Greddle notes' }); return; }
      if (navigator.share) { await navigator.share({ title: 'Greddle notes', text: t }); return; }
    } catch (e) { if (e && e.name === 'AbortError') return; }
    try { await navigator.clipboard.writeText(t); App.toast('Notes copied: paste them wherever you like'); } catch (e) { App.toast('Sharing isn\'t possible here'); }
  }
  function open() {
    App.dialog((d, close) => {
      const list = el('div', { style: 'max-height:150px;overflow-y:auto;display:flex;flex-direction:column;gap:4px;margin:6px 0 8px' });
      const inp = el('input', { type: 'text', placeholder: 'A note for the next update… (Enter saves it)', enterkeyhint: 'done', style: 'flex:1;font-size:15px' });
      const add = el('button', { class: 'primary', text: 'Add' });
      const sh = el('button', { text: 'Share list' }), clr = el('button', { class: 'danger', text: 'Delete all' }), c = el('button', { text: 'Close' });
      const paint = () => {
        const l = load(); list.innerHTML = '';
        if (!l.length) list.append(el('p', { class: 'note', style: 'margin:0', text: 'No notes yet.' }));
        l.forEach((n, i) => {
          const x = el('button', { class: 'c', style: 'width:30px;min-height:28px;padding:0;flex:none', text: '×', 'aria-label': 'Delete this note' });
          x.onclick = () => { const k = load(); k.splice(i, 1); save(k); paint(); };
          list.append(el('div', { style: 'display:flex;gap:8px;align-items:flex-start;font-size:13px;background:#2e2433;border-radius:8px;padding:6px 8px' },
            el('span', { style: 'flex:1;white-space:pre-wrap', text: n.text }), el('span', { style: 'font-size:11px;color:#8a7e91;flex:none', text: when(n.at) }), x));
        });
        sh.disabled = clr.disabled = !l.length;
      };
      const put = () => {
        const t = inp.value.trim(); if (!t) return;
        const l = load(); l.push({ text: t, at: Date.now(), project: App.P ? App.P.name : '' }); save(l); inp.value = ''; paint(); inp.focus();
      };
      add.onclick = put;
      inp.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); put(); } });
      sh.onclick = () => share(load());
      let armed = false;
      clr.onclick = () => { if (!armed) { armed = true; clr.textContent = 'Tap again: delete all'; return; } save([]); armed = false; clr.textContent = 'Delete all'; paint(); };
      c.onclick = close;
      d.append(el('h3', { text: 'Notes' }), el('div', { style: 'display:flex;gap:8px' }, inp, add), list, el('div', { class: 'btnrow' }, clr, sh, c));
      paint(); setTimeout(() => inp.focus(), 60);
    });
  }
  return { open, load, text };
})();
