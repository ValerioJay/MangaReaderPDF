# MangaReaderPDF

Lettore di manga da PDF, CBZ, CBR e CB7, installabile come app (PWA): pagine da destra a sinistra, effetto sfoglia, funziona offline.

## Come si usa

1. Apri l'app e scegli **da dove stai leggendo** (telefono, tablet, computer, e-reader): l'app applica le impostazioni adatte.
2. Premi **Apri un manga** (o trascina il file sulla finestra, sul computer). Si possono scegliere più volumi insieme.
   Su Android, con l'app installata: da Telegram (o da un'altra app) **Condividi → Manga** apre il file direttamente.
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

**Vignette** (pulsante ▣ in basso a destra, o V): ingrandisce la prima vignetta della pagina; poi lati, swipe o
frecce passano alla vignetta successiva, nell'ordine di lettura, anche nella pagina dopo. In vista a doppia pagina
finisce le vignette della pagina destra e poi passa a quelle della sinistra (rtl). Il riconoscimento regge canalini
bianchi o neri, vignette inclinate, nuvolette che escono dal riquadro, bande del PDF e scan a doppia pagina.
Doppio tocco e due dita fanno sempre lo zoom normale. Il pulsante si nasconde nelle impostazioni.

**Segnalibri e note** (🔖 o B): salva la pagina, o la vignetta ingrandita, con una nota; l'elenco porta lì con un tocco.

**Filtri** (☀ o N): luminosità, luce calda per la sera e colori invertiti. Restano attivi finché non li ripristini.

**Margini bianchi**: «Ritaglia i margini bianchi» (attivo su telefono ed e-reader) toglie i bordi vuoti di ogni pagina.

**Miniature**: il pulsante ▦ in basso (o T) mostra la striscia delle pagine per saltare dove vuoi.

**Cartelle**: tieni premuto un manga (o trascinalo col mouse) e lascialo su un altro per creare una cartella, o su una
cartella per spostarlo dentro. Dentro la cartella si riordina allo stesso modo e si toglie trascinandolo sulla zona in alto.
«Leggi tutto di fila» apre tutti i capitoli della cartella come un manga solo, con il suo punto di lettura.

**Dove sei arrivato**: in cima alla libreria «Continua a leggere» riapre l'ultimo manga dalla pagina giusta (o propone il
successivo se l'hai finito); ogni copertina mostra pagina e percentuale, «Nuovo» o «✓ Letto».

**Serie**: i volumi con lo stesso nome e un numero («Naruto Vol. 1», «Naruto v02», «Naruto 3») si raggruppano nella
libreria; a fine volume compare il successivo, se è nella libreria.

**Tasti** (computer): ← → sfoglia · spazio / PgGiù avanti · Home / Fine · F schermo intero · H barre ·
D senso di lettura · P pagine singole/doppie · C copertina · S impostazioni · L libreria · O apri · Ctrl+rotellina zoom ·
V vignette · T miniature · B segnalibri · N filtri.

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
- `js/sources.js` – apertura di PDF e archivi (CBZ letto a pezzi, CBR/CB7 con libarchive.js), ritaglio margini, ricerca vignette
- `js/library.js` – libreria in IndexedDB e riconoscimento serie/volumi
- `sw.js`, `manifest.webmanifest`, `icons/` – PWA
- `vendor/` – pdf.js 3.11.174 (Mozilla, Apache-2.0), libarchive.js 2.0.2 (MIT, per CBR e CB7)
