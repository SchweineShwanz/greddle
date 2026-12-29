// Greddle storage: projects, audio files and their chunks, kept in the phone's browser storage.
'use strict';
const IDBStore = (() => {
  let dbp = null;
  function open() {
    if (dbp) return dbp;
    dbp = new Promise((res, rej) => {
      const r = indexedDB.open('greddle', 1);
      r.onupgradeneeded = () => {
        const d = r.result;
        d.createObjectStore('projects', { keyPath: 'id' });
        d.createObjectStore('files', { keyPath: 'id' });
        d.createObjectStore('chunks'); // key: [fileId, index]
      };
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error);
    });
    return dbp;
  }
  async function tx(store, mode, fn) {
    const d = await open();
    return new Promise((res, rej) => {
      const t = d.transaction(store, mode);
      const s = t.objectStore(store);
      let out;
      Promise.resolve(fn(s)).then(v => { out = v; });
      t.oncomplete = () => res(out);
      t.onerror = () => rej(t.error);
      t.onabort = () => rej(t.error);
    });
  }
  const req = r => new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });

  return {
    open,
    allProjects: () => tx('projects', 'readonly', s => req(s.getAll())),
    getProject: id => tx('projects', 'readonly', s => req(s.get(id))),
    putProject: p => tx('projects', 'readwrite', s => { s.put(p); }),
    deleteProject: id => tx('projects', 'readwrite', s => { s.delete(id); }),
    getFile: id => tx('files', 'readonly', s => req(s.get(id))),
    allFiles: () => tx('files', 'readonly', s => req(s.getAll())),
    putFile: f => tx('files', 'readwrite', s => { s.put(f); }),
    putChunk: (fileId, i, data) => tx('chunks', 'readwrite', s => { s.put(data, [fileId, i]); }),
    getChunk: (fileId, i) => tx('chunks', 'readonly', s => req(s.get([fileId, i]))),
    async deleteFile(f) {
      await tx('chunks', 'readwrite', s => { for (let i = 0; i < f.chunks; i++) s.delete([f.id, i]); });
      await tx('files', 'readwrite', s => { s.delete(f.id); });
    },
    async estimate() {
      try { return await navigator.storage.estimate(); } catch (e) { return null; }
    },
    async persist() {
      try { return navigator.storage && navigator.storage.persist ? await navigator.storage.persist() : false; } catch (e) { return false; }
    },
  };
})();

// The storage Greddle uses: the browser's own (above), or real folders in the Android app (folders.js).
const DB = Object.assign({ idb: IDBStore, use(store) { Object.assign(DB, store); } }, IDBStore);
