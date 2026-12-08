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
  pdf: null, id: '', name: '', gen: 0, sizes: [], ratio: 0.7, spreads: [], cur: 0, anim: false, dbl: false,
  opt: effective(), quality: null,
};
const cache = new Map();   // indice pagina (0-based) -> URL immagine
const pending = new Map();
let queue = Promise.resolve();
const SPEED = { fast: 0.6, normal: 1, slow: 1.5 };
const QMAX = { low: 1400, medium: 2200, high: 3200 };

// ---------- pdf.js ----------
// pdf.js 3.11.174 è incluso nell'app (cartella vendor), così funziona anche offline
pdfjsLib.GlobalWorkerOptions.workerSrc = 'vendor/pdf.worker.min.js';

async function openFile(file) {
  if (!file) return;
  if (!/\.pdf$/i.test(file.name || '') && file.type !== 'application/pdf') { toast('Questo non è un PDF'); return; }
  loading(true);
  try {
    const id = Library.idOf(file);
    if (S.opt.keep) storeInLibrary(id, file);
    const data = new Uint8Array(await file.arrayBuffer());
    if (S.pdf) S.pdf.destroy();
    clearCache();
    const gen = ++S.gen;
    const pdf = await pdfjsLib.getDocument({ data }).promise;
    const sizes = [];
    for (let i = 1; i <= pdf.numPages; i++) {
      const v = (await pdf.getPage(i)).getViewport({ scale: 1 });
      sizes.push({ w: v.width, h: v.height });
    }
    if (gen !== S.gen) return;
    Object.assign(S, { pdf, id, name: file.name, sizes, cur: 0, quality: S.opt.quality });
    const r = sizes.map(s => s.w / s.h).filter(x => x <= 1.05).sort((a, b) => a - b);
    S.ratio = r.length ? r[r.length >> 1] : 0.7;
    document.body.classList.remove('home');
    if (S.opt.hideBars) document.body.classList.add('immersive');
    buildSpreads();
    const saved = +localStorage.getItem('mr.pos.' + id);
    S.cur = Math.max(0, spreadOf(saved || 0));
    $('title').textContent = file.name.replace(/\.pdf$/i, '');
    document.title = $('title').textContent + ' — Lettore Manga';
    await ensureSpread(S.cur);
    show();
    updateWake();
    if (S.opt.keep) afterOpen(id, gen);
  } catch (e) {
    console.error(e);
    toast('Non riesco ad aprire il PDF: ' + e.message);
  } finally { loading(false); }
}

async function storeInLibrary(id, file) {
  try {
    const old = await Library.get(id);
    if (old) await Library.patch(id, { opened: Date.now() });
    else {
      await Library.put({ id, name: file.name, size: file.size, blob: file, added: Date.now(), opened: Date.now(), pages: 0, thumb: null });
      if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
    }
  } catch (e) {
    console.warn(e);
    toast('Non c\'è spazio per salvarlo nella libreria: lo leggo comunque');
  }
}
async function afterOpen(id, gen) {
  try {
    const rec = await Library.get(id); if (!rec || gen !== S.gen) return;
    const fields = { pages: S.sizes.length };
    if (!rec.thumb) {
      const page = await S.pdf.getPage(1);
      const vp = page.getViewport({ scale: 360 / page.getViewport({ scale: 1 }).height });
      const cv = document.createElement('canvas');
      cv.width = Math.ceil(vp.width); cv.height = Math.ceil(vp.height);
      await page.render({ canvasContext: cv.getContext('2d'), viewport: vp }).promise;
      fields.thumb = cv.toDataURL('image/jpeg', 0.8);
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

function renderPage(p) {
  if (cache.has(p)) return Promise.resolve(cache.get(p));
  if (pending.has(p)) return pending.get(p);
  const gen = S.gen, pdf = S.pdf;
  const pr = queue.then(async () => {
    if (gen !== S.gen) return null;
    const page = await pdf.getPage(p + 1);
    const scale = renderTarget() / page.getViewport({ scale: 1 }).height;
    const vp = page.getViewport({ scale });
    const cv = document.createElement('canvas');
    cv.width = Math.ceil(vp.width); cv.height = Math.ceil(vp.height);
    await page.render({ canvasContext: cv.getContext('2d'), viewport: vp }).promise;
    const blob = await new Promise(r => cv.toBlob(r, 'image/jpeg', 0.9));
    // se il browser non dà il Blob (succede con poca memoria) si ripiega su un data URL
    const url = blob ? URL.createObjectURL(blob) : cv.toDataURL('image/jpeg', 0.9);
    cv.width = cv.height = 0;
    page.cleanup();
    if (gen !== S.gen) { revoke(url); return null; }
    cache.set(p, url); pending.delete(p);
    document.querySelectorAll(`img.pg[data-page="${p}"]`).forEach(im => im.src = url);
    return url;
  });
  queue = pr.catch(() => {});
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
  if (!S.pdf) return;
  const W = stage.clientWidth - 8, H = stage.clientHeight - 8;
  let aspect;
  if (S.dbl) aspect = 2 * S.ratio;
  else { const s = S.sizes[S.spreads[S.cur][0]]; aspect = s.w / s.h; }
  let h = H, w = h * aspect;
  if (w > W) { w = W; h = w / aspect; }
  book.style.width = w + 'px'; book.style.height = h + 'px';
  clampZoom(); applyZoom();
}

function show() {
  resetZoom();
  layout();
  fx.replaceChildren();
  book.classList.remove('clip');
  base.replaceChildren(makeView(S.cur));
  updateUI();
  ensureAround();
  localStorage.setItem('mr.pos.' + S.id, S.spreads[S.cur][0]);
}

function updateUI() {
  const P = PRESETS[curDevice()];
  $('btnDevice').innerHTML = `${P.icon} <span class="txt">${P.label}</span>`;
  const sl = $('slider');
  sl.dir = S.opt.rtl ? 'rtl' : 'ltr';
  $('btnFirst').textContent = S.opt.rtl ? '⏭' : '⏮';
  $('btnLast').textContent = S.opt.rtl ? '⏮' : '⏭';
  $('bottom').style.flexDirection = S.opt.rtl ? 'row-reverse' : 'row';
  if (!S.pdf) return;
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
  if (!S.pdf || S.anim || t === S.cur || t < 0 || t >= S.spreads.length) return;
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
}
const go = d => goTo(S.cur + d);
const goSide = side => go((side === 'left') === S.opt.rtl ? 1 : -1); // lato toccato -> avanti/indietro

// ---------- zoom ----------
const Z = { s: 1, x: 0, y: 0 };
function applyZoom() {
  book.style.transform = Z.s === 1 ? '' : `translate(${Z.x}px,${Z.y}px) scale(${Z.s})`;
  $('btnZoom').style.display = Z.s > 1 ? 'inline-flex' : 'none';
}
function resetZoom() { Z.s = 1; Z.x = Z.y = 0; applyZoom(); }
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

// ---------- tocchi, clic, rotellina ----------
const pts = new Map();
let g = null;   // gesto in corso
const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
const mid = (a, b) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });

stage.addEventListener('pointerdown', e => {
  if (!S.pdf || e.target.closest('button, #home')) return;
  if (e.pointerType === 'mouse' && e.button !== 0) return;
  try { stage.setPointerCapture(e.pointerId); } catch {}
  pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
  if (pts.size === 1) g = { type: 'one', sx: e.clientX, sy: e.clientY, x0: Z.x, y0: Z.y, multi: false };
  else if (pts.size === 2 && !S.anim) {
    const [a, b] = [...pts.values()];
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
  } else if (g.type === 'one' && Z.s > 1) {
    Z.x = g.x0 + e.clientX - g.sx; Z.y = g.y0 + e.clientY - g.sy;
    clampZoom(); applyZoom();
  }
});
function pointerEnd(e) {
  if (!pts.has(e.pointerId)) return;
  pts.delete(e.pointerId);
  if (!g) return;
  if (g.type === 'pinch') {
    if (pts.size === 1) {      // resta un dito: continua come trascinamento
      const p = [...pts.values()][0];
      g = { type: 'one', sx: p.x, sy: p.y, x0: Z.x, y0: Z.y, multi: true };
    } else if (pts.size === 0) { if (Z.s < 1.08) resetZoom(); g = null; }
    return;
  }
  if (pts.size > 0) return;
  const done = g; g = null;
  if (done.multi || e.type === 'pointercancel') return;
  const dx = e.clientX - done.sx, dy = e.clientY - done.sy;
  if (Z.s > 1) return;
  if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy)) {        // swipe: il dito trascina la pagina
    goSide(dx > 0 ? 'left' : 'right');
  } else if (Math.abs(dx) < 12 && Math.abs(dy) < 12) {
    const r = stage.getBoundingClientRect(), rel = (e.clientX - r.left) / r.width;
    if (S.opt.tap === 'halves') goSide(rel < .5 ? 'left' : 'right');
    else if (rel < 1 / 3) goSide('left');
    else if (rel > 2 / 3) goSide('right');
    else toggleBars();
  }
}
stage.addEventListener('pointerup', pointerEnd);
stage.addEventListener('pointercancel', pointerEnd);
stage.addEventListener('wheel', e => {
  if (!S.pdf) return;
  e.preventDefault();
  if (e.ctrlKey) { zoomAt(Z.s * Math.exp(-e.deltaY * 0.01), e.clientX, e.clientY); return; }
  if (Z.s > 1) { Z.x -= e.deltaX; Z.y -= e.deltaY; clampZoom(); applyZoom(); return; }
  if (Math.abs(e.deltaY) > 20) go(e.deltaY > 0 ? 1 : -1);
}, { passive: false });

// rotazione dello schermo, barre nascoste, schermo intero: ricalcola
new ResizeObserver(() => {
  if (!S.pdf || S.anim) return;
  if (wantDouble() !== S.dbl) rebuildKeeping(); else layout();
}).observe(stage);

document.addEventListener('keydown', e => {
  if (e.ctrlKey || e.metaKey || e.altKey || $('dlg').open) return;
  if (e.target.matches && e.target.matches('input[type=range]') && /^Arrow/.test(e.key)) e.target.blur();
  const k = e.key.length === 1 ? e.key.toLowerCase() : e.key;
  if (k === 'o') $('file').click();
  else if (k === 's') openSettings();
  else if (k === 'f') toggleFull();
  else if (!S.pdf) return;
  else if (k === 'ArrowLeft') goSide('left');
  else if (k === 'ArrowRight') goSide('right');
  else if (k === ' ' || k === 'PageDown' || k === 'ArrowDown') go(e.shiftKey ? -1 : 1);
  else if (k === 'PageUp' || k === 'ArrowUp' || k === 'Backspace') go(-1);
  else if (k === 'Home') goTo(0);
  else if (k === 'End') goTo(S.spreads.length - 1);
  else if (k === 'Escape') resetZoom();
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
  const want = S.opt.wake && S.pdf && document.visibilityState === 'visible';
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
  if (S.pdf) S.pdf.destroy();
  S.pdf = null; S.gen++; clearCache();
  base.replaceChildren(); fx.replaceChildren(); resetZoom();
  document.body.classList.add('home'); document.body.classList.remove('immersive');
  $('title').textContent = ''; document.title = 'Lettore Manga';
  updateWake();
  renderLibrary();
}

async function renderLibrary() {
  const grid = $('libGrid');
  let items = [];
  try { items = await Library.list(); } catch (e) { console.warn(e); }
  $('libTitle').hidden = !items.length;
  grid.replaceChildren(...items.map(it => {
    const c = el('div', 'book-card'); c.title = it.name;
    const cov = el('div', 'cov'); if (it.thumb) cov.style.backgroundImage = `url("${it.thumb}")`;
    const nm = el('div', 'nm'); nm.textContent = it.name.replace(/\.pdf$/i, '');
    const pr = el('div', 'pr'), bar = el('i');
    const pos = +localStorage.getItem('mr.pos.' + it.id) || 0;
    bar.style.width = it.pages ? Math.round(100 * (pos + 1) / it.pages) + '%' : '0';
    pr.append(bar);
    const del = el('button', 'del'); del.textContent = '✕'; del.title = 'Togli dalla libreria';
    del.onclick = async ev => {
      ev.stopPropagation();
      if (!confirm(`Togliere «${nm.textContent}» dalla libreria?`)) return;
      await Library.remove(it.id); localStorage.removeItem('mr.pos.' + it.id); renderLibrary();
    };
    c.onclick = async () => {
      const rec = await Library.get(it.id);
      if (!rec) return renderLibrary();
      const f = rec.blob instanceof File ? rec.blob : new File([rec.blob], rec.name, { type: 'application/pdf' });
      openFile(f);
    };
    c.append(cov, nm, pr, del);
    return c;
  }));
}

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
function applyOpts() {
  S.opt = effective();
  const b = document.body.classList;
  ['dark', 'black', 'light'].forEach(t => b.toggle('theme-' + t, S.opt.theme === t));
  b.toggle('ui-large', S.opt.ui === 'large');
  b.toggle('tap-halves', S.opt.tap === 'halves');
  document.querySelector('meta[name=theme-color]').content = getComputedStyle(document.body).getPropertyValue('--bar').trim();
  setHint();
  if (S.pdf) {
    if (S.quality !== S.opt.quality) { S.quality = S.opt.quality; clearCache(); }
    rebuildKeeping();
  } else updateUI();
  updateWake();
  if ($('dlg').open) fillDialog();
}
function setHint() {
  $('hint').innerHTML = S.opt.tap === 'halves'
    ? 'Trascina qui un PDF. Sfoglia con un clic sulle metà della pagina, le frecce ← → o la rotellina. Ctrl + rotellina per lo zoom.'
    : 'Tocca i lati della pagina o fai swipe per sfogliare, il centro per mostrare le barre. Due dita per lo zoom.';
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
  document.body.classList.remove('first');
});

// ---------- pulsanti ----------
$('btnOpen').onclick = () => $('file').click();
$('file').onchange = e => { openFile(e.target.files[0]); e.target.value = ''; };
$('btnLib').onclick = closeBook;
$('btnSettings').onclick = $('btnDevice').onclick = $('btnHomeSettings').onclick = () => openSettings(false);
$('btnFull').onclick = toggleFull;
if (!document.fullscreenEnabled) $('btnFull').classList.add('nofs');
$('btnHide').onclick = $('btnShow').onclick = toggleBars;
$('btnZoom').onclick = resetZoom;
$('btnFirst').onclick = () => goTo(0);
$('btnLast').onclick = () => goTo(S.spreads.length - 1);
$('slider').oninput = e => { if (!S.anim) { S.cur = +e.target.value; show(); } };
// i pulsanti non devono tenere il focus, se no rubano le frecce e lo spazio
document.querySelectorAll('#bar button, #bottom button').forEach(x => x.addEventListener('focus', () => x.blur()));

document.addEventListener('dragover', e => { e.preventDefault(); document.body.classList.add('dragging'); });
document.addEventListener('dragleave', e => { if (!e.relatedTarget) document.body.classList.remove('dragging'); });
document.addEventListener('drop', e => {
  e.preventDefault(); document.body.classList.remove('dragging');
  const f = [...e.dataTransfer.files].find(f => /\.pdf$/i.test(f.name) || f.type === 'application/pdf');
  if (f) openFile(f);
});

// PWA installata: "Apri con…" un PDF dal sistema (Chrome/Edge su computer)
if ('launchQueue' in window) {
  launchQueue.setConsumer(async p => {
    if (p.files && p.files.length) openFile(await p.files[0].getFile());
  });
}
if ('serviceWorker' in navigator && location.protocol !== 'file:') {
  window.addEventListener('load', () => navigator.serviceWorker.register('sw.js').catch(e => console.warn(e)));
}

// ---------- avvio ----------
document.body.classList.add('home');
applyOpts();
renderLibrary();
if (!cfg.device) openSettings(true);
