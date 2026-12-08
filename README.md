# MangaReaderPDF

Lettore di manga da PDF, installabile come app (PWA): pagine da destra a sinistra, effetto sfoglia, funziona offline.

## Come si usa

1. Apri l'app e scegli **da dove stai leggendo** (telefono, tablet, computer, e-reader): l'app applica le impostazioni adatte.
2. Premi **Apri PDF** (o trascina un PDF sulla finestra, sul computer).
3. Sfoglia toccando i lati della pagina, con lo swipe, con le frecce ← → o la rotellina.

Le impostazioni (⚙) si possono ritoccare a mano: le modifiche rispetto al dispositivo scelto sono segnate con •
e si annullano con «Ripristina le impostazioni del dispositivo». Ogni dispositivo ricorda i suoi ritocchi.

| Dispositivo | Pagine | Effetto | Tocco | Sfondo | Qualità | Schermo acceso |
|---|---|---|---|---|---|---|
| Telefono | una alla volta | sfoglia, veloce | lati / centro = barre | nero | normale | sì |
| Tablet | auto (doppie in orizzontale) | sfoglia | lati / centro = barre | scuro | alta | sì |
| Computer | doppie | sfoglia | metà sinistra / destra | scuro | alta | no |
| E-reader | una alla volta | nessuno | lati / centro = barre | chiaro | normale | no |

Senso di lettura, copertina singola e libreria valgono per tutti i dispositivi.

**Libreria**: i PDF aperti restano salvati nel browser (IndexedDB) con copertina e punto di lettura, per riaprirli al volo anche offline.

**Tasti** (computer): ← → sfoglia · spazio / PgGiù avanti · Home / Fine · F schermo intero · H barre ·
D senso di lettura · P pagine singole/doppie · C copertina · S impostazioni · L libreria · O apri · Ctrl+rotellina zoom.

## Pubblicarla

È un sito statico, senza build. Per GitHub Pages: *Settings → Pages → Deploy from a branch → `main` / root*.
L'app sarà su `https://<utente>.github.io/MangaReaderPDF/` e da lì si installa («Aggiungi a schermata Home» su
telefono/tablet, icona di installazione nella barra degli indirizzi su Chrome/Edge).

Per provarla in locale: `python3 -m http.server` nella cartella e apri `http://localhost:8000`
(il service worker non funziona aprendo `index.html` come file).

Dopo ogni modifica ai file, cambia `VERSION` in `sw.js` così le app installate scaricano la versione nuova.

## Struttura

- `index.html`, `css/app.css` – interfaccia
- `js/presets.js` – impostazioni per dispositivo e riconoscimento automatico
- `js/app.js` – lettore (render PDF, abbinamento pagine, effetti, gesti, impostazioni)
- `js/library.js` – libreria in IndexedDB
- `sw.js`, `manifest.webmanifest`, `icons/` – PWA
- `vendor/` – pdf.js 3.11.174 (Mozilla, Apache-2.0)
