#!/usr/bin/env python3
"""
fetch_iptv_org.py

Downloads channel, stream, feed, logo, country, and blocklist metadata from the
iptv-org API (https://github.com/iptv-org/api) and builds compact, static,
per-country JSON files under channels/iptv/ plus a lightweight countries.json
index for efficient static hosting in RebornZappr.

Usage:
    python3 scripts/fetch_iptv_org.py [OPTIONS]

Options:
    --output-dir PATH       Output directory (default: channels/iptv)
    --countries CODES       Comma-separated country codes to build (e.g. it,us,uk)
    --check-streams         Verify stream URLs respond with HTTP 200-399 concurrently
    --timeout SECS          Timeout for stream verification in seconds (default: 4.0)
    --workers N             Thread pool size for stream checks (default: 24)
    --include-nsfw          Include NSFW channels (marked with adult: true)
    --exclude-geoblocked    Exclude streams labeled Geo-blocked
    --cache-dir PATH        Cache downloaded iptv-org API JSON files in PATH
    --pretty                Pretty-print per-country JSON files (larger size)
    --dry-run               Preview stats without writing files
    --verbose               Print detailed per-country counts
"""

import argparse
import concurrent.futures
import json
import os
import re
import sys
import time
import urllib.error
import urllib.request
from collections import defaultdict
from typing import Any, Dict, List, Optional, Set, Tuple

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
PROJECT_ROOT = os.path.dirname(SCRIPT_DIR)
DEFAULT_OUTPUT_DIR = os.path.join(PROJECT_ROOT, "channels", "iptv")

IPTV_ORG_API_BASE = "https://iptv-org.github.io/api"
FREE_TV_M3U_URL = "https://raw.githubusercontent.com/Free-TV/IPTV/master/playlist.m3u8"
API_ENDPOINTS = (
    "countries.json",
    "channels.json",
    "streams.json",
    "feeds.json",
    "logos.json",
    "blocklist.json",
)

USER_AGENT = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"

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


def fetch_api_json(filename: str, cache_dir: Optional[str] = None, timeout: float = 20.0) -> Any:
    """Fetch a JSON dataset from iptv-org API, optionally using a local cache directory."""
    if cache_dir:
        cache_path = os.path.join(cache_dir, filename)
        if os.path.exists(cache_path):
            with open(cache_path, "r", encoding="utf-8") as f:
                return json.load(f)

    url = f"{IPTV_ORG_API_BASE}/{filename}"
    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        raw = resp.read().decode("utf-8")

    data = json.loads(raw)
    if cache_dir:
        os.makedirs(cache_dir, exist_ok=True)
        cache_path = os.path.join(cache_dir, filename)
        with open(cache_path, "w", encoding="utf-8") as f:
            f.write(raw)
    return data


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
    lcn: int,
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
    """Parse Free-TV/IPTV master playlist into normalized channel dicts."""
    entries: List[Dict[str, Any]] = []
    curr: Optional[Dict[str, Any]] = None

    for raw_line in m3u_text.splitlines():
        line = raw_line.strip()
        if not line:
            continue
        if line.startswith("#EXTINF:"):
            cc_m = re.search(r'tvg-country="([^"]*)"', line)
            id_m = re.search(r'tvg-id="([^"]*)"', line)
            logo_m = re.search(r'tvg-logo="([^"]*)"', line)
            group_m = re.search(r'group-title="([^"]*)"', line)
            raw_name = line.rsplit(",", 1)[-1].strip()
            clean_name = re.sub(r"\s*[ⓈⓉⓎⒼ]+$", "", raw_name).strip()

            cc = (cc_m.group(1) if cc_m else "").strip().upper()
            if cc == "GB":
                cc = "UK"
            if cc not in countries_by_code and id_m and "." in id_m.group(1):
                suffix = id_m.group(1).rsplit(".", 1)[-1].split("@")[0].upper()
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


def main() -> None:
    parser = argparse.ArgumentParser(
        description="Scrape iptv-org channels into static per-country JSON files for RebornZappr."
    )
    parser.add_argument(
        "--output-dir",
        default=DEFAULT_OUTPUT_DIR,
        help=f"Directory for output JSON files (default: {DEFAULT_OUTPUT_DIR})",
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
        help="Concurrent worker threads for --check-streams (default: 24)",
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
        help="Optional directory to cache downloaded iptv-org API JSON files",
    )
    parser.add_argument(
        "--no-freetv",
        action="store_true",
        help="Skip merging Free-TV/IPTV curated HD playlist",
    )
    parser.add_argument(
        "--pretty",
        action="store_true",
        help="Pretty-print per-country JSON files instead of compact JSON",
    )
    parser.add_argument(
        "--dry-run",
        action="store_true",
        help="Preview channel counts without writing files",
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

    countries_index: Dict[str, Dict[str, Any]] = {}
    per_country_payloads: Dict[str, Dict[str, Any]] = {}
    total_channels = 0

    for cc in sorted(grouped.keys(), key=lambda code: countries_map[code]["name"].lower()):
        cc_lower = cc.lower()
        cc_info = countries_map[cc]
        cc_entries = grouped[cc]

        # Count how many feeds exist per channel in this country to decide whether to show feed label
        feeds_per_channel: Dict[str, int] = defaultdict(int)
        for cid, _fid in cc_entries.keys():
            feeds_per_channel[cid] += 1

        # Sort channels alphabetically by name, then feed name
        sorted_keys = sorted(
            cc_entries.keys(),
            key=lambda k: (channels_map[k[0]]["name"].casefold(), k[1].casefold()),
        )

        channel_list: List[Dict[str, Any]] = []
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
            channel_list.append(entry)

        if not channel_list:
            continue

        total_channels += len(channel_list)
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
        if args.verbose:
            print(f"  [{cc_lower}] {cc_info.get('flag', '')} {cc_info['name']}: {len(channel_list)} channels")

    freetv_added = 0
    freetv_fallbacks = 0
    if not args.no_freetv:
        try:
            print("Fetching Free-TV/IPTV curated playlist...")
            req = urllib.request.Request(FREE_TV_M3U_URL, headers={"User-Agent": USER_AGENT})
            with urllib.request.urlopen(req, timeout=20.0) as resp:
                freetv_text = resp.read().decode("utf-8", errors="replace")
            freetv_entries = parse_freetv_playlist(freetv_text, countries_map, countries_by_name)
            print(f"  - Free-TV/IPTV parsed: {len(freetv_entries)} entries")

            # Index existing channels per country by normalized name
            norm_re = re.compile(r"[^a-z0-9]")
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
                ftv_norm = norm_re.sub("", ftv["name"].lower())
                existing = next((c for c in ch_list if norm_re.sub("", c["name"].lower()) == ftv_norm), None)

                if existing:
                    if "fallback" not in existing and existing["url"] != ftv["url"] and ftv["type"] in ("hls", "dash", "direct"):
                        existing["fallback"] = {"type": ftv["type"], "url": ftv["url"]}
                        freetv_fallbacks += 1
                    if not existing.get("logo") and ftv["logo"]:
                        existing["logo"] = ftv["logo"]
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
                    ch_list.append(new_entry)
                    freetv_added += 1
                    total_channels += 1

            # Re-sort and re-number LCNs cleanly
            for cc_lower, payload in per_country_payloads.items():
                payload["channels"].sort(key=lambda c: c["name"].casefold())
                for idx, ch in enumerate(payload["channels"], start=1):
                    ch["lcn"] = idx
                countries_index[cc_lower]["count"] = len(payload["channels"])
        except Exception as e:
            print(f"Warning: could not fetch Free-TV/IPTV ({e})", file=sys.stderr)

    print("\n" + "=" * 55)
    print(f"iptv-org + Free-TV summary ({time.time() - t0:.2f}s):")
    print(f"  - Countries generated:       {len(countries_index)}")
    print(f"  - Total channel entries:     {total_channels}")
    print(f"  - Free-TV added / fallbacks: {freetv_added} / {freetv_fallbacks}")
    print(f"  - Skipped (no channel id):   {skipped_unmatched}")
    print(f"  - Skipped (blocked/closed):  {skipped_blocked}")
    print(f"  - Skipped (non-HTTP URL):    {skipped_non_http}")
    if args.exclude_geoblocked:
        print(f"  - Skipped (geo-blocked):     {skipped_geo}")
    print("=" * 55)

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

    print(f"Wrote {len(per_country_payloads)} country files + countries.json to {out_dir}")
    print(f"Total static JSON size: {total_bytes / (1024 * 1024):.2f} MB")


if __name__ == "__main__":
    main()
