#!/usr/bin/env python3
"""
update_all.py

One-command manual updater for RebornZappr:
1. Refreshes Italian DTT EPG (and optionally streams/DRM with --full-dtt)
   via scripts/update_channels_from_iptv.py.
2. Refreshes worldwide iptv-org, Free-TV/IPTV, FAST channels, and global EPG
   via scripts/fetch_iptv_org.py.
3. Validates generated JSON files and Cloudflare Pages size limits (<25 MiB).
4. Optionally rebuilds dist/ via `npm run build` when --build is passed.

Uses only the Python 3 standard library.

Examples:
    python3 scripts/update_all.py
    python3 scripts/update_all.py --build
    python3 scripts/update_all.py --countries it,fr,uk
    python3 scripts/update_all.py --full-dtt --check-streams
    python3 scripts/update_all.py --dry-run
"""

import argparse
import glob
import json
import os
import shutil
import subprocess
import sys
import time
from typing import List

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
PROJECT_ROOT = os.path.dirname(SCRIPT_DIR)
MAX_CLOUDFLARE_BYTES = 25 * 1024 * 1024


def run_step(title: str, cmd: List[str]) -> None:
    print(f"\n==> {title}")
    print(f"    $ {' '.join(cmd)}")
    start = time.time()
    result = subprocess.run(cmd, cwd=PROJECT_ROOT)
    if result.returncode != 0:
        sys.exit(f"Step failed ({title}) with exit code {result.returncode}.")
    print(f"    Done in {time.time() - start:.1f}s")


def validate_outputs() -> None:
    print("\n==> Validating generated data")
    required = (
        "channels/iptv/countries.json",
        "channels/epg/it-dtt.json",
        "channels/epg/it-fast.json",
        "channels/epg/it.json",
    )
    for rel in required:
        full = os.path.join(PROJECT_ROOT, rel)
        if not os.path.isfile(full) or os.path.getsize(full) == 0:
            print(f"    [WARN] Missing or empty file: {rel}")

    countries_path = os.path.join(PROJECT_ROOT, "channels/iptv/countries.json")
    if os.path.isfile(countries_path):
        with open(countries_path, encoding="utf-8") as f:
            countries = json.load(f)
        print(f"    Countries in index: {len(countries)}")

    oversized = []
    for pattern in ("channels/epg/*.json", "channels/iptv/*.json"):
        for path in glob.glob(os.path.join(PROJECT_ROOT, pattern)):
            sz = os.path.getsize(path)
            if sz >= MAX_CLOUDFLARE_BYTES:
                oversized.append((os.path.relpath(path, PROJECT_ROOT), sz))
    if oversized:
        for rel, sz in oversized:
            print(f"    [WARN] Exceeds 25 MiB Cloudflare Pages limit: {rel} ({sz / (1024 * 1024):.2f} MiB)")
    else:
        print("    All channel and EPG JSON files are under 25 MiB.")


def main() -> None:
    parser = argparse.ArgumentParser(
        description="Refresh RebornZappr channels and static EPG guides in one command."
    )
    parser.add_argument(
        "--full-dtt",
        action="store_true",
        help="Also update Italian DTT stream URLs/DRM from M3U (default refreshes DTT EPG only).",
    )
    parser.add_argument(
        "--countries",
        help="Comma-separated country codes for fetch_iptv_org.py (e.g. it,us,uk,fr).",
    )
    parser.add_argument(
        "--check-streams",
        action="store_true",
        help="Verify stream URLs concurrently before writing channel JSONs (slower).",
    )
    parser.add_argument(
        "--epg-hours",
        type=int,
        help="Override future EPG window (hours) for fetch_iptv_org.py (default: 72).",
    )
    parser.add_argument(
        "--no-epg",
        action="store_true",
        help="Skip EPG extraction in both scripts.",
    )
    parser.add_argument(
        "--no-fast",
        action="store_true",
        help="Skip Samsung TV Plus / Pluto TV / Plex FAST playlists.",
    )
    parser.add_argument(
        "--skip-dtt",
        action="store_true",
        help="Skip update_channels_from_iptv.py and run only fetch_iptv_org.py.",
    )
    parser.add_argument(
        "--cache-dir",
        help="Optional cache directory passed to fetch_iptv_org.py.",
    )
    parser.add_argument(
        "--build",
        action="store_true",
        help="Run `npm run build` after refreshing channels and EPG.",
    )
    parser.add_argument(
        "--dry-run",
        action="store_true",
        help="Preview changes without modifying files.",
    )
    parser.add_argument(
        "--verbose",
        action="store_true",
        help="Enable verbose output in both scripts.",
    )
    args = parser.parse_args()

    total_start = time.time()
    py = sys.executable

    if not args.skip_dtt:
        dtt_cmd = [py, os.path.join("scripts", "update_channels_from_iptv.py")]
        if not args.full_dtt:
            dtt_cmd.append("--epg-only")
        dtt_cmd.append("--no-backup")
        if args.check_streams and args.full_dtt:
            dtt_cmd.append("--check-streams")
        if args.no_epg:
            dtt_cmd.append("--no-epg")
        if args.dry_run:
            dtt_cmd.append("--dry-run")
        if args.verbose:
            dtt_cmd.append("--verbose")
        run_step("Italian DTT EPG / channels", dtt_cmd)

    iptv_cmd = [py, os.path.join("scripts", "fetch_iptv_org.py")]
    if args.countries:
        iptv_cmd.extend(["--countries", args.countries])
    if args.check_streams:
        iptv_cmd.append("--check-streams")
    if args.epg_hours is not None:
        iptv_cmd.extend(["--epg-hours", str(args.epg_hours)])
    if args.no_epg:
        iptv_cmd.append("--no-epg")
    if args.no_fast:
        iptv_cmd.append("--no-fast")
    if args.cache_dir:
        iptv_cmd.extend(["--cache-dir", args.cache_dir])
    if args.dry_run:
        iptv_cmd.append("--dry-run")
    if args.verbose:
        iptv_cmd.append("--verbose")
    run_step("Worldwide iptv-org, Free-TV, FAST & EPG", iptv_cmd)

    if not args.dry_run:
        validate_outputs()

    if args.build and not args.dry_run:
        npm_bin = shutil.which("npm")
        if not npm_bin:
            sys.exit("npm not found in PATH. Install Node.js/npm or run without --build.")
        run_step("Static production build", [npm_bin, "run", "build"])

    print(f"\nAll done in {time.time() - total_start:.1f}s.")


if __name__ == "__main__":
    main()
