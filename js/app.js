'use strict';
const $ = id => document.getElementById(id);
const stage = $('stage'), book = $('book'), base = $('base'), fx = $('fx');

// ---------- impostazioni ----------
// cfg.device = dispositivo scelto; cfg.global = valide ovunque; cfg.over[device] = ritocchi rispetto al preset
const CFG_KEY = 'mr.cfg';
const cfg = (() => {
  let c = {};
  try { c = JSON.parse(localStorage.getItem(CFG_KEY)) || {}; } catch {}
  return {
    device: PRESETS[c.device] ? c.device : null,
    global: Object.assign({}, GLOBAL_DEFAULTS, c.global),
    over: Object.assign(Object.fromEntries(Object.keys(PRESETS).map(k => [k, {}])), c.over),
  };
})();
const saveCfg = () => localStorage.setItem(CFG_KEY, JSON.stringify(cfg));
const SUGGESTED = detectDevice();
const curDevice = () => cfg.device || SUGGESTED;
const effective = () => Object.assign({}, PRESETS[curDevice()].opt, cfg.over[curDevice()], cfg.global);

const S = {
  src: null, id: '', name: '', gen: 0, sizes: [], ratio: 0.7, spreads: [], cur: 0, anim: false, dbl: false,
  opt: effective(), quality: null, crop: new Map(), cropOn: false, panels: new Map(),
};
const cache = new Map();   // indice pagina (0-based) -> URL immagine
const pending = new Map();
let queue = Promise.resolve();
const SPEED = { fast: 0.6, normal: 1, slow: 1.5 };
const QMAX = { low: 1400, medium: 2200, high: 3200 };

// ---------- apertura (PDF con pdf.js, CBZ/CBR/CB7 con js/sources.js) ----------
// pdf.js 3.11.174 è incluso nell'app (cartella vendor), così funziona anche offline
pdfjsLib.GlobalWorkerOptions.workerSrc = 'vendor/pdf.worker.min.js';
const stripExt = n => (n || '').replace(/\.(pdf|cbz|cbr|cb7|zip|rar|7z)$/i, '');

async function openFile(file) {
  if (!file) return;
  loading(true);
  try {
    const kind = await Sources.kindOf(file);
    if (!kind) { toast('Formato non riconosciuto: apro PDF, CBZ, CBR e CB7'); return; }
    const id = Library.idOf(file);
    if (S.opt.keep) await storeInLibrary(id, file);
    await openSource(id, file.name, () => Sources.open(file), S.opt.keep);
  } catch (e) {
    console.error(e);
    toast('Non riesco ad aprirlo: ' + e.message);
  } finally { loading(false); }
}

// apre una sorgente qualsiasi (file singolo o capitoli uniti) e riprende dal punto salvato
async function openSource(id, name, make, keep) {
  loading(true);
  try {
    hideEnd(); closeThumbs();
    if (S.src) S.src.destroy();
    S.src = null;
    clearCache();
    const gen = ++S.gen;
    const src = await make();
    if (gen !== S.gen) { src.destroy(); return; }
    const sizes = src.sizes;
    Object.assign(S, { src, id, name, sizes, cur: 0, quality: S.opt.quality, cropOn: !!S.opt.crop });
    S.crop.clear(); S.panels.clear();
    const r = sizes.map(s => s.w / s.h).filter(x => x <= 1.05).sort((a, b) => a - b);
    S.ratio = r.length ? r[r.length >> 1] : 0.7;
    document.body.classList.remove('home');
    if (S.opt.hideBars) document.body.classList.add('immersive');
    buildSpreads();
    const saved = Math.min(+localStorage.getItem('mr.pos.' + id) || 0, sizes.length - 1);
    S.cur = Math.max(0, spreadOf(saved));
    document.title = stripExt(name) + ' — Lettore Manga';
    await ensureSpread(S.cur);
    show();
    updateWake();
    if (saved > 0) toast(`Riprendo da pagina ${saved + 1} di ${sizes.length}`);
    if (keep) afterOpen(id, gen);
  } finally { loading(false); }
}

async function storeInLibrary(id, file, onlyAdd) {
  try {
    const old = await Library.get(id);
    if (old) {
      // se i dati erano andati persi (versione vecchia), riaprire il file li rimette a posto
      if (!(await Library.hasData(id)) && !(await Library.file(id))) await Library.setData(id, file, file.name);
      if (!onlyAdd) await Library.patch(id, { opened: Date.now() });
    }
    else {
      await Library.put({ id, name: file.name, size: file.size, blob: file, added: Date.now(), opened: onlyAdd ? 0 : Date.now(), pages: 0, thumb: null });
      if (onlyAdd) libThumb(id, file);
      if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
    }
  } catch (e) {
    console.warn(e);
    toast(`Non riesco a salvarlo nella libreria (${e && (e.name || e.message)}): lo leggo comunque`);
  }
}
// copertina per i file aggiunti senza aprirli
let libQ = Promise.resolve();
function libThumb(id, file) { libQ = libQ.then(() => makeLibThumb(id, file)); }
let libRenderT = 0;
function renderLibrarySoon() { clearTimeout(libRenderT); libRenderT = setTimeout(() => { if (!S.src) renderLibrary(); }, 400); }
async function makeLibThumb(id, file) {
  try {
    if (!file) file = await Library.file(id);
    if (!file) return;
    const src = await Sources.open(file);
    const cv = await src.canvas(0, 360);
    await Library.patch(id, { thumb: cv.toDataURL('image/jpeg', 0.8), pages: src.n });
    cv.width = cv.height = 0; src.destroy();
    renderLibrarySoon();
  } catch (e) { console.warn(e); }
}
async function afterOpen(id, gen) {
  try {
    const rec = await Library.get(id); if (!rec || gen !== S.gen) return;
    const fields = { pages: S.sizes.length };
    if (!rec.thumb) {
      const cv = await S.src.canvas(0, 360);
      fields.thumb = cv.toDataURL('image/jpeg', 0.8);
      cv.width = cv.height = 0;
    }
    await Library.patch(id, fields);
  } catch (e) { console.warn(e); }
}

function renderTarget() {
  const long = Math.max(screen.width, screen.height) * (devicePixelRatio || 1);
  return Math.min(QMAX[S.opt.quality] || QMAX.medium, Math.round(long * (S.opt.quality === 'low' ? 0.75 : 1)));
}
const revoke = u => { if (u && u.startsWith('blob:')) URL.revokeObjectURL(u); };
function clearCache() { cache.forEach(revoke); cache.clear(); pending.clear(); queue = Promise.resolve(); }

// dimensione della pagina come si vede (dopo l'eventuale ritaglio dei margini)
function csize(p) {
  const s = S.sizes[p], c = S.cropOn && S.crop.get(p);
  return c ? { w: s.w * c.w, h: s.h * c.h } : s;
}
const toBlob = cv => new Promise(r => cv.toBlob(r, 'image/jpeg', 0.9));

function renderPage(p) {
  if (cache.has(p)) return Promise.resolve(cache.get(p));
  if (pending.has(p)) return pending.get(p);
  const gen = S.gen, src = S.src, crop = S.cropOn;
  const pr = queue.then(async () => {
    if (gen !== S.gen) return null;
    let url;
    if (src.images && !crop) {
      url = URL.createObjectURL(await src.blob(p));       // immagine originale, nessuna ricodifica
    } else {
      let cv = await src.canvas(p, renderTarget());
      if (crop) {
        const r = Pix.cropBox(cv, cv.width, cv.height);
        S.crop.set(p, r);
        if (r) {
          const c2 = document.createElement('canvas');
          c2.width = Math.max(1, Math.round(cv.width * r.w)); c2.height = Math.max(1, Math.round(cv.height * r.h));
          c2.getContext('2d').drawImage(cv, cv.width * r.x, cv.height * r.y, c2.width, c2.height, 0, 0, c2.width, c2.height);
          cv.width = cv.height = 0; cv = c2;
        }
      }
      const blob = await toBlob(cv);
      // se il browser non dà il Blob (succede con poca memoria) si ripiega su un data URL
      url = blob ? URL.createObjectURL(blob) : cv.toDataURL('image/jpeg', 0.9);
      cv.width = cv.height = 0;
    }
    if (gen !== S.gen) { revoke(url); return null; }
    cache.set(p, url); pending.delete(p);
    document.querySelectorAll(`img.pg[data-page="${p}"]`).forEach(im => im.src = url);
    if (crop && S.spreads[S.cur] && S.spreads[S.cur].includes(p)) layout();
    return url;
  });
  queue = pr.catch(() => { pending.delete(p); });
  pending.set(p, pr);
  return pr;
}

async function ensureSpread(si) {
  const sp = S.spreads[si]; if (!sp) return;
  const t = setTimeout(() => loading(true), 200);
  try { await Promise.all(sp.map(renderPage)); } finally { clearTimeout(t); loading(false); }
}

function ensureAround() {
  const big = S.opt.quality === 'high';
  const keep = new Set();
  for (const d of big ? [0, 1, -1, 2, 3, -2] : [0, 1, -1, 2, -2]) {
    const sp = S.spreads[S.cur + d]; if (!sp) continue;
    sp.forEach(p => { keep.add(p); renderPage(p); });
  }
  const R = big ? 6 : 4;
  for (let d = -R; d <= R; d++) (S.spreads[S.cur + d] || []).forEach(p => keep.add(p));
  for (const [p, u] of cache) if (!keep.has(p)) { revoke(u); cache.delete(p); }
}

// ---------- abbinamento pagine ----------
const isWide = i => S.sizes[i].w / S.sizes[i].h > 1.05;
const wantDouble = () => S.opt.mode === 'double' ||
  (S.opt.mode === 'auto' && stage.clientWidth > stage.clientHeight);
function buildSpreads() {
  const n = S.sizes.length, sp = [];
  S.dbl = wantDouble();
  if (!S.dbl) for (let i = 0; i < n; i++) sp.push([i]);
  else {
    let i = 0;
    if (S.opt.cover && n) { sp.push([0]); i = 1; }
    while (i < n) {
      if (isWide(i)) { sp.push([i]); i++; }
      else if (i + 1 < n && !isWide(i + 1)) { sp.push([i, i + 1]); i += 2; }
      else { sp.push([i]); i++; }
    }
  }
  S.spreads = sp;
}
const spreadOf = p => S.spreads.findIndex(s => s.includes(p));
function rebuildKeeping() {
  const keep = S.spreads[S.cur] ? S.spreads[S.cur][0] : 0;
  buildSpreads(); S.cur = Math.max(0, spreadOf(keep)); show();
}

// ---------- disegno ----------
function el(tag, cls) { const e = document.createElement(tag); if (cls) e.className = cls; return e; }
function pageImg(p, cls) {
  const im = el('img', 'pg ' + cls); im.dataset.page = p; im.draggable = false; im.alt = 'pagina ' + (p + 1);
  if (cache.has(p)) im.src = cache.get(p);
  return im;
}
function makeView(si) {
  const v = el('div', 'view'), sp = S.spreads[si];
  if (sp.length === 1) v.append(pageImg(sp[0], 'full'));
  else {
    const [a, b] = sp, left = S.opt.rtl ? b : a, right = S.opt.rtl ? a : b;
    v.classList.add('dbl');
    v.append(pageImg(left, 'l'), pageImg(right, 'r'));
  }
  return v;
}
function half(si, side) { const h = el('div', 'half ' + side); h.append(makeView(si)); return h; }
function face(si, side, back) {
  const f = el('div', 'face' + (side ? ' as-' + side : '') + (back ? ' back' : ''));
  f.append(makeView(si), el('div', 'shade'));
  return f;
}

function layout() {
  if (!S.src) return;
  const W = stage.clientWidth - 8, H = stage.clientHeight - 8;
  const sp = S.spreads[S.cur], ar = p => { const s = csize(p); return s.w / s.h; };
  let aspect;
  if (S.dbl) aspect = S.cropOn ? 2 * Math.max(...sp.map(ar).map(a => sp.length > 1 ? a : a / 2)) : 2 * S.ratio;
  else aspect = ar(sp[0]);
  let h = H, w = h * aspect;
  if (w > W) { w = W; h = w / aspect; }
  book.style.width = w + 'px'; book.style.height = h + 'px';
  if (PM.on) panelZoom(false);
  else { clampZoom(); applyZoom(); }
}

function show() {
  resetZoom();
  hideEnd();
  layout();
  fx.replaceChildren();
  book.classList.remove('clip');
  base.replaceChildren(makeView(S.cur));
  updateUI();
  showTitle();
  ensureAround();
  markThumbs();
  markBm();
  localStorage.setItem('mr.pos.' + S.id, S.spreads[S.cur][0]);
}

// titolo in alto: con i capitoli uniti dice anche in che capitolo sei
function showTitle() {
  let t = stripExt(S.name);
  const parts = S.src && S.src.parts, sp = S.spreads[S.cur];
  if (parts && sp) {
    const k = parts.findIndex(q => sp[0] >= q.start && sp[0] < q.start + q.n);
    if (k >= 0) t += ` · ${k + 1}/${parts.length} ${stripExt(parts[k].name)}`;
  }
  $('title').textContent = t;
}
function updateUI() {
  const P = PRESETS[curDevice()];
  $('btnDevice').innerHTML = `${P.icon} <span class="txt">${P.label}</span>`;
  const sl = $('slider');
  sl.dir = S.opt.rtl ? 'rtl' : 'ltr';
  $('btnFirst').innerHTML = `<svg class="ic"><use href="#i-skip-${S.opt.rtl ? 'r' : 'l'}"/></svg>`;
  $('btnLast').innerHTML = `<svg class="ic"><use href="#i-skip-${S.opt.rtl ? 'l' : 'r'}"/></svg>`;
  $('bottom').style.flexDirection = S.opt.rtl ? 'row-reverse' : 'row';
  if (!S.src) return;
  sl.max = S.spreads.length - 1; sl.value = S.cur;
  const sp = S.spreads[S.cur], n = S.sizes.length;
  $('label').textContent = (sp.length > 1 ? `${sp[0] + 1}–${sp[1] + 1}` : `${sp[0] + 1}`) + ` / ${n}`;
}

// ---------- effetti di cambio pagina ----------
const EASE = 'cubic-bezier(.45,.05,.35,1)';
const dur = ms => ms * (SPEED[S.opt.speed] || 1);
function flipDouble(c, t, fwd) {
  const from = (fwd === S.opt.rtl) ? 'l' : 'r', to = from === 'l' ? 'r' : 'l';
  base.replaceChildren(half(t, from), half(c, to));
  const leaf = el('div', 'leaf ' + from);
  const front = face(c, from, false), back = face(t, to, true);
  leaf.append(front, back); fx.replaceChildren(leaf);
  const d = dur(650), ang = from === 'l' ? 180 : -180;
  front.lastChild.animate([{ opacity: 0 }, { opacity: .5 }], { duration: d / 2, fill: 'forwards', easing: 'ease-in' });
  back.lastChild.animate([{ opacity: .5 }, { opacity: .5, offset: .5 }, { opacity: 0 }], { duration: d, fill: 'forwards' });
  return leaf.animate([{ transform: 'rotateY(0deg)' }, { transform: `rotateY(${ang}deg)` }],
                      { duration: d, easing: EASE, fill: 'forwards' }).finished;
}
function flipSingle(c, t, fwd) {
  const leaf = el('div', 'leaf full');
  leaf.style.transformOrigin = (S.opt.rtl ? 'right' : 'left') + ' center';
  const ang = S.opt.rtl ? 100 : -100, d = dur(450);
  const f = face(fwd ? c : t, null, false);
  leaf.append(f); fx.replaceChildren(leaf);
  if (fwd) base.replaceChildren(makeView(t));
  const k = [{ transform: 'rotateY(0deg)' }, { transform: `rotateY(${ang}deg)` }];
  const o = [{ opacity: 0 }, { opacity: .6 }];
  if (!fwd) { k.reverse(); o.reverse(); }
  f.lastChild.animate(o, { duration: d, fill: 'forwards' });
  return leaf.animate(k, { duration: d, easing: fwd ? 'ease-in' : 'ease-out', fill: 'forwards' }).finished;
}
function slide(c, t, fwd) {
  // manga: andando avanti le pagine scorrono verso destra
  const dir = (fwd === S.opt.rtl) ? 1 : -1, d = dur(380);
  const a = makeView(c), b = makeView(t);
  book.classList.add('clip');
  base.replaceChildren(); fx.replaceChildren(a, b);
  const opt = { duration: d, easing: 'cubic-bezier(.3,.7,.3,1)', fill: 'forwards' };
  a.animate([{ transform: 'translateX(0)' }, { transform: `translateX(${dir * 100}%)` }], opt);
  return b.animate([{ transform: `translateX(${-dir * 100}%)` }, { transform: 'translateX(0)' }], opt).finished;
}

async function goTo(t) {
  if (!S.src || S.anim || t === S.cur || t < 0 || t >= S.spreads.length) return false;
  S.anim = true;
  try {
    await ensureSpread(t);
    const fwd = t > S.cur;
    const motionOk = !matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (S.opt.effect !== 'none' && motionOk && Math.abs(t - S.cur) === 1) {
      resetZoom();
      if (S.opt.effect === 'slide') await slide(S.cur, t, fwd);
      else await (S.dbl ? flipDouble : flipSingle)(S.cur, t, fwd);
    }
    S.cur = t; show();
  } finally { S.anim = false; }
  return true;
}
// avanti/indietro: con le vignette attive scorre le vignette; alla fine del volume propone il successivo
function go(d) {
  if (!S.src || S.anim || PM.busy) return;
  if (endShown()) { if (d > 0) openNext(); else hideEnd(); return; }
  if (PM.on) return stepPanel(d);
  if (d > 0 && S.cur >= S.spreads.length - 1) return showEnd();
  return goTo(S.cur + d);
}
const goSide = side => go((side === 'left') === S.opt.rtl ? 1 : -1); // lato toccato -> avanti/indietro

// ---------- zoom ----------
const Z = { s: 1, x: 0, y: 0 };
function applyZoom() {
  book.style.transform = Z.s === 1 ? '' : `translate(${Z.x}px,${Z.y}px) scale(${Z.s})`;
  syncZoomUi();
}
// pulsante "esci" in alto e pulsante vignette acceso solo quando servono
function syncZoomUi() {
  $('btnZoom').style.display = Z.s > 1 || PM.on ? 'inline-flex' : 'none';
  $('btnZoom').textContent = PM.on ? 'Esci dalle vignette' : 'Esci dallo zoom';
  $('btnPanels').classList.toggle('on', PM.on);
  $('btnPanels').setAttribute('aria-pressed', PM.on ? 'true' : 'false');
}
function resetZoom() { PM.on = false; Z.s = 1; Z.x = Z.y = 0; applyZoom(); }
function smoothZoom() { book.classList.add('pz'); clearTimeout(smoothZoom.t); smoothZoom.t = setTimeout(() => book.classList.remove('pz'), 400); }
function clampZoom() {
  const w = book.offsetWidth, h = book.offsetHeight;
  Z.x = Math.min(0, Math.max(w - w * Z.s, Z.x));
  Z.y = Math.min(0, Math.max(h - h * Z.s, Z.y));
}
function bookOrigin() {
  const r = stage.getBoundingClientRect();
  return { x: r.left + book.offsetLeft, y: r.top + book.offsetTop };
}
function zoomAt(s, cx, cy) {
  const o = bookOrigin();
  const px = (cx - o.x - Z.x) / Z.s, py = (cy - o.y - Z.y) / Z.s;
  Z.s = Math.min(5, Math.max(1, s)); Z.x = cx - o.x - px * Z.s; Z.y = cy - o.y - py * Z.s;
  if (Z.s < 1.02) resetZoom(); else { clampZoom(); applyZoom(); }
}

// ---------- vignette: il pulsante ▣ ingrandisce la prima vignetta, poi lati / swipe / frecce scorrono le altre ----------
const PM = { on: false, list: [], i: 0, busy: false };   // list: [{p, r}] con r in frazioni dell'immagine della pagina

async function panelsOf(p) {
  if (S.panels.has(p)) return S.panels.get(p);
  const url = await renderPage(p); if (!url) return [];
  const im = new Image(); im.src = url;
  try { await im.decode(); } catch { return []; }
  let list = Pix.panels(im, im.naturalWidth, im.naturalHeight, S.opt.rtl);
  // una sola vignetta grande quanto la pagina = niente da scorrere
  if (list.length === 1 && list[0].w * list[0].h > 0.8) list = [];
  S.panels.set(p, list);
  return list;
}
// rettangolo dell'immagine della pagina dentro il libro (coordinate senza zoom)
function pageBox(p) {
  const im = base.querySelector(`img.pg[data-page="${p}"]`);
  if (!im || !im.naturalWidth) return null;
  const bx = im.offsetLeft, by = im.offsetTop, bw = im.offsetWidth, bh = im.offsetHeight;
  const na = im.naturalWidth / im.naturalHeight;
  if (na > bw / bh) { const h = bw / na; return { x: bx, y: by + (bh - h) / 2, w: bw, h }; }
  const w = bh * na;
  const x = im.classList.contains('l') ? bx + bw - w : im.classList.contains('r') ? bx : bx + (bw - w) / 2;
  return { x, y: by, w, h: bh };
}
function panelZoom(anim) {
  const it = PM.list[PM.i], b = it && pageBox(it.p);
  if (!b) return;
  const r = { x: b.x + it.r.x * b.w, y: b.y + it.r.y * b.h, w: it.r.w * b.w, h: it.r.h * b.h };
  const W = stage.clientWidth, H = stage.clientHeight;
  // la vignetta intera, con un po' di margine; mai oltre 4x (oltre si vedono solo i pixel)
  const s = Math.max(1, Math.min(4, 0.9 * Math.min(W / r.w, H / r.h)));
  Z.s = s;
  Z.x = W / 2 - book.offsetLeft - (r.x + r.w / 2) * s;
  Z.y = H / 2 - book.offsetTop - (r.y + r.h / 2) * s;
  if (anim) smoothZoom();
  book.style.transform = `translate(${Z.x}px,${Z.y}px) scale(${Z.s})`;
  syncZoomUi();
}
// vignette di tutta la doppia pagina, nell'ordine di lettura; una pagina senza vignette riconosciute
// conta come una vignetta sola grande quanto la pagina, così non viene saltata
async function spreadPanels(si) {
  const out = [];
  for (const p of S.spreads[si] || []) {
    const list = await panelsOf(p);
    if (list.length) list.forEach(r => out.push({ p, r }));
    else out.push({ p, r: { x: 0, y: 0, w: 1, h: 1 }, whole: true });
  }
  return out;
}
// entra nella modalità vignette: at = 'first' | 'last' | {x,y} punto toccato
async function enterPanels(at) {
  const gen = S.gen, si = S.cur;
  const list = await spreadPanels(si);
  if (gen !== S.gen || si !== S.cur || S.anim) return false;
  if (!list.length) return false;
  if (list.every(it => it.whole) && !(at && at.r)) return false;   // nessuna vignetta riconosciuta
  let i = at === 'last' ? list.length - 1 : 0;
  if (at && at.r) {           // una vignetta precisa (da un segnalibro)
    const k = list.findIndex(it => it.p === at.p && Math.abs(it.r.x - at.r.x) < 0.02 && Math.abs(it.r.y - at.r.y) < 0.02);
    if (k >= 0) i = k;
  } else if (at && at.x !== undefined) {
    const o = bookOrigin(), bx = (at.x - o.x - Z.x) / Z.s, by = (at.y - o.y - Z.y) / Z.s;
    let best = Infinity;
    list.forEach((it, k) => {
      const b = pageBox(it.p); if (!b) return;
      const cx = b.x + (it.r.x + it.r.w / 2) * b.w, cy = b.y + (it.r.y + it.r.h / 2) * b.h;
      const inside = bx >= b.x + it.r.x * b.w && bx <= b.x + (it.r.x + it.r.w) * b.w &&
                     by >= b.y + it.r.y * b.h && by <= b.y + (it.r.y + it.r.h) * b.h;
      const d = inside ? -1 : Math.hypot(bx - cx, by - cy);
      if (d < best) { best = d; i = k; }
    });
  }
  Object.assign(PM, { on: true, list, i });
  panelZoom(true);
  return true;
}
async function stepPanel(d) {
  const i = PM.i + d;
  if (i >= 0 && i < PM.list.length) {
    PM.i = i; panelZoom(true);
    // vicino alla fine: preparo già le vignette della pagina dopo
    if (d > 0 && i >= PM.list.length - 2 && S.spreads[S.cur + 1]) spreadPanels(S.cur + 1).catch(() => {});
    return;
  }
  // finite le vignette della pagina: si passa alla pagina dopo e si continua dalle sue
  if (d > 0 && S.cur >= S.spreads.length - 1) { resetZoom(); return showEnd(); }
  if (d < 0 && S.cur === 0) return;
  resetZoom();
  PM.busy = true;              // finché non sono pronte le vignette nuove, i tocchi non sfogliano
  try {
    if (await goTo(S.cur + d)) await enterPanels(d > 0 ? 'first' : 'last');
  } finally { PM.busy = false; }
}
// doppio tocco: zoom normale sul punto toccato (o esce dallo zoom / dalle vignette)
function doubleTap(x, y) {
  smoothZoom();
  if (PM.on || Z.s > 1) resetZoom(); else zoomAt(2.5, x, y);
}
// pulsante vignette: entra dalla prima vignetta della pagina, o esce
let panelsBusy = false;
async function togglePanels() {
  if (!S.src) return;
  if (PM.on) { smoothZoom(); resetZoom(); return; }
  if (panelsBusy) return;
  panelsBusy = true; $('btnPanels').classList.add('busy');
  try {
    if (Z.s > 1) resetZoom();
    if (!await enterPanels('first')) toast('In questa pagina non trovo vignette');
  } finally { panelsBusy = false; $('btnPanels').classList.remove('busy'); }
}

// ---------- tocchi, clic, rotellina ----------
const pts = new Map();
let g = null;   // gesto in corso
let lastTap = null, tapTimer = 0;
const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
const mid = (a, b) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });

stage.addEventListener('pointerdown', e => {
  if (!S.src || e.target.closest('button, #home, #endCard, #filterPop')) return;
  if (!$('filterPop').hidden) { closeFilter(); return; }   // un tocco fuori chiude i filtri
  if (e.pointerType === 'mouse' && e.button !== 0) return;
  try { stage.setPointerCapture(e.pointerId); } catch {}
  book.classList.remove('pz');
  pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
  if (pts.size === 1) g = { type: 'one', sx: e.clientX, sy: e.clientY, x0: Z.x, y0: Z.y, t0: performance.now(), multi: false };
  else if (pts.size === 2 && !S.anim) {
    const [a, b] = [...pts.values()];
    PM.on = false;            // con due dita si esce dalle vignette e si zooma a mano
    g = { type: 'pinch', d0: dist(a, b) || 1, m0: mid(a, b), s0: Z.s, x0: Z.x, y0: Z.y };
  }
});
stage.addEventListener('pointermove', e => {
  if (!pts.has(e.pointerId) || !g) return;
  pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
  if (g.type === 'pinch' && pts.size >= 2) {
    const [a, b] = [...pts.values()], m = mid(a, b), o = bookOrigin();
    const s = Math.min(5, Math.max(1, g.s0 * dist(a, b) / g.d0));
    const px = (g.m0.x - o.x - g.x0) / g.s0, py = (g.m0.y - o.y - g.y0) / g.s0;
    Z.s = s; Z.x = m.x - o.x - px * s; Z.y = m.y - o.y - py * s;
    clampZoom(); applyZoom();
  } else if (g.type === 'one' && Z.s <= 1 && !PM.on && !S.anim && !g.multi) {
    // trascinare la pagina verso il basso la chiude (torna alla libreria)
    const dx = e.clientX - g.sx, dy = e.clientY - g.sy;
    if (!g.pull && dy > 14 && dy > Math.abs(dx) * 1.3) g.pull = true;
    if (g.pull) {
      const d = Math.max(0, dy);
      book.style.translate = `0 ${d * 0.55}px`;
      book.style.opacity = String(1 - Math.min(0.45, d / 700));
      document.body.classList.toggle('pull-ok', d > PULL);
    }
  } else if (g.type === 'one' && Z.s > 1) {
    Z.x = g.x0 + e.clientX - g.sx; Z.y = g.y0 + e.clientY - g.sy;
    if (!PM.on) clampZoom();
    applyZoom();
  }
});
function tapAction(x) {
  const r = stage.getBoundingClientRect(), rel = (x - r.left) / r.width;
  if (S.opt.tap === 'halves') goSide(rel < .5 ? 'left' : 'right');
  else if (rel < 1 / 3) goSide('left');
  else if (rel > 2 / 3) goSide('right');
  else toggleBars();
}
const PULL = 120;   // di quanto va trascinata in basso per chiudere
function pullReset() {
  document.body.classList.remove('pull-ok');
  if (!book.style.translate && !book.style.opacity) return;
  book.classList.add('pull-back');
  book.style.translate = ''; book.style.opacity = '';
  setTimeout(() => book.classList.remove('pull-back'), 260);
}
function pointerEnd(e) {
  if (!pts.has(e.pointerId)) return;
  pts.delete(e.pointerId);
  if (!g) return;
  if (g.type === 'pinch') {
    if (pts.size === 1) {      // resta un dito: continua come trascinamento
      const p = [...pts.values()][0];
      g = { type: 'one', sx: p.x, sy: p.y, x0: Z.x, y0: Z.y, t0: performance.now(), multi: true };
    } else if (pts.size === 0) { if (Z.s < 1.08) resetZoom(); g = null; }
    return;
  }
  if (pts.size > 0) return;
  const done = g; g = null;
  if (done.pull) {
    const dy = e.clientY - done.sy;
    if (e.type !== 'pointercancel' && dy > PULL) {
      book.classList.add('pull-away'); book.style.translate = '0 40vh'; book.style.opacity = '0';
      document.body.classList.remove('pull-ok');
      setTimeout(() => { closeBook(); book.classList.remove('pull-away'); book.style.translate = ''; book.style.opacity = ''; }, 180);
    } else pullReset();
    return;
  }
  if (done.multi || e.type === 'pointercancel') return;
  const dx = e.clientX - done.sx, dy = e.clientY - done.sy;
  const quick = performance.now() - done.t0 < 350;
  if (Math.abs(dx) < 12 && Math.abs(dy) < 12) {
    const x = e.clientX, y = e.clientY;
    // doppio tocco: il tocco singolo aspetta un attimo per capire se ne arriva un secondo
    if (lastTap && performance.now() - lastTap.t < 300 && Math.hypot(x - lastTap.x, y - lastTap.y) < 40) {
      clearTimeout(tapTimer); lastTap = null; doubleTap(x, y); return;
    }
    lastTap = { t: performance.now(), x, y };
    clearTimeout(tapTimer);
    tapTimer = setTimeout(() => { lastTap = null; if (Z.s <= 1 || PM.on) tapAction(x); }, 260);
    return;
  }
  if (PM.on) {                 // nelle vignette: uno swipe veloce passa alla vignetta accanto
    if (quick && Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy)) goSide(dx > 0 ? 'left' : 'right');
    return;
  }
  if (Z.s > 1) return;
  if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy)) {        // swipe: il dito trascina la pagina
    goSide(dx > 0 ? 'left' : 'right');
  }
}
stage.addEventListener('pointerup', pointerEnd);
stage.addEventListener('pointercancel', pointerEnd);
stage.addEventListener('wheel', e => {
  if (!S.src || e.target.closest('#home, #endCard, #filterPop')) return;
  e.preventDefault();
  if (e.ctrlKey) { PM.on = false; zoomAt(Z.s * Math.exp(-e.deltaY * 0.01), e.clientX, e.clientY); return; }
  if (PM.on) { if (Math.abs(e.deltaY) > 20) go(e.deltaY > 0 ? 1 : -1); return; }
  if (Z.s > 1) { Z.x -= e.deltaX; Z.y -= e.deltaY; clampZoom(); applyZoom(); return; }
  if (Math.abs(e.deltaY) > 20) go(e.deltaY > 0 ? 1 : -1);
}, { passive: false });

// rotazione dello schermo, barre nascoste, schermo intero: ricalcola
new ResizeObserver(() => {
  if (!S.src || S.anim) return;
  if (wantDouble() !== S.dbl) rebuildKeeping(); else layout();
}).observe(stage);

document.addEventListener('keydown', e => {
  if (e.ctrlKey || e.metaKey || e.altKey || $('dlg').open || $('bmDlg').open || $('optDlg').open) return;
  if (!$('guide').hidden) {
    if (e.key === 'ArrowRight' || e.key === 'Enter' || e.key === ' ') $('gNext').click();
    else if (e.key === 'ArrowLeft' && gI > 0) { gI--; guideShow(); }
    else if (e.key === 'Escape') closeGuide();
    e.preventDefault(); return;
  }
  if (e.target.matches && e.target.matches('textarea, input[type=text], input[type=search]')) return;
  if (e.target.matches && e.target.matches('input[type=range]') && /^Arrow/.test(e.key)) e.target.blur();
  const k = e.key.length === 1 ? e.key.toLowerCase() : e.key;
  if (k === 'o') $('file').click();
  else if (k === 's') openSettings();
  else if (k === 'f') toggleFull();
  else if (!S.src) return;
  else if (k === 'ArrowLeft') goSide('left');
  else if (k === 'ArrowRight') goSide('right');
  else if (k === ' ' || k === 'PageDown' || k === 'ArrowDown') go(e.shiftKey ? -1 : 1);
  else if (k === 'PageUp' || k === 'ArrowUp' || k === 'Backspace') go(-1);
  else if (k === 'Home') goTo(0);
  else if (k === 'End') goTo(S.spreads.length - 1);
  else if (k === 'Escape') { if (endShown()) hideEnd(); else if ($('thumbs').hidden) resetZoom(); else closeThumbs(); }
  else if (k === 'v') togglePanels();
  else if (k === 't') toggleThumbs();
  else if (k === 'b') openBookmarks();
  else if (k === 'n') toggleFilter();
  else if (k === 'Enter' && endShown()) openNext();
  else if (k === 'h') toggleBars();
  else if (k === 'l') closeBook();
  else if (k === 'd') setOpt('rtl', !S.opt.rtl);
  else if (k === 'p') setOpt('mode', S.dbl ? 'single' : 'double');
  else if (k === 'c') setOpt('cover', !S.opt.cover);
  else return;
  e.preventDefault();
});

// ---------- barre, schermo intero, schermo acceso ----------
function toggleBars() { document.body.classList.toggle('immersive'); }
function toggleFull() {
  if (document.fullscreenElement) document.exitFullscreen();
  else document.documentElement.requestFullscreen().catch(() => {});
}
let wakeLock = null;
async function updateWake() {
  const want = S.opt.wake && S.src && document.visibilityState === 'visible';
  if (want && !wakeLock && 'wakeLock' in navigator) {
    try {
      wakeLock = await navigator.wakeLock.request('screen');
      wakeLock.addEventListener('release', () => { wakeLock = null; });
    } catch {}
  } else if (!want && wakeLock) { wakeLock.release().catch(() => {}); wakeLock = null; }
}
document.addEventListener('visibilitychange', updateWake);

function loading(on) { $('loading').style.display = on ? 'block' : 'none'; }
let toastT;
function toast(msg) {
  const t = $('toast'); t.textContent = msg; t.classList.add('on');
  clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove('on'), 3500);
}

// ---------- home e libreria ----------
async function closeBook() {
  closeFilter();
  if (navigator.serviceWorker && navigator.serviceWorker.controller && window.__swNew) { location.reload(); return; }
  if (S.src) S.src.destroy();
  S.src = null; S.gen++; clearCache(); hideEnd(); closeThumbs(); clearThumbs();
  base.replaceChildren(); fx.replaceChildren(); resetZoom();
  book.style.translate = ''; book.style.opacity = ''; document.body.classList.remove('pull-ok');
  document.body.classList.add('home'); document.body.classList.remove('immersive');
  $('title').textContent = ''; document.title = 'Lettore Manga';
  updateWake();
  renderLibrary();
}

// ---------- libreria: cartelle, serie automatiche, progresso ----------
// Le cartelle sono record {id:'folder|…', folder:true, name, order:[id…]}; un volume dentro ha it.folder = id.
// I volumi fuori dalle cartelle si raggruppano da soli per serie (dal nome del file).
let libView = null;          // null = libreria; {type:'series', key} o {type:'folder', id}
let libQuery = '';           // ricerca per titolo
let libSort = localStorage.getItem('mr.sort') || 'recent';   // recent | added | name
const norm = t => (t || '').toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[_.\-]+/g, ' ');
let libCache = [];

const isFolder = it => !!it.folder && it.folder === true;
function folderItems(f, all) {
  const inside = all.filter(it => !isFolder(it) && it.folder === f.id);
  const ord = f.order || [];
  return inside.sort((a, b) => {
    const ia = ord.indexOf(a.id), ib = ord.indexOf(b.id);
    if (ia >= 0 && ib >= 0) return ia - ib;
    if (ia >= 0) return -1; if (ib >= 0) return 1;
    return Series.cmp(a, b);
  });
}

async function openFromLibrary(id) {
  const rec = await Library.get(id);
  if (!rec) { renderLibrary(); return false; }
  if (isFolder(rec)) return openFolderAll(rec);
  loading(true);
  let f = null, why = '';
  try { f = await Library.file(id); } catch (e) { console.warn(e); why = e && (e.name || e.message); } finally { loading(false); }
  if (!f && why) { toast(`Non riesco a leggerlo dalla libreria (${why}). Sceglilo di nuovo dal telefono.`); return false; }
  if (!f) {
    // il browser ha perso i dati salvati: si riapre il file una volta e torna a posto
    toast(`«${stripExt(rec.name)}» non è più nella memoria dell'app: sceglilo di nuovo dal telefono e lo risalvo`);
    setTimeout(() => $('file').click(), 300);
    return false;
  }
  await openFile(f);
  return true;
}
// tutta la cartella di fila, come un manga solo (i capitoli uno dopo l'altro)
async function openFolderAll(folder) {
  const items = folderItems(folder, await Library.list());
  if (!items.length) { toast('La cartella è vuota'); return false; }
  loading(true);
  try {
    const files = [];
    for (const it of items) {
      const f = await Library.file(it.id);
      if (!f) { toast(`Manca «${stripExt(it.name)}»: riaprilo dal telefono e riprova`); return false; }
      files.push(f);
    }
    await Library.patch(folder.id, { opened: Date.now(), pages: items.every(it => it.pages) ? items.reduce((n, it) => n + it.pages, 0) : folder.pages || 0 });
    await openSource(folder.id, folder.name, () => Sources.openMerged(files), true);
    return true;
  } catch (e) { console.error(e); toast('Non riesco ad aprirla: ' + e.message); return false; }
  finally { loading(false); }
}

// a che punto sei: pagina, percentuale, letto
function progressOf(it) {
  const raw = localStorage.getItem('mr.pos.' + it.id), pos = +raw || 0, n = it.pages || 0;
  const done = !!it.done || (n > 0 && pos + 1 >= n);
  const started = done || raw !== null;
  const pct = done ? 100 : started && n ? Math.round(100 * (pos + 1) / n) : 0;
  const text = done ? '✓ Letto' : !started ? 'Da leggere' : n ? `Pag. ${pos + 1} di ${n} · ${pct}%` : `Pag. ${pos + 1}`;
  return { pos, n, pct, done, started, text };
}
const shortName = it => { const v = Series.parse(it.name).vol; return v != null ? `${/cap|ch/i.test(it.name) ? 'Cap.' : 'Vol.'} ${v}` : stripExt(it.name); };

function bookCard(it, label) {
  const c = el('div', 'book-card'); c.title = it.name; c.dataset.id = it.id; c.dataset.kind = 'book';
  const pg = progressOf(it);
  c.classList.toggle('done', pg.done);
  const cov = el('div', 'cov'); if (it.thumb) cov.style.backgroundImage = `url("${it.thumb}")`;
  if (pg.done) { const d = el('span', 'badge ok'); d.textContent = '✓'; cov.append(d); }
  else if (!pg.started) { const d = el('span', 'badge new'); d.textContent = 'Nuovo'; cov.append(d); }
  const nm = el('div', 'nm'); nm.textContent = label || stripExt(it.name);
  const pr = el('div', 'pr'), bar = el('i'); bar.style.width = pg.pct + '%'; pr.append(bar);
  const st = el('div', 'sub mut'); st.textContent = pg.text;
  const del = el('button', 'del'); del.textContent = '✕'; del.title = 'Togli dalla libreria';
  del.onclick = async ev => {
    ev.stopPropagation();
    if (!confirm(`Togliere «${stripExt(it.name)}» dalla libreria?`)) return;
    await Library.remove(it.id); localStorage.removeItem('mr.pos.' + it.id); localStorage.removeItem('mr.bm.' + it.id); renderLibrary();
  };
  c.onclick = () => { if (!drag.justDropped) openFromLibrary(it.id); };
  if (pg.started && !pg.done) cov.append(pr);
  c.append(cov, nm, st, del);
  return c;
}
// copertina a mosaico (fino a 4 copertine) per cartelle e serie
function mosaic(items) {
  const m = el('div', 'cov mosaic');
  const th = items.filter(x => x.thumb).slice(0, 4);
  m.classList.add('n' + Math.max(1, th.length));
  th.forEach(x => { const i = el('i'); i.style.backgroundImage = `url("${x.thumb}")`; m.append(i); });
  return m;
}
function groupCard(kind, title, items, onOpen, extra) {
  const c = el('div', 'book-card group ' + kind); c.title = title; c.dataset.kind = kind;
  if (extra) Object.assign(c.dataset, extra);
  const cov = mosaic(items);
  const tag = el('span', 'tag'); tag.textContent = kind === 'folder' ? '📁' : '📚'; cov.append(tag);
  const cnt = el('span', 'cnt'); cnt.textContent = items.length; cov.append(cnt);
  const nm = el('div', 'nm'); nm.textContent = title;
  const read = items.filter(it => progressOf(it).done).length;
  const pr = el('div', 'pr'), bar = el('i'); bar.style.width = items.length ? Math.round(100 * read / items.length) + '%' : '0'; pr.append(bar);
  const sub = el('div', 'sub mut'); sub.textContent = items.length ? `${read} di ${items.length} letti` : 'Vuota: trascina qui i capitoli';
  if (read) cov.append(pr);
  c.append(cov, nm, sub);
  const last = items.filter(x => x.opened).sort((a, b) => b.opened - a.opened)[0];
  if (last) {
    const lp = progressOf(last), s2 = el('div', 'sub at');
    s2.textContent = '▸ ' + shortName(last) + (lp.started && !lp.done ? `, pag. ${lp.pos + 1}` : '');
    c.append(s2);
  }
  c.onclick = () => { if (!drag.justDropped) onOpen(); };
  return c;
}

// «Continua a leggere»: l'ultimo aperto; se è finito, il successivo (nella cartella o nella serie)
function nextAfter(it, all) {
  if (it.folder && it.folder !== true) {
    const f = all.find(x => x.id === it.folder);
    if (f) { const list = folderItems(f, all); return list[list.findIndex(x => x.id === it.id) + 1] || null; }
  }
  if (isFolder(it)) return null;
  const key = Series.parse(it.name).key;
  const same = all.filter(x => !isFolder(x) && !x.folder && Series.parse(x.name).key === key).sort(Series.cmp);
  return same[same.findIndex(x => x.id === it.id) + 1] || null;
}
function continueCard(all) {
  const box = $('cont');
  const last = all.filter(it => it.opened).sort((a, b) => b.opened - a.opened)[0];
  if (!last || libView) { box.hidden = true; return; }
  let it = last, label = 'Continua a leggere', pg = progressOf(last);
  if (pg.done) {
    const nx = nextAfter(last, all);
    if (!nx) { box.hidden = true; return; }
    it = nx; label = 'Prossimo da leggere'; pg = progressOf(nx);
  }
  $('contLbl').textContent = label;
  const where = it.folder && it.folder !== true ? (all.find(x => x.id === it.folder) || {}).name : '';
  $('contName').textContent = stripExt(it.name);
  $('contWhere').textContent = where ? '📁 ' + where : '';
  $('contPos').textContent = pg.text;
  $('contBar').style.width = pg.pct + '%';
  $('contCov').style.backgroundImage = $('contBg').style.backgroundImage = it.thumb ? `url("${it.thumb}")` : '';
  $('contGo').onclick = () => openFromLibrary(it.id);
  box.onclick = e => { if (!e.target.closest('button')) openFromLibrary(it.id); };
  box.hidden = false;
}

async function renderLibrary() {
  const grid = $('libGrid');
  let all = [];
  try { all = await Library.list(); } catch (e) { console.warn(e); }
  libCache = all;
  const folders = all.filter(isFolder);
  const loose = all.filter(it => !isFolder(it) && !(it.folder && folders.some(f => f.id === it.folder)));
  let view = libView;
  if (view && view.type === 'folder' && !folders.some(f => f.id === view.id)) view = libView = null;
  const groups = Series.group(loose);
  if (view && view.type === 'series' && !groups.some(g => g.key === view.key && g.items.length > 1)) view = libView = null;
  const q = norm(libQuery).trim();
  const searching = !!q && !view;
  $('libTools').hidden = !!view || !all.some(it => !isFolder(it));
  continueCard(searching ? [] : all);
  const vols = all.filter(it => !isFolder(it)), reading = vols.filter(it => { const q = progressOf(it); return q.started && !q.done; }).length;
  $('libCount').textContent = !vols.length ? 'La tua libreria di manga'
    : `${vols.length} ${vols.length === 1 ? 'volume' : 'volumi'}` + (reading ? ` · ${reading} in lettura` : '');
  $('welcome').hidden = !!all.length;
  $('tips').hidden = !all.length;
  $('libTitle').hidden = !all.length;
  $('libBack').hidden = !view;
  $('folderBar').hidden = !(view && view.type === 'folder');
  $('btnNewFolder').hidden = !!view || !all.some(it => !isFolder(it));
  $('libHint').hidden = !!view || loose.length < 2 || searching;
  if (searching) $('btnNewFolder').hidden = true;
  document.body.classList.toggle('in-folder', !!(view && view.type === 'folder'));
  if (view && view.type === 'folder') {
    const f = folders.find(x => x.id === view.id), items = folderItems(f, all);
    $('libName').textContent = '📁 ' + f.name;
    $('btnReadAll').disabled = !items.length;
    const fp = progressOf(f);
    $('btnReadAll').textContent = fp.started && !fp.done ? `▶ Continua di fila (pag. ${fp.pos + 1})` : '▶ Leggi tutto di fila';
    grid.replaceChildren(...items.map(it => bookCard(it, shortName(it))));
    if (!items.length) { const e = el('p', 'mut small empty'); e.textContent = 'Cartella vuota. Torna alla libreria, tieni premuto un capitolo e trascinalo qui.'; grid.append(e); }
  } else if (view && view.type === 'series') {
    const g = groups.find(x => x.key === view.key);
    $('libName').textContent = g.series;
    grid.replaceChildren(...g.items.map(it => bookCard(it, shortName(it))));
  } else if (searching) {
    // risultati: tutti i volumi che corrispondono, anche quelli dentro cartelle e serie
    const words = q.split(/\s+/);
    const hits = vols.filter(it => {
      const f = it.folder && it.folder !== true ? folders.find(x => x.id === it.folder) : null;
      const hay = norm(it.name + ' ' + (f ? f.name : ''));
      return words.every(w => hay.includes(w));
    });
    const hitFolders = folders.filter(f => words.every(w => norm(f.name).includes(w)));
    $('libName').textContent = hits.length || hitFolders.length ? `Risultati (${hits.length + hitFolders.length})` : 'Nessun risultato';
    const rows = [
      ...hitFolders.map(f => sortRow(groupCard('folder', f.name, folderItems(f, all), () => { libQuery = ''; $('libSearch').value = ''; libView = { type: 'folder', id: f.id }; renderLibrary(); $('home').scrollTop = 0; }, { id: f.id }), f.name, f.opened, f.added)),
      ...hits.map(it => sortRow(bookCard(it), stripExt(it.name), it.opened, it.added)),
    ];
    grid.replaceChildren(...sortRows(rows));
    if (!rows.length) { const e = el('p', 'mut small empty'); e.textContent = `Nessun manga contiene «${libQuery.trim()}».`; grid.append(e); }
  } else {
    $('libName').textContent = 'I tuoi manga';
    const rows = [
      ...folders.map(f => {
        const items = folderItems(f, all);
        return sortRow(groupCard('folder', f.name, items, () => { libView = { type: 'folder', id: f.id }; renderLibrary(); $('home').scrollTop = 0; }, { id: f.id }),
          f.name, Math.max(f.opened || 0, ...items.map(x => x.opened || 0)), Math.max(f.added || 0, ...items.map(x => x.added || 0)));
      }),
      ...groups.map(g => g.items.length > 1
        ? sortRow(groupCard('series', g.series, g.items, () => { libView = { type: 'series', key: g.key }; renderLibrary(); $('home').scrollTop = 0; }, { key: g.key }),
            g.series, g.opened, Math.max(...g.items.map(x => x.added || 0)))
        : sortRow(bookCard(g.items[0]), stripExt(g.items[0].name), g.items[0].opened, g.items[0].added)),
    ];
    grid.replaceChildren(...sortRows(rows));
  }
}
$('libBack').onclick = () => { libView = null; renderLibrary(); };
function sortRow(card, name, opened, added) { return { card, name, opened: opened || 0, added: added || 0 }; }
function sortRows(rows) {
  const byName = (a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });
  const f = libSort === 'name' ? byName
    : libSort === 'added' ? (a, b) => b.added - a.added || byName(a, b)
    : (a, b) => b.opened - a.opened || b.added - a.added || byName(a, b);
  return rows.sort(f).map(r => r.card);
}
let searchT = 0;
$('libSearch').addEventListener('input', () => {
  libQuery = $('libSearch').value; $('libSearchX').hidden = !libQuery;
  clearTimeout(searchT); searchT = setTimeout(renderLibrary, 120);
});
$('libSearch').addEventListener('keydown', e => { if (e.key === 'Enter') e.target.blur(); if (e.key === 'Escape') { e.target.value = ''; e.target.dispatchEvent(new Event('input')); } });
$('libSearchX').onclick = () => { $('libSearch').value = ''; $('libSearch').dispatchEvent(new Event('input')); $('libSearch').focus(); };
$('libSort').value = libSort;
$('libSort').onchange = () => { libSort = $('libSort').value; localStorage.setItem('mr.sort', libSort); renderLibrary(); };

// ---------- cartelle ----------
async function newFolder(name, ids) {
  const id = 'folder|' + Date.now();
  await Library.put({ id, folder: true, name, order: ids || [], added: Date.now(), opened: 0, pages: 0, thumb: null, size: 0 });
  for (const x of ids || []) await Library.patch(x, { folder: id });
  return id;
}
$('btnNewFolder').onclick = async () => {
  const name = prompt('Nome della nuova cartella:', 'Nuova cartella');
  if (name === null) return;
  await newFolder(name.trim() || 'Nuova cartella');
  toast('Cartella creata: tieni premuto un manga e trascinalo dentro');
  renderLibrary();
};
$('btnReadAll').onclick = async () => { const f = await Library.get(libView.id); if (f) openFolderAll(f); };
$('btnRenFolder').onclick = async () => {
  const f = await Library.get(libView.id); if (!f) return;
  const name = prompt('Nuovo nome della cartella:', f.name);
  if (name === null || !name.trim()) return;
  await Library.patch(f.id, { name: name.trim() }); renderLibrary();
};
$('btnDelFolder').onclick = async () => {
  const f = await Library.get(libView.id); if (!f) return;
  if (!confirm(`Eliminare la cartella «${f.name}»? I capitoli restano nella libreria.`)) return;
  for (const it of folderItems(f, await Library.list())) await Library.patch(it.id, { folder: null });
  await Library.remove(f.id); localStorage.removeItem('mr.pos.' + f.id); localStorage.removeItem('mr.bm.' + f.id);
  libView = null; renderLibrary();
};
// sposta un volume in una cartella (in fondo, o prima di beforeId)
async function moveTo(itemId, folderId, beforeId) {
  const all = await Library.list();
  const it = all.find(x => x.id === itemId); if (!it) return;
  const old = it.folder && it.folder !== true ? all.find(x => x.id === it.folder) : null;
  if (old && old.id !== folderId) await Library.patch(old.id, { order: folderItems(old, all).map(x => x.id).filter(x => x !== itemId) });
  await Library.patch(itemId, { folder: folderId || null });
  if (folderId) {
    const f = all.find(x => x.id === folderId);
    const ids = folderItems(f, all).map(x => x.id).filter(x => x !== itemId);
    const k = beforeId ? ids.indexOf(beforeId) : -1;
    if (k >= 0) ids.splice(k, 0, itemId); else ids.push(itemId);
    await Library.patch(folderId, { order: ids });
  }
}

// ---------- trascinamento: tieni premuto (dito) o trascina (mouse) ----------
const drag = { on: false, justDropped: false };
function dropTargetAt(x, y) {
  const elx = document.elementFromPoint(x, y);
  if (!elx) return null;
  const out = elx.closest('#dropOut'); if (out) return { kind: 'out', el: out };
  const card = elx.closest('.book-card');
  if (!card || card === drag.card) return null;
  return { kind: card.dataset.kind, el: card };
}
function clearDropMarks() { document.querySelectorAll('.drop-in, .drop-before').forEach(x => x.classList.remove('drop-in', 'drop-before')); }
function startDrag(card, x, y) {
  drag.on = true; drag.card = card; drag.sx = x; drag.sy = y; drag.moved = false; drag.target = null;
  const r = card.getBoundingClientRect();
  drag.dx = x - r.left; drag.dy = y - r.top;
  const g = card.cloneNode(true); g.classList.add('ghost');
  g.style.width = r.width + 'px'; g.style.left = r.left + 'px'; g.style.top = r.top + 'px';
  document.body.append(g); drag.ghost = g;
  card.classList.add('lifted');
  document.body.classList.add('dragging-card');
  if (navigator.vibrate) navigator.vibrate(12);
}
function moveDrag(x, y) {
  if (!drag.moved && Math.hypot(x - drag.sx, y - drag.sy) > 12) drag.moved = true;
  const g = drag.ghost;
  g.style.left = (x - drag.dx) + 'px'; g.style.top = (y - drag.dy) + 'px';
  clearDropMarks();
  const t = dropTargetAt(x, y);
  drag.target = t;
  if (t) {
    if (t.kind === 'out') t.el.classList.add('drop-in');
    else if (t.kind === 'folder' || ((t.kind === 'book' || t.kind === 'series') && !libView)) t.el.classList.add('drop-in');
    else if (t.kind === 'book' && libView && libView.type === 'folder') t.el.classList.add('drop-before');
    else drag.target = null;
  }
  // scorrimento automatico vicino ai bordi
  const h = $('home'), hr = h.getBoundingClientRect();
  drag.scroll = y < hr.top + 70 ? -12 : y > hr.bottom - 70 ? 12 : 0;
  if (drag.scroll && !drag.raf) { const tick = () => { if (!drag.on || !drag.scroll) { drag.raf = 0; return; } h.scrollTop += drag.scroll; drag.raf = requestAnimationFrame(tick); }; drag.raf = requestAnimationFrame(tick); }
}
async function endDrag(cancel) {
  const { card, ghost, target } = drag;
  drag.on = false; drag.scroll = 0;
  clearDropMarks();
  document.body.classList.remove('dragging-card');
  drag.justDropped = true; setTimeout(() => { drag.justDropped = false; }, 350);
  const menu = !cancel && !drag.moved && drag.touch;   // tenuto premuto senza spostarlo: opzioni
  if (cancel || !target || menu) {
    // torna al suo posto
    const r = card.getBoundingClientRect();
    ghost.animate([{ left: ghost.style.left, top: ghost.style.top }, { left: r.left + 'px', top: r.top + 'px' }], { duration: 180, easing: 'ease-out' })
      .finished.then(() => { ghost.remove(); card.classList.remove('lifted'); });
    if (menu) openOptions(card);
    return;
  }
  ghost.animate([{ transform: 'scale(1.06)', opacity: 1 }, { transform: 'scale(.4)', opacity: 0 }], { duration: 200, easing: 'ease-in', fill: 'forwards' })
    .finished.then(() => ghost.remove());
  const kind = card.dataset.kind;
  // cosa trascino: un volume, o tutti i volumi di una serie automatica
  const ids = kind === 'book' ? [card.dataset.id] : kind === 'series'
    ? libCache.filter(it => !isFolder(it) && !it.folder && Series.parse(it.name).key === card.dataset.key).sort(Series.cmp).map(it => it.id) : [];
  try {
    if (target.kind === 'out') {
      for (const id of ids) await moveTo(id, null);
      toast('Tolto dalla cartella');
    } else if (target.kind === 'folder' && kind !== 'folder') {
      for (const id of ids) await moveTo(id, target.el.dataset.id);
      toast(`Spostato in «${target.el.title}»`);
    } else if (target.kind === 'book' && libView && libView.type === 'folder' && kind === 'book') {
      await moveTo(card.dataset.id, libView.id, target.el.dataset.id);
    } else if (target.kind === 'book' && !libView && kind !== 'folder') {
      // un manga sopra un altro: nuova cartella con tutti e due (come sulla Home dell'iPhone)
      const other = libCache.find(x => x.id === target.el.dataset.id);
      const all = [...ids, other.id].map(id => libCache.find(x => x.id === id)).sort(Series.cmp).map(x => x.id);
      const name = prompt('Nome della nuova cartella:', Series.parse(other.name).series) ;
      if (name === null) { renderLibrary(); return; }
      await newFolder(name.trim() || Series.parse(other.name).series, all);
      toast(`Cartella «${name.trim() || Series.parse(other.name).series}» creata`);
    } else if (target.kind === 'series' && kind === 'book') {
      // sopra una serie: cartella con la serie + questo
      const key = target.el.dataset.key;
      const sIds = libCache.filter(it => !isFolder(it) && !it.folder && Series.parse(it.name).key === key).map(it => it.id);
      const all = [...new Set([...sIds, ...ids])].map(id => libCache.find(x => x.id === id)).sort(Series.cmp).map(x => x.id);
      const name = prompt('Nome della nuova cartella:', target.el.title);
      if (name === null) { renderLibrary(); return; }
      await newFolder(name.trim() || target.el.title, all);
    }
  } catch (e) { console.error(e); toast('Non sono riuscito a spostarlo'); }
  renderLibrary();
}
(() => {
  const grid = $('home');
  let pend = null;     // pressione in attesa di diventare trascinamento
  grid.addEventListener('pointerdown', e => {
    const card = e.target.closest('.book-card');
    if (!card || e.target.closest('.del, button') || (e.pointerType === 'mouse' && e.button !== 0)) return;
    if (card.dataset.kind === 'folder' && !libView) { /* le cartelle non si trascinano */ }
    pend = { card, x: e.clientX, y: e.clientY, id: e.pointerId, touch: e.pointerType !== 'mouse' };
    if (pend.touch) pend.timer = setTimeout(() => {
      if (!pend) return;
      if (card.dataset.kind === 'folder') {       // le cartelle non si trascinano: subito le opzioni
        pend = null; drag.justDropped = true; setTimeout(() => { drag.justDropped = false; }, 450);
        if (navigator.vibrate) navigator.vibrate(12);
        openOptions(card); return;
      }
      drag.touch = true;
      startDrag(card, pend.x, pend.y);
    }, 380);
  });
  grid.addEventListener('pointermove', e => {
    if (drag.on) { moveDrag(e.clientX, e.clientY); return; }
    if (!pend || e.pointerId !== pend.id) return;
    const d = Math.hypot(e.clientX - pend.x, e.clientY - pend.y);
    if (pend.touch) { if (d > 10) { clearTimeout(pend.timer); pend = null; } return; }   // il dito scorre la pagina
    if (d > 8 && pend.card.dataset.kind !== 'folder') { drag.touch = false; startDrag(pend.card, pend.x, pend.y); moveDrag(e.clientX, e.clientY); }
  });
  const up = e => {
    if (pend) { clearTimeout(pend.timer); pend = null; }
    if (drag.on) endDrag(e.type === 'pointercancel');
  };
  grid.addEventListener('pointerup', up);
  grid.addEventListener('pointercancel', up);
  // mentre trascini col dito la pagina non deve scorrere (iPhone)
  document.addEventListener('touchmove', e => { if (drag.on) e.preventDefault(); }, { passive: false });
  grid.addEventListener('contextmenu', e => {
    const card = e.target.closest('.book-card'); if (!card) return;
    e.preventDefault();
    if (e.pointerType !== 'touch' && !drag.on && !drag.justDropped) openOptions(card);   // clic destro col mouse
  });
})();

// ---------- fine del volume: propone il successivo della stessa serie ----------
let nextId = null;
const endShown = () => !$('endCard').hidden;
function hideEnd() { $('endCard').hidden = true; }
async function nextVolume() {
  try {
    const all = await Library.list(), cur = all.find(x => x.id === S.id);
    return cur ? nextAfter(cur, all) : null;
  } catch { return null; }
}
async function showEnd() {
  Library.patch(S.id, { done: true }).catch(() => {});
  const nx = await nextVolume();
  nextId = nx ? nx.id : null;
  $('endNext').hidden = !nx;
  $('endNone').hidden = !!nx;
  if (nx) {
    $('endCov').style.backgroundImage = nx.thumb ? `url("${nx.thumb}")` : '';
    $('endName').textContent = stripExt(nx.name);
  }
  $('endCard').hidden = false;
}
async function openNext() {
  hideEnd();
  if (nextId) { const id = nextId; nextId = null; await openFromLibrary(id); }
}
$('btnEndNext').onclick = openNext;
$('btnEndLib').onclick = () => { hideEnd(); closeBook(); };
$('btnEndClose').onclick = hideEnd;

// ---------- miniature delle pagine ----------
const thumbUrls = new Map();
let thumbQ = Promise.resolve();
let thumbObs = null;
function clearThumbs() {
  thumbUrls.forEach(revoke); thumbUrls.clear();
  $('thumbsIn').replaceChildren(); $('thumbsIn').dataset.id = '';
  if (thumbObs) thumbObs.disconnect();
}
function buildThumbs() {
  const box = $('thumbsIn');
  if (box.dataset.id === S.id + '|' + S.gen) return;
  clearThumbs();
  box.dataset.id = S.id + '|' + S.gen;
  const gen = S.gen, src = S.src;
  thumbObs = new IntersectionObserver(ents => ents.forEach(en => {
    if (!en.isIntersecting) return;
    const b = en.target, p = +b.dataset.p;
    thumbObs.unobserve(b);
    thumbQ = thumbQ.then(async () => {
      if (gen !== S.gen) return;
      try {
        const cv = await src.canvas(p, 220);
        const blob = await toBlob(cv); cv.width = cv.height = 0;
        if (gen !== S.gen || !blob) return;
        const u = URL.createObjectURL(blob); thumbUrls.set(p, u);
        b.querySelector('img').src = u;
      } catch (e) { console.warn(e); }
    });
  }), { root: $('thumbs'), rootMargin: '0px 400px' });
  box.dir = S.opt.rtl ? 'rtl' : 'ltr';
  setTimeout(markBm);
  box.replaceChildren(...S.sizes.map((sz, p) => {
    const b = el('button', 'th'); b.dataset.p = p; b.type = 'button';
    const im = el('img'); im.alt = ''; im.draggable = false;
    im.style.aspectRatio = `${sz.w} / ${sz.h}`;
    const n = el('span'); n.textContent = p + 1;
    b.append(im, n);
    b.onclick = () => { const si = spreadOf(p); if (si >= 0 && si !== S.cur && !S.anim) { hideEnd(); S.cur = si; show(); } };
    thumbObs.observe(b);
    return b;
  }));
}
function markThumbs(scroll) {
  if ($('thumbs').hidden || !S.spreads[S.cur]) return;
  const box = $('thumbsIn'), sp = S.spreads[S.cur];
  box.dir = S.opt.rtl ? 'rtl' : 'ltr';
  box.querySelectorAll('.th.on').forEach(b => b.classList.remove('on'));
  sp.forEach(p => { const b = box.children[p]; if (b) b.classList.add('on'); });
  const b = box.children[sp[0]];
  if (b) b.scrollIntoView({ inline: 'center', block: 'nearest', behavior: scroll === false ? 'auto' : 'smooth' });
}
function openThumbs() { if (!S.src) return; buildThumbs(); $('thumbs').hidden = false; $('btnThumbs').classList.add('on'); markThumbs(false); }
function closeThumbs() { $('thumbs').hidden = true; $('btnThumbs').classList.remove('on'); }
function toggleThumbs() { if ($('thumbs').hidden) openThumbs(); else closeThumbs(); }
$('btnThumbs').onclick = toggleThumbs;

// ---------- finestra dispositivo / impostazioni ----------
function setOpt(k, v) {
  if (k in GLOBAL_DEFAULTS) cfg.global[k] = v;
  else {
    const dev = curDevice(), o = cfg.over[dev];
    if (PRESETS[dev].opt[k] === v) delete o[k]; else o[k] = v;
  }
  saveCfg(); applyOpts();
}
function setDevice(dev) {
  cfg.device = dev; saveCfg(); applyOpts();
  toast(`Impostazioni per ${PRESETS[dev].label} applicate`);
}
// tema «Automatico»: segue il chiaro/scuro del sistema
const darkMQ = matchMedia('(prefers-color-scheme: dark)');
darkMQ.addEventListener && darkMQ.addEventListener('change', () => { if (S.opt.theme === 'auto') applyOpts(); });
function applyOpts() {
  S.opt = effective();
  const b = document.body.classList;
  const th = S.opt.theme === 'auto' ? (darkMQ.matches ? 'dark' : 'day') : S.opt.theme;
  ['dark', 'black', 'light', 'day'].forEach(t => b.toggle('theme-' + t, th === t));
  b.toggle('ui-large', S.opt.ui === 'large');
  b.toggle('tap-halves', S.opt.tap === 'halves');
  b.toggle('no-panels', !S.opt.panels);
  document.querySelector('meta[name=theme-color]').content = getComputedStyle(document.body).getPropertyValue('--bar').trim();
  setHint();
  if (S.src) {
    if (S.quality !== S.opt.quality) { S.quality = S.opt.quality; clearCache(); }
    if (S.cropOn !== !!S.opt.crop) { S.cropOn = !!S.opt.crop; S.crop.clear(); clearCache(); }
    S.panels.clear(); resetZoom();
    rebuildKeeping();
    if (!$('thumbs').hidden) markThumbs(false);
  } else updateUI();
  updateWake();
  if ($('dlg').open) fillDialog();
}
function setHint() {
  $('hint').innerHTML = $('hint2').innerHTML = S.opt.tap === 'halves'
    ? 'Trascina qui un PDF, CBZ o CBR. Sfoglia con un clic sulle metà della pagina, le frecce ← → o la rotellina. Doppio clic per lo zoom, ▣ Vignette (o V) per leggere una vignetta alla volta.'
    : 'Tocca i lati della pagina o fai swipe per sfogliare, il centro per mostrare le barre. Doppio tocco o due dita per lo zoom, ▣ Vignette per leggere una vignetta alla volta. Trascina la pagina in basso per tornare alla libreria; tieni premuta una copertina per le opzioni.';
}

function fillDialog() {
  const dev = curDevice();
  $('devices').replaceChildren(...Object.entries(PRESETS).map(([k, P]) => {
    const b = el('button', 'dev' + (cfg.device === k ? ' on' : '')); b.type = 'button';
    b.innerHTML = `<span class="ic">${P.icon}</span><b>${P.label}</b><span class="mut">${P.desc}</span>`
      + (k === SUGGESTED ? '<span class="tag">consigliato</span>' : '');
    b.onclick = () => {
      const first = document.body.classList.contains('first');
      setDevice(k);
      if (first) $('dlg').close();
    };
    return b;
  }));
  const ov = cfg.over[dev];
  document.querySelectorAll('#settings [data-k]').forEach(inp => {
    const k = inp.dataset.k, v = S.opt[k];
    if (inp.type === 'checkbox') inp.checked = !!v; else inp.value = String(v);
    inp.closest('.row').classList.toggle('ov', k in ov);
  });
  const n = Object.keys(ov).length;
  $('ovNote').textContent = n ? `${n} modific${n === 1 ? 'a' : 'he'} rispetto a «${PRESETS[dev].label}» (segnate con •)` : '';
  $('btnReset').disabled = !n;
}
function openSettings(first) {
  document.body.classList.toggle('first', !!first);
  $('dlgTitle').textContent = first ? 'Da dove stai leggendo?' : 'Impostazioni';
  $('dlgIntro').textContent = first
    ? 'Scegli il dispositivo: imposto io il modo migliore per leggere. Puoi cambiare tutto dopo da ⚙.'
    : 'Dispositivo: sceglilo per applicare le impostazioni adatte, poi ritocca quello che vuoi.';
  fillDialog();
  if (!$('dlg').open) $('dlg').showModal();
}
document.querySelectorAll('#settings [data-k]').forEach(inp => inp.addEventListener('change', () => {
  const k = inp.dataset.k;
  let v = inp.type === 'checkbox' ? inp.checked : inp.value;
  if (v === 'true' || v === 'false') v = v === 'true';
  setOpt(k, v);
}));
$('btnReset').onclick = () => { cfg.over[curDevice()] = {}; saveCfg(); applyOpts(); };
$('dlg').addEventListener('close', () => {
  if (!cfg.device) setDevice(SUGGESTED);   // chiusa senza scegliere: uso quello consigliato
  const wasFirst = document.body.classList.contains('first');
  document.body.classList.remove('first');
  if (wasFirst && !localStorage.getItem(GUIDE_KEY)) setTimeout(() => openGuide(), 250);
});

// ---------- pulsanti ----------
$('btnOpen').onclick = () => $('file').click();
// intestazione della libreria: la linea sotto compare quando scorri
$('home').addEventListener('scroll', () => $('homeHead').classList.toggle('scrolled', $('home').scrollTop > 4), { passive: true });
$('file').onchange = $('fileZip').onchange = e => { openMany([...e.target.files]); e.target.value = ''; };
$('fileDir').onchange = e => {
  const fs = [...e.target.files]; e.target.value = '';
  const books = fs.filter(f => Sources.isBookName(f.name) && !/(^|\/)(__MACOSX|\.)/.test(f.webkitRelativePath || f.name));
  if (!books.length) { toast(fs.length ? 'In questa cartella non trovo manga (PDF, CBZ, CBR, CB7)' : 'Cartella vuota'); return; }
  openMany(books, true);
};

// un file: lo apro. Più file, una cartella o uno ZIP pieno di manga: li importo tutti nella libreria.
async function openMany(files, bulk) {
  files = files.filter(Boolean);
  if (!files.length) return;
  const items = [];
  for (const f of files) {
    if (/\.zip$/i.test(f.name)) {
      let list = null;
      try { list = await Sources.zipBooks(f); } catch (e) { toast(`«${f.name}»: ${e.message}`); continue; }
      if (list) { items.push(...list); bulk = true; continue; }
    }
    items.push({ name: f.name, size: f.size, file: async () => f });
  }
  if (!items.length) return;
  if (items.length === 1 && !bulk) { await openFile(await items[0].file()); return; }
  await importBooks(items);
}

// ---------- importazione in massa (cartella, ZIP, tanti file) ----------
// Un file alla volta: lo leggo, lo salvo in IndexedDB e lo lascio andare, così anche 230 PDF o uno ZIP
// da 1 GB non riempiono la memoria del telefono. Le copertine si fanno dopo, leggendo dalla libreria.
const IMP = { on: false, stop: false };
const fmtMB = b => b >= 1e9 ? (b / 1e9).toFixed(1).replace('.', ',') + ' GB' : Math.max(1, Math.round(b / 1e6)) + ' MB';
async function importBooks(items) {
  if (IMP.on) { toast('Sto già importando: aspetta che finisca'); return; }
  items = items.filter(it => Sources.isBookName(it.name)).sort((a, b) => Series.cmp(a, b));
  let have = new Set();
  try { have = new Set((await Library.list()).map(x => x.id)); } catch {}
  const todo = items.filter(it => !have.has(`${it.name}|${it.size}`));
  const dup = items.length - todo.length;
  if (!todo.length) { toast(dup ? 'Sono già tutti nella libreria' : 'Non ho trovato manga da importare'); return; }
  const total = todo.reduce((n, it) => n + (it.size || 0), 0);
  if (navigator.storage) {
    try { await navigator.storage.persist(); } catch {}
    try {
      const est = await navigator.storage.estimate();
      if (est.quota && est.quota - est.usage < total * 1.05 &&
          !confirm(`Questi ${todo.length} manga occupano ${fmtMB(total)}, ma il browser ha solo ${fmtMB(est.quota - est.usage)} liberi. Provo lo stesso? Mi fermo quando lo spazio finisce.`)) return;
    } catch {}
  }
  IMP.on = true; IMP.stop = false;
  let wl = null;
  try { if (navigator.wakeLock) wl = await navigator.wakeLock.request('screen'); } catch {}
  const box = $('imp'); box.hidden = false; box.classList.remove('done');
  $('impStop').hidden = false;
  let ok = 0, bad = 0, done = 0, why = '', bytes = 0;
  const t0 = Date.now();
  for (const it of todo) {
    if (IMP.stop) break;
    $('impT').textContent = `Importo ${done + 1} di ${todo.length}`;
    $('impName').textContent = stripExt(it.name) + (total > 2e8 && bytes ? ` · ${fmtMB(bytes)} di ${fmtMB(total)}` : '');
    $('impBar').style.width = (100 * (total ? bytes / total : done / todo.length)).toFixed(1) + '%';
    try {
      const f = await it.file();
      const id = Library.idOf(f);
      await Library.put({ id, name: f.name, size: f.size, blob: f, added: t0 + done, opened: 0, pages: 0, thumb: null });
      libThumb(id);
      ok++;
    } catch (e) {
      console.warn(e); bad++;
      if (e && (e.name === 'QuotaExceededError' || /quota/i.test(e.message || ''))) { why = 'spazio finito'; break; }
    }
    done++; bytes += it.size || 0;
    if (done % 8 === 0) renderLibrarySoon();
  }
  try { if (wl) wl.release(); } catch {}
  IMP.on = false;
  $('impBar').style.width = '100%';
  $('impStop').hidden = true;
  box.classList.add('done');
  $('impT').textContent = ok ? `${ok} ${ok === 1 ? 'manga aggiunto' : 'manga aggiunti'}` : 'Nessun manga aggiunto';
  $('impName').textContent = [
    dup && `${dup} già presenti`, bad && `${bad} non riusciti${why ? ' (' + why + ')' : ''}`,
    IMP.stop && `fermato: ne mancano ${todo.length - done}`, ok && 'le copertine arrivano tra poco',
  ].filter(Boolean).join(' · ');
  setTimeout(() => { if (!IMP.on) box.hidden = true; }, 6000);
  libView = null; libQuery = ''; $('libSearch').value = '';
  if (S.src) toast($('impT').textContent + ': li trovi nella libreria'); else renderLibrary();
}
$('impStop').onclick = () => { IMP.stop = true; $('impT').textContent = 'Mi fermo dopo questo file…'; };

// menu «Aggiungi»: file, cartella, ZIP
const canDir = 'webkitdirectory' in document.createElement('input');
document.querySelectorAll('.add-dir').forEach(b => b.hidden = !canDir);
function addMenu(open) {
  const m = $('addMenu');
  m.hidden = open === undefined ? !m.hidden : !open;
  $('btnAdd').setAttribute('aria-expanded', String(!m.hidden));
}
$('btnAdd').onclick = e => { e.stopPropagation(); addMenu(); };
document.querySelectorAll('[data-add]').forEach(b => b.addEventListener('click', () => {
  addMenu(false);
  $({ file: 'file', dir: 'fileDir', zip: 'fileZip' }[b.dataset.add]).click();
}));
document.addEventListener('pointerdown', e => { if (!$('addMenu').hidden && !e.target.closest('#addMenu, #btnAdd')) addMenu(false); });
document.addEventListener('keydown', e => { if (e.key === 'Escape' && !$('addMenu').hidden) addMenu(false); });

// file condivisi da un'altra app (es. Telegram → Condividi → Manga), passati dal service worker
async function takeShared() {
  if (!/[?&]shared=/.test(location.search) || !('caches' in window)) return;
  history.replaceState(null, '', location.pathname);
  try {
    const c = await caches.open('manga-share'), keys = await c.keys(), files = [];
    for (const k of keys) {
      const r = await c.match(k);
      const name = decodeURIComponent(r.headers.get('x-name') || 'condiviso');
      files.push(new File([await r.blob()], name, { type: r.headers.get('content-type') || '' }));
      await c.delete(k);
    }
    if (files.length) openMany(files); else toast('Non ho ricevuto nessun file');
  } catch (e) { console.warn(e); toast('Non riesco a leggere il file condiviso'); }
}
$('btnLib').onclick = closeBook;
$('btnSettings').onclick = $('btnDevice').onclick = $('btnHomeSettings').onclick = () => openSettings(false);
$('btnFull').onclick = $('btnHomeFull').onclick = toggleFull;
if (!document.fullscreenEnabled) { $('btnFull').classList.add('nofs'); $('btnHomeFull').classList.add('nofs'); }
$('btnHide').onclick = $('btnShow').onclick = toggleBars;
$('btnZoom').onclick = () => { smoothZoom(); resetZoom(); };
$('btnPanels').onclick = togglePanels;
$('btnFirst').onclick = () => goTo(0);
$('btnLast').onclick = () => goTo(S.spreads.length - 1);
$('slider').oninput = e => { if (!S.anim) { S.cur = +e.target.value; show(); } };
// i pulsanti non devono tenere il focus, se no rubano le frecce e lo spazio
document.querySelectorAll('#bar button, #bottom button').forEach(x => x.addEventListener('focus', () => x.blur()));

document.addEventListener('dragover', e => { e.preventDefault(); document.body.classList.add('dragging'); });
document.addEventListener('dragleave', e => { if (!e.relatedTarget) document.body.classList.remove('dragging'); });
document.addEventListener('drop', e => {
  e.preventDefault(); document.body.classList.remove('dragging');
  const fs = [...e.dataTransfer.files].filter(f => Sources.isBookName(f.name) || f.type === 'application/pdf');
  if (fs.length) openMany(fs);
});

// PWA installata: "Apri con…" un PDF dal sistema (Chrome/Edge su computer)
if ('launchQueue' in window) {
  launchQueue.setConsumer(async p => {
    if (p.files && p.files.length) openMany(await Promise.all(p.files.map(h => h.getFile())));
  });
}
// versione dell'app (la stessa di sw.js): si vede in fondo alla home e nelle impostazioni
const APP_VERSION = 'v11';
document.querySelectorAll('.appver').forEach(x => x.textContent = 'Versione ' + APP_VERSION);
if ('serviceWorker' in navigator && location.protocol !== 'file:') {
  // quando arriva una versione nuova: se non stai leggendo ricarico subito, se no te lo dico
  const hadController = !!navigator.serviceWorker.controller;
  let reloaded = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!hadController || reloaded) return;
    if (!S.src) { reloaded = true; location.reload(); }
    else { window.__swNew = true; toast('È pronta una versione nuova dell\'app: si attiva quando torni alla libreria'); }
  });
  window.addEventListener('load', () => navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' })
    .then(r => { r.update().catch(() => {}); document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') r.update().catch(() => {}); }); })
    .catch(e => console.warn(e)));
}

// ---------- opzioni di un manga, di una serie o di una cartella (pressione lunga / clic destro) ----------
const ico = n => `<svg class="ic"><use href="#i-${n}"/></svg>`;
function optItem(icon, label, fn, cls) {
  const b = el('button', 'opt' + (cls ? ' ' + cls : '')); b.type = 'button';
  b.innerHTML = ico(icon) + '<span></span>'; b.lastChild.textContent = label;
  b.onclick = async () => { const keep = await fn(); if (keep !== true) { $('optDlg').close(); renderLibrary(); } };
  return b;
}
function optHead(title, sub, thumb, mosaicItems) {
  $('optName').textContent = title; $('optSub').textContent = sub;
  const c = $('optCov'); c.replaceChildren(); c.style.backgroundImage = '';
  if (mosaicItems) c.append(mosaic(mosaicItems)); else if (thumb) c.style.backgroundImage = `url("${thumb}")`;
}
const seriesIds = key => libCache.filter(it => !isFolder(it) && !it.folder && Series.parse(it.name).key === key).sort(Series.cmp);
async function setRead(items, done) {
  for (const it of items) {
    await Library.patch(it.id, { done });
    if (!done) localStorage.removeItem('mr.pos.' + it.id);
  }
}
async function removeBooks(items) {
  for (const it of items) { await Library.remove(it.id); localStorage.removeItem('mr.pos.' + it.id); localStorage.removeItem('mr.bm.' + it.id); }
}
// elenco delle cartelle dove spostare uno o più volumi
function optMoveList(ids, curFolder) {
  const list = $('optList'), folders = libCache.filter(isFolder).sort((a, b) => a.name.localeCompare(b.name));
  const back = optItem('back', 'Indietro', () => { openOptions(optLast); return true; }, 'sub');
  const rows = folders.filter(f => f.id !== curFolder).map(f => optItem('folder', f.name, async () => {
    for (const id of ids) await moveTo(id, f.id);
    toast(`Spostato in «${f.name}»`);
  }));
  const nf = optItem('folder-plus', 'Nuova cartella…', async () => {
    const first = libCache.find(x => x.id === ids[0]);
    const name = prompt('Nome della nuova cartella:', first ? Series.parse(first.name).series : 'Nuova cartella');
    if (name === null) return true;
    const fid = await newFolder(name.trim() || 'Nuova cartella');
    for (const id of ids) await moveTo(id, fid);
    toast(`Cartella «${name.trim() || 'Nuova cartella'}» creata`);
  });
  list.replaceChildren(back, ...rows, nf);
  if (curFolder) list.append(optItem('undo', 'Togli dalla cartella', async () => { for (const id of ids) await moveTo(id, null); toast('Tolto dalla cartella'); }));
}
let optLast = null;
function openOptions(card) {
  optLast = card;
  const kind = card.dataset.kind, list = $('optList'), rows = [];
  if (kind === 'book') {
    const it = libCache.find(x => x.id === card.dataset.id); if (!it) return;
    const pg = progressOf(it), inFolder = it.folder && it.folder !== true ? it.folder : null;
    optHead(stripExt(it.name), [pg.text, it.size ? fmtMB(it.size) : '', it.pages ? it.pages + ' pagine' : ''].filter(Boolean).join(' · '), it.thumb);
    rows.push(optItem('book', pg.started && !pg.done ? `Continua (pag. ${pg.pos + 1})` : 'Leggi', () => { $('optDlg').close(); openFromLibrary(it.id); return true; }));
    rows.push(pg.done ? optItem('undo', 'Segna come da leggere', () => setRead([it], false))
                      : optItem('check', 'Segna come letto', () => setRead([it], true)));
    rows.push(optItem('edit', 'Rinomina', async () => {
      const ext = (it.name.match(/\.[^.]+$/) || [''])[0];
      const name = prompt('Nuovo nome:', stripExt(it.name));
      if (name === null || !name.trim()) return true;
      await Library.patch(it.id, { name: name.trim() + ext });
    }));
    rows.push(optItem('folder', inFolder ? 'Sposta in un\'altra cartella' : 'Metti in una cartella', () => { optMoveList([it.id], inFolder); return true; }));
    rows.push(optItem('trash', 'Togli dalla libreria', async () => {
      if (!confirm(`Togliere «${stripExt(it.name)}» dalla libreria?`)) return true;
      await removeBooks([it]); toast('Tolto dalla libreria');
    }, 'danger'));
  } else if (kind === 'series') {
    const items = seriesIds(card.dataset.key); if (!items.length) return;
    const allDone = items.every(x => progressOf(x).done), title = card.title;
    optHead(title, `${items.length} volumi · ${items.filter(x => progressOf(x).done).length} letti`, null, items);
    rows.push(optItem('book', 'Apri la serie', () => { $('optDlg').close(); libView = { type: 'series', key: card.dataset.key }; renderLibrary(); $('home').scrollTop = 0; return true; }));
    rows.push(allDone ? optItem('undo', 'Segna tutti come da leggere', () => setRead(items, false))
                      : optItem('check', 'Segna tutti come letti', () => setRead(items, true)));
    rows.push(optItem('folder', 'Metti in una cartella', () => { optMoveList(items.map(x => x.id), null); return true; }));
    rows.push(optItem('trash', 'Togli tutta la serie', async () => {
      if (!confirm(`Togliere tutti i ${items.length} volumi di «${title}» dalla libreria?`)) return true;
      await removeBooks(items); toast('Serie tolta dalla libreria');
    }, 'danger'));
  } else if (kind === 'folder') {
    const f = libCache.find(x => x.id === card.dataset.id); if (!f) return;
    const items = folderItems(f, libCache);
    optHead(f.name, `Cartella · ${items.length} ${items.length === 1 ? 'capitolo' : 'capitoli'}`, null, items);
    rows.push(optItem('folder', 'Apri la cartella', () => { $('optDlg').close(); libView = { type: 'folder', id: f.id }; renderLibrary(); $('home').scrollTop = 0; return true; }));
    if (items.length) rows.push(optItem('play', 'Leggi tutto di fila', () => { $('optDlg').close(); openFolderAll(f); return true; }));
    if (items.length) rows.push(items.every(x => progressOf(x).done) ? optItem('undo', 'Segna tutti come da leggere', () => setRead(items, false))
                                                                      : optItem('check', 'Segna tutti come letti', () => setRead(items, true)));
    rows.push(optItem('edit', 'Rinomina', async () => {
      const name = prompt('Nuovo nome della cartella:', f.name);
      if (name === null || !name.trim()) return true;
      await Library.patch(f.id, { name: name.trim() });
    }));
    rows.push(optItem('trash', 'Elimina la cartella', async () => {
      if (!confirm(`Eliminare la cartella «${f.name}»? I capitoli restano nella libreria.`)) return true;
      for (const it of items) await Library.patch(it.id, { folder: null });
      await Library.remove(f.id); localStorage.removeItem('mr.pos.' + f.id); localStorage.removeItem('mr.bm.' + f.id);
    }, 'danger'));
  }
  list.replaceChildren(...rows);
  if (!$('optDlg').open) $('optDlg').showModal();
}
$('optDlg').addEventListener('click', e => { if (e.target === $('optDlg')) $('optDlg').close(); });   // tocco fuori chiude

// ---------- mini guida ai gesti: al primo avvio, poi da Impostazioni → Guida ai gesti ----------
const GUIDE_KEY = 'mr.guide';
const touchy = () => matchMedia('(pointer: coarse)').matches || navigator.maxTouchPoints > 0;
function guideSlides() {
  const t = touchy(), rtl = S.opt.rtl !== false;
  const fwd = rtl ? 'sinistro' : 'destro', back = rtl ? 'destro' : 'sinistro';
  return [
    { art: 'flip', h: rtl ? 'Si legge da destra a sinistra' : 'Si sfoglia come un libro',
      p: t ? `Tocca il lato ${fwd} della pagina per andare avanti e il ${back} per tornare indietro, oppure fai swipe.`
           : `Clicca sul lato ${fwd} per andare avanti e sul ${back} per tornare indietro. Vanno bene anche le frecce ← → e la rotellina.` },
    { art: 'bars', h: 'Le barre quando servono',
      p: t ? 'Tocca il centro della pagina per mostrare o nascondere le barre: lì ci sono miniature, segnalibri, luminosità e impostazioni.'
           : 'Clicca al centro della pagina (o premi H) per mostrare o nascondere le barre con miniature, segnalibri e impostazioni.' },
    { art: 'zoom', h: 'Zoom',
      p: t ? 'Doppio tocco per ingrandire, due dita per regolare, un dito per spostarti. Un altro doppio tocco torna alla pagina intera.'
           : 'Doppio clic per ingrandire, Ctrl + rotellina per regolare, trascina per spostarti.' },
    { art: 'panels', h: '▣ Una vignetta alla volta',
      p: 'Il pulsante Vignette ingrandisce le vignette una per una, nell\'ordine giusto. Tocca i lati o fai swipe per passare alla prossima.' },
    { art: 'close', h: 'Chiudi con uno swipe',
      p: t ? 'Trascina la pagina verso il basso per tornare alla libreria.' : 'Torna alla libreria con il pulsante ‹ Libreria o il tasto L.' },
    { art: 'lib', h: 'La tua libreria',
      p: t ? 'Tieni premuta una copertina per le opzioni: segna come letto, rinomina, sposta. Tienila premuta e trascinala su un\'altra per fare una cartella.'
           : 'Clic destro su una copertina per le opzioni; trascinala su un\'altra per fare una cartella. Con ＋ Aggiungi importi anche una cartella intera o uno ZIP.' },
  ];
}
const GUIDE_ART = {
  flip: '<div class="ph"><i class="zone l"></i><i class="zone r"></i><b class="arr l">‹</b><b class="arr r">›</b><i class="gp"></i></div>',
  bars: '<div class="ph bars"><i class="tb"></i><i class="gp"></i><i class="zone c"></i><i class="tb b"></i><span class="dot tap"></span></div>',
  zoom: '<div class="ph"><i class="gp big"></i><span class="dot p1"></span><span class="dot p2"></span></div>',
  panels: '<div class="ph"><i class="gp"><u class="pn a"></u><u class="pn b"></u><u class="pn c"></u></i><em>▣</em></div>',
  close: '<div class="ph"><i class="gp down"></i><span class="dot drag"></span><b class="arr d">↓</b></div>',
  lib: '<div class="ph lib"><i></i><i class="hold"></i><i></i><i></i><i></i><i></i><span class="dot hold"></span></div>',
};
let gI = 0, gList = [];
function guideShow() {
  const sl = gList[gI];
  $('gArt').className = 'g-art a-' + sl.art; $('gArt').innerHTML = GUIDE_ART[sl.art];
  $('gT').textContent = sl.h; $('gP').textContent = sl.p;
  $('gDots').replaceChildren(...gList.map((_, k) => { const d = el('i'); d.classList.toggle('on', k === gI); d.onclick = () => { gI = k; guideShow(); }; return d; }));
  $('gNext').textContent = gI === gList.length - 1 ? 'Inizia a leggere' : 'Avanti';
  $('gSkip').style.visibility = gI === gList.length - 1 ? 'hidden' : '';
}
function openGuide() {
  if ($('dlg').open) return;
  gList = guideSlides(); gI = 0; guideShow(); $('guide').hidden = false;
}
function closeGuide() { $('guide').hidden = true; localStorage.setItem(GUIDE_KEY, '1'); }
$('gNext').onclick = () => { if (gI < gList.length - 1) { gI++; guideShow(); } else closeGuide(); };
$('gSkip').onclick = closeGuide;
$('guide').addEventListener('keydown', e => { if (e.key === 'Escape') closeGuide(); });
(() => {   // swipe tra le schede della guida
  let x0 = null;
  $('guide').addEventListener('pointerdown', e => { x0 = e.clientX; });
  $('guide').addEventListener('pointerup', e => {
    if (x0 === null) return; const dx = e.clientX - x0; x0 = null;
    if (Math.abs(dx) < 50) return;
    gI = Math.max(0, Math.min(gList.length - 1, gI + (dx < 0 ? 1 : -1))); guideShow();
  });
})();
$('btnGuide').onclick = () => { $('dlg').close(); setTimeout(openGuide, 50); };

// ---------- invito a installare l'app sulla schermata Home ----------
// Su iPhone/iPad non esiste un pulsante "installa": spiego Condividi → Aggiungi alla schermata Home.
// Su Android (e Chrome/Edge su computer) uso beforeinstallprompt per installare con un tocco;
// se il browser non lo offre spiego il menu ⋮. Non compare se l'app è già aperta dalla Home.
const INST = 'mr.inst';   // 'never' = non mostrare più, numero = nascosto fino a quella data
const UA = navigator.userAgent;
const isIOS = /iPhone|iPad|iPod/.test(UA) || (/Macintosh/.test(UA) && navigator.maxTouchPoints > 1);
const isAndroid = /Android/.test(UA);
const isStandalone = () => navigator.standalone === true ||
  matchMedia('(display-mode: standalone)').matches || matchMedia('(display-mode: minimal-ui)').matches;
let instEvt = null;
function instMode() {
  if (isStandalone()) return null;
  if (instEvt) return 'prompt';
  if (isIOS) return 'ios';
  if (isAndroid) return 'menu';
  return null;   // computer senza installazione con un clic: niente invito
}
function showInstall(force) {
  const m = instMode(), v = localStorage.getItem(INST);
  $('instRow').hidden = !m;
  const hide = !m || (!force && (v === 'never' || v === 'installed' || (v && Date.now() < +v)));
  $('install').hidden = hide;
  if (hide) return;
  $('instIOS').hidden = $('instNote').hidden = m !== 'ios'; $('instMenu').hidden = m !== 'menu'; $('instGo').hidden = m !== 'prompt';
  if (m === 'ios' && /CriOS|FxiOS|EdgiOS/.test(UA)) {   // Chrome/Firefox/Edge su iPhone: Condividi è vicino all'indirizzo
    $('instIOS').querySelector('li span').innerHTML = 'Tocca <b>Condividi</b> accanto alla barra degli indirizzi<small>Se non lo vedi, cercalo nel menu del browser</small>';
    $('instNote').hidden = true;
  }
  $('instSub').textContent = m === 'prompt'
    ? "Si apre come un'app: a tutto schermo, senza le barre del browser, e funziona anche offline."
    : "Così si apre come un'app: a tutto schermo, senza le barre del browser, e funziona anche offline.";
}
function snoozeInstall(v) { localStorage.setItem(INST, String(v)); $('install').hidden = true; }
async function promptInstall() {
  const e = instEvt; if (!e) return;
  instEvt = null;
  e.prompt();
  const r = await e.userChoice.catch(() => ({}));
  if (r.outcome === 'accepted') snoozeInstall('installed');
  else snoozeInstall(Date.now() + 7 * 864e5);
}
window.addEventListener('beforeinstallprompt', e => { e.preventDefault(); instEvt = e; showInstall(); });
window.addEventListener('appinstalled', () => {
  instEvt = null; snoozeInstall('installed'); $('instRow').hidden = true;
  toast("App installata: la trovi nella schermata Home");
});
matchMedia('(display-mode: standalone)').addEventListener?.('change', () => showInstall());
$('instGo').onclick = promptInstall;
$('instX').onclick = () => { snoozeInstall('never'); toast("Va bene. Se cambi idea: Impostazioni → Installa l'app"); };
$('instLater').onclick = () => snoozeInstall(Date.now() + 7 * 864e5);
$('btnInstHow').onclick = async () => {
  if (instEvt) return promptInstall();
  $('dlg').close();
  if (S.src) await closeBook();
  showInstall(true); $('home').scrollTop = 0;
};

// ---------- niente zoom del browser fuori dal lettore ----------
// Safari su iPhone/iPad ignora user-scalable=no: blocco i suoi gesti di zoom (gesturestart) e il pinch a due dita.
// Il lettore ha il suo zoom (pointer events sullo stage) e non ne risente.
const inReader = t => !!S.src && !!t && !!t.closest && !!t.closest('#stage') && !t.closest('#home, #endCard, #filterPop');
['gesturestart', 'gesturechange', 'gestureend'].forEach(n => document.addEventListener(n, e => e.preventDefault(), { passive: false }));
document.addEventListener('touchmove', e => { if (e.touches.length > 1 && !inReader(e.target)) e.preventDefault(); }, { passive: false });
document.addEventListener('dblclick', e => { if (!inReader(e.target)) e.preventDefault(); }, { passive: false });

// ---------- avvio ----------
showInstall();
if (cfg.device && !localStorage.getItem(GUIDE_KEY)) setTimeout(() => openGuide(), 400);   // anche a chi usava già l'app
document.body.classList.add('home');
applyOpts();
renderLibrary();
if (!cfg.device) openSettings(true);
takeShared();
// ---------- segnalibri e note (per volume, in localStorage mr.bm.<id>) ----------
const bmKey = () => 'mr.bm.' + S.id;
function bmGet() { try { return JSON.parse(localStorage.getItem(bmKey())) || []; } catch { return []; } }
function bmSet(list) {
  if (list.length) localStorage.setItem(bmKey(), JSON.stringify(list)); else localStorage.removeItem(bmKey());
  markBm();
}
// il punto in cui sei: la vignetta ingrandita, altrimenti la pagina
function bmHere() {
  const it = PM.on && PM.list[PM.i];
  if (it && !it.whole) return { p: it.p, r: it.r, n: PM.list.filter((x, k) => k <= PM.i && x.p === it.p).length };
  return { p: S.spreads[S.cur][0] };
}
const bmSame = (a, b) => a.p === b.p && !a.r === !b.r &&
  (!a.r || (Math.abs(a.r.x - b.r.x) < 0.02 && Math.abs(a.r.y - b.r.y) < 0.02));
const bmLabel = b => `Pagina ${b.p + 1}` + (b.r ? `, vignetta ${b.n || ''}`.trimEnd() : '');
function bmFind(list, here) {
  const sp = S.spreads[S.cur] || [];
  let i = list.findIndex(b => bmSame(b, here));
  if (i < 0 && !here.r) i = list.findIndex(b => !b.r && sp.includes(b.p));
  return i;
}
function markBm() {
  if (!S.src) return;
  const list = bmGet(), sp = S.spreads[S.cur] || [];
  $('btnMark').classList.toggle('on', list.some(b => sp.includes(b.p)));
  const box = $('thumbsIn');
  if (box.children.length) {
    const pages = new Set(list.map(b => b.p));
    [...box.children].forEach((b, p) => b.classList.toggle('bm', pages.has(p)));
  }
}
let bmCur = null;
function openBookmarks() {
  if (!S.src) return;
  const list = bmGet(), here = bmHere(), i = bmFind(list, here);
  bmCur = i >= 0 ? list[i] : here;
  $('bmWhere').textContent = bmLabel(bmCur);
  $('bmNote').value = i >= 0 ? list[i].note || '' : '';
  $('btnBmSave').textContent = i >= 0 ? 'Aggiorna la nota' : 'Salva segnalibro';
  $('btnBmDel').hidden = i < 0;
  renderBmList();
  $('bmDlg').showModal();
}
function renderBmList() {
  const list = bmGet().sort((a, b) => a.p - b.p || (a.r && b.r ? a.r.y - b.r.y : 0));
  const src = S.src, gen = S.gen;
  $('bmList').replaceChildren(...list.map(b => {
    const row = el('div', 'bm-item'), im = el('img'), t = el('div', 't'), h = el('b'), nt = el('span');
    h.textContent = bmLabel(b); nt.textContent = b.note || '';
    if (thumbUrls.has(b.p)) im.src = thumbUrls.get(b.p);
    else src.canvas(b.p, 128).then(cv => { if (gen === S.gen) im.src = cv.toDataURL('image/jpeg', 0.7); cv.width = cv.height = 0; }).catch(() => {});
    t.append(h, nt); row.append(im, t);
    row.onclick = () => { $('bmDlg').close(); jumpToBm(b); };
    return row;
  }));
}
async function jumpToBm(b) {
  const si = spreadOf(b.p); if (si < 0) return;
  hideEnd();
  if (si !== S.cur) { await ensureSpread(si); S.cur = si; show(); } else resetZoom();
  if (b.r) await enterPanels(b);
}
$('btnBmSave').onclick = () => {
  const list = bmGet(), note = $('bmNote').value.trim();
  const i = list.findIndex(b => bmSame(b, bmCur));
  const rec = Object.assign({}, bmCur, { note, t: Date.now() });
  if (i >= 0) list[i] = rec; else list.push(rec);
  bmSet(list); $('bmDlg').close();
  toast(i >= 0 ? 'Nota aggiornata' : 'Segnalibro salvato');
};
$('btnBmDel').onclick = () => {
  bmSet(bmGet().filter(b => !bmSame(b, bmCur))); $('bmDlg').close(); toast('Segnalibro tolto');
};
$('btnMark').onclick = openBookmarks;

// ---------- filtri di lettura: luminosità, luce calda, colori invertiti (valgono ovunque) ----------
const FKEY = 'mr.filt', FDEF = { bri: 100, warm: 0, inv: false };
let filt = (() => { try { return Object.assign({}, FDEF, JSON.parse(localStorage.getItem(FKEY))); } catch { return Object.assign({}, FDEF); } })();
function applyFilter() {
  const f = [];
  if (filt.inv) f.push('invert(1) hue-rotate(180deg)');
  if (filt.bri !== 100) f.push(`brightness(${filt.bri / 100})`);
  book.style.filter = f.join(' ');
  $('warm').style.opacity = (filt.warm / 100 * 0.5).toFixed(3);
  $('f-bri').value = filt.bri; $('f-briV').textContent = filt.bri + '%';
  $('f-warm').value = filt.warm; $('f-warmV').textContent = filt.warm + '%';
  $('f-inv').checked = filt.inv;
  $('btnFilter').classList.toggle('on', filt.bri !== 100 || filt.warm !== 0 || filt.inv);
  localStorage.setItem(FKEY, JSON.stringify(filt));
}
$('f-bri').oninput = e => { filt.bri = +e.target.value; applyFilter(); };
$('f-warm').oninput = e => { filt.warm = +e.target.value; applyFilter(); };
$('f-inv').onchange = e => { filt.inv = e.target.checked; applyFilter(); };
$('btnFilterReset').onclick = () => { filt = Object.assign({}, FDEF); applyFilter(); };
function closeFilter() { $('filterPop').hidden = true; }
function toggleFilter() { if (S.src) $('filterPop').hidden = !$('filterPop').hidden; }
$('btnFilter').onclick = toggleFilter;
$('btnFilterOk').onclick = closeFilter;
applyFilter();

$('endCard').addEventListener('click', e => { if (e.target === $('endCard')) hideEnd(); });
