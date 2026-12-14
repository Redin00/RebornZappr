<div align="center">
    <b>English</b> | <a href="README-it.md">Italiano</a>
</div>

<br>

<div align="center">
    <h1>📺 RebornZappr (a fork of <a href="https://github.com/ZapprTV/Zappr">Zappr</a>)</h1>
    <b><i>Watch free-to-air TV and worldwide IPTV channels directly in your browser — fast, static, and zero configuration.</i></b>
</div>

<br>

**RebornZappr** is a lightweight, static web app for watching live TV and radio channels in your browser. It combines curated national/regional channel lists (such as Italian DTT and UK Freeview) with **21,000+ channels across 190 countries** scraped from [iptv-org](https://github.com/iptv-org), [Free-TV/IPTV](https://github.com/Free-TV/IPTV), and FAST platforms (**Samsung TV Plus**, **Pluto TV**, and **Plex** via `i.mjh.nz` / `BuddyChewChew`).

---

## ✨ Features

- 🌍 **Searchable Country Filter** — Instantly search and switch between 190 countries from the top country picker. Only the selected country's compact JSON file is fetched, keeping the site fast and static.
- 🔢 **LCN Ordering & Virtualized List** — Channels are sorted by national LCN where available, with logos, HD/UHD/Radio/18+ badges, instant search, dedicated **Samsung TV Plus** / **Pluto TV** sections, and smooth virtualized scrolling.
- 📅 **Built-in Static EPG** — Live TV programming extracted per country into compact static JSON files under `channels/epg/` (`10,000+` channels across `80` countries).
- 📍 **National, Regional & Multilingual** — Supports regional DTT lists and **72 UI languages**.
- 🌐 **Multi-Format Playback** — Plays HLS (`.m3u8`), DASH (`.mpd`), ClearKey/Widevine DRM, direct streams, Twitch, and YouTube embeds in-browser, with optional `/api/hls-proxy` manifest CORS support (`functions/api/hls-proxy.js` on Cloudflare Pages, or Vite dev/preview middleware).
- ⚡️ **Keyboard Zapping** — Use `PageUp` / `PageDown` to zap between channels, or type a channel's LCN number and press `Enter`.

---

## 🔄 Updating Channel Lists

The repo includes two Python scripts (using only the Python 3 standard library):

### 1. Worldwide Channels, LCN, FAST & EPG (`iptv-org` + `Free-TV/IPTV` + FAST)
Generates compact per-country channel lists under `channels/iptv/`, the `channels/iptv/countries.json` index, curated Italian FAST channels under `channels/fast/`, and static EPG guides under `channels/epg/`:

```bash
# Fetch all countries, LCNs, FAST channels, and live EPG
npm run fetch-iptv-org

# Fetch with concurrent live stream health checks
npm run fetch-iptv-org:check

# Optional: fetch only specific countries or skip EPG/FAST
python3 scripts/fetch_iptv_org.py --countries it,us,uk,fr,de
python3 scripts/fetch_iptv_org.py --no-epg --no-fast
```

### 2. Italian DTT Updater
Updates `channels/it/dtt/national.json` from an IPTV M3U playlist (streams, DRM licenses, LCN sorting, and EPG into `channels/epg/it-dtt.json`):

```bash
# Update with live stream verification (recommended)
npm run update-channels:check

# Extract only EPG JSON without touching streams
python3 scripts/update_channels_from_iptv.py --epg-only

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

### Build & Deploy (Static Hosting)
```bash
npm run build
```
This builds the frontend into `dist/` and copies `channels/` (including `channels/iptv/`, `channels/fast/`, and `channels/epg/`) into `dist/channels/`. You can preview `dist/` locally with:
```bash
npx vite preview --host 0.0.0.0 --port 4173
```

Deploy `dist/` to **any static hosting provider** (Cloudflare Pages, GitHub Pages, Netlify, Vercel, Render Static Site, Nginx, Caddy, Apache, etc.):
- **Build Command**: `npm run build` *(most CI hosts install `package-lock.json` dependencies automatically; add `npm install &&` only if your host does not)*
- **Publish / Output Directory**: `dist`
- **Pluto TV / CORS HLS Proxy (optional)**: `functions/api/hls-proxy.js` (for Cloudflare Pages Functions) and `vite.config.js` (`vite dev` / `vite preview`) provide `/api/hls-proxy` for CORS-restricted HLS manifests such as Pluto TV, while direct streams and resolved Samsung TV Plus channels work on pure static hosts as well.
