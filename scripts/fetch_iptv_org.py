#!/usr/bin/env python3
"""
fetch_iptv_org.py

Downloads channel, stream, feed, logo, country, guide, and blocklist metadata
from iptv-org (https://github.com/iptv-org/api) and Free-TV/IPTV, sorts channels
by real Local Channel Number (LCN) where available, extracts live EPG schedules
into channels/epg/<cc>.json, and builds compact static per-country JSON files
under channels/iptv/ plus a lightweight countries.json index.

Usage:
    python3 scripts/fetch_iptv_org.py [OPTIONS]

Options:
    --output-dir PATH       Output directory for channel JSONs (default: channels/iptv)
    --epg-dir PATH          Output directory for EPG JSONs (default: channels/epg)
    --countries CODES       Comma-separated country codes to build (e.g. it,us,uk)
    --check-streams         Verify stream URLs respond with HTTP 200-399 concurrently
    --timeout SECS          Timeout for stream verification in seconds (default: 4.0)
    --workers N             Thread pool size (default: 24)
    --no-epg                Skip EPG extraction
    --epg-hours HOURS       Future EPG window in hours (default: 72)
    --no-freetv             Skip merging Free-TV/IPTV playlist & LCNs
    --include-nsfw          Include NSFW channels (marked with adult: true)
    --exclude-geoblocked    Exclude streams labeled Geo-blocked
    --cache-dir PATH        Cache downloaded API/XMLTV files in PATH
    --pretty                Pretty-print per-country JSON files (larger size)
    --dry-run               Preview stats without writing files
    --verbose               Print detailed per-country counts
"""

import argparse
import concurrent.futures
import glob
import hashlib
import json
import os
import re
import sys
import time
import urllib.error
import urllib.request
from collections import defaultdict
from datetime import datetime, timezone
from typing import Any, Dict, List, Optional, Set, Tuple, Union

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
PROJECT_ROOT = os.path.dirname(SCRIPT_DIR)
if SCRIPT_DIR not in sys.path:
    sys.path.insert(0, SCRIPT_DIR)

from epg_utils import (
    IT_EPG_ALIASES,
    USER_AGENT,
    build_epg_lookup,
    discover_epg_sources,
    epg_name_variants,
    fetch_bytes,
    match_channel_to_epg_id,
    normalize_name,
    parse_xmltv_for_targets,
)

DEFAULT_OUTPUT_DIR = os.path.join(PROJECT_ROOT, "channels", "iptv")
DEFAULT_EPG_DIR = os.path.join(PROJECT_ROOT, "channels", "epg")
DEFAULT_FAST_DIR = os.path.join(PROJECT_ROOT, "channels", "fast")

IPTV_ORG_API_BASE = "https://iptv-org.github.io/api"
FREE_TV_M3U_URL = "https://raw.githubusercontent.com/Free-TV/IPTV/master/playlist.m3u8"
BUDDY_FAST_PLAYLISTS_BASE = "https://raw.githubusercontent.com/BuddyChewChew/app-m3u-generator/main/playlists"
FAST_PLAYLIST_REGIONS: Dict[str, Tuple[str, ...]] = {
    "samsungtvplus": ("at", "ca", "ch", "de", "es", "fr", "gb", "in", "it", "kr", "us"),
    "plutotv": ("ar", "br", "ca", "cl", "de", "dk", "es", "fr", "gb", "it", "mx", "no", "se", "us"),
    "plex": ("au", "ca", "es", "fr", "gb", "mx", "nz", "us"),
}
FAST_PROVIDER_LABELS: Dict[str, str] = {
    "samsungtvplus": "Samsung TV Plus",
    "plutotv": "Pluto TV",
    "plex": "Plex",
}
API_ENDPOINTS = (
    "countries.json",
    "channels.json",
    "streams.json",
    "feeds.json",
    "logos.json",
    "blocklist.json",
    "guides.json",
)

QUALITY_SCORES = {
    "2160p": 7,
    "4k": 7,
    "1440p": 6,
    "1080p": 5,
    "1080i": 4,
    "720p": 4,
    "576p": 3,
    "576i": 2,
    "540p": 2,
    "504p": 2,
    "480p": 2,
    "450p": 1,
    "406p": 1,
    "396p": 1,
    "360p": 1,
    "288p": 1,
    "240p": 1,
}

HD_QUALITIES = {"720p", "1080p", "1080i", "1440p"}
UHD_QUALITIES = {"2160p", "4k", "uhd"}


def fetch_api_json(filename: str, cache_dir: Optional[str] = None, timeout: float = 25.0) -> Any:
    """Fetch a JSON dataset from iptv-org API, optionally using a local cache directory."""
    raw_bytes = fetch_bytes(
        f"{IPTV_ORG_API_BASE}/{filename}",
        cache_dir=cache_dir,
        cache_name=f"api_{filename}",
        timeout=timeout,
    )
    return json.loads(raw_bytes.decode("utf-8"))


def parse_lcn_value(raw: Optional[str]) -> Optional[Union[int, float]]:
    """Parse an LCN / tvg-chno value into int or float when valid."""
    if raw is None:
        return None
    s = str(raw).strip()
    if not s or s == "-":
        return None
    if s.isdigit():
        val = int(s)
        return val if val > 0 else None
    try:
        val_f = float(s)
        if val_f > 0:
            return int(val_f) if val_f.is_integer() else round(val_f, 2)
    except ValueError:
        pass
    return None


def load_curated_lcns() -> Tuple[
    Dict[Tuple[str, str], Union[int, float]],
    Dict[Tuple[str, str], str],
    Dict[str, Set[int]],
    Dict[str, Set[str]],
]:
    """
    Collect real LCN numbers and EPG hints from curated local Zappr lists
    (e.g. channels/it/dtt/national.json, channels/uk/freeview/national.json).
    """
    lcn_by_norm: Dict[Tuple[str, str], Union[int, float]] = {}
    epg_by_norm: Dict[Tuple[str, str], str] = {}
    used_lcns_by_cc: Dict[str, Set[int]] = defaultdict(set)
    curated_norms_by_cc: Dict[str, Set[str]] = defaultdict(set)

    curated_paths = [
        ("it", os.path.join(PROJECT_ROOT, "channels", "it", "dtt", "national.json")),
        ("uk", os.path.join(PROJECT_ROOT, "channels", "uk", "freeview", "national.json")),
    ]
    for cc, path in curated_paths:
        if not os.path.exists(path):
            continue
        try:
            with open(path, "r", encoding="utf-8") as f:
                data = json.load(f)
            for ch in data.get("channels", []):
                name = ch.get("name")
                lcn = ch.get("lcn")
                if not name:
                    continue
                norm = normalize_name(name)
                if not norm:
                    continue
                curated_norms_by_cc[cc].add(norm)
                if isinstance(lcn, (int, float)) and 0 < lcn < 1000:
                    lcn_by_norm.setdefault((cc, norm), lcn)
                    used_lcns_by_cc[cc].add(int(lcn))
                epg = ch.get("epg")
                if isinstance(epg, dict) and epg.get("id"):
                    epg_by_norm.setdefault((cc, norm), epg["id"])
        except Exception:
            pass

    return lcn_by_norm, epg_by_norm, used_lcns_by_cc, curated_norms_by_cc


def detect_stream_type(url: str) -> str:
    """Detect Zappr stream type from stream URL."""
    clean_url = url.split("?", 1)[0].lower()
    if clean_url.endswith(".mpd"):
        return "dash"
    if clean_url.endswith((".mp4", ".webm", ".mov", ".m4v")):
        return "direct"
    if clean_url.endswith((".mp3", ".aac", ".ogg", ".opus", ".flac")):
        return "audio"
    return "hls"


_DEDUPE_QUALITY_SUFFIX_RE = re.compile(
    r"\s+(?:fhd|hd|sd|uhd|4k|hq|hevc|h\.?265|2160p|1080p|1080i|720p|576p|480p|360p)\s*$",
    re.IGNORECASE,
)


def canonical_channel_key(name: str) -> str:
    """Return normalized channel name stripped of trailing quality/codec tags for deduplication."""
    if not name:
        return ""
    cleaned = _DEDUPE_QUALITY_SUFFIX_RE.sub("", name.strip())
    return normalize_name(cleaned) or normalize_name(name)


def parse_quality_rank(quality: Optional[str]) -> int:
    """Return numeric rank for stream quality string."""
    if not quality:
        return 0
    q = quality.strip().lower()
    if q in QUALITY_SCORES:
        return QUALITY_SCORES[q]
    m = re.match(r"(\d+)", q)
    if m:
        px = int(m.group(1))
        if px >= 2160:
            return 7
        if px >= 1080:
            return 5
        if px >= 720:
            return 4
        if px >= 480:
            return 2
        return 1
    return 0


def stream_rank(stream: Dict[str, Any]) -> Tuple[int, int, int, int, int, int]:
    """Score a stream for primary/fallback selection (higher is better)."""
    url = stream.get("url", "")
    labels = set(stream.get("labels") or [])
    stype = detect_stream_type(url)
    return (
        1 if url.startswith("https://") else 0,
        1 if not stream.get("referrer") and not stream.get("user_agent") else 0,
        1 if "Geo-blocked" not in labels else 0,
        1 if "Not 24/7" not in labels else 0,
        2 if stype == "hls" else (1 if stype == "dash" else 0),
        parse_quality_rank(stream.get("quality")),
    )


def select_best_logo(
    channel_id: str,
    feed_id: Optional[str],
    logos_by_channel: Dict[str, List[Dict[str, Any]]],
) -> Tuple[Optional[str], Optional[float]]:
    """Choose the best logo URL and aspect ratio (height/width) for a channel/feed."""
    candidates = logos_by_channel.get(channel_id)
    if not candidates:
        return None, None

    def logo_score(logo: Dict[str, Any]) -> Tuple[int, int, int, int, int]:
        url = logo.get("url") or ""
        fmt = (logo.get("format") or "").upper()
        l_feed = logo.get("feed")
        return (
            1 if logo.get("in_use") else 0,
            1 if url.startswith("https://") else 0,
            2 if (feed_id and l_feed == feed_id) else (1 if l_feed is None else 0),
            3 if fmt == "SVG" else (2 if fmt == "PNG" else (1 if fmt == "WEBP" else 0)),
            1 if not logo.get("tags") else 0,
        )

    valid = [l for l in candidates if (l.get("url") or "").startswith(("http://", "https://"))]
    if not valid:
        return None, None

    best = max(valid, key=logo_score)
    url = best["url"]
    width = best.get("width")
    height = best.get("height")
    ratio = None
    if isinstance(width, (int, float)) and isinstance(height, (int, float)) and width > 0 and height > 0:
        ratio = round(max(0.2, min(2.0, height / width)), 4)
    return url, ratio


def resolve_stream_countries(
    stream: Dict[str, Any],
    channel: Dict[str, Any],
    feeds_by_key: Dict[Tuple[str, Optional[str]], Dict[str, Any]],
    valid_country_codes: Set[str],
) -> Set[str]:
    """Determine which country codes a stream belongs to via feed broadcast_area or channel country."""
    cid = stream["channel"]
    fid = stream.get("feed")
    feed = feeds_by_key.get((cid, fid))
    found: Set[str] = set()

    if feed:
        for ba in feed.get("broadcast_area") or []:
            if "/" not in ba:
                continue
            kind, val = ba.split("/", 1)
            if kind == "c" and val in valid_country_codes:
                found.add(val)
            elif kind == "s":
                cc = val.split("-", 1)[0]
                if cc in valid_country_codes:
                    found.add(cc)
            elif kind == "ct":
                cc = val[:2]
                if cc in valid_country_codes:
                    found.add(cc)

    if not found:
        ch_cc = channel.get("country")
        if ch_cc in valid_country_codes:
            found.add(ch_cc)

    return found


def check_stream_url(item: Tuple[str, Optional[str]], timeout: float) -> Tuple[str, bool]:
    """Check if a stream URL responds with an HTTP 2xx/3xx status."""
    url, ua = item
    headers = {"User-Agent": ua or USER_AGENT, "Accept": "*/*"}
    req = urllib.request.Request(url, headers=headers, method="GET")
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            return url, resp.getcode() in (200, 206, 301, 302, 303, 307, 308)
    except urllib.error.HTTPError as e:
        return url, e.code in (200, 206, 301, 302, 303, 307, 308)
    except Exception:
        return url, False


def build_channel_entry(
    lcn: Union[int, float],
    channel: Dict[str, Any],
    feed_info: Optional[Dict[str, Any]],
    ranked_streams: List[Dict[str, Any]],
    logo_url: Optional[str],
    logo_ratio: Optional[float],
    show_feed_in_subtitle: bool,
) -> Dict[str, Any]:
    """Build a Zappr-compatible channel object from iptv-org metadata."""
    primary = ranked_streams[0]
    url = primary["url"]
    stype = detect_stream_type(url)
    labels = set(primary.get("labels") or [])
    quality = (primary.get("quality") or "").strip().lower()
    categories = [c for c in (channel.get("categories") or []) if c]

    entry: Dict[str, Any] = {
        "lcn": lcn,
        "name": channel["name"],
        "type": stype,
        "url": url,
    }

    if logo_url:
        entry["logo"] = logo_url
    if logo_ratio is not None:
        entry["logoRatio"] = logo_ratio

    subtitle_parts: List[str] = []
    if show_feed_in_subtitle and feed_info and feed_info.get("name"):
        subtitle_parts.append(feed_info["name"])
    if categories:
        subtitle_parts.append(", ".join(cat.capitalize() for cat in categories[:2]))
    if subtitle_parts:
        entry["subtitle"] = " · ".join(subtitle_parts)

    if categories:
        entry["category"] = categories[0]

    if url.startswith("http://"):
        entry["http"] = True
    if quality in UHD_QUALITIES:
        entry["uhd"] = True
    elif quality in HD_QUALITIES:
        entry["hd"] = True
    if "radio" in categories:
        entry["radio"] = True
    if "Not 24/7" in labels:
        entry["feed"] = True
    if "Geo-blocked" in labels:
        entry["geoblocked"] = True
    if channel.get("is_nsfw"):
        entry["adult"] = True
    entry["_is_main_feed"] = bool(feed_info.get("is_main")) if feed_info else False

    for alt in ranked_streams[1:]:
        if alt["url"] != url:
            entry["fallback"] = {
                "type": detect_stream_type(alt["url"]),
                "url": alt["url"],
            }
            break

    return entry


def parse_freetv_playlist(
    m3u_text: str,
    countries_by_code: Dict[str, Dict[str, Any]],
    countries_by_name: Dict[str, str],
) -> List[Dict[str, Any]]:
    """Parse Free-TV/IPTV master playlist including tvg-chno (LCN) and tvg-id."""
    entries: List[Dict[str, Any]] = []
    curr: Optional[Dict[str, Any]] = None

    for raw_line in m3u_text.splitlines():
        line = raw_line.strip()
        if not line:
            continue
        if line.startswith("#EXTINF:"):
            cc_m = re.search(r'tvg-country="([^"]*)"', line)
            id_m = re.search(r'tvg-id="([^"]*)"', line)
            chno_m = re.search(r'tvg-chno="([^"]*)"', line)
            logo_m = re.search(r'tvg-logo="([^"]*)"', line)
            group_m = re.search(r'group-title="([^"]*)"', line)
            raw_name = line.rsplit(",", 1)[-1].strip()
            clean_name = re.sub(r"\s*[ⓈⓉⓎⒼⒹ]+$", "", raw_name).strip()

            tvg_id = (id_m.group(1) if id_m else "").strip()
            cc = (cc_m.group(1) if cc_m else "").strip().upper()
            if cc == "GB":
                cc = "UK"
            if cc not in countries_by_code and tvg_id and "." in tvg_id:
                suffix = tvg_id.rsplit(".", 1)[-1].split("@")[0].upper()
                if suffix == "GB":
                    suffix = "UK"
                if suffix in countries_by_code:
                    cc = suffix
            if cc not in countries_by_code and group_m:
                gname = group_m.group(1).strip().lower()
                if gname in countries_by_name:
                    cc = countries_by_name[gname]

            curr = {
                "cc": cc,
                "tvg_id": tvg_id,
                "lcn": parse_lcn_value(chno_m.group(1) if chno_m else None),
                "name": clean_name,
                "logo": (logo_m.group(1) if logo_m else "").strip(),
                "geoblocked": "Ⓖ" in raw_name,
            }
        elif curr is not None and not line.startswith("#"):
            url = line
            stype = detect_stream_type(url)
            if "twitch.tv/" in url:
                stype = "twitch"
                url = url.rstrip("/").rsplit("/", 1)[-1]
            elif "youtube.com/" in url or "youtu.be/" in url:
                m_v = re.search(r"[?&]v=([A-Za-z0-9_-]+)", url)
                m_c = re.search(r"youtube\.com/channel/([A-Za-z0-9_-]+)", url)
                m_s = re.search(r"youtu\.be/([A-Za-z0-9_-]+)", url)
                if m_v:
                    stype, url = "youtube", m_v.group(1)
                elif m_c:
                    stype, url = "youtube", m_c.group(1)
                elif m_s:
                    stype, url = "youtube", m_s.group(1)
                else:
                    curr = None
                    continue
            elif not url.startswith(("http://", "https://")):
                curr = None
                continue

            if curr["cc"] in countries_by_code and curr["name"]:
                curr["type"] = stype
                curr["url"] = url
                entries.append(curr)
            curr = None

    return entries


def detect_fast_provider(url: str, logo: str = "", subtitle: str = "") -> str:
    """Identify FAST provider ('samsung', 'pluto', 'plex') or '' for regular channels."""
    u = (url or "").lower()
    l = (logo or "").lower()
    s = (subtitle or "").lower()
    if "jmp2.uk/stvp-" in u or "jmp2.uk/sam-" in u or "samsungtvplus" in u or "samsungcloud.tv" in l or s.startswith("samsung tv"):
        return "samsung"
    if "jmp2.uk/plu-" in u or "pluto.tv" in u or "images.pluto.tv" in l or s.startswith("pluto tv"):
        return "pluto"
    if "plex.tv" in u or s.startswith("plex"):
        return "plex"
    return ""


class _NoRedirectHandler(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


_NO_REDIR_OPENER = urllib.request.build_opener(_NoRedirectHandler)


def resolve_direct_samsung_url(url: str, timeout: float = 8.0) -> str:
    """Resolve jmp2.uk/stvp-* redirects to direct CORS-enabled CDN URLs unless backed by Pluto/JWT."""
    if "jmp2.uk/stvp-" not in url and "jmp2.uk/sam-" not in url:
        return url
    curr = url
    for _ in range(4):
        req = urllib.request.Request(curr, method="GET", headers={"User-Agent": USER_AGENT})
        try:
            with _NO_REDIR_OPENER.open(req, timeout=timeout) as resp:
                return resp.geturl() or curr
        except urllib.error.HTTPError as e:
            if e.code in (301, 302, 303, 307, 308):
                loc = e.headers.get("Location")
                if not loc:
                    return url
                low = loc.lower()
                if "pluto.tv" in low or "authtoken=" in low or "jwt=" in low:
                    return url
                curr = loc
                continue
            return url
        except Exception:
            return url
    return curr


def parse_fast_m3u(m3u_text: str, cc_upper: str, provider: str) -> List[Dict[str, Any]]:
    """Parse BuddyChewChew Samsung TV Plus / Pluto TV / Plex M3U playlists."""
    entries: List[Dict[str, Any]] = []
    curr: Optional[Dict[str, Any]] = None

    for raw_line in m3u_text.splitlines():
        line = raw_line.strip()
        if not line:
            continue
        if line.startswith("#EXTINF:"):
            id_m = re.search(r'tvg-id="([^"]*)"', line)
            chno_m = re.search(r'tvg-chno="([^"]*)"', line)
            name_m = re.search(r'tvg-name="([^"]*)"', line)
            logo_m = re.search(r'tvg-logo="([^"]*)"', line)
            group_m = re.search(r'group-title="([^"]*)"', line)
            comma_name = line.rsplit(",", 1)[-1].strip()
            name = (name_m.group(1) if name_m and name_m.group(1).strip() else comma_name).strip()
            curr = {
                "cc": cc_upper,
                "provider": provider,
                "tvg_id": (id_m.group(1) if id_m else "").strip(),
                "lcn": parse_lcn_value(chno_m.group(1) if chno_m else None),
                "name": name,
                "logo": (logo_m.group(1) if logo_m else "").strip(),
                "group": (group_m.group(1) if group_m else "").strip(),
            }
        elif curr is not None and not line.startswith("#"):
            url = line.strip()
            if url.startswith(("http://", "https://")) and curr["name"]:
                curr["type"] = detect_stream_type(url)
                curr["url"] = url
                entries.append(curr)
            curr = None

    return entries


def fetch_all_fast_entries(
    workers: int,
    cache_dir: Optional[str],
    filter_countries: Optional[Set[str]],
) -> List[Dict[str, Any]]:
    """Fetch Samsung TV Plus, Pluto TV, and Plex playlists per country concurrently."""
    tasks: List[Tuple[str, str, str]] = []
    for provider, regions in FAST_PLAYLIST_REGIONS.items():
        for reg in regions:
            cc_upper = "UK" if reg == "gb" else reg.upper()
            if filter_countries and cc_upper not in filter_countries:
                continue
            tasks.append((provider, reg, cc_upper))

    if not tasks:
        return []

    def _fetch_one(item: Tuple[str, str, str]) -> List[Dict[str, Any]]:
        provider, reg, cc_upper = item
        url = f"{BUDDY_FAST_PLAYLISTS_BASE}/{provider}_{reg}.m3u"
        try:
            raw = fetch_bytes(
                url,
                cache_dir=cache_dir,
                cache_name=f"fast_{provider}_{reg}.m3u",
                timeout=20.0,
            )
            return parse_fast_m3u(raw.decode("utf-8", errors="replace"), cc_upper, provider)
        except Exception:
            return []

    all_entries: List[Dict[str, Any]] = []
    with concurrent.futures.ThreadPoolExecutor(max_workers=min(12, max(1, workers))) as executor:
        for res in executor.map(_fetch_one, tasks):
            all_entries.extend(res)

    samsung_urls = sorted({
        e["url"] for e in all_entries
        if e["provider"] == "samsungtvplus" and ("jmp2.uk/stvp-" in e["url"] or "jmp2.uk/sam-" in e["url"])
    })
    if samsung_urls:
        print(f"Resolving {len(samsung_urls)} Samsung TV Plus redirect URLs to direct CDNs...")
        with concurrent.futures.ThreadPoolExecutor(max_workers=min(32, max(8, workers))) as executor:
            resolved_map = dict(zip(samsung_urls, executor.map(resolve_direct_samsung_url, samsung_urls)))
        direct_cnt = sum(1 for k, v in resolved_map.items() if v != k)
        print(f"  - Direct CDN URLs resolved: {direct_cnt}/{len(samsung_urls)}")
        for e in all_entries:
            if e["url"] in resolved_map:
                e["url"] = resolved_map[e["url"]]
                e["type"] = detect_stream_type(e["url"])

    return all_entries


def fetch_and_extract_country_epg(
    cc_lower: str,
    urls: List[str],
    channels_list: List[Dict[str, Any]],
    candidate_ids_by_idx: List[List[str]],
    min_unix_ms: int,
    max_unix_ms: int,
    cache_dir: Optional[str],
) -> Tuple[str, Dict[str, List[Dict[str, Any]]], Dict[int, str]]:
    """
    Download and stream-parse XMLTV EPG feeds for one country and match programmes
    to the channels in channels_list.
    Returns (cc_lower, { xmltv_id: [programmes] }, { channel_index: xmltv_id }).
    """
    target_ids_lower: Set[str] = set()
    target_norms: Set[str] = set()
    for idx, ch in enumerate(channels_list):
        norm_n = normalize_name(ch["name"])
        for var in epg_name_variants(ch["name"]):
            target_norms.add(var)
        if cc_lower == "it" and norm_n in IT_EPG_ALIASES:
            for alias in IT_EPG_ALIASES[norm_n]:
                norm_a = normalize_name(alias)
                if norm_a:
                    target_norms.add(norm_a)
        for cand in (candidate_ids_by_idx[idx] if idx < len(candidate_ids_by_idx) else []):
            if cand:
                low = cand.lower()
                target_ids_lower.add(low)
                target_ids_lower.add(low.split("@", 1)[0])

    merged_names: Dict[str, List[str]] = {}
    merged_progs: Dict[str, List[Dict[str, Any]]] = {}
    matched_epg: Dict[str, List[Dict[str, Any]]] = {}
    channel_epg_ids: Dict[int, str] = {}

    for url in urls:
        # Skip heavy epgshare01 fallback only when primary XMLTV sources already achieved solid coverage
        if (
            "epgshare01.online" in url
            and cc_lower != "it"
            and len(channel_epg_ids) >= max(1, int(len(channels_list) * 0.5))
        ):
            continue
        try:
            url_hash = hashlib.md5(url.encode("utf-8")).hexdigest()[:10]
            ext = ".xml.gz" if url.endswith(".gz") else ".xml"
            raw_bytes = fetch_bytes(
                url,
                cache_dir=cache_dir,
                cache_name=f"xmltv_{url_hash}{ext}",
                timeout=25.0,
            )
            ch_names, progs = parse_xmltv_for_targets(
                raw_bytes,
                target_ids_lower=target_ids_lower,
                target_norms=target_norms,
                min_unix_ms=min_unix_ms,
                max_unix_ms=max_unix_ms,
                max_progs_per_channel=48,
            )
            for cid, names in ch_names.items():
                if cid not in merged_names:
                    merged_names[cid] = names
            for cid, plist in progs.items():
                if cid not in merged_progs and plist:
                    merged_progs[cid] = plist

            if merged_progs:
                by_exact, by_base, by_norm = build_epg_lookup(merged_names, merged_progs)
                for idx, ch in enumerate(channels_list):
                    if idx in channel_epg_ids:
                        continue
                    cands = candidate_ids_by_idx[idx] if idx < len(candidate_ids_by_idx) else []
                    extra_aliases = IT_EPG_ALIASES.get(normalize_name(ch["name"])) if cc_lower == "it" else None
                    epg_id = match_channel_to_epg_id(
                        ch["name"], cands, by_exact, by_base, by_norm, extra_aliases=extra_aliases
                    )
                    if epg_id and epg_id in merged_progs:
                        channel_epg_ids[idx] = epg_id
                        matched_epg[epg_id] = merged_progs[epg_id]
        except Exception:
            continue

    return cc_lower, matched_epg, channel_epg_ids


def dedupe_bucket(channels_list: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    """
    Collapse duplicate channels within a single provider bucket (e.g. multiple HD/SD or
    regional feeds sharing the same canonical name). Keeps the highest-ranked entry as
    primary and merges fallback URL, logo, LCN, and EPG candidates from duplicates.
    """
    groups: Dict[str, List[Dict[str, Any]]] = defaultdict(list)
    for ch in channels_list:
        key = canonical_channel_key(ch.get("name", "")) or ch.get("name", "").casefold()
        groups[key].append(ch)

    def entry_rank(ch: Dict[str, Any]) -> Tuple[int, ...]:
        return (
            1 if ch.get("_lcn_curated") else 0,
            1 if ch.get("_is_main_feed") else 0,
            1 if (ch.get("url") or "").startswith("https://") else 0,
            1 if not ch.get("geoblocked") else 0,
            1 if not ch.get("feed") else 0,
            1 if ch.get("uhd") else 0,
            1 if ch.get("hd") else 0,
            1 if ch.get("logo") else 0,
            1 if ch.get("_cands") else 0,
        )

    deduped: List[Dict[str, Any]] = []
    for items in groups.values():
        if len(items) == 1:
            winner = items[0]
            winner.pop("_is_main_feed", None)
            deduped.append(winner)
            continue

        ranked = sorted(items, key=entry_rank, reverse=True)
        winner = ranked[0]
        seen_cands: Set[str] = set()
        merged_cands: List[str] = []
        for c in winner.get("_cands") or []:
            if c and c not in seen_cands:
                seen_cands.add(c)
                merged_cands.append(c)

        winner_url = winner.get("url")
        for loser in ranked[1:]:
            l_url = loser.get("url")
            l_type = loser.get("type")
            if (
                "fallback" not in winner
                and l_url
                and l_url != winner_url
                and l_type in ("hls", "dash", "direct")
            ):
                winner["fallback"] = {"type": l_type, "url": l_url}
            if not winner.get("logo") and loser.get("logo"):
                winner["logo"] = loser["logo"]
                if loser.get("logoRatio") is not None and winner.get("logoRatio") is None:
                    winner["logoRatio"] = loser["logoRatio"]
            if winner.get("_real_lcn") is None and loser.get("_real_lcn") is not None:
                winner["_real_lcn"] = loser["_real_lcn"]
                if loser.get("_lcn_curated"):
                    winner["_lcn_curated"] = True
            for c in loser.get("_cands") or []:
                if c and c not in seen_cands:
                    seen_cands.add(c)
                    merged_cands.append(c)

        if merged_cands:
            winner["_cands"] = merged_cands
        winner.pop("_is_main_feed", None)
        deduped.append(winner)

    return deduped


def sort_and_assign_lcns(channels_list: List[Dict[str, Any]]) -> Tuple[int, int]:
    """
    Sort a country's regular channels by national LCN (<1000) ascending followed by
    unnumbered regular channels alphabetically starting right after the max national LCN.
    FAST sections (Samsung TV Plus, Pluto TV, Plex) are ordered in clean separate bands
    (4001+, 5001+, 6001+) so they never inflate regular channel LCNs above 1000.
    Returns (real_lcn_count, total_count).
    """
    regular_ch: List[Dict[str, Any]] = []
    samsung_ch: List[Dict[str, Any]] = []
    pluto_ch: List[Dict[str, Any]] = []
    plex_ch: List[Dict[str, Any]] = []

    for ch in channels_list:
        prov = detect_fast_provider(ch.get("url", ""), ch.get("logo", ""), ch.get("subtitle", ""))
        if prov == "samsung":
            samsung_ch.append(ch)
        elif prov == "pluto":
            pluto_ch.append(ch)
        elif prov == "plex":
            plex_ch.append(ch)
        else:
            regular_ch.append(ch)

    regular_ch = dedupe_bucket(regular_ch)
    samsung_ch = dedupe_bucket(samsung_ch)
    pluto_ch = dedupe_bucket(pluto_ch)
    plex_ch = dedupe_bucket(plex_ch)

    # 1. Regular terrestrial / IPTV channels
    reg_real = [ch for ch in regular_ch if ch.get("_real_lcn") is not None and 0 < float(ch["_real_lcn"]) < 1000]
    reg_seq = [ch for ch in regular_ch if ch not in reg_real]

    reg_real.sort(key=lambda ch: (float(ch["_real_lcn"]), 0 if ch.get("_lcn_curated") else 1, ch["name"].casefold()))
    reg_seq.sort(key=lambda ch: ch["name"].casefold())

    max_reg_real = max((float(ch["_real_lcn"]) for ch in reg_real), default=0.0)
    next_reg_lcn = (int(max_reg_real) + 1) if reg_real else 1

    ordered: List[Dict[str, Any]] = []
    for ch in reg_real:
        ch["lcn"] = ch.pop("_real_lcn")
        ch.pop("_lcn_curated", None)
        ordered.append(ch)
    for ch in reg_seq:
        ch.pop("_real_lcn", None)
        ch.pop("_lcn_curated", None)
        ch["lcn"] = next_reg_lcn
        next_reg_lcn += 1
        ordered.append(ch)

    # 2. Samsung TV Plus (4001+ official Samsung channel numbers where available)
    sam_real = [ch for ch in samsung_ch if ch.get("_real_lcn") is not None and float(ch["_real_lcn"]) >= 4000]
    sam_seq = [ch for ch in samsung_ch if ch not in sam_real]
    sam_real.sort(key=lambda ch: (float(ch["_real_lcn"]), ch["name"].casefold()))
    sam_seq.sort(key=lambda ch: ch["name"].casefold())
    next_sam_lcn = max(4001, next_reg_lcn, int(max((float(ch["_real_lcn"]) for ch in sam_real), default=4000)) + 1)
    for ch in sam_real:
        ch["lcn"] = ch.pop("_real_lcn")
        ch.pop("_lcn_curated", None)
        ordered.append(ch)
    for ch in sam_seq:
        ch.pop("_real_lcn", None)
        ch.pop("_lcn_curated", None)
        ch["lcn"] = next_sam_lcn
        next_sam_lcn += 1
        ordered.append(ch)

    # 3. Pluto TV (5001+ clean band, sorted by Pluto LCN hint then name)
    pluto_ch.sort(key=lambda ch: (ch.get("_real_lcn") is None, float(ch.get("_real_lcn") or 0), ch["name"].casefold()))
    next_plu_lcn = max(5001, next_sam_lcn)
    for ch in pluto_ch:
        ch.pop("_real_lcn", None)
        ch.pop("_lcn_curated", None)
        ch["lcn"] = next_plu_lcn
        next_plu_lcn += 1
        ordered.append(ch)

    # 4. Plex (6001+ clean band, sorted alphabetically)
    plex_ch.sort(key=lambda ch: ch["name"].casefold())
    next_plex_lcn = max(6001, next_plu_lcn)
    for ch in plex_ch:
        ch.pop("_real_lcn", None)
        ch.pop("_lcn_curated", None)
        ch["lcn"] = next_plex_lcn
        next_plex_lcn += 1
        ordered.append(ch)

    channels_list[:] = ordered
    return len(reg_real) + len(sam_real), len(ordered)


def main() -> None:
    parser = argparse.ArgumentParser(
        description="Scrape iptv-org + Free-TV channels with LCN sorting and EPG extraction."
    )
    parser.add_argument(
        "--output-dir",
        default=DEFAULT_OUTPUT_DIR,
        help=f"Directory for channel JSON files (default: {DEFAULT_OUTPUT_DIR})",
    )
    parser.add_argument(
        "--epg-dir",
        default=DEFAULT_EPG_DIR,
        help=f"Directory for EPG JSON files (default: {DEFAULT_EPG_DIR})",
    )
    parser.add_argument(
        "--fast-dir",
        default=DEFAULT_FAST_DIR,
        help=f"Directory for curated FAST JSON files (default: {DEFAULT_FAST_DIR})",
    )
    parser.add_argument(
        "--countries",
        help="Comma-separated ISO country codes to build (e.g. it,us,uk)",
    )
    parser.add_argument(
        "--check-streams",
        action="store_true",
        help="Concurrently verify stream URLs before writing JSONs",
    )
    parser.add_argument(
        "--timeout",
        type=float,
        default=4.0,
        help="Stream check timeout in seconds (default: 4.0)",
    )
    parser.add_argument(
        "--workers",
        type=int,
        default=24,
        help="Concurrent worker threads (default: 24)",
    )
    parser.add_argument(
        "--no-epg",
        action="store_true",
        help="Skip extracting EPG schedules",
    )
    parser.add_argument(
        "--epg-hours",
        type=int,
        default=72,
        help="Future EPG window in hours (default: 72)",
    )
    parser.add_argument(
        "--no-freetv",
        action="store_true",
        help="Skip merging Free-TV/IPTV curated HD playlist & LCNs",
    )
    parser.add_argument(
        "--no-fast",
        action="store_true",
        help="Skip merging Samsung TV Plus / Pluto TV / Plex FAST playlists",
    )
    parser.add_argument(
        "--include-nsfw",
        action="store_true",
        help="Include NSFW channels (marked with adult: true)",
    )
    parser.add_argument(
        "--exclude-geoblocked",
        action="store_true",
        help="Exclude streams labeled Geo-blocked",
    )
    parser.add_argument(
        "--cache-dir",
        help="Optional directory to cache downloaded API & XMLTV files",
    )
    parser.add_argument(
        "--pretty",
        action="store_true",
        help="Pretty-print per-country JSON files instead of compact JSON",
    )
    parser.add_argument(
        "--dry-run",
        action="store_true",
        help="Preview stats without writing files",
    )
    parser.add_argument(
        "--verbose",
        action="store_true",
        help="Print per-country breakdown",
    )
    args = parser.parse_args()

    filter_countries: Optional[Set[str]] = None
    if args.countries:
        filter_countries = {c.strip().upper() for c in args.countries.split(",") if c.strip()}
        if "GB" in filter_countries:
            filter_countries.add("UK")

    t0 = time.time()
    print("Fetching iptv-org datasets...")
    datasets: Dict[str, Any] = {}
    try:
        for name in API_ENDPOINTS:
            datasets[name] = fetch_api_json(name, cache_dir=args.cache_dir)
            print(f"  - {name}: {len(datasets[name])} records")
    except Exception as e:
        print(f"Error fetching iptv-org API data: {e}", file=sys.stderr)
        sys.exit(1)

    countries_map: Dict[str, Dict[str, Any]] = {
        c["code"]: c for c in datasets["countries.json"] if c.get("code")
    }
    countries_by_name: Dict[str, str] = {
        c["name"].lower(): c["code"] for c in datasets["countries.json"] if c.get("code") and c.get("name")
    }
    countries_by_name["uk"] = "UK"
    countries_by_name["usa"] = "US"

    valid_country_codes = set(countries_map.keys())
    channels_map: Dict[str, Dict[str, Any]] = {
        c["id"]: c for c in datasets["channels.json"] if c.get("id")
    }
    feeds_by_key: Dict[Tuple[str, Optional[str]], Dict[str, Any]] = {
        (f["channel"], f.get("id")): f for f in datasets["feeds.json"] if f.get("channel")
    }
    logos_by_channel: Dict[str, List[Dict[str, Any]]] = defaultdict(list)
    for logo in datasets["logos.json"]:
        if logo.get("channel"):
            logos_by_channel[logo["channel"]].append(logo)
    blocked_ids: Set[str] = {
        b["channel"] for b in datasets["blocklist.json"] if b.get("channel")
    }

    # Index iptv-org guides.json (channel, feed) -> [site_id, channel@feed, channel]
    guides_by_channel: Dict[Tuple[str, str], List[str]] = defaultdict(list)
    for g in datasets["guides.json"]:
        cid = g.get("channel")
        if not cid:
            continue
        fid = g.get("feed") or ""
        if g.get("site_id"):
            guides_by_channel[(cid, fid)].append(g["site_id"])
            guides_by_channel[(cid, "")].append(g["site_id"])

    curated_lcn_by_norm, curated_epg_by_norm, curated_lcns_by_cc, curated_norms_by_cc = load_curated_lcns()

    # Group playable streams by (country_code, channel_id, feed_id)
    grouped: Dict[str, Dict[Tuple[str, str], List[Dict[str, Any]]]] = defaultdict(
        lambda: defaultdict(list)
    )
    skipped_unmatched = 0
    skipped_blocked = 0
    skipped_non_http = 0
    skipped_geo = 0

    for stream in datasets["streams.json"]:
        cid = stream.get("channel")
        if not cid or cid not in channels_map:
            skipped_unmatched += 1
            continue
        if cid in blocked_ids:
            skipped_blocked += 1
            continue

        ch = channels_map[cid]
        if ch.get("closed"):
            skipped_blocked += 1
            continue
        if ch.get("is_nsfw") and not args.include_nsfw:
            skipped_blocked += 1
            continue

        url = (stream.get("url") or "").strip()
        if not url.startswith(("http://", "https://")):
            skipped_non_http += 1
            continue

        if args.exclude_geoblocked and "Geo-blocked" in (stream.get("labels") or []):
            skipped_geo += 1
            continue

        target_countries = resolve_stream_countries(stream, ch, feeds_by_key, valid_country_codes)
        fid = stream.get("feed") or ""
        for cc in target_countries:
            if filter_countries and cc not in filter_countries:
                continue
            grouped[cc][(cid, fid)].append(stream)

    if args.check_streams:
        unique_urls: Dict[str, Optional[str]] = {}
        for cc_entries in grouped.values():
            for st_list in cc_entries.values():
                for st in st_list:
                    unique_urls.setdefault(st["url"], st.get("user_agent"))

        print(f"Checking {len(unique_urls)} unique stream URLs (timeout={args.timeout}s, workers={args.workers})...")
        live_urls: Set[str] = set()
        with concurrent.futures.ThreadPoolExecutor(max_workers=args.workers) as executor:
            futures = [
                executor.submit(check_stream_url, item, args.timeout)
                for item in unique_urls.items()
            ]
            done = 0
            for future in concurrent.futures.as_completed(futures):
                url, ok = future.result()
                if ok:
                    live_urls.add(url)
                done += 1
                if done % 500 == 0 or done == len(unique_urls):
                    print(f"  Checked {done}/{len(unique_urls)} streams ({len(live_urls)} live)")

        filtered_grouped: Dict[str, Dict[Tuple[str, str], List[Dict[str, Any]]]] = defaultdict(
            lambda: defaultdict(list)
        )
        for cc, cc_entries in grouped.items():
            for key, st_list in cc_entries.items():
                alive = [st for st in st_list if st["url"] in live_urls]
                if alive:
                    filtered_grouped[cc][key] = alive
        grouped = filtered_grouped

    # Parse Free-TV/IPTV for extra channels + real LCNs + tvg-ids
    freetv_entries: List[Dict[str, Any]] = []
    freetv_lcn_by_id: Dict[Tuple[str, str], Union[int, float]] = {}
    freetv_lcn_by_norm: Dict[Tuple[str, str], Union[int, float]] = {}
    freetv_id_by_norm: Dict[Tuple[str, str], str] = {}
    freetv_per_category_ccs: Set[str] = set()

    if not args.no_freetv:
        try:
            print("Fetching Free-TV/IPTV curated playlist...")
            ftv_bytes = fetch_bytes(
                FREE_TV_M3U_URL,
                cache_dir=args.cache_dir,
                cache_name="freetv_playlist.m3u8",
                timeout=20.0,
            )
            freetv_entries = parse_freetv_playlist(
                ftv_bytes.decode("utf-8", errors="replace"),
                countries_map,
                countries_by_name,
            )
            print(f"  - Free-TV/IPTV parsed: {len(freetv_entries)} entries")
            freetv_lcn_names: Dict[str, Dict[int, Set[str]]] = defaultdict(lambda: defaultdict(set))
            for ftv in freetv_entries:
                if ftv["lcn"] is not None and 1 <= int(ftv["lcn"]) <= 3:
                    freetv_lcn_names[ftv["cc"].lower()][int(ftv["lcn"])].add(normalize_name(ftv["name"]))
            freetv_per_category_ccs = {
                cc_low
                for cc_low, by_num in freetv_lcn_names.items()
                if len(by_num[1]) >= 3 and len(by_num[2]) >= 3 and len(by_num[3]) >= 3
            }

            for ftv in freetv_entries:
                cc_low = ftv["cc"].lower()
                norm_n = normalize_name(ftv["name"])
                if ftv["tvg_id"]:
                    freetv_id_by_norm.setdefault((cc_low, norm_n), ftv["tvg_id"])
                if (
                    ftv["lcn"] is not None
                    and 0 < float(ftv["lcn"]) < 1000
                    and cc_low not in freetv_per_category_ccs
                    and not (
                        cc_low in curated_lcns_by_cc
                        and norm_n not in curated_norms_by_cc.get(cc_low, set())
                        and int(ftv["lcn"]) in curated_lcns_by_cc[cc_low]
                    )
                ):
                    if ftv["tvg_id"]:
                        freetv_lcn_by_id.setdefault((cc_low, ftv["tvg_id"].lower()), ftv["lcn"])
                    if norm_n:
                        freetv_lcn_by_norm.setdefault((cc_low, norm_n), ftv["lcn"])
        except Exception as e:
            print(f"Warning: could not fetch Free-TV/IPTV ({e})", file=sys.stderr)

    countries_index: Dict[str, Dict[str, Any]] = {}
    per_country_payloads: Dict[str, Dict[str, Any]] = {}
    epg_candidates_by_cc: Dict[str, List[List[str]]] = {}

    for cc in sorted(grouped.keys(), key=lambda code: countries_map[code]["name"].lower()):
        cc_lower = cc.lower()
        cc_info = countries_map[cc]
        cc_entries = grouped[cc]

        feeds_per_channel: Dict[str, int] = defaultdict(int)
        for cid, _fid in cc_entries.keys():
            feeds_per_channel[cid] += 1

        sorted_keys = sorted(
            cc_entries.keys(),
            key=lambda k: (channels_map[k[0]]["name"].casefold(), k[1].casefold()),
        )

        channel_list: List[Dict[str, Any]] = []
        cand_list: List[List[str]] = []
        for idx, (cid, fid) in enumerate(sorted_keys, start=1):
            ch = channels_map[cid]
            ranked_streams = sorted(cc_entries[(cid, fid)], key=stream_rank, reverse=True)
            feed_obj = feeds_by_key.get((cid, fid or None))
            logo_url, logo_ratio = select_best_logo(cid, fid or None, logos_by_channel)
            entry = build_channel_entry(
                lcn=idx,
                channel=ch,
                feed_info=feed_obj,
                ranked_streams=ranked_streams,
                logo_url=logo_url,
                logo_ratio=logo_ratio,
                show_feed_in_subtitle=feeds_per_channel[cid] > 1,
            )

            norm_n = normalize_name(ch["name"])
            curated_lcn = curated_lcn_by_norm.get((cc_lower, norm_n))
            if curated_lcn is not None:
                entry["_real_lcn"] = curated_lcn
                entry["_lcn_curated"] = True
            else:
                real_lcn = (
                    freetv_lcn_by_id.get((cc_lower, cid.lower()))
                    or freetv_lcn_by_norm.get((cc_lower, norm_n))
                )
                if real_lcn is not None:
                    entry["_real_lcn"] = real_lcn

            cands = []
            if fid:
                cands.append(f"{cid}@{fid}")
            cands.append(cid)
            cands.extend(guides_by_channel.get((cid, fid), []))
            cands.extend(guides_by_channel.get((cid, ""), []))
            if (cc_lower, norm_n) in freetv_id_by_norm:
                cands.append(freetv_id_by_norm[(cc_lower, norm_n)])
            if (cc_lower, norm_n) in curated_epg_by_norm:
                cands.append(curated_epg_by_norm[(cc_lower, norm_n)])

            entry["_cands"] = cands
            channel_list.append(entry)

        if channel_list:
            countries_index[cc_lower] = {
                "name": cc_info["name"],
                "flag": cc_info.get("flag", ""),
                "count": len(channel_list),
            }
            per_country_payloads[cc_lower] = {
                "country": cc_lower,
                "name": cc_info["name"],
                "flag": cc_info.get("flag", ""),
                "channels": channel_list,
            }

    # Merge Free-TV/IPTV entries (new channels, fallbacks, logos, LCNs)
    freetv_added = 0
    freetv_fallbacks = 0
    for ftv in freetv_entries:
        cc_upper = ftv["cc"]
        if filter_countries and cc_upper not in filter_countries:
            continue
        cc_lower = cc_upper.lower()
        cc_info = countries_map[cc_upper]
        if cc_lower not in per_country_payloads:
            per_country_payloads[cc_lower] = {
                "country": cc_lower,
                "name": cc_info["name"],
                "flag": cc_info.get("flag", ""),
                "channels": [],
            }
            countries_index[cc_lower] = {
                "name": cc_info["name"],
                "flag": cc_info.get("flag", ""),
                "count": 0,
            }

        ch_list = per_country_payloads[cc_lower]["channels"]
        ftv_norm = normalize_name(ftv["name"])
        existing = next((c for c in ch_list if normalize_name(c["name"]) == ftv_norm), None)

        ftv_valid_lcn = (
            ftv["lcn"]
            if (
                ftv["lcn"] is not None
                and 0 < float(ftv["lcn"]) < 1000
                and cc_lower not in freetv_per_category_ccs
                and not (
                    cc_lower in curated_lcns_by_cc
                    and ftv_norm not in curated_norms_by_cc.get(cc_lower, set())
                    and int(ftv["lcn"]) in curated_lcns_by_cc[cc_lower]
                )
            )
            else curated_lcn_by_norm.get((cc_lower, ftv_norm))
        )

        if existing:
            if "fallback" not in existing and existing["url"] != ftv["url"] and ftv["type"] in ("hls", "dash", "direct"):
                existing["fallback"] = {"type": ftv["type"], "url": ftv["url"]}
                freetv_fallbacks += 1
            if not existing.get("logo") and ftv["logo"]:
                existing["logo"] = ftv["logo"]
            if existing.get("_real_lcn") is None and ftv_valid_lcn is not None:
                existing["_real_lcn"] = ftv_valid_lcn
            if ftv["tvg_id"]:
                existing.setdefault("_cands", []).append(ftv["tvg_id"])
        else:
            new_entry: Dict[str, Any] = {
                "lcn": len(ch_list) + 1,
                "name": ftv["name"],
                "type": ftv["type"],
                "url": ftv["url"],
            }
            if ftv["logo"]:
                new_entry["logo"] = ftv["logo"]
            if ftv["type"] in ("hls", "dash", "direct") and ftv["url"].startswith("http://"):
                new_entry["http"] = True
            if ftv["geoblocked"]:
                new_entry["geoblocked"] = True
            if ftv_valid_lcn is not None:
                new_entry["_real_lcn"] = ftv_valid_lcn
            cands = [ftv["tvg_id"]] if ftv["tvg_id"] else []
            if (cc_lower, ftv_norm) in curated_epg_by_norm:
                cands.append(curated_epg_by_norm[(cc_lower, ftv_norm)])
            new_entry["_cands"] = cands
            ch_list.append(new_entry)
            freetv_added += 1

    # Merge BuddyChewChew / i.mjh.nz FAST playlists (Samsung TV Plus, Pluto TV, Plex)
    fast_added = 0
    fast_enriched = 0
    if not args.no_fast:
        print("Fetching FAST playlists (Samsung TV Plus, Pluto TV, Plex)...")
        fast_entries = fetch_all_fast_entries(args.workers, args.cache_dir, filter_countries)
        print(f"  - FAST playlists parsed: {len(fast_entries)} entries")

        existing_fast_idx: Dict[str, Dict[Tuple[str, str], Dict[str, Any]]] = {}
        for cc_low, payload in per_country_payloads.items():
            idx_map: Dict[Tuple[str, str], Dict[str, Any]] = {}
            for ch in payload["channels"]:
                prov = detect_fast_provider(ch.get("url", ""), ch.get("logo", ""))
                idx_map.setdefault((normalize_name(ch["name"]), prov), ch)
            existing_fast_idx[cc_low] = idx_map

        for f_ent in fast_entries:
            cc_upper = f_ent["cc"]
            if cc_upper not in countries_map:
                continue
            cc_lower = cc_upper.lower()
            cc_info = countries_map[cc_upper]
            if cc_lower not in per_country_payloads:
                per_country_payloads[cc_lower] = {
                    "country": cc_lower,
                    "name": cc_info["name"],
                    "flag": cc_info.get("flag", ""),
                    "channels": [],
                }
                countries_index[cc_lower] = {
                    "name": cc_info["name"],
                    "flag": cc_info.get("flag", ""),
                    "count": 0,
                }
                existing_fast_idx[cc_lower] = {}

            ch_list = per_country_payloads[cc_lower]["channels"]
            idx_map = existing_fast_idx[cc_lower]
            f_norm = normalize_name(f_ent["name"])
            short_prov = "samsung" if f_ent["provider"] == "samsungtvplus" else ("pluto" if f_ent["provider"] == "plutotv" else "plex")
            match = idx_map.get((f_norm, short_prov))

            if match:
                if f_ent["provider"] in ("samsungtvplus", "plutotv") and f_ent["url"] != match.get("url"):
                    if "fallback" not in match:
                        match["fallback"] = {"type": f_ent["type"], "url": f_ent["url"]}
                if not match.get("logo") and f_ent["logo"]:
                    match["logo"] = f_ent["logo"]
                if match.get("_real_lcn") is None and f_ent["lcn"] is not None:
                    match["_real_lcn"] = f_ent["lcn"]
                if f_ent["tvg_id"]:
                    match.setdefault("_cands", []).append(f_ent["tvg_id"])
                fast_enriched += 1
            else:
                prov_label = FAST_PROVIDER_LABELS.get(f_ent["provider"], f_ent["provider"])
                sub_parts = [prov_label]
                if f_ent.get("group"):
                    sub_parts.append(f_ent["group"])
                new_entry: Dict[str, Any] = {
                    "lcn": len(ch_list) + 1,
                    "name": f_ent["name"],
                    "type": f_ent["type"],
                    "url": f_ent["url"],
                    "subtitle": " · ".join(sub_parts),
                }
                if f_ent.get("group"):
                    new_entry["category"] = f_ent["group"]
                if f_ent.get("logo"):
                    new_entry["logo"] = f_ent["logo"]
                if f_ent["url"].startswith("http://"):
                    new_entry["http"] = True
                if f_ent["lcn"] is not None:
                    new_entry["_real_lcn"] = f_ent["lcn"]
                new_entry["_cands"] = [f_ent["tvg_id"]] if f_ent.get("tvg_id") else []
                ch_list.append(new_entry)
                idx_map[(f_norm, short_prov)] = new_entry
                fast_added += 1

    # Sort every country by real LCN ascending, then alphabetically
    total_channels = 0
    total_real_lcn = 0
    for cc_lower, payload in per_country_payloads.items():
        real_cnt, total_cnt = sort_and_assign_lcns(payload["channels"])
        total_real_lcn += real_cnt
        total_channels += total_cnt
        countries_index[cc_lower]["count"] = total_cnt
        epg_candidates_by_cc[cc_lower] = [ch.pop("_cands", []) for ch in payload["channels"]]

    # Extract EPG schedules per country
    epg_payloads: Dict[str, Dict[str, Any]] = {}
    epg_matched_channels = 0
    if not args.no_epg:
        print("\nDiscovering EPG XMLTV sources...")
        epg_urls_by_cc = discover_epg_sources(guides_data=datasets["guides.json"])
        now_ms = int(datetime.now(timezone.utc).timestamp() * 1000)
        min_ms = now_ms - 2 * 3600 * 1000
        max_ms = now_ms + args.epg_hours * 3600 * 1000

        target_epg_ccs = [cc for cc in per_country_payloads.keys() if cc in epg_urls_by_cc]
        print(f"Extracting EPG for {len(target_epg_ccs)} countries (window: -2h..+{args.epg_hours}h)...")

        with concurrent.futures.ThreadPoolExecutor(max_workers=min(10, args.workers)) as executor:
            futures = [
                executor.submit(
                    fetch_and_extract_country_epg,
                    cc,
                    epg_urls_by_cc[cc],
                    per_country_payloads[cc]["channels"],
                    epg_candidates_by_cc[cc],
                    min_ms,
                    max_ms,
                    args.cache_dir,
                )
                for cc in target_epg_ccs
            ]
            done_epg = 0
            for future in concurrent.futures.as_completed(futures):
                cc_lower, matched_epg, ch_epg_ids = future.result()
                done_epg += 1
                if matched_epg and ch_epg_ids:
                    for ch_idx, epg_id in ch_epg_ids.items():
                        per_country_payloads[cc_lower]["channels"][ch_idx]["epg"] = {
                            "source": "epg",
                            "id": epg_id,
                        }
                    epg_payloads[cc_lower] = {"epg": matched_epg}
                    countries_index[cc_lower]["hasEpg"] = True
                    epg_matched_channels += len(ch_epg_ids)
                    if args.verbose:
                        print(f"  [EPG {cc_lower}] matched {len(ch_epg_ids)} channels")
                if done_epg % 20 == 0 or done_epg == len(target_epg_ccs):
                    print(f"  EPG progress: {done_epg}/{len(target_epg_ccs)} countries ({epg_matched_channels} channels matched)")

    if args.verbose:
        for cc_lower, payload in per_country_payloads.items():
            print(f"  [{cc_lower}] {payload.get('flag', '')} {payload['name']}: {len(payload['channels'])} channels")

    print("\n" + "=" * 60)
    print(f"iptv-org + Free-TV + LCN + EPG summary ({time.time() - t0:.2f}s):")
    print(f"  - Countries generated:       {len(countries_index)}")
    print(f"  - Total channel entries:     {total_channels}")
    print(f"  - Channels with real LCN:    {total_real_lcn}")
    print(f"  - Free-TV added / fallbacks: {freetv_added} / {freetv_fallbacks}")
    if not args.no_fast:
        print(f"  - FAST added / enriched:     {fast_added} / {fast_enriched}")
    if not args.no_epg:
        print(f"  - Countries with EPG:        {len(epg_payloads)}")
        print(f"  - Channels with live EPG:    {epg_matched_channels}")
    print(f"  - Skipped (no channel id):   {skipped_unmatched}")
    print(f"  - Skipped (blocked/closed):  {skipped_blocked}")
    print(f"  - Skipped (non-HTTP URL):    {skipped_non_http}")
    if args.exclude_geoblocked:
        print(f"  - Skipped (geo-blocked):     {skipped_geo}")
    print("=" * 60)

    if args.dry_run:
        print("Dry run completed. No files written.")
        return

    out_dir = args.output_dir
    if not os.path.isabs(out_dir):
        out_dir = os.path.join(PROJECT_ROOT, out_dir)
    os.makedirs(out_dir, exist_ok=True)

    # On full runs, remove stale country JSON files
    if not filter_countries:
        expected_files = {"countries.json"} | {f"{cc}.json" for cc in per_country_payloads}
        for existing in os.listdir(out_dir):
            if existing.endswith(".json") and existing not in expected_files:
                os.remove(os.path.join(out_dir, existing))

    json_kwargs: Dict[str, Any] = (
        {"indent": 2, "ensure_ascii": False}
        if args.pretty
        else {"separators": (",", ":"), "ensure_ascii": False}
    )

    total_bytes = 0
    for cc_lower, payload in per_country_payloads.items():
        path = os.path.join(out_dir, f"{cc_lower}.json")
        raw = json.dumps(payload, **json_kwargs)
        with open(path, "w", encoding="utf-8") as f:
            f.write(raw)
        total_bytes += len(raw.encode("utf-8"))

    index_path = os.path.join(out_dir, "countries.json")
    index_raw = json.dumps(countries_index, **json_kwargs)
    with open(index_path, "w", encoding="utf-8") as f:
        f.write(index_raw)
    total_bytes += len(index_raw.encode("utf-8"))

    epg_bytes = 0
    if not args.no_epg:
        epg_dir = args.epg_dir
        if not os.path.isabs(epg_dir):
            epg_dir = os.path.join(PROJECT_ROOT, epg_dir)
        os.makedirs(epg_dir, exist_ok=True)

        if not filter_countries:
            for existing in glob.glob(os.path.join(epg_dir, "*.json")):
                base = os.path.basename(existing)
                if base in ("it-dtt.json", "it-fast.json"):
                    continue
                cc_name = base[:-5]
                if cc_name not in epg_payloads:
                    os.remove(existing)

        for cc_lower, epg_obj in epg_payloads.items():
            epg_path = os.path.join(epg_dir, f"{cc_lower}.json")
            raw_epg = json.dumps(epg_obj, separators=(",", ":"), ensure_ascii=False)
            with open(epg_path, "w", encoding="utf-8") as f:
                f.write(raw_epg)
            epg_bytes += len(raw_epg.encode("utf-8"))

    # Write static FAST file + EPG for curated Italy (replaces fast.zappr.stream)
    if not args.no_fast and "it" in per_country_payloads:
        it_channels = per_country_payloads["it"]["channels"]
        it_samsung = [dict(c) for c in it_channels if detect_fast_provider(c.get("url", ""), c.get("logo", ""), c.get("subtitle", "")) == "samsung"]
        it_pluto = [dict(c) for c in it_channels if detect_fast_provider(c.get("url", ""), c.get("logo", ""), c.get("subtitle", "")) == "pluto"]
        it_samsung.sort(key=lambda c: (float(c.get("lcn") or 9999), c["name"].casefold()))
        it_pluto.sort(key=lambda c: (float(c.get("lcn") or 9999), c["name"].casefold()))

        fast_it_list: List[Dict[str, Any]] = []
        next_sam_lcn = 4001
        if it_samsung:
            fast_it_list.append({"categorySeparator": "Samsung TV Plus", "id": "samsung-tv-plus"})
            for ch in it_samsung:
                raw_lcn = ch.get("lcn")
                ch["lcn"] = raw_lcn if isinstance(raw_lcn, (int, float)) and 4000 <= raw_lcn < 5000 else next_sam_lcn
                next_sam_lcn = max(next_sam_lcn + 1, int(ch["lcn"]) + 1)
                fast_it_list.append(ch)
        next_plu_lcn = 5001
        if it_pluto:
            fast_it_list.append({"categorySeparator": "Pluto TV", "id": "pluto-tv"})
            for ch in it_pluto:
                ch["lcn"] = next_plu_lcn
                next_plu_lcn += 1
                fast_it_list.append(ch)

        if fast_it_list:
            fast_dir = args.fast_dir
            if not os.path.isabs(fast_dir):
                fast_dir = os.path.join(PROJECT_ROOT, fast_dir)
            it_fast_dir = os.path.join(fast_dir, "it")
            os.makedirs(it_fast_dir, exist_ok=True)
            it_fast_path = os.path.join(it_fast_dir, "channels.json")
            with open(it_fast_path, "w", encoding="utf-8") as ff:
                json.dump({"channels": fast_it_list}, ff, separators=(",", ":"), ensure_ascii=False)
            print(f"Wrote curated IT FAST list ({len(it_samsung)} Samsung + {len(it_pluto)} Pluto) -> {it_fast_path}")

            if not args.no_epg and "it" in epg_payloads:
                epg_dir_resolved = args.epg_dir
                if not os.path.isabs(epg_dir_resolved):
                    epg_dir_resolved = os.path.join(PROJECT_ROOT, epg_dir_resolved)
                os.makedirs(epg_dir_resolved, exist_ok=True)
                it_epg_map = epg_payloads["it"].get("epg", {})
                it_fast_epg = {}
                for ch in fast_it_list:
                    epg_ref = ch.get("epg")
                    if isinstance(epg_ref, dict) and epg_ref.get("id") in it_epg_map:
                        it_fast_epg[epg_ref["id"]] = it_epg_map[epg_ref["id"]]
                if it_fast_epg:
                    it_fast_epg_path = os.path.join(epg_dir_resolved, "it-fast.json")
                    with open(it_fast_epg_path, "w", encoding="utf-8") as ef:
                        json.dump({"epg": it_fast_epg}, ef, separators=(",", ":"), ensure_ascii=False)
                    print(f"Wrote IT FAST EPG ({len(it_fast_epg)} channels) -> {it_fast_epg_path}")

    print(f"Wrote {len(per_country_payloads)} country files + countries.json to {out_dir} ({total_bytes / (1024 * 1024):.2f} MB)")
    if not args.no_epg:
        print(f"Wrote {len(epg_payloads)} EPG files to {args.epg_dir} ({epg_bytes / (1024 * 1024):.2f} MB)")


if __name__ == "__main__":
    main()
