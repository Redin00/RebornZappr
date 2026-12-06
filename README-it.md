<div align="center">
    <a href="README.md">English</a> | <b>Italiano</b>
</div>

<br>

<div align="center">
    <h1>📺 RebornZappr (un fork di <a href="https://github.com/ZapprTV/Zappr">Zappr</a>)</h1>
    <b><i>Guarda la TV in chiaro e i canali IPTV di tutto il mondo direttamente nel browser — veloce, statico e senza configurazione.</i></b>
</div>

<br>

**RebornZappr** è una web app statica e leggera per guardare canali TV e radio dal vivo direttamente nel browser. Unisce liste curate nazionali e regionali (come il digitale terrestre italiano e Freeview UK) a **oltre 13.500 canali da 190 paesi**, estratti da [iptv-org](https://github.com/iptv-org) e [Free-TV/IPTV](https://github.com/Free-TV/IPTV).

---

## ✨ Funzionalità

- 🌍 **Filtro per Paese** — Cambia istantaneamente tra 190 paesi dalla barra in alto. Il sito scarica solo il file JSON compatto del paese scelto, restando veloce e 100% statico.
- 🗃 **Ordinato e Ricercabile** — Loghi dei canali, badge HD/UHD/Radio/18+, ricerca istantanea e lista virtualizzata per scorrere senza lag anche paesi con più di 1.700 canali.
- 📍 **Canali Nazionali e Regionali** — Supporta le liste regionali (es. regioni del digitale terrestre italiano) e la guida TV (EPG) dove disponibile.
- 🌐 **Supporto Multi-Formato** — Riproduce HLS (`.m3u8`), DASH (`.mpd`), stream protetti da DRM ClearKey/Widevine, flussi diretti, Twitch e YouTube direttamente nel browser.
- ⚡️ **Zapping da Tastiera** — Usa `PageUp` / `PageDown` per scorrere i canali, oppure digita il numero LCN sulla tastiera e premi `Invio`.

---

## 🔄 Aggiornamento delle Liste Canali

Il progetto include due script Python (basati solo sulla libreria standard di Python 3):

### 1. Canali Mondiali (`iptv-org` + `Free-TV/IPTV`)
Genera i file JSON statici per singolo paese in `channels/iptv/` e l'indice `channels/iptv/countries.json`:

```bash
# Scarica tutti i paesi da iptv-org + Free-TV/IPTV
npm run fetch-iptv-org

# Scarica verificando in parallelo gli stream attivi
npm run fetch-iptv-org:check

# Opzionale: genera solo alcuni paesi specifici
python3 scripts/fetch_iptv_org.py --countries it,us,uk,fr,de
```

### 2. Aggiornamento DTT Italiano
Aggiorna `channels/it/dtt/national.json` da una playlist M3U IPTV (stream, licenze DRM ed EPG):

```bash
# Aggiorna con verifica live dei flussi (consigliato)
npm run update-channels:check

# Anteprima senza modificare i file
npm run update-channels:dry
```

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

### Build per hosting statico
```bash
npm run build
```
Compila il frontend in `dist/` e copia automaticamente `channels/` (incluso `channels/iptv/`) in `dist/channels/`. Puoi testare `dist/` in locale con:
```bash
npx vite preview --host 0.0.0.0 --port 4173
```
Oppure pubblicare direttamente la cartella `dist/` su qualsiasi hosting statico (GitHub Pages, Cloudflare Pages, Netlify, Vercel, Nginx, ecc.).

### Deploy su Render.com (Web Service)
- **Build Command**: `npm install && npm run build`
- **Start Command**: `npx vite preview --host 0.0.0.0 --port $PORT`
- **Consiglio Free Tier**: I servizi gratuiti di Render vanno in stand-by dopo 15 minuti di inattività. Puoi configurare un ping/cron job gratuito (es. [cron-job.org](https://cron-job.org) o [UptimeRobot](https://uptimerobot.com)) con una richiesta HTTP GET ogni 10–14 minuti.
