#!/usr/bin/env python3
"""Give every clothing photo its vector: what the "For you" tab ranks by (see taste.py).

    py tools/vectors.py                      the photos that have no vector yet, newest catalogue on disk
    py tools/vectors.py --limit 6000         at most that many this run (the daily workflow's pace)
    py tools/vectors.py --minutes 300        stop cleanly after that long; the next run carries on
    py tools/vectors.py --data DIR           read DIR/data.json and DIR/catalog/ (a copy of the data branch)
    py tools/vectors.py --raw DIR            also keep each photo's full 768 numbers in DIR (.npz parts), for
                                             trying another projection later without fetching every photo again

This is the one part of the site that needs more than the standard library (pip install torch
open_clip_torch pillow numpy), so it is run by a workflow of its own (.github/workflows/vectors.yml)
or by hand, never by build.py. The vectors it keeps in data/vectors/vectors.bin are plain bytes
that build.py reads without any of it.

How a photo becomes 64 numbers: an open fashion model (Marqo FashionSigLIP, Apache-2.0) reads a
320-pixel copy and gives 768 numbers in which clothes that look alike sit close together. The 64
directions along which a sample of 31,618 of this site's photos differed most (tools/taste_basis.npy)
keep what matters of them: a visitor's answers to the blind quiz were predicted as well from 64 as
from 768. Each is stored as one byte.

A photo that cannot be fetched or opened is remembered as such (a vector of zeros) and tried again
after two weeks. A vector no listing has needed for 60 days is forgotten.
"""
import concurrent.futures
import io
import json
import os
import sys
import threading
import time
import urllib.request
from urllib.parse import urlparse

import numpy as np
import open_clip
import torch
from PIL import Image

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, ROOT)
import taste  # noqa: E402

MODEL = "hf-hub:Marqo/marqo-fashionSigLIP"
UA = ("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) "
      "Chrome/124.0 Safari/537.36")
SIDE = 320                # the size asked of the CDN and kept: the model looks at 224
CHUNK = 1024              # photos fetched, then read by the model, at a time
RETRY_DAYS, KEEP_DAYS = 14, 60
BLANK = bytes(taste.DIMS)
gates, gate_lock = {}, threading.Lock()


def arg(name, default=None, kind=str):
    return kind(sys.argv[sys.argv.index(name) + 1]) if name in sys.argv else default


def gate(host):
    """Shopify's CDN serves every store's photos and takes a dozen requests at once; a store's own image host
    gets two, so no shop is asked faster than a person scrolling its pages would."""
    with gate_lock:
        if host not in gates:
            gates[host] = threading.Semaphore(12 if host == "cdn.shopify.com" else 2)
        return gates[host]


def fetch(url, preprocess):
    """The photo as the model's input, or None."""
    small = url + ("&" if "?" in url else "?") + f"width={SIDE}" if "cdn.shopify.com" in url else url
    try:
        with gate(urlparse(small).netloc):
            req = urllib.request.Request(small, headers={"User-Agent": UA, "Accept": "image/*,*/*;q=0.8"})
            data = urllib.request.urlopen(req, timeout=25).read()
        im = Image.open(io.BytesIO(data))
        if im.mode in ("RGBA", "LA", "P"):                      # a cut-out product shot sits on white, as on the page
            im = im.convert("RGBA")
            im = Image.alpha_composite(Image.new("RGBA", im.size, (255, 255, 255, 255)), im)
        im = im.convert("RGB")
        im.thumbnail((SIDE, SIDE))
        return preprocess(im)
    except Exception:
        return None


def items(data_dir):
    if data_dir:
        listed = json.load(open(os.path.join(data_dir, "data.json"), encoding="utf-8"))["items"]
        taste.CATALOG_DIR = os.path.join(data_dir, "catalog")
    else:
        try:
            listed = json.load(open(os.path.join(ROOT, "docs", "data.json"), encoding="utf-8"))["items"]
        except OSError:
            listed = []
    yield from listed
    yield from taste.catalogue()


def main():
    limit, minutes = arg("--limit", None, int), arg("--minutes", None, float)
    raw_path, began, day = arg("--raw"), time.time(), taste.today()
    cache = taste.load_cache()
    wanted = {}
    for it in items(arg("--data")):
        if taste.wants(it) and it.get("avail") is not False:
            wanted.setdefault(taste.key64(it["img"]), it["img"])
    todo = []
    for k, url in wanted.items():
        have = cache.get(k)
        if have is None or (have[1] == BLANK and day - have[0] >= RETRY_DAYS):
            todo.append((k, url))
        elif have[1] != BLANK:
            cache[k] = (day, have[1])                           # still wanted: keep it another 60 days
    print(f"{len(wanted)} photos wanted, {len(cache)} vectors kept, {len(todo)} to make"
          + (f", {limit} at most this run" if limit else ""), flush=True)
    todo = todo[:limit] if limit else todo
    if todo:
        dev = "cuda" if torch.cuda.is_available() else "cpu"
        model, _, preprocess = open_clip.create_model_and_transforms(MODEL)
        model = model.to(dev).eval()
        basis = np.load(os.path.join(ROOT, "tools", "taste_basis.npy"))
        mean, dirs = basis[0], basis[1:]
        raw = {}
        made = failed = 0

        def keep_raw():
            if raw_path and raw:
                os.makedirs(raw_path, exist_ok=True)
                np.savez(os.path.join(raw_path, f"{int(time.time())}.npz"), keys=np.array(list(raw), np.uint64),
                         vecs=np.stack(list(raw.values())))
                raw.clear()

        with concurrent.futures.ThreadPoolExecutor(32) as pool:
            for start in range(0, len(todo), CHUNK):
                if minutes and time.time() - began > minutes * 60:
                    print("out of time; the next run carries on", flush=True)
                    break
                chunk = todo[start:start + CHUNK]
                tensors = list(pool.map(lambda t: fetch(t[1], preprocess), chunk))
                good = [n for n, t in enumerate(tensors) if t is not None]
                for n, t in enumerate(tensors):
                    if t is None:
                        cache[chunk[n][0]] = (day, BLANK)
                failed += len(chunk) - len(good)
                if good:
                    out = []
                    with torch.no_grad(), torch.autocast(dev, enabled=dev == "cuda"):
                        for b in range(0, len(good), 256):
                            x = torch.stack([tensors[n] for n in good[b:b + 256]]).to(dev)
                            v = torch.nn.functional.normalize(model.encode_image(x).float(), dim=-1)
                            out.append(v.cpu().numpy())
                    full = np.concatenate(out)
                    small = (full - mean) @ dirs.T
                    small /= np.maximum(np.linalg.norm(small, axis=1, keepdims=True), 1e-9)
                    q = np.clip(np.round(small / taste.SCALE * 127), -127, 127).astype(np.int8)
                    for row, n in enumerate(good):
                        cache[chunk[n][0]] = (day, q[row].tobytes())
                        if raw_path:
                            raw[chunk[n][0]] = full[row].astype(np.float16)
                    made += len(good)
                if (start // CHUNK) % 10 == 9:                  # a long run interrupted keeps what it has done
                    taste.save_cache(cache)
                    keep_raw()
                rate = (made + failed) / max(time.time() - began, 1)
                print(f"{made + failed} of {len(todo)}: {made} made, {failed} unreadable, {rate:.0f} a second", flush=True)
        keep_raw()
    stale = [k for k, (d, _) in cache.items() if k not in wanted and day - d > KEEP_DAYS]
    for k in stale:
        del cache[k]
    taste.save_cache(cache)
    have = sum(1 for k in wanted if k in cache and cache[k][1] != BLANK)
    print(f"{have} of {len(wanted)} wanted photos have a vector ({len(stale)} old ones forgotten); "
          f"{(time.time() - began) / 60:.0f} minutes", flush=True)


if __name__ == "__main__":
    main()
