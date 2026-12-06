<div align="center">
    <b>English</b> | <a href="README-it.md">Italiano</a>
</div>

<br>

<div align="center">
    <h1>📺 RebornZappr (a fork of <a href="https://github.com/ZapprTV/Zappr">Zappr</a>)</h1>
    <b><i>Watch free-to-air TV and worldwide IPTV channels directly in your browser — fast, static, and zero configuration.</i></b>
</div>

<br>

**RebornZappr** is a lightweight, static web app for watching live TV and radio channels in your browser. It combines curated national/regional channel lists (such as Italian DTT and UK Freeview) with **13,500+ channels across 190 countries** scraped from [iptv-org](https://github.com/iptv-org) and [Free-TV/IPTV](https://github.com/Free-TV/IPTV).

---

## ✨ Features

- 🌍 **Filter by Country** — Instantly switch between 190 countries from the top country bar. Only the selected country's compact JSON file is fetched, keeping the site fast and 100% static.
- 🗃 **Organized & Searchable** — Channels include logos, HD/UHD/Radio/18+ badges, instant search, and virtualized scrolling so even countries with 1,700+ channels stay smooth.
- 📍 **National & Regional Channels** — Supports regional channel lists (e.g., Italian DTT regions) and EPG where available.
- 🌐 **Multi-Format Playback** — Plays HLS (`.m3u8`), DASH (`.mpd`), ClearKey/Widevine DRM, direct streams, Twitch, and YouTube embeds in-browser.
- ⚡️ **Keyboard Zapping** — Use `PageUp` / `PageDown` to zap between channels, or type a channel's LCN number and press `Enter`.

---

## 🔄 Updating Channel Lists

The repo includes two Python scripts (using only the Python 3 standard library):

### 1. Worldwide Channels (`iptv-org` + `Free-TV/IPTV`)
Generates compact, per-country static JSON files under `channels/iptv/` and an index at `channels/iptv/countries.json`:

```bash
# Fetch all countries from iptv-org + Free-TV/IPTV
npm run fetch-iptv-org

# Fetch with concurrent live stream health checks
npm run fetch-iptv-org:check

# Optional: fetch only specific countries
python3 scripts/fetch_iptv_org.py --countries it,us,uk,fr,de
```

### 2. Italian DTT Updater
Updates `channels/it/dtt/national.json` from an IPTV M3U playlist (streams, DRM licenses, and EPG):

```bash
# Update with live stream verification (recommended)
npm run update-channels:check

# Preview changes without modifying files
npm run update-channels:dry
```

---

## 🛠️ Local Development & Static Build

### Prerequisites
- Node.js & npm
- Python 3 (only needed when running the channel scraper scripts)

### Run locally
```bash
git clone https://github.com/Redin00/RebornZappr.git
cd RebornZappr
npm install
npm run dev
```
The dev server starts at `http://localhost:10000`.

### Build for static hosting
```bash
npm run build
```
This builds the frontend into `dist/` and copies `channels/` (including `channels/iptv/`) into `dist/channels/`. You can preview `dist/` locally with:
```bash
npx vite preview --host 0.0.0.0 --port 4173
```
Or deploy `dist/` directly to any static host (GitHub Pages, Cloudflare Pages, Netlify, Vercel, Nginx, etc.).

### Deploying on Render.com (Web Service)
- **Build Command**: `npm install && npm run build`
- **Start Command**: `npx vite preview --host 0.0.0.0 --port $PORT`
- **Free Tier Tip**: Render free instances spin down after 15 minutes of inactivity. You can set up a free ping/cron job (e.g., [cron-job.org](https://cron-job.org) or [UptimeRobot](https://uptimerobot.com)) to send an HTTP GET request every 10–14 minutes.
