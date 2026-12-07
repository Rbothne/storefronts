#!/usr/bin/env python3
"""Men's or women's, from the photo: for the clothing no store labels either way.

    py tools/taste_dept.py                   fit on the vectors and catalogue on disk, write tools/taste_dept.json
    py tools/taste_dept.py --data DIR        read DIR/data.json and DIR/catalog/ (a copy of the data branch)

About a quarter of the clothing carries no men's or women's label, and most of that is menswear from
shops that sell nothing else and so never say. The "For you" tab once showed all of it to both
departments, and someone who took the women's quiz got men's jackets. A photo usually settles it:
the labelled items' photo vectors (see tools/vectors.py) say which way "women's" lies, and an
unlabelled item far enough along that line, either way, is listed for that department alone. One
near the middle (a white sneaker, a folded T-shirt) stays in both.

This fits the line (a logistic fit on the 64 numbers; needs numpy) and measures it on whole stores it
did not see, since the unlabelled items come from stores that label nothing. "sure" is how far from
the middle an item must sit to be sorted; nearer than that, it stays in both. It is the widest
middle that still keeps 85 in 100 of each department's held-out items out of the other's list. A
middle wide enough for 97 in 100 sorted items to be sorted correctly was tried first, and let over a
third of men's items through to the women's list: an item wrongly left out of a list is one fewer
among thousands, and one wrongly let in is the fault this is here to fix. taste.py applies the
result with the standard library. Run it again when the
catalogue has changed a great deal; the build works without the file (every unlabelled item then
stays in both departments).
"""
import json
import os
import sys

import numpy as np

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, ROOT)
import taste  # noqa: E402

LEAK = 0.15               # at most this share of one department's items may reach the other's list


def arg(name, default=None):
    return sys.argv[sys.argv.index(name) + 1] if name in sys.argv else default


def fit(x, y, ridge=1.0):
    """The line and its offset: Newton's method on the logistic loss, held back a little so no direction runs away."""
    x = np.hstack([x, np.ones((len(x), 1))])
    w, hold = np.zeros(x.shape[1]), np.eye(x.shape[1]) * ridge
    hold[-1, -1] = 0                                             # the offset is not held back
    for _ in range(30):
        p = 1 / (1 + np.exp(-x @ w))
        step = np.linalg.solve((x * (p * (1 - p))[:, None]).T @ x + hold, x.T @ (p - y) + hold @ w)
        w -= step
        if np.abs(step).max() < 1e-9:
            break
    return w


def main():
    data_dir = arg("--data")
    if data_dir:
        listed = json.load(open(os.path.join(data_dir, "data.json"), encoding="utf-8"))["items"]
        taste.CATALOG_DIR = os.path.join(data_dir, "catalog")
    else:
        listed = json.load(open(os.path.join(ROOT, "docs", "data.json"), encoding="utf-8"))["items"]
    cache, blank, seen = taste.load_cache(), bytes(taste.DIMS), set()
    rows, labels, stores = [], [], []
    for it in list(listed) + list(taste.catalogue()):
        if not taste.wants(it) or it.get("g") not in ("m", "w"):
            continue
        key = taste.key64(it["img"])
        got = cache.get(key)
        if key in seen or not got or got[1] == blank:            # one photo once, however many listings share it
            continue
        seen.add(key)
        rows.append(np.frombuffer(got[1], dtype=np.int8))
        labels.append(it["g"] == "w")
        stores.append(it["store"])
    x = np.array(rows, dtype=np.float64)
    x /= np.linalg.norm(x, axis=1, keepdims=True)
    y, stores = np.array(labels, dtype=np.float64), np.array(stores)
    names = sorted(set(stores))
    np.random.default_rng(0).shuffle(names)
    print(f"{len(x)} labelled photos ({int(y.sum())} women's) from {len(names)} stores", flush=True)
    scores, truth = [], []
    for fold in range(5):                                        # every store is held out once
        out = np.isin(stores, names[fold::5])
        w = fit(x[~out], y[~out])
        scores.append(x[out] @ w[:-1] + w[-1])
        truth.append(y[out])
    scores, truth = np.concatenate(scores), np.concatenate(truth)
    right = (scores > 0) == (truth > 0)
    men, women = scores[truth == 0], scores[truth > 0]
    fits = [t for t in np.arange(0, 6.01, 0.05) if (men > -t).mean() <= LEAK and (women < t).mean() <= LEAK]
    sure = round(float(fits[-1]), 2) if fits else 0.0
    leak = {"mens_in_womens": float((men > -sure).mean()), "womens_in_mens": float((women < sure).mean()),
            "mens_lost": float((men > sure).mean()), "womens_lost": float((women < -sure).mean())}
    print(f"on stores not seen: {right.mean():.1%} on the right side of the middle. Sorting all but the "
          f"{(np.abs(scores) <= sure).mean():.0%} within {sure:g} of it: {leak['mens_in_womens']:.1%} of men's items would reach the women's list and "
          f"{leak['womens_in_mens']:.1%} of women's the men's; {leak['womens_lost']:.1%} of women's and "
          f"{leak['mens_lost']:.1%} of men's would be missing from their own")
    w = fit(x, y)
    with open(os.path.join(ROOT, "tools", "taste_dept.json"), "w", encoding="utf-8") as f:
        json.dump({"v": taste.VERSION, "w": [round(float(v), 4) for v in w[:-1]], "b": round(float(w[-1]), 4), "sure": float(sure),
                   "photos": len(x), "stores": len(names), "right": round(float(right.mean()), 4),
                   **{k: round(v, 4) for k, v in leak.items()}}, f)
    print("wrote tools/taste_dept.json")


if __name__ == "__main__":
    main()
