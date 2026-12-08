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

  return { open, openMerged, kindOf, isBookName, imageSize };
})();

// ---------- analisi dell'immagine: margini bianchi e vignette ----------
const Pix = (() => {
  // immagine in scala di grigi ridotta (max lato lungo = M)
  function gray(src, sw, sh, M) {
    const k = Math.min(1, M / Math.max(sw, sh));
    const w = Math.max(1, Math.round(sw * k)), h = Math.max(1, Math.round(sh * k));
    const cv = document.createElement('canvas'); cv.width = w; cv.height = h;
    const ctx = cv.getContext('2d', { willReadFrequently: true });
    ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, w, h);
    ctx.drawImage(src, 0, 0, w, h);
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

  // vignette con il taglio a X/Y sugli spazi bianchi (o neri) fra i riquadri; ordine di lettura rtl o ltr
  function panels(src, sw, sh, rtl) {
    const { g, w, h } = gray(src, sw, sh, 700);
    const edge = [];
    for (let x = 0; x < w; x++) edge.push(g[x], g[(h - 1) * w + x]);
    for (let y = 0; y < h; y++) edge.push(g[y * w], g[y * w + w - 1]);
    edge.sort((a, b) => a - b);
    const darkBg = edge[edge.length >> 1] < 90;
    const ink = darkBg ? v => v > 110 : v => v < 200;
    const M = new Uint8Array(w * h);
    for (let i = 0; i < M.length; i++) M[i] = ink(g[i]) ? 1 : 0;
    const minGap = Math.max(2, Math.round(Math.min(w, h) * 0.006));
    const minSeg = Math.round(Math.min(w, h) * 0.06);
    const out = [];

    // spazi vuoti lungo un asse dentro r, restituisce i tratti pieni
    function segments(r, horiz) {
      const len = horiz ? r.h : r.w, across = horiz ? r.w : r.h, tol = Math.max(1, across * 0.004);
      const empty = new Uint8Array(len);
      for (let i = 0; i < len; i++) {
        let c = 0;
        if (horiz) { const row = (r.y + i) * w + r.x; for (let x = 0; x < r.w; x++) c += M[row + x]; }
        else { const col = r.x + i; for (let y = 0; y < r.h; y++) c += M[(r.y + y) * w + col]; }
        empty[i] = c <= tol ? 1 : 0;
      }
      const segs = []; let i = 0;
      while (i < len) {
        while (i < len && empty[i]) i++;
        if (i >= len) break;
        let j = i;
        // un tratto pieno finisce solo su uno spazio vuoto lungo almeno minGap
        while (j < len) {
          if (!empty[j]) { j++; continue; }
          let k = j; while (k < len && empty[k]) k++;
          if (k - j >= minGap || k >= len) break;
          j = k;
        }
        if (j - i >= minSeg) segs.push([i, j]);
        i = j;
      }
      return segs;
    }
    function trim(r) {
      let { x, y, w: rw, h: rh } = r;
      const has = (xx, yy) => M[yy * w + xx];
      const rowE = yy => { for (let xx = x; xx < x + rw; xx++) if (has(xx, yy)) return false; return true; };
      const colE = xx => { for (let yy = y; yy < y + rh; yy++) if (has(xx, yy)) return false; return true; };
      while (rh > 1 && rowE(y)) { y++; rh--; }
      while (rh > 1 && rowE(y + rh - 1)) rh--;
      while (rw > 1 && colE(x)) { x++; rw--; }
      while (rw > 1 && colE(x + rw - 1)) rw--;
      return { x, y, w: rw, h: rh };
    }
    function cut(r, depth) {
      r = trim(r);
      if (r.w < minSeg || r.h < minSeg) return;
      if (depth < 8) {
        const hs = segments(r, true);
        if (hs.length > 1) { hs.forEach(([a, b]) => cut({ x: r.x, y: r.y + a, w: r.w, h: b - a }, depth + 1)); return; }
        const vs = segments(r, false);
        if (vs.length > 1) {
          (rtl ? vs.slice().reverse() : vs).forEach(([a, b]) => cut({ x: r.x + a, y: r.y, w: b - a, h: r.h }, depth + 1));
          return;
        }
      }
      out.push(r);
    }
    cut({ x: 0, y: 0, w, h }, 0);
    const res = out.filter(r => r.w * r.h > w * h * 0.015)
      .map(r => ({ x: r.x / w, y: r.y / h, w: r.w / w, h: r.h / h }));
    return res;
  }

  return { cropBox, panels };
})();
