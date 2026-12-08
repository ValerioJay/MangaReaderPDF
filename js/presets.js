// Impostazioni consigliate per ogni dispositivo.
// Le chiavi in GLOBAL valgono per tutti i dispositivi (senso di lettura, copertina, libreria);
// quelle nei preset dipendono da dove stai leggendo e si possono ritoccare a mano.
'use strict';

const GLOBAL_DEFAULTS = { rtl: true, cover: true, keep: true };

const PRESETS = {
  phone: {
    label: 'Telefono', icon: '📱',
    desc: 'Una pagina alla volta, tocchi sui lati, zoom con due dita.',
    opt: { mode: 'single', effect: 'flip', speed: 'fast', tap: 'thirds', hideBars: true,
           ui: 'large', theme: 'black', quality: 'medium', wake: true, crop: true, panels: true },
  },
  tablet: {
    label: 'Tablet', icon: '📲',
    desc: 'In verticale una pagina, in orizzontale due affiancate come un volume.',
    opt: { mode: 'auto', effect: 'flip', speed: 'normal', tap: 'thirds', hideBars: true,
           ui: 'large', theme: 'dark', quality: 'high', wake: true, crop: false, panels: true },
  },
  desktop: {
    label: 'Computer', icon: '💻',
    desc: 'Doppia pagina, clic sulle metà, frecce e rotellina per sfogliare.',
    opt: { mode: 'double', effect: 'flip', speed: 'normal', tap: 'halves', hideBars: false,
           ui: 'compact', theme: 'dark', quality: 'high', wake: false, crop: false, panels: true },
  },
  eink: {
    label: 'E-reader', icon: '📖',
    desc: 'Schermi e-ink: niente animazioni, sfondo bianco, immagini leggere.',
    opt: { mode: 'single', effect: 'none', speed: 'fast', tap: 'thirds', hideBars: true,
           ui: 'large', theme: 'light', quality: 'medium', wake: false, crop: true, panels: true },
  },
};

// Indovina il dispositivo: serve solo per suggerire la scelta al primo avvio.
function detectDevice() {
  const coarse = matchMedia('(pointer: coarse)').matches && !matchMedia('(any-pointer: fine)').matches;
  const short = Math.min(screen.width, screen.height);
  if (!coarse && !navigator.maxTouchPoints) return 'desktop';
  if (!coarse && short >= 700) return 'desktop';
  return short < 600 ? 'phone' : 'tablet';
}
