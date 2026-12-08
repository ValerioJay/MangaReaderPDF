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
