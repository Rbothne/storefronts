#!/usr/bin/env python3
"""Colour, pattern and fabric, from the photo: what an outfit is put together by, and no store says.

    py tools/taste_tags.py                   fit on the vectors and catalogue on disk, write tools/taste_tags.json
    py tools/taste_tags.py --data DIR        read DIR/data.json and DIR/catalog/ (a copy of the data branch)

A listing says what an item is and what it costs, and seldom what it looks like: about a third of the
titles name a colour, a fifth a fabric, a tenth a pattern. Those that do are the answer key. For each
word ("navy", "corduroy", "striped") this fits a line through the 64 numbers of a photo (see
tools/vectors.py) that separates the photos whose titles say it from the photos whose titles say
another word of the same kind, and taste.py hands the lines to the page (docs/taste/meta.json), which
reads every item's colour, pattern and fabric off the numbers it already holds: nothing more to fetch,
and nothing for the photo job to do.

Tried first: asking the photo model itself, by how near a photo's full 768 numbers sit to the word's.
On stores held out, that named the title's colour for 72 in 100 photos, its fabric for 57 and its
pattern for 58; lines fitted on the 64 kept numbers manage 77, 65 and 80, as good within a few points
as lines fitted on all 768.

A pattern is different in one way: no title says "plain". So a pattern's line is fitted against the
photos whose titles name no pattern at all as well (most of them plain), and an item no pattern's
line claims is plain.

The first guess is right more often the further its line leads the next: "sure" is the lead at which
85 in 100 are right (about seven colours in ten reach it, and half the fabrics). Short of that the
page treats the word as a guess, and the second word as nearly as likely: the title's colour is one
of the first two guesses for 90 photos in 100. Whoever puts an outfit together looks at the photos
in any case; the words only decide which photos are worth looking at.

Each word's line is a logistic fit, like the men's/women's line (tools/taste_dept.py), measured on
whole stores it did not see. Needs numpy. Run it again when the catalogue has changed a great deal;
the page works without the file (it then knows no colours, and the assistant builds no outfits).
"""
import json
import os
import re
import sys

import numpy as np

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, ROOT)
import taste  # noqa: E402

# what a title calls it -> the word used here
COLOUR = {
    "black": "black noir", "white": "white blanc", "cream": "cream ivory ecru offwhite bone", "grey": "grey gray charcoal",
    "navy": "navy", "blue": "blue", "brown": "brown chocolate mocha espresso", "beige": "beige tan khaki camel sand",
    "green": "green sage mint", "olive": "olive", "red": "red", "burgundy": "burgundy maroon bordeaux wine",
    "pink": "pink", "purple": "purple lilac lavender", "yellow": "yellow mustard", "orange": "orange",
}
FABRIC = {
    "denim": "denim", "leather": "leather", "suede": "suede nubuck", "knit": "knit knitted mohair", "fleece": "fleece sherpa",
    "corduroy": "corduroy", "nylon": "nylon ripstop", "wool": "wool flannel tweed melton", "linen": "linen", "jersey": "jersey",
    "satin": "satin silk", "velvet": "velvet velour", "shearling": "shearling", "mesh": "mesh", "canvas": "canvas",
    "quilted": "quilted puffer padded",
}
PATTERN = {
    "striped": "striped stripe stripes pinstripe pinstriped", "checked": "checked check plaid gingham tartan houndstooth checkered",
    "floral": "floral flower flowers", "camouflage": "camo camouflage", "animal": "leopard zebra animal", "dotted": "polka dot dots",
    "graphic": "graphic print printed logo",
}
GROUPS = {"colour": COLOUR, "fabric": FABRIC, "pattern": PATTERN}
LOOSE = {"graphic"}           # "floral print" is floral: these words count only when no other of their kind is named
MIXED = {"multi", "multicolor", "multicolour", "colorblock", "colourblock"}
NONE = 40000                  # photos whose titles name no pattern, taken as "not this pattern" for every pattern
LEAN = 0.5                    # how far a line's offset forgets that its word is rare (0: not at all, 1: wholly)
SURE = 0.85                   # a colour or fabric is stated as fact when its lead makes it right this often; else as a guess


def arg(name, default=None):
    return sys.argv[sys.argv.index(name) + 1] if name in sys.argv else default


def words_of(it):
    """The title's words, without the brand's own (Off-White, Rose, Brown) and with "off white" as one word.
    outfitNamed() in docs/outfit.js reads a title the same way."""
    title, brand = it.get("title", "").lower(), (it.get("brand") or "").lower()
    if brand:
        title = title.replace(brand, " ")
    return set(re.findall(r"[a-z]+", re.sub(r"off[- ]?white", "offwhite", title)))


def named(words, table):
    """The one value of this kind the title names; None when it names none, or more than one."""
    if words & MIXED:
        return None
    got = {value for value, said in table.items() if words & set(said.split())}
    if len(got) > 1:
        got -= LOOSE
    return got.pop() if len(got) == 1 else None


def fit(x, y, ridge=1.0):
    """One word's line and its offset: Newton's method on the logistic loss, as in tools/taste_dept.py."""
    x = np.hstack([x, np.ones((len(x), 1))])
    w, hold = np.zeros(x.shape[1]), np.eye(x.shape[1]) * ridge
    hold[-1, -1] = 0
    for _ in range(30):
        p = 1 / (1 + np.exp(-x @ w))
        step = np.linalg.solve((x * (p * (1 - p))[:, None]).T @ x + hold, x.T @ (p - y) + hold @ w)
        w -= step
        if np.abs(step).max() < 1e-7:
            break
    return w


def lines(x, y, count):
    """A line for each of `count` values; y holds each photo's value, or -1 for "none of them"."""
    return np.array([fit(x, (y == k).astype(np.float64)) for k in range(count)])


def main():
    data_dir = arg("--data")
    if data_dir:
        listed = json.load(open(os.path.join(data_dir, "data.json"), encoding="utf-8"))["items"]
        taste.CATALOG_DIR = os.path.join(data_dir, "catalog")
    else:
        listed = json.load(open(os.path.join(ROOT, "docs", "data.json"), encoding="utf-8"))["items"]
    cache, blank, seen = taste.load_cache(), bytes(taste.DIMS), set()
    rows, titles, stores = [], [], []
    for it in list(listed) + list(taste.catalogue()):
        if not taste.wants(it):
            continue
        key = taste.key64(it["img"])
        got = cache.get(key)
        if key in seen or not got or got[1] == blank:            # one photo once, however many listings share it
            continue
        seen.add(key)
        rows.append(np.frombuffer(got[1], dtype=np.int8))
        titles.append(words_of(it))
        stores.append(it["store"])
    x = np.array(rows, dtype=np.float64)
    x /= np.linalg.norm(x, axis=1, keepdims=True)
    stores = np.array(stores)
    names = sorted(set(stores))
    rng = np.random.default_rng(0)
    rng.shuffle(names)
    print(f"{len(x)} photos from {len(names)} stores", flush=True)
    out = {"v": taste.VERSION, "photos": len(x), "stores": len(names), "groups": {}}
    for group, table in GROUPS.items():
        values = list(table)
        said = [named(t, table) for t in titles]
        y = np.array([values.index(s) if s else -1 for s in said])
        use = y >= 0
        if group == "pattern":                                   # and some whose titles name no pattern: mostly plain
            silent = np.flatnonzero([not (t & {w for said in table.values() for w in said.split()}) for t in titles])
            use[rng.choice(silent, min(NONE, len(silent)), replace=False)] = True
        idx = np.flatnonzero(use)
        gx, gy, gs = x[idx], y[idx], stores[idx]
        scores = np.zeros((len(idx), len(values)))
        for fold in range(5):                                    # every store is held out once
            held = np.isin(gs, names[fold::5])
            w = lines(gx[~held], gy[~held], len(values))
            scores[held] = gx[held] @ w[:, :-1].T + w[:, -1]
        known = gy >= 0
        # Black is named in a third of the titles that name a colour and orange in one in two hundred, and a line's
        # offset says so: left alone, orange is guessed for 17 in 100 orange photos. Half forgotten, for 32, at no
        # cost overall. (Not for patterns, whose lines must each beat "plain" on their own.)
        share = np.bincount(gy[known], minlength=len(values)) / len(gy)
        lean = np.zeros(len(values)) if group == "pattern" else LEAN * np.log(share / (1 - share))
        scores -= lean
        best, order = scores.argmax(1), np.argsort(-scores, 1)
        right = float((best[known] == gy[known]).mean())
        two = float(((order[known, 0] == gy[known]) | (order[known, 1] == gy[known])).mean())
        each = {v: round(float((best[gy == k] == k).mean()), 3) for k, v in enumerate(values)}
        note = f"{group}: {int(known.sum())} photos whose title names one; on stores not seen, {right:.1%} get it, {two:.1%} in two guesses"
        # (the page reads a title the same way, and believes a title that names one over the photo: "said", "loose", "mixed")
        entry = {"words": values, "said": table, "loose": sorted(LOOSE & set(values)), "mixed": sorted(MIXED),
                 "photos": int(known.sum()), "right": round(right, 4), "in_two": round(two, 4), "each": each}
        if group == "pattern":                                   # a line that claims a photo says "more likely than not"
            plain = float((scores[~known].max(1) < 0).mean())
            claimed = float(((scores[known].max(1) > 0) & (best[known] == gy[known])).mean())
            entry.update(plain=round(plain, 4), claimed=round(claimed, 4))
            note += f" ({claimed:.1%} with its line claiming it); {plain:.1%} of photos whose title names none are left plain"
        else:                                                    # how far ahead of the next word the first must be
            ahead = np.sort(scores, 1)
            ahead = ahead[:, -1] - ahead[:, -2]
            fits = [t for t in np.arange(0, 6.01, 0.1) if (best[ahead >= t] == gy[ahead >= t]).mean() >= SURE]
            sure = round(float(fits[0]), 1) if fits else 6.0
            entry.update(sure=sure, sure_share=round(float((ahead >= sure).mean()), 4))
            note += f"; {SURE:.0%} when it leads the next word by {sure:g}, as it does for {(ahead >= sure).mean():.0%}"
        print(note)
        print("   " + ", ".join(f"{v} {r:.0%} ({int((gy == k).sum())})" for k, (v, r) in enumerate(each.items())), flush=True)
        w = lines(gx, gy, len(values))
        entry.update(w=[[round(float(n), 3) for n in row[:-1]] for row in w], b=[round(float(row[-1] - off), 3) for row, off in zip(w, lean)])
        out["groups"][group] = entry
    with open(os.path.join(ROOT, "tools", "taste_tags.json"), "w", encoding="utf-8") as f:
        json.dump(out, f, separators=(",", ":"))
    print("wrote tools/taste_tags.json")


if __name__ == "__main__":
    main()
