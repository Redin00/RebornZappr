<div align="center">
    <a href="README.md">English</a> | <b>Italiano</b>
</div>

<br>

<div align="center">
    <h1>📺 RebornZappr (un fork di <a href="https://github.com/ZapprTV/Zappr">Zappr</a>)</h1>
    <b><i>Guarda la TV in chiaro e i canali IPTV di tutto il mondo direttamente nel browser — veloce, statico e senza configurazione.</i></b>
</div>

<br>

**RebornZappr** è una web app statica e leggera per guardare canali TV e radio dal vivo direttamente nel browser. Unisce liste curate nazionali e regionali (come il digitale terrestre italiano e Freeview UK) a **oltre 20.600 canali da oltre 190 paesi**, estratti da [iptv-org](https://github.com/iptv-org), [Free-TV/IPTV](https://github.com/Free-TV/IPTV) e piattaforme FAST (**Samsung TV Plus**, **Pluto TV** e **Plex** tramite `i.mjh.nz` / `BuddyChewChew`).

---

## ✨ Funzionalità

- 🌍 **Filtro Paese Ricercabile** — Cerca e cambia istantaneamente tra 190 paesi dal selettore in alto. Il sito scarica solo il file JSON compatto del paese scelto, restando veloce e statico.
- 🔢 **Ordinamento LCN e Lista Virtualizzata** — I canali sono ordinati per numero LCN nazionale (dove disponibile), con loghi, badge HD/UHD/Radio/18+, ricerca istantanea, sezioni dedicate **Samsung TV Plus** / **Pluto TV** e scorrimento virtualizzato fluido.
- 📅 **EPG Statico Integrato** — Programmazione TV estratta per paese in file JSON statici compatti sotto `channels/epg/` (`11.900+` canali su `91` paesi). Non essendoci un backend EPG live, i palinsesti scadono dopo qualche giorno e vanno rigenerati periodicamente (vedi sotto).
- 📍 **Canali Nazionali, Regionali e Multilingua** — Supporta liste regionali DTT e **72 lingue** nell'interfaccia.
- 🌐 **Supporto Multi-Formato** — Riproduce HLS (`.m3u8`), DASH (`.mpd`), stream protetti da DRM ClearKey/Widevine, flussi diretti, Twitch e YouTube direttamente nel browser, con supporto opzionale `/api/hls-proxy` per i manifest con blocco CORS (`functions/api/hls-proxy.js` su Cloudflare Pages o middleware Vite `dev`/`preview`).
- ⚡️ **Zapping da Tastiera** — Usa `PageUp` / `PageDown` per scorrere i canali, oppure digita il numero LCN sulla tastiera e premi `Invio`.

---

## 🛠️ Sviluppo Locale e Build Statica

### Requisiti
- Node.js e npm
- Python 3 (necessario solo per eseguire gli script di scraping)

### Avvio in locale
```bash
git clone https://github.com/Redin00/RebornZappr.git
cd RebornZappr
npm install
npm run dev
```
Il server di sviluppo si avvia su `http://localhost:10000`.

### Build e Deploy (Hosting Statico)
```bash
npm run build
```
Compila il frontend in `dist/` e copia automaticamente `channels/` (inclusi `channels/iptv/`, `channels/fast/` e `channels/epg/`) in `dist/channels/`. Puoi testare `dist/` in locale con:
```bash
npx vite preview --host 0.0.0.0 --port 4173
```

Puoi pubblicare `dist/` su **qualsiasi hosting statico** (Cloudflare Pages, GitHub Pages, Netlify, Vercel, Render Static Site, Nginx, Caddy, Apache, ecc.):
- **Build Command**: `npm run build` *(la maggior parte dei provider installa già le dipendenze da `package-lock.json`; aggiungi `npm install &&` solo dove richiesto)*
- **Cartella di pubblicazione / Output Directory**: `dist`
- **Proxy HLS per Pluto TV / CORS (opzionale)**: `functions/api/hls-proxy.js` (per Cloudflare Pages Functions) e `vite.config.js` (`vite dev` / `vite preview`) forniscono l'endpoint `/api/hls-proxy` per i manifest HLS bloccati da CORS come Pluto TV, mentre gli stream diretti e Samsung TV Plus risolto funzionano anche su hosting statici puri.

---

## 🔄 Aggiornamento Liste Canali ed EPG

> **Nota sull'EPG statico:** RebornZappr non usa un backend EPG live — tutte le guide in `channels/epg/` sono **file JSON statici** con una finestra limitata (circa **72 ore** per i paesi globali/`it-fast` e fino a **7 giorni** per `it-dtt.json`). Passato quel periodo, la programmazione smette di apparire finché non **ricompili manualmente l'EPG** con lo script qui sotto (oppure automaticamente tramite il workflow giornaliero GitHub Actions [`.github/workflows/update-epg.yml`](.github/workflows/update-epg.yml), attivo alle `04:00 UTC`).

Tutti gli script usano solo la libreria standard di Python 3:

### Aggiornamento rapido (Consigliato)
Esegue in sequenza entrambi gli script (EPG DTT italiano + `iptv-org` / `Free-TV` / FAST + EPG globale) e valida i file generati con un solo comando:

```bash
# Aggiorna EPG DTT italiano, canali mondiali, FAST e tutti i JSON EPG
npm run update-all
# (oppure: python3 scripts/update_all.py)

# Come sopra, più rebuild automatico di dist/ alla fine
npm run update-all:build

# Opzioni utili
python3 scripts/update_all.py --countries it,us,uk,fr,de
python3 scripts/update_all.py --full-dtt --check-streams
python3 scripts/update_all.py --dry-run
```

### 1. Canali Mondiali, LCN, FAST ed EPG (`iptv-org` + `Free-TV/IPTV` + FAST)
Genera i file JSON statici per singolo paese in `channels/iptv/`, l'indice `channels/iptv/countries.json`, i canali FAST italiani in `channels/fast/` e le guide TV in `channels/epg/`:

```bash
# Scarica tutti i paesi, LCN, canali FAST ed EPG live
npm run fetch-iptv-org

# Scarica verificando in parallelo gli stream attivi
npm run fetch-iptv-org:check

# Opzionale: genera solo alcuni paesi o salta EPG/FAST
python3 scripts/fetch_iptv_org.py --countries it,us,uk,fr,de
python3 scripts/fetch_iptv_org.py --no-epg --no-fast
```

### 2. Aggiornamento DTT Italiano
Aggiorna `channels/it/dtt/national.json` da una playlist M3U IPTV (stream, licenze DRM, ordinamento LCN ed EPG in `channels/epg/it-dtt.json`):

```bash
# Aggiorna con verifica live dei flussi (consigliato)
npm run update-channels:check

# Estrai solo il JSON EPG senza toccare gli stream
python3 scripts/update_channels_from_iptv.py --epg-only

# Anteprima senza modificare i file
npm run update-channels:dry
```
