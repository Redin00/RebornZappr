#!/usr/bin/env python3
"""
epg_utils.py

Shared XMLTV EPG discovery, streaming gzip parsing, and Zappr JSON export helpers
used by fetch_iptv_org.py and update_channels_from_iptv.py.
"""

import gzip
import io
import os
import re
import time
import urllib.request
import xml.etree.ElementTree as ET
from datetime import datetime, timedelta, timezone
from typing import Any, Dict, Iterable, List, Optional, Set, Tuple

USER_AGENT = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"

EPGSHARE_INDEX_URL = "https://epgshare01.online/epgshare01/"
IPTV_EPG_INDEX_URL = "https://iptv-epg.org/"
MJH_NZ_BASE_URL = "https://i.mjh.nz"

MJH_FAST_EPG_REGIONS: Dict[str, Tuple[str, ...]] = {
    "SamsungTVPlus": ("at", "ca", "ch", "de", "es", "fr", "gb", "in", "it", "kr", "us"),
    "PlutoTV": ("ar", "br", "ca", "cl", "de", "dk", "es", "fr", "gb", "it", "mx", "no", "se", "us"),
    "Plex": ("au", "ca", "es", "fr", "gb", "mx", "nz", "us"),
}

_NORM_RE = re.compile(r"[^a-z0-9]")
_COUNTRY_PREFIX_RE = re.compile(r"^[a-z]{2}\s*[-:|/]\s*", re.IGNORECASE)
_QUALITY_SUFFIX_RE = re.compile(r"\s+(?:fhd|hd|sd|uhd|4k|hq|hevc|h\.?265)\b(?:\s+\d{1,4})?\s*$", re.IGNORECASE)
_TRAILING_NUM_RE = re.compile(r"\s+\d{3,4}\s*$")
_PARENS_TAG_RE = re.compile(r"\s*\((?:hd|sd|fhd|uhd|4k|it|ita|italy|uk|us|fr|de|es|tv)\)\s*", re.IGNORECASE)


def normalize_name(name: str) -> str:
    """Normalize a channel name or ID base for fuzzy EPG/LCN matching."""
    if not name:
        return ""
    return _NORM_RE.sub("", name.lower())


def epg_name_variants(name: str) -> Set[str]:
    """
    Generate normalized variants of a channel/display name for resilient XMLTV matching
    (strips country prefixes like 'IT - ', quality suffixes like ' HD', trailing LCNs like ' 418',
    and ' - subtitle' suffixes like 'HGTV - Home & Garden').
    """
    variants: Set[str] = set()
    if not name:
        return variants

    raw_norm = normalize_name(name)
    if raw_norm:
        variants.add(raw_norm)

    cleaned = _COUNTRY_PREFIX_RE.sub("", name.strip())
    cleaned = _PARENS_TAG_RE.sub(" ", cleaned).strip()
    c_norm = normalize_name(cleaned)
    if c_norm:
        variants.add(c_norm)

    no_qual = _TRAILING_NUM_RE.sub("", _QUALITY_SUFFIX_RE.sub("", cleaned)).strip()
    nq_norm = normalize_name(no_qual)
    if nq_norm:
        variants.add(nq_norm)

    # Repeat once in case both number and quality tag were present (e.g. 'HGTV HD  418')
    no_qual2 = _QUALITY_SUFFIX_RE.sub("", _TRAILING_NUM_RE.sub("", no_qual)).strip()
    nq2_norm = normalize_name(no_qual2)
    if nq2_norm:
        variants.add(nq2_norm)

    # Strip trailing 'TV' / 'Channel' ONLY for longer names (> 4 chars after stripping)
    if len(no_qual2) > 4:
        no_sub = re.split(r"\s+[-–—]\s+", no_qual2, maxsplit=1)[0].strip()
        ns_norm = normalize_name(no_sub)
        if ns_norm and len(ns_norm) >= 2:
            variants.add(ns_norm)
            ns_no_tv = re.sub(r"\s+tv$", "", no_sub, flags=re.IGNORECASE).strip()
            ntv_norm = normalize_name(ns_no_tv)
            if ntv_norm and len(ntv_norm) >= 4:
                variants.add(ntv_norm)

    return variants


def parse_xmltv_timestamp(ts_str: str) -> Optional[Tuple[int, str]]:
    """Parse XMLTV timestamp ('YYYYMMDDHHMMSS +HHMM') into (unix_ms, iso_str)."""
    if not ts_str:
        return None
    parts = ts_str.strip().split()
    dt_part = parts[0]
    if len(dt_part) < 14:
        dt_part = dt_part.ljust(14, "0")
    try:
        dt = datetime.strptime(dt_part[:14], "%Y%m%d%H%M%S")
    except ValueError:
        return None

    tz = timezone.utc
    if len(parts) > 1 and len(parts[1]) >= 5 and parts[1][0] in ("+", "-"):
        try:
            sign = 1 if parts[1][0] == "+" else -1
            hh = int(parts[1][1:3])
            mm = int(parts[1][3:5])
            tz = timezone(timedelta(minutes=sign * (hh * 60 + mm)))
        except ValueError:
            tz = timezone.utc

    dt = dt.replace(tzinfo=tz)
    return int(dt.timestamp() * 1000), dt.isoformat(timespec="milliseconds")


def parse_episode_num(elem: Optional[ET.Element]) -> Tuple[Optional[int], Optional[int]]:
    """Extract (season, episode) from XMLTV <episode-num> tag if available."""
    if elem is None or not elem.text:
        return None, None
    text = elem.text.strip()
    system = (elem.attrib.get("system") or "").lower()

    if system == "xmltv_ns" or re.match(r"^\d*\.\d*\.", text):
        parts = text.split(".")
        season = None
        episode = None
        if len(parts) >= 1 and parts[0].split("/")[0].isdigit():
            season = int(parts[0].split("/")[0]) + 1
        if len(parts) >= 2 and parts[1].split("/")[0].isdigit():
            episode = int(parts[1].split("/")[0]) + 1
        return season, episode

    m = re.search(r"S(\d+)\s*E(\d+)", text, re.IGNORECASE)
    if m:
        return int(m.group(1)), int(m.group(2))
    return None, None


def fetch_bytes(url: str, cache_dir: Optional[str] = None, cache_name: Optional[str] = None, timeout: float = 20.0) -> bytes:
    """Download URL bytes with optional file cache (auto-refreshes cache older than 6 hours)."""
    if cache_dir and cache_name:
        cache_path = os.path.join(cache_dir, cache_name)
        if os.path.exists(cache_path):
            age = time.time() - os.path.getmtime(cache_path)
            if age < 6 * 3600:
                with open(cache_path, "rb") as f:
                    return f.read()

    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        data = resp.read()

    if cache_dir and cache_name:
        os.makedirs(cache_dir, exist_ok=True)
        cache_path = os.path.join(cache_dir, cache_name)
        with open(cache_path, "wb") as f:
            f.write(data)
    return data


def discover_epg_sources(
    guides_data: Optional[List[Dict[str, Any]]] = None,
    timeout: float = 15.0,
) -> Dict[str, List[str]]:
    """
    Build a mapping of lowercase country code -> prioritized list of XMLTV URLs
    combining iptv-org/api/guides.json, iptv-epg.org, and epgshare01.online.
    """
    country_urls: Dict[str, List[str]] = {}

    def add_url(cc: str, url: str) -> None:
        cc = cc.lower()
        if cc == "gb":
            cc = "uk"
        lst = country_urls.setdefault(cc, [])
        if url not in lst:
            lst.append(url)

    # 1. iptv-org/api/guides.json direct XMLTV sources
    if guides_data:
        for g in guides_data:
            cid = g.get("channel") or ""
            sources = g.get("sources") or []
            if not cid or not sources or "." not in cid:
                continue
            cc = cid.rsplit(".", 1)[-1].lower()
            for s in sources:
                url = s.get("url") or ""
                if url.endswith(".xml.gz"):
                    add_url(cc, url)

    # 2. iptv-epg.org per-country files (fast, compact, IDs match iptv-org Channel.cc)
    try:
        html_ie = fetch_bytes(IPTV_EPG_INDEX_URL, timeout=timeout).decode("utf-8", errors="replace")
        for cc in sorted(set(re.findall(r"epg-([a-z0-9-]+)\.xml\.gz", html_ie))):
            if len(cc) == 2:
                add_url(cc, f"https://iptv-epg.org/files/epg-{cc}.xml.gz")
    except Exception:
        pass

    # 3. epgshare01.online per-country fallback feeds (excluding giant multi-hundred-MB US_LOCALS1 unless needed)
    try:
        html_es = fetch_bytes(EPGSHARE_INDEX_URL, timeout=timeout).decode("utf-8", errors="replace")
        for fname in sorted(set(re.findall(r"epg_ripper_[A-Z0-9_]+\.xml\.gz", html_es))):
            m = re.match(r"^epg_ripper_([A-Z]{2})[0-9]+\.xml\.gz$", fname)
            if m:
                add_url(m.group(1), f"{EPGSHARE_INDEX_URL}{fname}")
    except Exception:
        pass

    # 4. i.mjh.nz dedicated FAST XMLTV guides (Samsung TV Plus, Pluto TV, Plex)
    for service, regions in MJH_FAST_EPG_REGIONS.items():
        for reg in regions:
            add_url(reg, f"{MJH_NZ_BASE_URL}/{service}/{reg}.xml.gz")

    return country_urls


def parse_xmltv_for_targets(
    raw_bytes: bytes,
    target_ids_lower: Set[str],
    target_norms: Set[str],
    min_unix_ms: int,
    max_unix_ms: int,
    max_desc_len: int = 120,
    max_progs_per_channel: int = 0,
) -> Tuple[Dict[str, List[str]], Dict[str, List[Dict[str, Any]]]]:
    """
    Stream-parse an XMLTV (.xml or .xml.gz) file, tracking <channel> names and
    only keeping <programme> entries for channel IDs relevant to target_ids_lower / target_norms.
    """
    stream_raw = io.BytesIO(raw_bytes)
    stream: Any = gzip.GzipFile(fileobj=stream_raw) if raw_bytes[:2] == b"\x1f\x8b" else stream_raw

    channel_names: Dict[str, List[str]] = {}
    programmes_by_id: Dict[str, List[Dict[str, Any]]] = {}
    relevant_cids: Set[str] = set()
    saw_channel_tags = False

    def is_relevant_cid(cid: str, names: List[str]) -> bool:
        low = cid.lower()
        base = low.split("@", 1)[0]
        if low in target_ids_lower or base in target_ids_lower:
            return True
        id_prefix = base.rsplit(".", 1)[0] if "." in base else base
        if epg_name_variants(id_prefix) & target_norms:
            return True
        return any(epg_name_variants(n) & target_norms for n in names)

    for _event, elem in ET.iterparse(stream, events=("end",)):
        tag = elem.tag
        if tag == "channel":
            saw_channel_tags = True
            cid = elem.attrib.get("id")
            if cid:
                names = [dn.text.strip() for dn in elem.findall("display-name") if dn.text and dn.text.strip()]
                if is_relevant_cid(cid, names):
                    channel_names[cid] = names
                    relevant_cids.add(cid)
            elem.clear()
        elif tag == "programme":
            cid = elem.attrib.get("channel")
            if cid and (not saw_channel_tags or cid in relevant_cids or is_relevant_cid(cid, [])):
                start_parsed = parse_xmltv_timestamp(elem.attrib.get("start", ""))
                stop_parsed = parse_xmltv_timestamp(elem.attrib.get("stop", ""))
                if start_parsed and stop_parsed:
                    st_u, st_iso = start_parsed
                    en_u, en_iso = stop_parsed
                    if en_u >= min_unix_ms and st_u <= max_unix_ms:
                        title_el = elem.find("title")
                        title = title_el.text.strip() if (title_el is not None and title_el.text) else ""
                        if title:
                            item: Dict[str, Any] = {
                                "name": title,
                                "startTime": {"unix": st_u, "iso": st_iso},
                                "endTime": {"unix": en_u, "iso": en_iso},
                            }
                            sub_el = elem.find("sub-title")
                            if sub_el is not None and sub_el.text and sub_el.text.strip():
                                item["subtitle"] = sub_el.text.strip()[:100]

                            desc_el = elem.find("desc")
                            if desc_el is not None and desc_el.text and desc_el.text.strip():
                                desc_text = " ".join(desc_el.text.split())
                                if len(desc_text) > max_desc_len:
                                    desc_text = desc_text[: max_desc_len - 1].rstrip() + "…"
                                item["description"] = desc_text

                            icon_el = elem.find("icon")
                            if icon_el is not None:
                                src = (icon_el.attrib.get("src") or "").strip()
                                if src.startswith(("http://", "https://")):
                                    item["image"] = src

                            season, episode = parse_episode_num(elem.find("episode-num"))
                            if season is not None:
                                item["season"] = season
                            if episode is not None:
                                item["episode"] = episode

                            programmes_by_id.setdefault(cid, []).append(item)
            elem.clear()

    if isinstance(stream, gzip.GzipFile):
        stream.close()

    for cid, plist in list(programmes_by_id.items()):
        plist.sort(key=lambda p: p["startTime"]["unix"])
        if max_progs_per_channel > 0 and len(plist) > max_progs_per_channel:
            programmes_by_id[cid] = plist[:max_progs_per_channel]

    return channel_names, programmes_by_id


IT_EPG_ALIASES: Dict[str, List[str]] = {
    "20mediaset": ["20", "mediaset20"],
    "twentyseven": ["27twentyseven", "mediaset27twentyseven"],
    "hgtvhomegarden": ["hgtv"],
    "discoveryturbo": ["motortrend"],
    "radio105tv": ["radio105"],
    "r101tv": ["r101tv", "r101"],
    "virginradio": ["virginradio", "virginradiotv"],
    "radiofreccia": ["radiofreccia"],
    "supertennis": ["supertennis", "supertennishd"],
    "sportitalia": ["sportitalia", "sportitaliahd"],
    "la7cinema": ["la7d", "la7cinema"],
    "cine34": ["cine34", "mediasetcine34"],
    "focus": ["focus", "mediasetfocus"],
    "topcrime": ["topcrime", "mediasettopcrime"],
    "iris": ["iris", "mediasetiris"],
    "la5": ["la5", "mediasetla5"],
    "rainews24": ["rainews24", "rainews"],
    "raisport": ["raisport", "raisporthd", "raisportplus"],
    "radioitaliatv": ["radioitaliatv", "radioitalia"],
}


def build_epg_lookup(
    channel_names: Dict[str, List[str]],
    programmes_by_id: Dict[str, List[Dict[str, Any]]],
) -> Tuple[Dict[str, str], Dict[str, str], Dict[str, str]]:
    """
    Build lookup maps for matching channels to XMLTV IDs that actually have programmes:
      - by_exact_id: { lower_id: xmltv_id }
      - by_base_id:  { lower_id_without_feed: xmltv_id }
      - by_norm_name: { normalized_name: xmltv_id }
    """
    by_exact_id: Dict[str, str] = {}
    by_base_id: Dict[str, str] = {}
    by_norm_name: Dict[str, str] = {}

    # Pass 1: exact IDs, base IDs, and exact normalized display names
    for cid in programmes_by_id.keys():
        low = cid.lower()
        by_exact_id.setdefault(low, cid)
        base = low.split("@", 1)[0]
        by_base_id.setdefault(base, cid)
        id_prefix = base.rsplit(".", 1)[0] if "." in base else base
        if id_prefix:
            by_norm_name.setdefault(normalize_name(id_prefix), cid)

        for dn in channel_names.get(cid, []):
            norm_dn = normalize_name(dn)
            if norm_dn:
                by_norm_name.setdefault(norm_dn, cid)

    # Pass 2: cleaned variants (country prefixes, quality suffixes, trailing numbers)
    for cid in programmes_by_id.keys():
        base = cid.lower().split("@", 1)[0]
        id_prefix = base.rsplit(".", 1)[0] if "." in base else base
        for var in epg_name_variants(id_prefix):
            by_norm_name.setdefault(var, cid)
        for dn in channel_names.get(cid, []):
            for var in epg_name_variants(dn):
                by_norm_name.setdefault(var, cid)

    return by_exact_id, by_base_id, by_norm_name


def match_channel_to_epg_id(
    channel_name: str,
    candidate_ids: Iterable[str],
    by_exact_id: Dict[str, str],
    by_base_id: Dict[str, str],
    by_norm_name: Dict[str, str],
    extra_aliases: Optional[Iterable[str]] = None,
) -> Optional[str]:
    """Find best matching XMLTV ID for a channel given candidate IDs, name variants, and aliases."""
    for cand in candidate_ids:
        if not cand:
            continue
        low = cand.lower()
        if low in by_exact_id:
            return by_exact_id[low]
        base = low.split("@", 1)[0]
        if base in by_base_id:
            return by_base_id[base]
        if base in by_exact_id:
            return by_exact_id[base]

    norm_n = normalize_name(channel_name)
    if norm_n and norm_n in by_norm_name:
        return by_norm_name[norm_n]

    for var in epg_name_variants(channel_name):
        if var in by_norm_name:
            return by_norm_name[var]

    if extra_aliases:
        for alias in extra_aliases:
            norm_a = normalize_name(alias)
            if norm_a and norm_a in by_norm_name:
                return by_norm_name[norm_a]
    return None
