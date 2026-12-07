// Outfits: what the shopping assistant (chat.js) needs to put a look together from the site's items.
//
// A listing says what an item is and what it costs, and seldom what it looks like. The "For you" tab's files
// (foryou.js) hold 64 numbers per photo, and taste/meta.json carries lines that read a colour, a pattern and a
// fabric off those numbers (tools/taste_tags.py fits them, on the photos whose titles do say). So the page can
// answer "navy or grey trousers in wool, under $300, men's" for the whole catalogue, in the order of this
// visitor's taste, with nothing more to fetch than the tab already fetches.
//
// The words are a first sieve and no more: the title's colour is the first guess for 76 photos in 100 and one
// of the first two for 90. Whoever puts the outfit together must look, so each piece found goes to the
// assistant with its photo (made small here, in the browser), and the words only decide which photos those are.
//
// Three things for the assistant: styleProfile() says what the visitor's taste leans toward, in words;
// findPieces() finds candidates for one piece of an outfit; showOutfit() draws the outfit in the chat, each
// piece with the alternatives the assistant chose, and a running total.
//
// Loaded before the page's own script, like foryou.js, and only defines things.

const OUTFIT = { looks: new WeakMap(), named: new WeakMap(), seen: new Map() };   // file -> what its photos show; item -> what its title says; items handed to the assistant, by id
const OUTFIT_KINDS = ["tops", "bottoms", "outerwear", "footwear", "dresses"];
const OUTFIT_PHOTO = 384;                                     // the long side of a photo sent to the assistant, in pixels
const OUTFIT_PER_BRAND = 2;                                   // of one brand, or from one store, among the candidates for a piece

// ---- what a photo shows
// For every row of a taste file: the first and second word of each kind, how far the first leads, and its score.
function outfitLooks(s) {
  let got = OUTFIT.looks.get(s);
  if (got) return got;
  got = {};
  for (const [name, g] of Object.entries(TASTE.meta.tags || {})) {
    const k = g.words.length, lines = g.w.map(r => Float32Array.from(r));
    const first = new Uint8Array(s.count), second = new Uint8Array(s.count), lead = new Float32Array(s.count), top = new Float32Array(s.count);
    for (let n = 0, at = 0; n < s.count; n++, at += s.dims) {
      let a = -Infinity, b = -Infinity, ai = 0, bi = 0;
      for (let c = 0; c < k; c++) {
        const line = lines[c];
        let v = 0;
        for (let d = 0; d < s.dims; d++) v += line[d] * s.vecs[at + d];
        v = v * s.norm[n] + g.b[c];
        if (v > a) { b = a; bi = ai; a = v; ai = c; } else if (v > b) { b = v; bi = c; }
      }
      first[n] = ai; second[n] = bi; lead[n] = a - b; top[n] = a;
    }
    got[name] = { first, second, lead, top };
  }
  OUTFIT.looks.set(s, got);
  return got;
}
// What the title says outright: the one colour, fabric or pattern it names, where it names exactly one. Read as
// tools/taste_tags.py reads titles to fit the lines (words_of() and named() there), and believed over the photo.
function outfitNamed(i) {
  let out = OUTFIT.named.get(i);
  if (out) return out;
  out = {};
  let title = (i.title || "").toLowerCase();
  const brand = (i.brand || "").toLowerCase();
  if (brand) title = title.split(brand).join(" ");
  const words = new Set(title.replace(/off[- ]?white/g, "offwhite").match(/[a-z]+/g) || []);
  for (const [name, g] of Object.entries(TASTE.meta.tags || {})) {
    if (!g.said || (g.mixed || []).some(w => words.has(w))) continue;
    let got = Object.keys(g.said).filter(v => g.said[v].split(" ").some(w => words.has(w)));
    if (got.length > 1) got = got.filter(v => !(g.loose || []).includes(v));
    if (got.length === 1) out[name] = got[0];
  }
  OUTFIT.named.set(i, out);
  return out;
}
// One item in words. A colour or fabric read off the photo that does not lead by enough is a guess, and comes
// with the runner-up; a pattern no line claims is plain.
function outfitLook(i, [s, n]) {
  const t = outfitLooks(s), g = TASTE.meta.tags, said = outfitNamed(i), out = {};
  for (const name of ["colour", "fabric"]) {
    if (said[name]) { out[name] = said[name]; continue; }
    if (!t[name]) continue;
    out[name] = g[name].words[t[name].first[n]];
    if (t[name].lead[n] < g[name].sure) out[name + "_or"] = g[name].words[t[name].second[n]];
  }
  if (said.pattern) out.pattern = said.pattern;
  else if (t.pattern) out.pattern = t.pattern.top[n] > 0 ? g.pattern.words[t.pattern.first[n]] : "plain";
  return out;
}
// Does an item show one of the wanted words? 2: its title's word, or the photo's first; 1: the photo's second,
// where the first is only a guess.
function outfitShows(name, i, [s, n], wanted) {
  const t = outfitLooks(s)[name], g = TASTE.meta.tags[name], said = outfitNamed(i)[name];
  if (said) return wanted.includes(said) ? 2 : 0;
  if (!t) return 0;
  if (name === "pattern") return wanted.includes(t.top[n] > 0 ? g.words[t.first[n]] : "plain") ? 2 : 0;
  if (wanted.includes(g.words[t.first[n]])) return 2;
  return t.lead[n] < g.sure && wanted.includes(g.words[t.second[n]]) ? 1 : 0;
}

// ---- waiting for the files: the department's photos, and every item in stock
const outfitWait = (done, ms) => new Promise(resolve => {
  const began = Date.now(), tick = () => done() || Date.now() - began > ms ? resolve(!!done()) : setTimeout(tick, 100);
  tick();
});
async function outfitFiles(dept) {
  tasteLoad("meta");
  for (const name of tasteFiles(dept)) tasteLoad(name);
  await outfitWait(() => TASTE.failed || TASTE.meta && tasteFiles(dept).every(n => TASTE.shards[n]), 60000);
  if (tasteWantsFull()) await outfitWait(() => { tasteFull(); return FULL.failed || FULL.all; }, 60000);
  return !TASTE.failed && !!TASTE.meta && !!TASTE.meta.tags && tasteFiles(dept).every(n => TASTE.shards[n]);
}
const outfitDept = fits => ({ men: "m", women: "w" }[fits] || (prefs.taste && prefs.taste.dept) || (prefs.gender === "m" || prefs.gender === "w" ? prefs.gender : ""));
const outfitTaste = dept => tasteReady() && prefs.taste.dept === dept;

// The taste's two directions, as one score for a list of rows: each on its own scale, graded answers counting
// for more as they add up (the sum tastePool() ranks by). Null when there is no taste to rank by.
function outfitScores(rows) {
  tasteFit();
  const { pairs: wp, grades: wg, n } = TASTE.w;
  if (!wp && !wg) return null;
  const a = new Float32Array(rows.length), b = new Float32Array(rows.length);
  rows.forEach(([s, r], k) => {
    let x = 0, y = 0;
    for (let d = 0, at = r * s.dims; d < s.dims; d++) { const v = s.vecs[at + d]; if (wp) x += v * wp[d]; if (wg) y += v * wg[d]; }
    a[k] = x * s.norm[r]; b[k] = y * s.norm[r];
  });
  const scaled = v => {
    const m = v.reduce((q, x) => q + x, 0) / (v.length || 1), sd = Math.sqrt(v.reduce((q, x) => q + (x - m) ** 2, 0) / (v.length || 1)) || 1;
    return x => (x - m) / sd;
  };
  const za = scaled(a), zb = scaled(b), share = wg ? (wp ? Math.min(1, n / 24) : 1) : 0;
  return a.map((x, k) => (wp ? za(x) : 0) + share * zb(b[k]));
}

// ---- the taste in words: what the best-matching tenth of the department shows more, and less, than the rest
function outfitLeanings(dept) {
  const rows = [];
  for (const name of tasteFiles(dept)) { const s = TASTE.shards[name]; for (let n = 0; n < s.count; n++) rows.push([s, n]); }
  const scores = outfitScores(rows);
  if (!scores) return null;
  const cut = Float32Array.from(scores).sort()[Math.floor(rows.length * 0.9)], out = {};
  for (const [name, g] of Object.entries(TASTE.meta.tags)) {
    const words = name === "pattern" ? [...g.words, "plain"] : g.words, all = new Array(words.length).fill(0), best = new Array(words.length).fill(0);
    let picked = 0;
    rows.forEach(([s, n], k) => {
      const t = outfitLooks(s)[name], w = name === "pattern" && t.top[n] <= 0 ? words.length - 1 : t.first[n];
      all[w]++;
      if (scores[k] >= cut) { best[w]++; picked++; }
    });
    const share = words.map((w, k) => ({ w, usual: all[k] / rows.length, theirs: best[k] / (picked || 1) })).filter(x => x.usual >= 0.01);
    const pct = x => Math.round(x * 100);
    out[name] = {
      most_of_their_picks: [...share].sort((x, y) => y.theirs - x.theirs).slice(0, 3).map(x => x.w + " " + pct(x.theirs) + "%"),
      more_than_usual: share.filter(x => x.theirs >= x.usual * 1.4).sort((x, y) => y.theirs / y.usual - x.theirs / x.usual).map(x => x.w + " (" + pct(x.theirs) + "% against " + pct(x.usual) + "%)"),
      less_than_usual: share.filter(x => x.theirs <= x.usual * 0.6).sort((x, y) => x.theirs / x.usual - y.theirs / y.usual).map(x => x.w + " (" + pct(x.theirs) + "% against " + pct(x.usual) + "%)"),
    };
  }
  return out;
}
async function styleProfile(a) {
  const dept = outfitDept(a.fits), s = prefs.sizes, out = {};
  out.sizes = { tops_and_outerwear: s.tops, bottoms: s.bottoms, shoes_us_mens: s.shoes };
  if (!dept) return { ...out, department: "not known: ask whether they want menswear or womenswear, then pass it as fits" };
  out.department = dept === "m" ? "men" : "women";
  const t = outfitTaste(dept) ? prefs.taste : null;
  if (t && t.cap) {                                           // one number, scaled by what each type usually costs
    const m = TASTE.meta.medians || {}, base = m.tshirts || 100, types = ["tshirts", "shirts", "knitwear", "trousers", "jeans", "jackets", "coats", "blazers", "sneakers", "boots", "dresses"];
    out.budget_usd = { most_for_a_tshirt: t.cap, so_about: Object.fromEntries(types.filter(k => m[k]).map(k => [k, Math.round((t.caps && t.caps[k]) ?? t.cap * m[k] / base)])) };
  } else out.budget_usd = "none set: go by the request, or choose a sensible middle and say so";
  if (!await outfitFiles(dept)) return { ...out, taste: "the site's photo data could not be loaded just now" };
  const lean = t && outfitLeanings(dept);
  if (!lean) return { ...out, taste: "They have not taken the For you tab's quiz for this department, so nothing is known about their taste beyond the followed items in the profile. Say that the quiz on the For you tab would let outfits follow their taste." };
  out.taste = { from: (t.pairs || []).length + " quiz answers and " + Object.values(prefs.follows).filter(f => f.tv).length + " hearted items",
                how_to_read: "Each list compares the tenth of the catalogue that best matches their taste with the whole catalogue. A guide to style, not a rule: the request comes first.", ...lean };
  return out;
}

// ---- candidates for one piece
// A photo for the assistant: fetched and made small here where the store allows a page to read it (nine items in
// ten); otherwise its address, for the API to fetch itself. ask() in chat.js drops those if the API cannot.
async function outfitPhoto(i) {
  if (!i.img) return null;
  const src = i.img.includes("cdn.shopify.com") || i.img.includes("/cdn/shop/") ? i.img + (i.img.includes("?") ? "&" : "?") + "width=" + OUTFIT_PHOTO : i.img;
  try {
    const r = await fetch(src, { referrerPolicy: "no-referrer", signal: AbortSignal.timeout(8000) });
    if (!r.ok) throw 0;
    const bmp = await createImageBitmap(await r.blob()), k = Math.min(1, OUTFIT_PHOTO / Math.max(bmp.width, bmp.height));
    const c = Object.assign(document.createElement("canvas"), { width: Math.round(bmp.width * k), height: Math.round(bmp.height * k) });
    const ctx = c.getContext("2d");
    ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, c.width, c.height);     // a cut-out on a clear background
    ctx.drawImage(bmp, 0, 0, c.width, c.height);
    return { type: "image", source: { type: "base64", media_type: "image/jpeg", data: c.toDataURL("image/jpeg", 0.8).split(",")[1] } };
  } catch (e) { return /^https:\/\//.test(src) ? { type: "image", source: { type: "url", url: src } } : null; }
}
async function findPieces(a) {
  const dept = outfitDept(a.fits);
  if (!dept) return { error: "Whose clothes? Pass fits: \"men\" or \"women\" (ask the person if they have not said)." };
  const [kind, type] = a.category.split("/");
  if (!OUTFIT_KINDS.includes(kind)) return { error: "No photo data for \"" + a.category + "\" yet. Use search_site_items for accessories and anything else outside tops, bottoms, outerwear, footwear and dresses." };
  if (!await outfitFiles(dept)) return { error: "The site's photo data could not be loaded just now. Use search_site_items instead, and say the outfit was put together from titles alone." };
  const find = searcher(a.query || "", DATA.items), skip = new Set(a.skip_ids || []), byTaste = a.use_taste !== false && outfitTaste(dept);
  const want = { colour: a.colours, pattern: a.pattern && [a.pattern], fabric: a.fabrics };
  const cap = i => a.max_price_usd ?? (byTaste ? tasteCap(i) : Infinity);
  // every item of this kind in the department, in stock: the taste is scored among these
  const found = [], seen = new Set();
  const take = i => {
    if (seen.has(i.id) || i.group !== "clothing" || i.kind !== kind || type && i.type !== type || i.g === "k" || i.avail === false) return;
    seen.add(i.id);
    const row = tasteRow(i);
    if (row && tasteMine(row, dept) && !ruledOut(i) && !crowdedOut(i)) found.push([i, row]);
  };
  for (const i of DATA.items) take(i);
  for (const i of tasteWantsFull() && FULL.all || extras()) take(i);
  const taste = byTaste && outfitScores(found.map(f => f[1])), brands = followedBrands(pool());
  const rank = taste ? Float32Array.from(taste).sort() : null;
  let list = found.map(([i, row], k) => ({ i, row, score: taste ? taste[k] : score(i, brands), fit: 0 })).filter(f => {
    const price = f.i.usd ?? f.i.price;
    if (price == null || price > cap(f.i) || skip.has(f.i.id) || isFollowed(f.i) && !a.include_followed) return false;
    if (find && !find.has(f.i) || a.in_my_sizes !== false && !sizeOK(f.i)) return false;
    for (const name of ["colour", "pattern", "fabric"]) {
      if (!want[name] || !want[name].length) continue;
      const shows = outfitShows(name, f.i, f.row, want[name]);
      if (!shows) return false;
      f.fit += shows;
    }
    return true;
  });
  // What was asked for comes first: photos whose first word is a wanted one, before those where it is the second
  // of two guesses (a black-or-navy pair of trousers, when navy was wanted). Within that, the taste or the deal.
  list.sort((x, y) => y.fit - x.fit || y.score - x.score);
  const limit = Math.min(Math.max(a.limit || 8, 1), 12), kept = [], vecs = [], perBrand = {}, designs = new Set();
  for (const f of list) {                                     // one of a design, two of a brand or a store, no two photos alike
    if (kept.length >= limit) break;
    const design = f.i.f || f.i.m, brand = brandOf(f.i), shop = "store " + f.i.store, v = tasteVec(f.row);
    if (design && designs.has(design) || (perBrand[brand] || 0) >= OUTFIT_PER_BRAND || (perBrand[shop] || 0) >= OUTFIT_PER_BRAND || vecs.some(u => tasteDot(u, v) > TASTE_SAME)) continue;
    if (design) designs.add(design);
    perBrand[brand] = (perBrand[brand] || 0) + 1; perBrand[shop] = (perBrand[shop] || 0) + 1;
    kept.push(f); vecs.push(v);
  }
  const photos = await Promise.all(kept.map(f => outfitPhoto(f.i))), blocks = [];
  const items = kept.map((f, k) => {
    const i = f.i, o = { id: i.id, title: i.title, brand: i.brand || undefined, store: i.store_name, category: i.kind + (i.type ? "/" + i.type : ""),
                         price: i.price, currency: i.cur };
    OUTFIT.seen.set(i.id, i);
    if (i.cur !== "USD" && i.usd != null) o.usd = i.usd;
    if (i.off) o.percent_off = i.off;
    if (i.sizes && i.sizes.length) o.sizes_in_stock = i.sizes;
    if (i.sz && wantedSizes(i.kind).length) o.in_my_size = sizeOK(i);
    o.looks = outfitLook(i, f.row);
    if (rank) {                                               // where it stands among everything of its kind, by their taste
      let lo = 0, hi = rank.length;
      while (lo < hi) { const mid = (lo + hi) >> 1; if (rank[mid] < f.score) lo = mid + 1; else hi = mid; }
      o.taste_match = "better than " + Math.round(100 * lo / rank.length) + "% of the " + (type || kind);
    }
    if (photos[k]) { o.photo = "attached below"; blocks.push({ type: "text", text: "Photo of " + i.id + ":" }, photos[k]); }
    else o.photo = "none";
    return o;
  });
  return { site_last_updated: DATA.generated, department: dept === "m" ? "men" : "women", ranked_by: taste ? "their taste" : "the site's deal score (no taste to go by)",
           ...(find && find.fixed ? { query_read_as: find.fixed } : {}), of_this_kind_in_stock: found.length, matches: list.length, showing: items.length,
           ...(list.length < 4 ? { hint: "Few matches. Loosen it: drop the fabric or the pattern, add neighbouring colours, raise the price, or set in_my_sizes to false and say so." } : {}),
           items, __blocks: blocks };
}

// ---- the outfit, in the chat
function showOutfit(a, into) {
  const byId = new Map(pool().map(i => [i.id, i])), get = id => OUTFIT.seen.get(id) || byId.get(id), missing = [];
  const usd = i => i.usd ?? (i.cur === "USD" ? i.price : null) ?? 0;
  const board = el("div", "outfit"), head = el("div", "outfithead"), total = el("span", "outfittotal"), grid = el("div", "outfitgrid"), pieces = [];
  head.append(el("strong", null, a.title), total);
  const sum = () => {
    const now = pieces.reduce((q, p) => q + usd(p.options[p.at].item), 0);
    total.textContent = money(Math.round(now), "USD") + (a.budget_usd ? " of " + money(a.budget_usd, "USD") : "");
    total.classList.toggle("over", !!a.budget_usd && now > a.budget_usd);
  };
  for (const p of a.pieces) {
    const options = [{ id: p.id, note: p.why }, ...(p.alternatives || [])].map(o => ({ item: get(o.id), note: o.note || "", id: o.id }));
    missing.push(...options.filter(o => !o.item).map(o => o.id));
    const piece = { options: options.filter(o => o.item), at: 0 };
    if (!piece.options.length) continue;
    pieces.push(piece);
    const box = el("div", "piece"), bar = el("div", "slot"), holder = el("div"), note = el("div", "why"), count = el("span");
    const draw = () => {
      const o = piece.options[piece.at];
      holder.replaceChildren(card(o.item)); note.textContent = o.note;
      count.textContent = piece.at ? "option " + (piece.at + 1) + " of " + piece.options.length : piece.options.length > 1 ? "first pick of " + piece.options.length : "";
      sum();
    };
    bar.append(el("strong", null, p.slot), count);
    if (piece.options.length > 1) for (const [step, text, label] of [[-1, "‹", "The option before"], [1, "›", "The next option"]]) {
      const b = el("button", "pill", text);
      b.title = label; b.setAttribute("aria-label", label + " for " + p.slot);
      b.onclick = () => { piece.at = (piece.at + step + piece.options.length) % piece.options.length; draw(); };
      bar.append(b);
    }
    box.append(bar, holder, note); grid.append(box);
    draw();
  }
  if (!pieces.length) return { error: "None of those ids are items on the site. Use ids exactly as find_pieces or search_site_items returned them.", not_found: missing };
  board.append(head, grid);
  if (a.note) board.append(el("div", "why", a.note));
  into.append(board);
  return { shown: pieces.map(p => p.options[0].item.title), first_picks_total_usd: Math.round(pieces.reduce((q, p) => q + usd(p.options[0].item), 0)), ...(missing.length ? { not_found: missing } : {}) };
}
