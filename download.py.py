#!/usr/bin/env python3
"""
Download Untapped.gg spoiler arts (webp) and convert to JPEG.

- Range: 1.webp ... 286.webp (inclusive)
- Skips missing files (e.g., 404)
- Saves as out/001.jpg, out/002.jpg, ...
- Retries transient network errors
"""

import os, io, math, time
from pathlib import Path
from typing import Optional
import requests
from PIL import Image

BASE = "https://mtgajson.untapped.gg/art/full_spoilers/en/512/spm"
START, END = 1, 286
OUT_DIR = Path("out")  # change if you like
TIMEOUT = 20
RETRIES = 3
SLEEP_BETWEEN = 0.2  # polite delay

HEADERS = {
    "User-Agent": "Mozilla/5.0 (compatible; img-fetch/1.0)",
    "Accept": "image/webp,image/*;q=0.8,*/*;q=0.5",
}

def fetch_bytes(url: str) -> Optional[bytes]:
    for attempt in range(1, RETRIES + 1):
        try:
            r = requests.get(url, timeout=TIMEOUT, headers=HEADERS)
            if r.status_code == 200 and r.content:
                return r.content
            elif r.status_code == 404:
                return None
            else:
                # other HTTP errors → retry
                pass
        except requests.RequestException:
            pass
        if attempt < RETRIES:
            time.sleep(0.8 * attempt)
    return None

def webp_to_jpg_bytes(data: bytes) -> Optional[bytes]:
    try:
        im = Image.open(io.BytesIO(data)).convert("RGB")
        buf = io.BytesIO()
        # quality 90, optimize for smaller size without big loss
        im.save(buf, format="JPEG", quality=90, optimize=True, progressive=True)
        return buf.getvalue()
    except Exception:
        return None

def main():
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    width = int(math.log10(END)) + 1  # zero-pad width
    done, missing = 0, 0

    for i in range(START, END + 1):
        url = f"{BASE}/{i}.webp"
        idx = str(i).zfill(width)
        jpg_path = OUT_DIR / f"{idx}.jpg"

        # Skip if already exists
        if jpg_path.exists():
            print(f"[skip] {jpg_path.name} exists")
            continue

        print(f"[get ] {url}")
        raw = fetch_bytes(url)
        if raw is None:
            print(f"[miss] {i}.webp not found (404 or repeated errors)")
            missing += 1
            time.sleep(SLEEP_BETWEEN)
            continue

        jpg = webp_to_jpg_bytes(raw)
        if jpg is None:
            print(f"[fail] conversion failed for {i}.webp")
            missing += 1
            time.sleep(SLEEP_BETWEEN)
            continue

        with open(jpg_path, "wb") as f:
            f.write(jpg)
        print(f"[save] {jpg_path} ({len(jpg)} bytes)")
        done += 1
        time.sleep(SLEEP_BETWEEN)

    print(f"\nDone: saved {done} JPGs, skipped/missing {missing}. Output: {OUT_DIR.resolve()}")

if __name__ == "__main__":
    # Dependencies: pip install pillow requests
    main()
