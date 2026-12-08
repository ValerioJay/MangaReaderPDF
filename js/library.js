// Libreria: i PDF aperti restano salvati nel browser (IndexedDB) per riaprirli al volo, anche offline.
'use strict';

const Library = (() => {
  const DB = 'manga-reader', STORE = 'books';
  let dbp = null;

  function db() {
    if (!dbp) dbp = new Promise((res, rej) => {
      const rq = indexedDB.open(DB, 1);
      rq.onupgradeneeded = () => rq.result.createObjectStore(STORE, { keyPath: 'id' });
      rq.onsuccess = () => res(rq.result);
      rq.onerror = () => rej(rq.error);
    });
    return dbp;
  }
  async function tx(mode, fn) {
    const d = await db();
    return new Promise((res, rej) => {
      const t = d.transaction(STORE, mode), st = t.objectStore(STORE);
      const out = fn(st);
      t.oncomplete = () => res(out && 'result' in out ? out.result : undefined);
      t.onerror = t.onabort = () => rej(t.error);
    });
  }

  const idOf = file => `${file.name}|${file.size}`;

  return {
    idOf,
    // elenco senza i PDF (solo dati leggeri), dal più recente
    async list() {
      const all = await tx('readonly', st => st.getAll());
      return all.map(({ blob, ...meta }) => meta).sort((a, b) => b.opened - a.opened);
    },
    get: id => tx('readonly', st => st.get(id)),
    async put(rec) { await tx('readwrite', st => st.put(rec)); },
    async patch(id, fields) {
      const rec = await this.get(id); if (!rec) return;
      Object.assign(rec, fields); await this.put(rec);
    },
    remove: id => tx('readwrite', st => st.delete(id)),
  };
})();
