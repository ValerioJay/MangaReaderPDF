// Sorgenti delle pagine: PDF (pdf.js) e archivi di immagini CBZ / CBR / CB7.
// Ogni sorgente espone: n (numero pagine), sizes [{w,h}], canvas(p, altezza) e, per gli archivi, blob(p).
'use strict';

const Sources = (() => {
  const IMG = /\.(jpe?g|png|webp|gif|avif|bmp|jfif)$/i;
  const MIME = { jpg: 'image/jpeg', jpeg: 'image/jpeg', jfif: 'image/jpeg', png: 'image/png', webp: 'image/webp',
                 gif: 'image/gif', avif: 'image/avif', bmp: 'image/bmp' };
  const EXT = /\.(pdf|cbz|cbr|cb7|zip|rar|7z)$/i;
  const naturalCmp = (a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });

  // ---------- riconoscimento del tipo ----------
  async function kindOf(file) {
    const n = (file.name || '').toLowerCase();
    if (/\.pdf$/.test(n)) return 'pdf';
    if (/\.(cbz|zip)$/.test(n)) return 'zip';
    if (/\.(cbr|rar)$/.test(n)) return 'rar';
    if (/\.(cb7|7z)$/.test(n)) return '7z';
    // nome senza estensione (es. condiviso da un'altra app): guardo i primi byte
    const b = new Uint8Array(await file.slice(0, 8).arrayBuffer());
    const s = String.fromCharCode(...b);
    if (s.startsWith('%PDF')) return 'pdf';
    if (s.startsWith('PK\x03\x04')) return 'zip';
    if (s.startsWith('Rar!')) return 'rar';
    if (b[0] === 0x37 && b[1] === 0x7a && b[2] === 0xbc && b[3] === 0xaf) return '7z';
    if (file.type === 'application/pdf') return 'pdf';
    return null;
  }
  const isBookName = name => EXT.test(name || '');

  // ---------- PDF ----------
  async function openPdf(file) {
    const data = new Uint8Array(await file.arrayBuffer());
    const pdf = await pdfjsLib.getDocument({ data }).promise;
    const sizes = [];
    for (let i = 1; i <= pdf.numPages; i++) {
      const v = (await pdf.getPage(i)).getViewport({ scale: 1 });
      sizes.push({ w: v.width, h: v.height });
    }
    return {
      kind: 'pdf', n: pdf.numPages, sizes,
      async canvas(p, h) {
        const page = await pdf.getPage(p + 1);
        const vp = page.getViewport({ scale: h / page.getViewport({ scale: 1 }).height });
        const cv = document.createElement('canvas');
        cv.width = Math.ceil(vp.width); cv.height = Math.ceil(vp.height);
        await page.render({ canvasContext: cv.getContext('2d'), viewport: vp }).promise;
        page.cleanup();
        return cv;
      },
      destroy() { pdf.destroy(); },
    };
  }

  // ---------- ZIP (CBZ) letto a pezzi: niente libreria, decompressione del browser ----------
  async function zipEntries(file) {
    const tailLen = Math.min(file.size, 65557);
    const tailBuf = await file.slice(file.size - tailLen).arrayBuffer();
    const tail = new DataView(tailBuf);
    let e = -1;
    for (let i = tailLen - 22; i >= 0; i--) if (tail.getUint32(i, true) === 0x06054b50) { e = i; break; }
    if (e < 0) throw new Error('archivio ZIP non valido');
    let count = tail.getUint16(e + 10, true), cdSize = tail.getUint32(e + 12, true), cdOff = tail.getUint32(e + 16, true);
    if (cdOff === 0xffffffff || count === 0xffff) {          // ZIP64
      const loc = e - 20;
      if (loc >= 0 && tail.getUint32(loc, true) === 0x07064b50) {
        const off = Number(tail.getBigUint64(loc + 8, true));
        const z = new DataView(await file.slice(off, off + 56).arrayBuffer());
        count = Number(z.getBigUint64(32, true)); cdSize = Number(z.getBigUint64(40, true)); cdOff = Number(z.getBigUint64(48, true));
      }
    }
    const cd = new DataView(await file.slice(cdOff, cdOff + cdSize).arrayBuffer());
    const dec = new TextDecoder();
    const out = [];
    for (let o = 0, k = 0; k < count && o + 46 <= cd.byteLength; k++) {
      if (cd.getUint32(o, true) !== 0x02014b50) break;
      const flags = cd.getUint16(o + 8, true), method = cd.getUint16(o + 10, true);
      let csize = cd.getUint32(o + 20, true), size = cd.getUint32(o + 24, true);
      const nl = cd.getUint16(o + 28, true), xl = cd.getUint16(o + 30, true), cl = cd.getUint16(o + 32, true);
      let local = cd.getUint32(o + 42, true);
      const name = dec.decode(new Uint8Array(cd.buffer, cd.byteOffset + o + 46, nl));
      // campi ZIP64 nell'extra
      for (let x = o + 46 + nl, end = x + xl; x + 4 <= end;) {
        const id = cd.getUint16(x, true), len = cd.getUint16(x + 2, true);
        if (id === 1) {
          let y = x + 4;
          if (size === 0xffffffff) { size = Number(cd.getBigUint64(y, true)); y += 8; }
          if (csize === 0xffffffff) { csize = Number(cd.getBigUint64(y, true)); y += 8; }
          if (local === 0xffffffff) { local = Number(cd.getBigUint64(y, true)); }
        }
        x += 4 + len;
      }
      out.push({ name, flags, method, csize, size, local });
      o += 46 + nl + xl + cl;
    }
    return out;
  }
  async function zipData(file, en) {
    const h = new DataView(await file.slice(en.local, en.local + 30).arrayBuffer());
    const start = en.local + 30 + h.getUint16(26, true) + h.getUint16(28, true);
    return file.slice(start, start + en.csize);
  }
  async function inflate(blob, type) {
    const ds = blob.stream().pipeThrough(new DecompressionStream('deflate-raw'));
    return new Blob([await new Response(ds).arrayBuffer()], { type });
  }
  // solo i primi byte (per leggere le dimensioni dell'immagine senza decomprimere tutto)
  async function inflateHead(blob, n) {
    const rd = blob.stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader();
    const parts = []; let got = 0;
    while (got < n) { const { done, value } = await rd.read(); if (done) break; parts.push(value); got += value.length; }
    rd.cancel().catch(() => {});
    const out = new Uint8Array(got); let o = 0; for (const p of parts) { out.set(p, o); o += p.length; }
    return out;
  }
  const mimeOf = name => MIME[(name.split('.').pop() || '').toLowerCase()] || 'image/jpeg';
  const usable = name => IMG.test(name) && !/(^|\/)(__MACOSX|\.)/.test(name);

  async function openZip(file) {
    if (!('DecompressionStream' in window)) return openLibarchive(file, 'zip');
    const all = await zipEntries(file);
    const ents = all.filter(e => usable(e.name) && !e.name.endsWith('/')).sort((a, b) => naturalCmp(a.name, b.name));
    if (ents.some(e => e.flags & 1)) throw new Error('archivio protetto da password');
    if (ents.some(e => e.method !== 0 && e.method !== 8)) return openLibarchive(file, 'zip');
    const getBlob = async i => {
      const en = ents[i], raw = await zipData(file, en), type = mimeOf(en.name);
      return en.method === 0 ? new Blob([raw], { type }) : inflate(raw, type);
    };
    const getHead = async (i, n) => {
      const en = ents[i], raw = await zipData(file, en);
      return en.method === 0 ? new Uint8Array(await raw.slice(0, n).arrayBuffer()) : inflateHead(raw, n);
    };
    return imageSource('zip', ents.length, getBlob, getHead);
  }

  // ZIP che contiene altri manga (PDF, CBZ…) invece delle pagine: per importarli tutti insieme.
  // Restituisce null se è un normale CBZ (immagini). I dati di ogni file si leggono uno alla volta.
  async function zipBooks(file) {
    let all;
    try { all = await zipEntries(file); } catch { return null; }
    const books = all.filter(e => EXT.test(e.name) && !e.name.endsWith('/') && !/(^|\/)(__MACOSX|\.)/.test(e.name));
    const imgs = all.filter(e => usable(e.name)).length;
    if (!books.length || imgs > books.length * 3) return null;
    if (books.some(e => e.flags & 1)) throw new Error('archivio protetto da password');
    if (books.some(e => e.method !== 0 && e.method !== 8) || (books.some(e => e.method === 8) && !('DecompressionStream' in window)))
      throw new Error('questo ZIP usa una compressione che non so leggere');
    return books.sort((a, b) => naturalCmp(a.name, b.name)).map(en => ({
      name: en.name.split('/').pop(), path: en.name, size: en.size,
      async file() {
        const raw = await zipData(file, en), name = en.name.split('/').pop();
        const type = /\.pdf$/i.test(name) ? 'application/pdf' : '';
        const b = en.method === 0 ? raw : await new Response(raw.stream().pipeThrough(new DecompressionStream('deflate-raw'))).blob();
        return new File([b], name, { type });
      },
    }));
  }

  // ---------- RAR / 7z (e ZIP particolari) con libarchive.js in WebAssembly, caricato solo quando serve ----------
  let laMod = null;
  async function openLibarchive(file, kind) {
    if (!laMod) laMod = import(new URL('vendor/libarchive/libarchive.js', document.baseURI).href);
    const { Archive } = await laMod;
    const ar = await Archive.open(file);
    if (await ar.hasEncryptedData()) { ar.close && ar.close(); throw new Error('archivio protetto da password'); }
    const files = [];
    const walk = (o, pre) => Object.entries(o || {}).forEach(([k, v]) =>
      v instanceof File || v instanceof Blob ? (usable(pre + k) && files.push({ name: pre + k, file: v })) : walk(v, pre + k + '/'));
    walk(await ar.extractFiles(), '');
    ar.close && ar.close();
    files.sort((a, b) => naturalCmp(a.name, b.name));
    const getBlob = async i => new Blob([files[i].file], { type: mimeOf(files[i].name) });
    const getHead = async (i, n) => new Uint8Array(await files[i].file.slice(0, n).arrayBuffer());
    return imageSource(kind, files.length, getBlob, getHead);
  }

  // ---------- dimensioni dalle intestazioni delle immagini ----------
  function imageSize(b) {
    const dv = new DataView(b.buffer, b.byteOffset, b.byteLength), L = b.length;
    if (L > 24 && b[0] === 0x89 && b[1] === 0x50) return { w: dv.getUint32(16), h: dv.getUint32(20) };      // PNG
    if (L > 10 && b[0] === 0x47 && b[1] === 0x49) return { w: dv.getUint16(6, true), h: dv.getUint16(8, true) }; // GIF
    if (L > 26 && b[0] === 0x42 && b[1] === 0x4d) return { w: Math.abs(dv.getInt32(18, true)), h: Math.abs(dv.getInt32(22, true)) }; // BMP
    if (L > 30 && String.fromCharCode(b[0], b[1], b[2], b[3]) === 'RIFF' && String.fromCharCode(b[8], b[9], b[10], b[11]) === 'WEBP') {
      const t = String.fromCharCode(b[12], b[13], b[14], b[15]);
      if (t === 'VP8 ') return { w: dv.getUint16(26, true) & 0x3fff, h: dv.getUint16(28, true) & 0x3fff };
      if (t === 'VP8L') { const v = dv.getUint32(21, true); return { w: (v & 0x3fff) + 1, h: ((v >> 14) & 0x3fff) + 1 }; }
      if (t === 'VP8X') return { w: 1 + (b[24] | b[25] << 8 | b[26] << 16), h: 1 + (b[27] | b[28] << 8 | b[29] << 16) };
    }
    if (b[0] === 0xff && b[1] === 0xd8) {                                                                       // JPEG
      let o = 2;
      while (o + 9 < L) {
        if (b[o] !== 0xff) { o++; continue; }
        const m = b[o + 1];
        if (m === 0xff) { o++; continue; }
        if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return { w: dv.getUint16(o + 7), h: dv.getUint16(o + 5) };
        if (m === 0xd8 || (m >= 0xd0 && m <= 0xd7) || m === 0x01) { o += 2; continue; }
        o += 2 + dv.getUint16(o + 2);
      }
    }
    return null;
  }

  async function imageSource(kind, n, getBlob, getHead) {
    if (!n) throw new Error("nell'archivio non ci sono immagini");
    const sizes = new Array(n);
    let next = 0;
    const worker = async () => {
      while (next < n) {
        const i = next++;
        let s = null;
        try { s = imageSize(await getHead(i, 65536)); } catch {}
        if (!s || !s.w || !s.h) {   // intestazione insolita: decodifico l'immagine intera
          try { const bm = await createImageBitmap(await getBlob(i)); s = { w: bm.width, h: bm.height }; bm.close(); }
          catch { s = { w: 700, h: 1000 }; }
        }
        sizes[i] = s;
      }
    };
    await Promise.all(Array.from({ length: Math.min(6, n) }, worker));
    return {
      kind, n, sizes, images: true,
      blob: getBlob,
      async canvas(p, h) {
        const blob = await getBlob(p);
        const s = sizes[p], th = Math.min(Math.round(h), s.h), tw = Math.max(1, Math.round(s.w * th / s.h));
        let bm;
        try { bm = await createImageBitmap(blob, { resizeWidth: tw, resizeHeight: th, resizeQuality: 'high' }); }
        catch { bm = await createImageBitmap(blob); }
        const cv = document.createElement('canvas');
        cv.width = tw; cv.height = th;
        cv.getContext('2d').drawImage(bm, 0, 0, tw, th);
        bm.close && bm.close();
        return cv;
      },
      destroy() {},
    };
  }

  async function open(file) {
    const kind = await kindOf(file);
    if (kind === 'pdf') return openPdf(file);
    if (kind === 'zip') return openZip(file);
    if (kind === 'rar' || kind === '7z') return openLibarchive(file, kind);
    throw new Error('formato non supportato (uso PDF, CBZ, CBR o CB7)');
  }

  // più capitoli uniti in un solo manga: le pagine di tutti, una dopo l'altra
  async function openMerged(files) {
    const parts = [];
    try {
      for (const f of files) parts.push({ name: f.name, src: await open(f) });
    } catch (e) { parts.forEach(p => p.src.destroy()); throw e; }
    let start = 0;
    parts.forEach(p => { p.start = start; p.n = p.src.n; start += p.n; });
    const at = p => { let k = parts.length - 1; while (k > 0 && parts[k].start > p) k--; return parts[k]; };
    return {
      kind: 'merge', n: start, sizes: parts.flatMap(p => p.src.sizes), images: parts.every(p => p.src.images),
      parts: parts.map(({ name, start, n }) => ({ name, start, n })),
      blob(p) { const q = at(p); return q.src.blob(p - q.start); },
      canvas(p, h) { const q = at(p); return q.src.canvas(p - q.start, h); },
      destroy() { parts.forEach(p => p.src.destroy()); },
    };
  }

  return { open, openMerged, kindOf, isBookName, imageSize, zipBooks };
})();

// ---------- analisi dell'immagine: margini bianchi e vignette ----------
const Pix = (() => {
  // immagine in scala di grigi ridotta (max lato lungo = M)
  function gray(src, sw, sh, M, rx = 0, rw = sw) {
    const k = Math.min(1, M / Math.max(sw, sh));
    const w = Math.max(1, Math.round(sw * k)), h = Math.max(1, Math.round(sh * k));
    // riduzione a metà per volta: un solo salto grande fa "sfarfallare" i retini e sporca i canalini
    let s = src, sx = rx, sW = rw, sH = sh, tmp = null;
    while (sW > w * 2.2) {
      const c = document.createElement('canvas'); c.width = Math.round(sW / 2); c.height = Math.round(sH / 2);
      const x = c.getContext('2d'); x.imageSmoothingQuality = 'high';
      x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height);
      x.drawImage(s, sx, 0, sW, sH, 0, 0, c.width, c.height);
      if (tmp) tmp.width = tmp.height = 0;
      s = tmp = c; sx = 0; sW = c.width; sH = c.height;
    }
    const cv = document.createElement('canvas'); cv.width = w; cv.height = h;
    const ctx = cv.getContext('2d', { willReadFrequently: true });
    ctx.imageSmoothingQuality = 'high';
    ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, w, h);
    ctx.drawImage(s, sx, 0, sW, sH, 0, 0, w, h);
    if (tmp) tmp.width = tmp.height = 0;
    const d = ctx.getImageData(0, 0, w, h).data, g = new Uint8Array(w * h);
    for (let i = 0, j = 0; i < g.length; i++, j += 4) g[i] = (d[j] * 299 + d[j + 1] * 587 + d[j + 2] * 114) / 1000;
    cv.width = cv.height = 0;
    return { g, w, h };
  }


  // bordo da togliere, in frazioni {x,y,w,h}, o null se non conviene
  function cropBox(src, sw, sh) {
    const { g, w, h } = gray(src, sw, sh, 360);
    // colore dello sfondo: mediana dei pixel del bordo esterno; solo bianco o nero
    const edge = [];
    for (let x = 0; x < w; x++) edge.push(g[x], g[(h - 1) * w + x]);
    for (let y = 0; y < h; y++) edge.push(g[y * w], g[y * w + w - 1]);
    edge.sort((a, b) => a - b);
    const bg = edge[edge.length >> 1];
    if (bg > 60 && bg < 200) return null;
    const ink = bg >= 200 ? v => v < bg - 45 : v => v > bg + 45;
    const rowInk = y => { let c = 0; for (let x = 0; x < w; x++) if (ink(g[y * w + x])) c++; return c; };
    const colInk = x => { let c = 0; for (let y = 0; y < h; y++) if (ink(g[y * w + x])) c++; return c; };
    const tr = Math.max(2, w * 0.006), tc = Math.max(2, h * 0.006);   // tollera puntini e sporco
    let top = 0, bot = h - 1, lef = 0, rig = w - 1;
    while (top < bot && rowInk(top) < tr) top++;
    while (bot > top && rowInk(bot) < tr) bot--;
    while (lef < rig && colInk(lef) < tc) lef++;
    while (rig > lef && colInk(rig) < tc) rig--;
    const pad = Math.round(Math.max(w, h) * 0.008);
    top = Math.max(0, top - pad); lef = Math.max(0, lef - pad);
    bot = Math.min(h - 1, bot + pad); rig = Math.min(w - 1, rig + pad);
    const r = { x: lef / w, y: top / h, w: (rig - lef + 1) / w, h: (bot - top + 1) / h };
    if (r.w < 0.45 || r.h < 0.45) return null;              // pagina quasi vuota: meglio non toccarla
    if (r.w > 0.97 && r.h > 0.97) return null;               // niente da togliere
    return r;
  }

  // vignette: 1) tolgo le bande uniformi ai bordi (letterbox di PDF/scan), 2) lo sfondo (bianco o nero)
  // collegato al bordo della pagina è il "canalino" fra le vignette, 3) taglio ricorsivo lungo linee
  // dritte o leggermente inclinate che passano quasi solo nel canalino (tollera nuvolette e scritte
  // che lo attraversano), 4) ogni pezzo diventa il rettangolo del suo contenuto. Ordine rtl o ltr.
  function panels(src, sw, sh, rtl) {
    if (sw <= sh * 1.15) return page(src, sw, sh, rtl, 0, sw);
    // immagine larga = due pagine affiancate (scan a doppia pagina): ogni metà per conto suo,
    // divise sulla colonna più uniforme vicino al centro, e si legge prima la pagina di destra (rtl)
    const { g, w, h } = gray(src, sw, sh, 400);
    let bestX = w >> 1, bestV = Infinity;
    for (let x = Math.round(w * 0.42); x <= Math.round(w * 0.58); x++) {
      let s = 0, s2 = 0;
      for (let y = 0; y < h; y++) { const v = g[y * w + x]; s += v; s2 += v * v; }
      const v = s2 / h - (s / h) ** 2;
      if (v < bestV) { bestV = v; bestX = x; }
    }
    const cx = Math.round(bestX / w * sw);
    const map = (list, x0, ww) => list.map(r => ({ x: (x0 + r.x * ww) / sw, y: r.y, w: r.w * ww / sw, h: r.h }));
    let left = map(page(src, cx, sh, rtl, 0, cx), 0, cx), right = map(page(src, sw - cx, sh, rtl, cx, sw - cx), cx, sw - cx);
    // una metà senza vignette conta come una vignetta sola, così non viene saltata
    if (!left.length && right.length) left = [{ x: 0, y: 0, w: cx / sw, h: 1 }];
    if (!right.length && left.length) right = [{ x: cx / sw, y: 0, w: 1 - cx / sw, h: 1 }];
    return rtl ? right.concat(left) : left.concat(right);
  }
  function page(src, sw, sh, rtl, rx, rw) {
    const { g, w, h } = gray(src, sw, sh, 800, rx, rw);
    // 1) bande uniformi ai bordi
    const flatRow = (y, x0, x1) => { let lo = 255, hi = 0; for (let x = x0; x < x1; x += 2) { const v = g[y * w + x]; if (v < lo) lo = v; if (v > hi) hi = v; } return hi - lo < 40; };
    const flatCol = (x, y0, y1) => { let lo = 255, hi = 0; for (let y = y0; y < y1; y += 2) { const v = g[y * w + x]; if (v < lo) lo = v; if (v > hi) hi = v; } return hi - lo < 40; };
    let T = 0, B = h, L = 0, R = w;
    const cls = v => v > 185 ? 1 : v < 70 ? 2 : 0, last = [0, 0, 0, 0];   // colore della banda più interna per lato
    for (let again = true, k = 0; again && k < 4; k++) {     // es. banda bianca ai lati + margine nero: più giri
      again = false;
      while (T < h * 0.3 && flatRow(T, L + 3, R - 3)) { last[0] = cls(g[T * w + ((L + R) >> 1)]); T++; again = true; }
      while (B > h * 0.7 && flatRow(B - 1, L + 3, R - 3)) { B--; last[1] = cls(g[B * w + ((L + R) >> 1)]); again = true; }
      while (L < w * 0.3 && flatCol(L, T + 3, B - 3)) { last[2] = cls(g[((T + B) >> 1) * w + L]); L++; again = true; }
      while (R > w * 0.7 && flatCol(R - 1, T + 3, B - 3)) { R--; last[3] = cls(g[((T + B) >> 1) * w + R]); again = true; }
    }
    const lastT = last.filter(c => c);
    const side = [];
    for (let x = L; x < R; x++) side.push(g[T * w + x], g[(B - 1) * w + x]);
    for (let y = T; y < B; y++) side.push(g[y * w + L], g[y * w + R - 1]);
    const nW = side.filter(v => v > 185).length, nK = side.filter(v => v < 70).length;
    const sW = lastT.filter(c => c === 1).length, sK = lastT.filter(c => c === 2).length;
    const tries = [];
    // le bande tolte dicono di che colore è il margine; se non ce ne sono guardo il bordo
    if (sW + sK >= 2 && sW !== sK) tries.push(sW > sK);
    else {
      if (nW >= side.length * 0.1 || nW >= nK) tries.push(true);
      if (nK >= side.length * 0.1 || nK > nW) tries.push(false);
    }
    let best = null;
    for (const white of tries) {
      const cuts = [], res = segment(white, cuts);
      // preferisco i tagli più puliti (canalino vero), poi la pagina più coperta
      const score = res.length > 1 ? cuts.reduce((s, f) => s + f, 0) / cuts.length + res.reduce((s, r) => s + r.w * r.h, 0) * 0.1 : 0;
      if (!best || score > best.score) best = { res, score };
    }
    return best.res;

    function segment(white, cuts) {
      // 2) canalino: sfondo raggiungibile dal bordo
      const bgv = white ? Math.max(170, med(side.filter(v => v > 185)) - 45) : Math.min(90, med(side.filter(v => v < 70)) + 45);
      const isBg = white ? v => v >= bgv : v => v <= bgv;
      const G = new Uint8Array(w * h);           // 1 = canalino
      const stack = [];
      const push = i => { if (!G[i] && isBg(g[i])) { G[i] = 1; stack.push(i); } };
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
        if (x < L || x >= R || y < T || y >= B) G[y * w + x] = 1;      // bande tolte = margine
      }
      for (let x = L; x < R; x++) { push(T * w + x); push((B - 1) * w + x); }
      for (let y = T; y < B; y++) { push(y * w + L); push(y * w + R - 1); }
      while (stack.length) {
        const i = stack.pop(), x = i % w, y = (i - x) / w;
        if (x > L) push(i - 1); if (x < R - 1) push(i + 1);
        if (y > T) push(i - w); if (y < B - 1) push(i + w);
      }
      const minSide = Math.round(Math.min(R - L, B - T) * 0.1);
      const out = [];
      // una regione è un rettangolo più dei semipiani (le linee di taglio già fatte)
      const inside = (cons, x, y) => { for (const c of cons) if ((c.a * x + c.b * y - c.c) * c.s < 0) return false; return true; };
      function inkBox(box, cons) {
        let x0 = w, y0 = h, x1 = -1, y1 = -1, n = 0;
        for (let y = box.y0; y < box.y1; y++) for (let x = box.x0; x < box.x1; x++) {
          if (G[y * w + x] || (cons.length && !inside(cons, x, y))) continue;
          n++; if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
        }
        return n ? { x0, y0, x1: x1 + 1, y1: y1 + 1, n } : null;
      }
      const big = b => b && b.x1 - b.x0 >= minSide && b.y1 - b.y0 >= minSide && b.n > (b.x1 - b.x0) * (b.y1 - b.y0) * 0.12;
      // miglior linea di taglio: horiz = linea quasi orizzontale (y = p + t*(x-cx))
      function bestLine(box, cons, horiz, angles, step, lo, hi) {
        const along0 = horiz ? box.x0 : box.y0, along1 = horiz ? box.x1 : box.y1;
        const pos0 = horiz ? box.y0 : box.x0, pos1 = horiz ? box.y1 : box.x1;
        const mid = (along0 + along1) / 2, span = along1 - along0;
        let top = null;
        for (const t of angles) {
          const drift = Math.abs(t) * span / 2;
          let run = null;
          const from = Math.max(pos0 + 2 + drift, lo === undefined ? -1e9 : lo), to = Math.min(pos1 - 2 - drift, hi === undefined ? 1e9 : hi);
          for (let p = Math.round(from); p < to; p += step) {
            let n = 0, gut = 0;
            for (let a = along0; a < along1; a += 3) {
              const q = Math.round(p + t * (a - mid));
              const x = horiz ? a : q, y = horiz ? q : a;
              if (x < 0 || y < 0 || x >= w || y >= h || (cons.length && !inside(cons, x, y))) continue;
              n++; gut += G[y * w + x];
            }
            const f = n > span / 6 ? gut / n : 0;   // un campione ogni 3 pixel: almeno metà linea nella regione
            if (!top || f > top.f + 1e-9) { top = { f, t, p, p1: p }; run = top; }
            else if (run && run.t === t && Math.abs(f - top.f) < 1e-9 && p === run.p1 + step) run.p1 = p;
            else run = null;
          }
        }
        if (!top) return null;
        top.p = (top.p + top.p1) / 2;
        top.mid = mid;
        return top;
      }
      // linea inclinata: prima a passi larghi, poi rifinita intorno alla migliore
      function bestSlant(box, cons, horiz) {
        const c = bestLine(box, cons, horiz, SLANT, 2);
        if (!c || c.f < 0.7) return c;
        const r = bestLine(box, cons, horiz, [c.t - 0.011, c.t, c.t + 0.011], 1, c.p - 2, c.p + 3);
        return r && r.f >= c.f ? r : c;
      }
      function lineCons(L, horiz, s) {
        return horiz ? { a: -L.t, b: 1, c: L.p - L.t * L.mid, s } : { a: 1, b: -L.t, c: L.p - L.t * L.mid, s };
      }
      function split(box, cons, horiz, L) {
        const c1 = cons.concat(lineCons(L, horiz, -1)), c2 = cons.concat(lineCons(L, horiz, 1));
        const b1 = inkBox(box, c1), b2 = inkBox(box, c2);
        if (!b1 || !b2) return null;
        const k1 = big(b1), k2 = big(b2);
        if (!(k1 && k2) && !((k1 || k2) && L.f > 0.97)) return null;   // rifilare un bordo solo su canalino pulito
        if (k1 && k2) cuts.push(L.f);
        const parts = [[b1, c1], [b2, c2]];          // b1: sopra / a sinistra
        return horiz || !rtl ? parts : parts.reverse();
      }
      // prova le linee in ordine: orizzontale prima (righe di vignette), salvo che la verticale sia molto più pulita
      function choose(box, cons, hL, vL, thr, margin) {
        const ok = L => L && L.f >= thr;
        const order = ok(hL) && !(ok(vL) && vL.f > hL.f + margin) ? [[true, hL], [false, vL]] : [[false, vL], [true, hL]];
        for (const [horiz, L] of order) if (ok(L)) { const p = split(box, cons, horiz, L); if (p) return p; }
        return null;
      }
      const SLANT = [];
      for (let k = -8; k <= 8; k++) if (k) SLANT.push(k * 0.022);
      const orphans = [];
      function cut(box, cons, depth) {
        if (!big(box)) { orphans.push(box); return; }
        if (depth < 9) {
          let parts = choose(box, cons, bestLine(box, cons, true, [0], 1), bestLine(box, cons, false, [0], 1), 0.82, 0.12);
          if (!parts) parts = choose(box, cons, bestSlant(box, cons, true), bestSlant(box, cons, false), 0.86, 0.05);
          if (parts) { parts.forEach(([b, c]) => cut(b, c, depth + 1)); return; }
        }
        out.push(box);
      }
      const all = inkBox({ x0: 0, y0: 0, x1: w, y1: h }, []);
      if (all) cut(all, [], 0);
      const pad = Math.round(Math.min(w, h) * 0.004);
      const area = (R - L) * (B - T);
      const thin = Math.min(R - L, B - T) * 0.15;
      const kept = out.filter(b => {
        const bw = b.x1 - b.x0, bh = b.y1 - b.y0;
        const ok = bw * bh >= area * 0.025 && !(Math.min(bw, bh) < thin && Math.max(bw / bh, bh / bw) > 5);
        if (!ok) orphans.push(b);
        return ok;
      });
      // i pezzi scartati attaccati a una vignetta (nuvolette su fondo bianco aperto, didascalie) tornano
      // dentro quella vignetta: meglio un riquadro un po' più grande che una nuvoletta tagliata a metà
      const near = Math.min(R - L, B - T) * 0.05;
      const ov = (a0, a1, b0, b1) => Math.max(0, Math.min(a1, b1) - Math.max(a0, b0)) / Math.max(1, a1 - a0);
      const tol = near * 0.3;
      const inter = (a, b) => Math.max(0, Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0)) * Math.max(0, Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0));
      for (const o of orphans) {
        if (o.n < 20) continue;
        let best = null, bestGap = near;
        for (const k of kept) {
          let gap = Infinity;
          // sopra o sotto la vignetta, dentro la sua larghezza e più corto di lei
          if (ov(o.x0, o.x1, k.x0, k.x1) >= 0.8 && o.y1 - o.y0 <= (k.y1 - k.y0) * 0.7) {
            if (o.y0 >= k.y1 - tol) gap = o.y0 - k.y1; else if (o.y1 <= k.y0 + tol) gap = k.y0 - o.y1;
          }
          // di fianco, dentro la sua altezza e più stretto di lei
          if (ov(o.y0, o.y1, k.y0, k.y1) >= 0.8 && o.x1 - o.x0 <= (k.x1 - k.x0) * 0.7) {
            if (o.x0 >= k.x1 - tol) gap = Math.min(gap, o.x0 - k.x1); else if (o.x1 <= k.x0 + tol) gap = Math.min(gap, k.x0 - o.x1);
          }
          if (gap <= bestGap) { bestGap = Math.max(0, gap); best = k; }
        }
        if (!best) continue;
        const m = { x0: Math.min(best.x0, o.x0), y0: Math.min(best.y0, o.y0), x1: Math.max(best.x1, o.x1), y1: Math.max(best.y1, o.y1) };
        // non deve invadere le vignette vicine
        if (kept.some(k => k !== best && inter(m, k) > 0.1 * (k.x1 - k.x0) * (k.y1 - k.y0))) continue;
        Object.assign(best, m);
      }
      // le vignette devono coprire buona parte della pagina, altrimenti è una pagina unica (o una copertina)
      if (kept.reduce((s, b) => s + (b.x1 - b.x0) * (b.y1 - b.y0), 0) < area * 0.5) return [];
      return kept.map(b => {
          const x0 = Math.max(0, b.x0 - pad), y0 = Math.max(0, b.y0 - pad);
          const x1 = Math.min(w, b.x1 + pad), y1 = Math.min(h, b.y1 + pad);
          return { x: x0 / w, y: y0 / h, w: (x1 - x0) / w, h: (y1 - y0) / h };
        });
    }
  }
  function med(a) { if (!a.length) return 128; a = a.slice().sort((x, y) => x - y); return a[a.length >> 1]; }

  return { cropBox, panels };
})();
