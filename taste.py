#!/usr/bin/env python3
"""The "For you" tab's data: what a photo looks like, as 64 small numbers per item.

tools/vectors.py (a job of its own, with a photo model the build never needs) turns each clothing
photo into a vector and keeps them in data/vectors/vectors.bin, on the "vectors" branch. This file
is the standard-library half: it says which items want a vector, reads that cache, and writes what
the page downloads when the tab is opened:

  docs/taste/m.bin, w.bin          men's and women's items: who each vector belongs to (two 32-bit
                                   hashes of the item's id) and the vectors themselves
  docs/taste/um.bin, uw.bin        items no store labels either way whose photo looks like men's, or
                                   like women's (tools/taste_dept.py fits the line between the two)
  docs/taste/uu.bin                unlabelled items the photo does not settle: listed for both
  docs/taste/meta.json             how many, the typical full price of each type and kind of
                                   clothing (the tab's budget scales one number by these), and the
                                   lines that read a colour, a pattern and a fabric off a vector
                                   (tools/taste_tags.py fits them; the assistant's outfits use them)

The page learns a taste from a visitor's answers and ranks items by it, all in the browser
(docs/foryou.js). Nothing about a visitor leaves their device.

    py taste.py        write docs/taste/ from the files on disk and say what it found
"""
import datetime
import hashlib
import json
import os
import re
import statistics
import struct
import subprocess

ROOT = os.path.dirname(os.path.abspath(__file__))
CACHE = os.path.join(ROOT, "data", "vectors", "vectors.bin")
OUT = os.path.join(ROOT, "docs", "taste")
CATALOG_DIR = os.path.join(ROOT, "data", "catalog")
DEPT = os.path.join(ROOT, "tools", "taste_dept.json")    # which way "women's" lies among the vectors
TAGS = os.path.join(ROOT, "tools", "taste_tags.json")    # which way "navy", "striped", "corduroy"... lie

VERSION = 1               # of the 64 directions (tools/taste_basis.npy). A new basis makes saved tastes unreadable:
                          # the page then asks for the quiz again, so change it only for a real gain.
DIMS = 64
SCALE = 0.75              # a stored byte b stands for b / 127 * SCALE; no component of a unit vector was seen above 0.75
KINDS = ("tops", "bottoms", "outerwear", "footwear", "dresses")   # what the quiz and the tab cover
MAGIC, RECORD = b"TVEC", struct.Struct("<QH64s")                  # photo key, day last wanted, vector
EPOCH = datetime.date(2026, 1, 1)


def today():
    return (datetime.date.today() - EPOCH).days


def wants(it):
    """Clothing and shoes for adults, with a photo. Bags, jewellery and homeware are left for later."""
    return it.get("group") == "clothing" and it.get("kind") in KINDS and it.get("g") != "k" and bool(it.get("img"))


def load_dept():
    """The line between men's and women's photos, or None when it was fitted for other vectors or not at all."""
    try:
        with open(DEPT, encoding="utf-8") as f:
            line = json.load(f)
    except OSError:
        return None
    return line if line.get("v") == VERSION and len(line.get("w", [])) == DIMS else None


def load_tags():
    """The lines that read colour, pattern and fabric off a vector, as the page wants them: for each kind its
    words, a line and an offset per word, how far a colour or fabric must lead the next to be stated as fact,
    and the words by which a title says it outright (a title that does is believed over the photo).
    None when they were fitted for other vectors or not at all."""
    try:
        with open(TAGS, encoding="utf-8") as f:
            fitted = json.load(f)
    except OSError:
        return None
    if fitted.get("v") != VERSION:
        return None
    return {name: {k: g[k] for k in ("words", "w", "b", "sure", "said", "loose", "mixed") if k in g} for name, g in fitted.get("groups", {}).items()
            if all(len(row) == DIMS for row in g.get("w", []))}


def dept(it, vec=None, line=None):
    """The taste file an item goes in: m or w as its store labels it. An item no store labels goes by its photo:
    um or uw when it sits clearly on one side of the line, uu (listed for both) near the middle or with no line."""
    if it.get("g") in ("m", "w"):
        return it["g"]
    if not line or not vec:
        return "uu"
    x = struct.unpack(f"{DIMS}b", vec)
    side = line["b"] + sum(a * b for a, b in zip(line["w"], x)) / (sum(v * v for v in x) ** 0.5 or 1)
    return "uw" if side > line["sure"] else "um" if side < -line["sure"] else "uu"


def photo_key(url):
    """A photo's address without Shopify's cache-busting ?v=, as write_everything() in build.py drops it."""
    return re.sub(r"\?v=\d+$", "", url or "")


def key64(url):
    return int.from_bytes(hashlib.blake2b(photo_key(url).encode("utf-8"), digest_size=8).digest(), "little")


def id_hashes(item_id):
    """Two 32-bit hashes of an item's id: together they name the item in a taste file in 8 bytes instead of its
    40-letter id. idKey() in docs/foryou.js must compute the same pair."""
    a, b = 0x811C9DC5, 0x9747B28C
    for c in item_id.encode("utf-8"):
        a = ((a ^ c) * 0x01000193) & 0xFFFFFFFF                 # FNV-1a
        b = ((b ^ c) * 0x5BD1E995) & 0xFFFFFFFF                 # a different multiplier and an extra stir, so the two
        b ^= b >> 15                                            # do not collide together
    return a, b


def load_cache(path=CACHE):
    """{photo key: (day, 64 bytes)}. A vector of all zeros marks a photo that could not be read."""
    try:
        with open(path, "rb") as f:
            data = f.read()
    except OSError:
        return {}
    if data[:4] != MAGIC:
        return {}
    version, dims, count = struct.unpack_from("<HHI", data, 4)
    if version != VERSION or dims != DIMS:
        return {}
    return {k: (d, v) for k, d, v in RECORD.iter_unpack(data[12:12 + count * RECORD.size])}


def fetch_cache():
    """Bring data/vectors/vectors.bin from the "vectors" branch when it is not on disk. The update workflow may have
    copied it there already; a build that finds none asks git for it, so the page's files never depend on that
    step being in the workflow. No branch, no git or no network leaves the cache empty, and the tab says so."""
    if os.path.exists(CACHE):
        return
    try:
        subprocess.run(["git", "fetch", "-q", "--depth=1", "origin", "vectors"], cwd=ROOT, check=True, timeout=600)
        data = subprocess.run(["git", "show", "FETCH_HEAD:vectors/vectors.bin"], cwd=ROOT, check=True,
                              capture_output=True, timeout=600).stdout
    except (OSError, subprocess.SubprocessError) as err:
        print(f"for you: no photo vectors on disk and none fetched from the vectors branch ({type(err).__name__})")
        return
    os.makedirs(os.path.dirname(CACHE), exist_ok=True)
    with open(CACHE, "wb") as f:
        f.write(data)
    print(f"for you: fetched the photo vectors from the vectors branch ({len(data) // 1000000} MB)")


def save_cache(cache, path=CACHE):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path + ".tmp", "wb") as f:
        f.write(MAGIC + struct.pack("<HHI", VERSION, DIMS, len(cache)))
        for k in sorted(cache):
            f.write(RECORD.pack(k, *cache[k]))
    os.replace(path + ".tmp", path)


def catalogue():
    for file in sorted(os.listdir(CATALOG_DIR)) if os.path.isdir(CATALOG_DIR) else []:
        with open(os.path.join(CATALOG_DIR, file), encoding="utf-8") as f:
            yield from json.load(f)


def full_usd(it, rates):
    """An item's full price in dollars: what it cost before any markdown."""
    price = it.get("was") or it.get("price")
    rate = rates.get(it.get("cur") or "USD")
    return price / rate if price and rate else None


def write(listed, rates, generated=""):
    """Write docs/taste/ for the listed (sale) items and every catalogue item. Returns the counts, for the log."""
    fetch_cache()
    cache, line = load_cache(), load_dept()
    blank = bytes(DIMS)
    rows = {"m": [], "w": [], "um": [], "uw": [], "uu": []}
    seen, taken, prices, kind_prices = set(), set(), {}, {}
    counts = {"wanted": 0, "no_vector": 0, "clash": 0}

    def take(it):
        if it["id"] in seen or not wants(it) or it.get("avail") is False:
            return
        seen.add(it["id"])
        counts["wanted"] += 1
        usd = full_usd(it, rates)
        if usd:
            prices.setdefault(it.get("type") or it["kind"], []).append(usd)
            kind_prices.setdefault(it["kind"], []).append(usd)
        got = cache.get(key64(it["img"]))
        if not got or got[1] == blank:
            counts["no_vector"] += 1
            return
        pair = id_hashes(it["id"])
        if pair in taken:                                       # two ids, one pair of hashes: about one build in 5,000
            counts["clash"] += 1
            return
        taken.add(pair)
        rows[dept(it, got[1], line)].append((pair, got[1]))

    for it in listed:
        take(it)
    for it in catalogue():
        take(it)
    os.makedirs(OUT, exist_ok=True)
    for name, found in rows.items():
        with open(os.path.join(OUT, name + ".bin"), "wb") as f:
            f.write(b"TST1" + struct.pack("<HHI", DIMS, 0, len(found)))
            f.write(b"".join(struct.pack("<II", *pair) for pair, _ in found))
            f.write(b"".join(vec for _, vec in found))
        counts[name] = len(found)
    medians = {t: round(statistics.median(v)) for t, v in prices.items() if len(v) >= 50}
    kinds = {k: round(statistics.median(v)) for k, v in kind_prices.items()}    # for a type too rare to have its own
    meta = {"v": VERSION, "dims": DIMS, "scale": SCALE, "generated": generated,
            "counts": {k: counts[k] for k in rows}, "medians": medians, "kinds": kinds}
    tags = load_tags()
    if tags:
        meta["tags"] = tags
    with open(os.path.join(OUT, "meta.json"), "w", encoding="utf-8") as f:
        json.dump(meta, f, separators=(",", ":"))
    return counts


if __name__ == "__main__":
    data = {}
    try:
        with open(os.path.join(ROOT, "docs", "data.json"), encoding="utf-8") as f:
            data = json.load(f)
    except OSError:
        pass
    print(write(data.get("items", []), data.get("rates") or {"USD": 1}, data.get("generated", "")))
