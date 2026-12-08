// Libreria: i PDF aperti restano salvati nel browser (IndexedDB) per riaprirli al volo, anche offline.
'use strict';

const Library = (() => {
  // v2: i dati dei file stanno in uno store a parte ('files') come ArrayBuffer.
  // Prima si salvava direttamente il File scelto: Safari su iPhone/iPad ne tiene solo un riferimento
  // a un file temporaneo che sparisce quando chiudi l'app, e il manga non si apriva più.
  const DB = 'manga-reader', STORE = 'books', FILES = 'files';
  let dbp = null;

  function db() {
    if (!dbp) dbp = new Promise((res, rej) => {
      const rq = indexedDB.open(DB, 2);
      rq.onupgradeneeded = () => {
        const d = rq.result;
        if (!d.objectStoreNames.contains(STORE)) d.createObjectStore(STORE, { keyPath: 'id' });
        if (!d.objectStoreNames.contains(FILES)) d.createObjectStore(FILES, { keyPath: 'id' });
      };
      rq.onsuccess = () => res(rq.result);
      rq.onerror = () => rej(rq.error);
    });
    return dbp;
  }
  async function tx(stores, mode, fn) {
    const d = await db();
    return new Promise((res, rej) => {
      const t = d.transaction(stores, mode);
      const out = fn(...[].concat(stores).map(n => t.objectStore(n)));
      t.oncomplete = () => res(out && 'result' in out ? out.result : undefined);
      t.onerror = t.onabort = () => rej(t.error);
    });
  }
  const strip = rec => { if (!rec) return rec; const { blob, ...meta } = rec; return meta; };
  const idOf = file => `${file.name}|${file.size}`;
  const typeOf = name => /\.pdf$/i.test(name) ? 'application/pdf' : '';

  // copia vera dei byte (non un riferimento al file scelto)
  async function bytes(blob) { return blob.arrayBuffer(); }
  async function putData(id, blob, name) {
    const data = await bytes(blob);
    await tx(FILES, 'readwrite', st => st.put({ id, data, type: blob.type || typeOf(name) }));
  }

  return {
    idOf,
    // elenco senza i dati dei file, dal più recente
    async list() {
      const all = await tx(STORE, 'readonly', st => st.getAll());
      return all.map(strip).sort((a, b) => b.opened - a.opened);
    },
    async get(id) { return strip(await tx(STORE, 'readonly', st => st.get(id))); },
    // rec: dati del volume + blob (il file); il file finisce nello store dei dati
    async put(rec) {
      const { blob, ...meta } = rec;
      if (blob) await putData(rec.id, blob, rec.name);
      await tx(STORE, 'readwrite', st => st.put(meta));
    },
    async patch(id, fields) {
      await tx(STORE, 'readwrite', st => {
        const rq = st.get(id);
        rq.onsuccess = () => { if (rq.result) st.put(Object.assign(rq.result, fields)); };
      });
    },
    async hasData(id) {
      return !!(await tx(FILES, 'readonly', st => st.getKey(id)));
    },
    async setData(id, blob, name) { await putData(id, blob, name); },
    // il file del volume; null se non è più leggibile (salvato con la versione vecchia e perso dal browser)
    async file(id) {
      const meta = await tx(STORE, 'readonly', st => st.get(id));
      if (!meta) return null;
      const f = await tx(FILES, 'readonly', st => st.get(id));
      if (f) return new File([f.data], meta.name, { type: f.type || typeOf(meta.name) });
      if (!meta.blob) return null;
      try {                                     // record della versione vecchia: lo sposto nel formato nuovo
        await putData(id, meta.blob, meta.name);
        await tx(STORE, 'readwrite', st => st.put(strip(meta)));
        return this.file(id);
      } catch (e) { console.warn('file non leggibile', e); return null; }
    },
    remove: id => tx([STORE, FILES], 'readwrite', (a, b) => { a.delete(id); b.delete(id); }),
  };
})();

// Serie e volumi: dal nome del file ricavo la serie e il numero del volume.
// «One Piece Vol. 03.cbz», «[Gruppo] Naruto v12 (2003).pdf», «Berserk 7.cbr» → serie + numero.
const Series = (() => {
  function parse(name) {
    let s = (name || '').replace(/\.(pdf|cbz|cbr|cb7|zip|rar|7z)$/i, '').replace(/_/g, ' ');
    s = s.replace(/\[[^\]]*\]|\{[^}]*\}/g, ' ');
    s = s.replace(/\(([^)]*)\)/g, (m, inner) => /(vol|tomo|v)\.?\s*\d/i.test(inner) ? ' ' + inner + ' ' : ' ');
    s = s.replace(/\s+/g, ' ').trim();
    const re = /(?:^|[\s\-.,#(])(?:vol(?:ume|umen)?|v|tomo|t|n[°º.]|no|nr|#|band|libro|book|ch(?:apter)?|cap(?:itolo)?)\s*\.?\s*(\d+(?:[.,]\d+)?)/ig;
    let m, last = null;
    while ((m = re.exec(s))) last = m;
    let series, vol = null;
    if (last) { series = s.slice(0, last.index); vol = parseFloat(last[1].replace(',', '.')); }
    else {
      const t = s.match(/^(.*?\D)\s*(\d{1,4}(?:\.\d+)?)\s*$/);
      if (t) { series = t[1]; vol = parseFloat(t[2]); } else series = s;
    }
    series = series.replace(/[\s\-–_.,:#(]+$/, '').trim() || s;
    const key = series.toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
    return { series, key, vol };
  }
  const cmp = (a, b) => {
    const pa = parse(a.name), pb = parse(b.name);
    if (pa.vol != null && pb.vol != null && pa.vol !== pb.vol) return pa.vol - pb.vol;
    return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });
  };
  // raggruppa l'elenco della libreria: [{key, series, items:[...] ordinati per volume}]
  function group(items) {
    const map = new Map();
    for (const it of items) {
      const p = parse(it.name);
      if (!map.has(p.key)) map.set(p.key, { key: p.key, series: p.series, items: [], opened: 0 });
      const g = map.get(p.key); g.items.push(it); g.opened = Math.max(g.opened, it.opened || 0);
    }
    const out = [...map.values()];
    out.forEach(g => g.items.sort(cmp));
    return out.sort((a, b) => b.opened - a.opened);
  }
  return { parse, group, cmp };
})();
