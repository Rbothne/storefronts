// ---- for you. The "For you" tab: a blind quiz learns what a visitor likes the look of, and the tab then lists the
// clothing that looks most like it, whatever the brand or the price.
//
// What an item looks like is 64 numbers made from its photo by an open fashion model (tools/vectors.py), fetched
// from taste/*.bin when the tab is first opened (see taste.py for the files).  A department is three of them: the
// items its stores label for it (m or w), the unlabelled ones whose photo looks like it (um or uw), and the
// unlabelled ones the photo does not settle (uu), which both departments list. A taste is a direction in those
// 64 numbers; an item's score is how far along it the item sits. Everything is worked out here, in the browser:
// answers are kept in prefs.taste with the rest of the settings (and so in the Backup file), and go nowhere else.
//
// The answers, and what each teaches:
//   the quiz     30 pairs of photos of the same type of clothing, no brand, name or price: "which would you
//                rather wear?". The direction along which the chosen photo sits further than the other. In the
//                test that settled this design, picks made from pairs were liked 11 times in 16, against 2 in 16
//                for random items, and pairs taught more per minute than like / pass on single items.
//                "Both" and "Neither" say nothing about which of the two, but they do say something about
//                each: both count as a like, neither as a pass, like the grades below.
//   ♥ on a card  the page's own follow button (heart() in index.html), on any tab: like, love or must-have. The
//                followed item keeps its level (lv) and, once this tab has seen it, its photo's numbers (tv).
//   ✕ on a card  on this tab only: not for me. Kept in prefs.taste.rated, like the quiz's "Both" and "Neither".
//                Each answer counts by how far it sits from this visitor's own average answer, so a like from
//                someone who passes on nearly everything says more than one from someone who likes half of it.
//   hidden       a few items of each brand marked "not interested" count as passes.
// Every answer carries a copy of its photo's 64 numbers, so a taste outlives the items it was learned from.
//
// prefs.taste: { v: the version of the 64 numbers (meta.json's), dept: "m" or "w", pairs: [[chosen, other]...],
//                rated: { item id: [0 pass or 1 like, numbers] }, cap: the most for a T-shirt in dollars or null,
//                caps: { type: a limit the visitor set themselves } }; each "numbers" is 64 bytes as base64.
//
// This file loads before the page's own script and only defines things; it uses the page's helpers ($, el, card,
// thumb, money, prefs, DATA, FULL...) when its functions run, by which time they exist.
const TASTE = {
  meta: null, shards: {}, asked: {}, failed: false,           // taste/meta.json; the files fetched, by name
  rows: new WeakMap(),                                        // item -> [file, row] or null
  w: null,                                                    // the directions learned at the last ranking
  members: [], scores: new Map(), stamp: "", epoch: 0,        // the tab's items, their scores, what they were built from
  quiz: null, stage: "", pending: 0,                          // the quiz in progress; intro, reveal or budget; answers since the last ranking
};
const TASTE_PAIRS = 30, TASTE_ASKED = 40;   // the quiz ends at 30 choices, or 40 pairs shown when many get "Both" or "Neither"
const TASTE_SHARE = 0.1;                    // the tab lists the best-matching tenth of each kind of clothing
const TASTE_TWIN = 0.6;                     // two photos this alike (cosine) are too close to make a telling pair
const TASTE_SAME = 0.85;                    // and two this alike are one look: the top of the list shows it once
const TASTE_KINDS = { m: ["tops", "bottoms", "outerwear", "footwear"], w: ["tops", "bottoms", "outerwear", "footwear", "dresses"] };
const BUDGET_TYPES = { shirts: "a shirt", knitwear: "a sweater", jeans: "jeans", trousers: "trousers", sneakers: "sneakers",
                       boots: "boots", dresses: "a dress", jackets: "a jacket", coats: "a coat" };

// An item's place in a taste file: two 32-bit hashes of its id (id_hashes() in taste.py computes the same pair).
const TASTE_UTF8 = new TextEncoder();
function idKey(id) {
  let a = 0x811c9dc5, b = 0x9747b28c;
  for (const c of TASTE_UTF8.encode(id)) {
    a = Math.imul(a ^ c, 0x01000193) >>> 0;
    b = Math.imul(b ^ c, 0x5bd1e995) >>> 0;
    b = (b ^ (b >>> 15)) >>> 0;
  }
  return a * 1048576 + (b >>> 12);                            // 52 bits: an exact number, and a Map key
}

// ---- the files
const tasteAgain = () => { if (tab === "taste") render(); };
function tasteLoad(name) {
  if (TASTE.asked[name]) return;
  TASTE.asked[name] = true;
  fetch("taste/" + name + (name === "meta" ? ".json" : ".bin"), { cache: "no-cache" })
    .then(r => { if (!r.ok) throw 0; return name === "meta" ? r.json() : r.arrayBuffer(); })
    .then(got => {
      if (name === "meta") { TASTE.meta = got; return; }
      const head = new DataView(got), dims = head.getUint16(4, true), count = head.getUint32(8, true);
      if (head.getUint32(0, true) !== 0x31545354) throw 0;    // "TST1"
      const keys = new Uint32Array(got, 12, count * 2), vecs = new Int8Array(got, 12 + count * 8, count * dims);
      const index = new Map(), norm = new Float32Array(count);
      for (let n = 0; n < count; n++) {
        index.set(keys[2 * n] * 1048576 + (keys[2 * n + 1] >>> 12), n);
        let s = 0;
        for (let d = n * dims, e = d + dims; d < e; d++) s += vecs[d] * vecs[d];
        norm[n] = 1 / Math.sqrt(s || 1);                      // stored as bytes; compared as unit vectors
      }
      TASTE.shards[name] = { name, dims, count, vecs, norm, index };
      TASTE.rows = new WeakMap();                             // items looked up before this file came now have a row
    }).catch(() => { TASTE.failed = true; }).then(tasteAgain);
}
// Full-price items are most of what is in stock, so the tab wants them unless the visitor switched them off.
const tasteWantsFull = () => prefs.full !== false && !prefs.saleOnly && !FULL.failed;
function tasteFull() {
  if (!tasteWantsFull()) return;
  startWorker();
  if (FULL.ready && !FULL.all && !FULL.allAsked) { FULL.allAsked = true; FULL.worker.postMessage({ all: true }); }
}
// The page calls this when the full-price list says something (ready, arrived, failed) while this tab is open.
function tasteNews() {
  tasteFull();
  if (!TASTE.quiz) render();                                  // a quiz in progress is left alone: it redraws per answer
}
function tasteRow(i) {
  let hit = TASTE.rows.get(i);
  if (hit !== undefined) return hit;
  hit = null;
  const key = idKey(i.id);
  for (const name of i.g === "m" || i.g === "w" ? [i.g] : ["uu", "um", "uw"]) {
    const s = TASTE.shards[name], n = s && s.index.get(key);
    if (n != null) { hit = [s, n]; break; }
  }
  TASTE.rows.set(i, hit);
  return hit;
}
// Is this row one of the department's? (Someone who takes both quizzes in a visit has both departments' files.)
const tasteFiles = dept => [dept, "u" + dept, "uu"];
const tasteMine = (row, dept) => tasteFiles(dept).includes(row[0].name);
// A row as 64 plain numbers of length one; and the same as text, for prefs.
function tasteVec([s, n]) {
  const v = new Float32Array(s.dims);
  for (let d = 0; d < s.dims; d++) v[d] = s.vecs[n * s.dims + d] * s.norm[n];
  return v;
}
const tastePack = v => btoa(String.fromCharCode(...Array.from(v, x => Math.max(-127, Math.min(127, Math.round(x * 127))) & 255)));
function tasteUnpack(text) {
  const raw = atob(text), v = new Float32Array(raw.length);
  let s = 0;
  for (let d = 0; d < raw.length; d++) { v[d] = (raw.charCodeAt(d) << 24) >> 24; s += v[d] * v[d]; }
  s = 1 / Math.sqrt(s || 1);
  return v.map(x => x * s);
}

// ---- learning a direction. Few answers and 64 numbers each, so both fits are held back firmly (the settings the
// test used), and both come down to solving 64 equations.
function tasteSolve(A, b) {                                   // A x = b by elimination; A is n rows of n
  const n = b.length;
  A = A.map((r, i) => [...r, b[i]]);
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(A[r][c]) > Math.abs(A[p][c])) p = r;
    [A[c], A[p]] = [A[p], A[c]];
    for (let r = c + 1; r < n; r++) {
      const f = A[r][c] / A[c][c];
      if (f) for (let k = c; k <= n; k++) A[r][k] -= f * A[c][k];
    }
  }
  const x = new Float32Array(n);
  for (let r = n - 1; r >= 0; r--) { let s = A[r][n]; for (let k = r + 1; k < n; k++) s -= A[r][k] * x[k]; x[r] = s / A[r][r]; }
  return x;
}
const tasteDot = (a, b) => { let s = 0; for (let d = 0; d < a.length; d++) s += a[d] * b[d]; return s; };
const tasteUnitRows = n => Array.from({ length: n }, (_, r) => Array.from({ length: n }, (_, c) => +(r === c)));
// From pairs: the direction that best puts each chosen photo ahead of the one it was chosen over (a logistic fit
// on the differences, found by Newton's method).
function tasteFromPairs(pairs) {
  if (!pairs.length) return null;
  const n = pairs[0][0].length, diffs = pairs.map(([won, lost]) => won.map((x, d) => x - lost[d]));
  let w = new Float32Array(n);
  for (let step = 0; step < 12; step++) {
    const g = Array.from(w), H = tasteUnitRows(n);
    for (const x of diffs) {
      const p = 1 / (1 + Math.exp(tasteDot(w, x))), h = p * (1 - p);      // p: how wrong the fit is about this pair
      for (let r = 0; r < n; r++) { g[r] -= p * x[r]; for (let c = 0; c < n; c++) H[r][c] += h * x[r] * x[c]; }
    }
    const move = tasteSolve(H, g);
    w = w.map((x, d) => x - move[d]);
  }
  return w;
}
// From graded answers, each [grade 0-3, numbers, weight]: the direction along which the grades rise, each grade
// first put on the visitor's own scale (their average answer is zero, their spread is one).
function tasteFromGrades(rated) {
  let total = 0, mean = 0, sd = 0;
  for (const [y, , w] of rated) { total += w; mean += w * y; }
  mean /= total || 1;
  for (const [y, , w] of rated) sd += w * (y - mean) ** 2;
  sd = Math.sqrt(sd / (total || 1));
  if (!sd) return null;
  const n = rated[0][1].length, mid = new Float32Array(n), A = tasteUnitRows(n), b = new Array(n).fill(0);
  for (const [, v, w] of rated) for (let d = 0; d < n; d++) mid[d] += w * v[d] / total;
  for (const [y, v, w] of rated) {
    const x = v.map((q, d) => q - mid[d]), t = w * (y - mean) / sd;
    for (let r = 0; r < n; r++) { b[r] += t * x[r]; for (let c = 0; c < n; c++) A[r][c] += w * x[r] * x[c]; }
  }
  return tasteSolve(A, b);
}
function tasteFit() {
  const t = prefs.taste, rated = new Map();
  for (const [id, [level, vec]] of Object.entries(t.rated || {})) rated.set(id, [level, tasteUnpack(vec), 1]);
  let noted = false;
  for (const f of Object.values(prefs.follows)) {             // a followed item, by its hearts: it outranks a quiz answer
    if (!f.tv || f.tv[0] !== TASTE.meta.v) noted = tasteNote(f, f) || noted;   // followed on another tab, or before this one existed
    // (not when the heart is on the other department's clothes)
    if (f.tv && f.tv[0] === TASTE.meta.v && tasteFiles(t.dept).includes(f.tv[2])) rated.set(f.id, [f.lv || 1, tasteUnpack(f.tv[1]), 1]);
  }
  if (noted) savePrefs();
  const seen = {};                                            // a brand marked "not interested": five of its items, as passes
  if (Object.keys(prefs.muted).length) for (const i of DATA.items) {
    const b = brandKey(i.brand);
    if (!(b in prefs.muted) || seen[b] >= 5 || rated.has(i.id)) continue;
    const row = tasteRow(i);
    if (row && tasteMine(row, t.dept)) { seen[b] = (seen[b] || 0) + 1; rated.set(i.id, [0, tasteVec(row), 1]); }
  }
  const grades = [...rated.values()], n = grades.length, s = TASTE.shards[t.dept];
  // What a visitor grades is what they noticed, and few pass on a card they could simply scroll by. So the fit also
  // sees sixteen items from across the department as half-weight passes: what "no answer" most often means (in the
  // test, 2 random items in 16 were liked). Hearts alone then still point somewhere: away from the average.
  if (n && s) for (let k = 1; k <= 16; k++) grades.push([0, tasteVec([s, Math.floor(k * 0.6180339887 % 1 * s.count)]), 0.5]);
  TASTE.w = { pairs: tasteFromPairs((t.pairs || []).map(p => p.map(tasteUnpack))), grades: n ? tasteFromGrades(grades) : null, n };
}

// ---- which items, in what order
const tasteReady = () => !!(prefs.taste && TASTE.meta && prefs.taste.v === TASTE.meta.v);
function tasteCap(i) {                                        // the most this visitor would pay for an item of i's type
  const t = prefs.taste, type = i.type || i.kind;
  if (t.caps && t.caps[type] != null) return t.caps[type];
  if (!t.cap) return Infinity;
  const m = TASTE.meta.medians || {}, base = m.tshirts || 100;
  return t.cap * (m[type] || (TASTE.meta.kinds || {})[i.kind] || base) / base;
}
// The tab's items: of each kind of clothing, the share that best matches the taste, among what the budget allows.
// Worked out again only when asked to (TASTE.epoch) or when the files or the catalogue on hand have changed, never
// because a card was graded: the page must not shuffle under someone going down it.
function tastePool() {
  const t = prefs.taste, full = tasteWantsFull() && FULL.all || [];
  const stamp = [Object.keys(TASTE.shards), full.length, TASTE.epoch, t.dept, t.cap, JSON.stringify(t.caps || {}), (t.pairs || []).length].join("|");
  if (stamp === TASTE.stamp) return TASTE.members;
  TASTE.stamp = stamp; TASTE.pending = 0;
  tasteFit();
  const { pairs: wp, grades: wg, n } = TASTE.w, found = [];
  TASTE.scores = new Map(); TASTE.members = [];
  if (!wp && !wg) return TASTE.members;
  const passed = new Set(Object.entries(t.rated || {}).filter(([, r]) => r[0] === 0).map(([id]) => id));
  const score = i => {
    if (i.group !== "clothing" || i.g === "k" || i.avail === false || passed.has(i.id)) return;
    const row = tasteRow(i);
    if (!row || !tasteMine(row, t.dept) || (i.usd ?? i.price ?? 0) > tasteCap(i)) return;
    const [s, r] = row, at = r * s.dims;
    let a = 0, b = 0;
    for (let d = 0; d < s.dims; d++) { const x = s.vecs[at + d]; if (wp) a += x * wp[d]; if (wg) b += x * wg[d]; }
    found.push([i, a * s.norm[r], b * s.norm[r], 0]);
  };
  for (const i of DATA.items) score(i);
  for (const i of full) if (!IDS.has(i.id)) score(i);
  // each direction on one scale, then the two together: graded answers count for more as they add up
  const scaled = (list, col) => {
    const m = list.reduce((q, f) => q + f[col], 0) / (list.length || 1);
    const sd = Math.sqrt(list.reduce((q, f) => q + (f[col] - m) ** 2, 0) / (list.length || 1)) || 1;
    return x => (x - m) / sd;
  };
  const za = scaled(found, 1), zb = scaled(found, 2), share = wg ? (wp ? Math.min(1, n / 24) : 1) : 0, byKind = {};
  for (const f of found) { f[3] = (wp ? za(f[1]) : 0) + share * zb(f[2]); (byKind[f[0].kind] = byKind[f[0].kind] || []).push(f); }
  for (const list of Object.values(byKind)) {                 // a kind's best share, scored within the kind, so the
    list.sort((x, y) => y[3] - x[3]);                         // list is not all jackets because jackets score high
    const z = scaled(list, 3);
    for (const f of list.slice(0, Math.max(40, Math.ceil(list.length * TASTE_SHARE)))) { TASTE.scores.set(f[0], z(f[3])); TASTE.members.push(f[0]); }
  }
  return TASTE.members;
}
// The best matches come in clusters: one jacket listed five times over, in five colours or by five shops under
// five names. Near the top, a photo almost the same as one already shown waits until the first few pages are past.
function tasteThin(list, head = 300) {
  const kept = [], vecs = [], late = [];
  let n = 0;
  for (; n < list.length && kept.length < head; n++) {
    const row = tasteRow(list[n]), v = row && tasteVec(row);
    if (v && vecs.some(u => tasteDot(u, v) > TASTE_SAME)) late.push(list[n]);
    else { kept.push(list[n]); if (v) vecs.push(v); }
  }
  return kept.concat(late, list.slice(n));
}
// "Best match" is a sort of this tab alone: there on arriving, gone on leaving.
function tasteSort() {
  const sel = $("sort"), have = sel.querySelector('[value="taste"]');
  if (tab === "taste" && !have) { sel.prepend(new Option("Best match", "taste")); sel.value = "taste"; dir = -1; showDir(); }
  if (tab !== "taste" && have) {
    const was = sel.value; have.remove();
    if (was === "taste") { sel.value = "best"; dir = SORTS.best.dir; showDir(); }
  }
}

// ---- the quiz
// Two items of one type from different brands, labelled for this department, and not near-twins (another colour
// of the same piece says nothing about taste). Drawn from what is on hand when the kind is first needed: the sale
// list, and the full range if it has arrived.
function tastePair(n) {
  const q = TASTE.quiz, kinds = TASTE_KINDS[q.dept], kind = kinds[n % kinds.length];
  const pool = q.pools[kind] || (q.pools[kind] = [...DATA.items, ...(tasteWantsFull() && FULL.all || [])].filter(i =>
    i.g === q.dept && i.kind === kind && i.group === "clothing" && i.img && i.avail !== false && tasteRow(i)));
  const free = pool.filter(i => !q.used.has(i.id));
  for (let tries = 0; tries < 40 && free.length > 1; tries++) {
    const a = free[Math.floor(Math.random() * free.length)], same = free.filter(i => i.type === a.type && brandOf(i) !== brandOf(a));
    if (!same.length) continue;
    const va = tasteVec(tasteRow(a));
    for (let k = 0; k < 25; k++) {
      const b = same[Math.floor(Math.random() * same.length)];
      if (tasteDot(va, tasteVec(tasteRow(b))) < TASTE_TWIN) { q.used.add(a.id); q.used.add(b.id); return [a, b]; }
    }
  }
  return null;
}
function tasteQuizStart(dept) {
  TASTE.quiz = { dept, pairs: [], grades: {}, shown: [], used: new Set(), pools: {}, now: null, next: null };
  TASTE.stage = "";
  render(); window.scrollTo(0, 0);
}
function tasteAnswer(pick) {                                  // 0 or 1: the photo chosen; 2: both; -1: neither
  const q = TASTE.quiz;
  if (!q || !q.now || TASTE.stage === "reveal") return;
  const [a, b] = q.now, won = pick ? b : a, lost = pick ? a : b;
  if (pick === 0 || pick === 1) { q.pairs.push([tastePack(tasteVec(tasteRow(won))), tastePack(tasteVec(tasteRow(lost)))]); q.shown.push({ won, lost }); }
  else {                                                      // no choice between them: a grade for each instead
    for (const i of q.now) q.grades[i.id] = [pick === 2 ? 1 : 0, tastePack(tasteVec(tasteRow(i)))];
    q.shown.push(pick === 2 ? { both: q.now } : { neither: true });
  }
  q.now = null;
  if (q.pairs.length >= TASTE_PAIRS || q.shown.length >= TASTE_ASKED) {
    // the old answers go only now, so a quiz abandoned half-way costs nothing. Grades given under another version
    // of the numbers cannot be read with this one, and grades given to the other department's clothes are left
    // behind with it: likes for men's jackets would pull a women's list toward men's jackets.
    const was = prefs.taste || {}, old = was.v === TASTE.meta.v && was.dept === q.dept ? was : {};
    prefs.taste = { v: TASTE.meta.v, dept: q.dept, pairs: q.pairs, rated: { ...old.rated, ...q.grades }, cap: was.cap || null, caps: was.caps || {} };
    savePrefs(); TASTE.stage = "reveal"; TASTE.epoch++;
  }
  render();
}
document.addEventListener("keydown", e => {                   // ← and → choose, ↑ is "Both", ↓ is "Neither"
  const pick = { ArrowLeft: 0, ArrowRight: 1, ArrowUp: 2, ArrowDown: -1 }[e.key];
  if (pick == null || tab !== "taste" || !TASTE.quiz || TASTE.stage === "reveal" || /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName)) return;
  e.preventDefault(); tasteAnswer(pick);
});

// ---- what the tab shows above (or instead of) the grid
const tasteBtn = (label, fn, cls = "pill") => { const b = el("button", cls, label); b.onclick = fn; return b; };
function tasteBox() {
  const box = $("tastebox"), p = (text, cls) => el("p", cls, text);
  const say = (...parts) => { box.replaceChildren(...parts); box.hidden = false; return false; };   // false: no grid under it
  tasteLoad("meta"); tasteFull();
  if (TASTE.failed) return say(p("Recommendations could not be loaded. Try again in a minute."));
  if (!TASTE.meta) return say(p("Loading…"));
  const have = TASTE.meta.counts || {}, t = prefs.taste, q = TASTE.quiz;
  const mb = (...files) => Math.max(1, Math.round(files.reduce((n, f) => n + (have[f] || 0), 0) * 72 / 1e6));
  if (!(have.m || have.w)) return say(p("Recommendations are being prepared: the photos are still being read. Check back soon."));

  if (q && TASTE.stage !== "reveal") {                        // the quiz
    tasteLoad(q.dept);
    if (!TASTE.shards[q.dept]) return say(p("Loading what the photos look like… (about " + mb(q.dept) + " MB, once per visit)"));
    if (!q.now) {
      q.now = q.next || tastePair(q.shown.length);
      q.next = tastePair(q.shown.length + 1);                 // and the pair after, so its photos are here by then
      for (const i of q.next || []) new Image().src = thumb(i.img);
    }
    if (!q.now) return say(p("There are not enough items on hand for the quiz right now. Try again shortly."),
                           tasteBtn("Back", () => { TASTE.quiz = null; render(); }));
    const head = el("div", "tastehead"), bar = el("progress"), duo = el("div", "duo"), foot = el("div", "tasterow");
    bar.max = TASTE_PAIRS; bar.value = q.pairs.length;
    head.append(el("strong", null, "Which would you rather wear?"), el("span", "meta", q.pairs.length + " of " + TASTE_PAIRS + " chosen"));
    q.now.forEach((i, n) => {
      const b = el("button", "duopic"), img = el("img");
      img.alt = n ? "The second of the two" : "The first of the two"; img.referrerPolicy = "no-referrer"; img.src = thumb(i.img);
      img.onerror = () => { q.now = null; render(); };       // a photo that will not load: draw another pair
      b.append(img); b.onclick = () => tasteAnswer(n); duo.append(b);
    });
    foot.append(tasteBtn("Both", () => tasteAnswer(2)), tasteBtn("Neither", () => tasteAnswer(-1)),
                tasteBtn("Stop the quiz", () => { TASTE.quiz = null; render(); }, "pill quiet"),
                el("span", "meta keys", "← → to choose, ↑ both, ↓ neither"));
    return say(head, bar, duo, foot);
  }
  if (q) return say(...tasteReveal());                        // the quiz just finished
  if (!tasteReady() || TASTE.stage === "intro") {
    const row = el("div", "tasterow");
    row.append(tasteBtn("Men's", () => tasteQuizStart("m"), "pill go"), tasteBtn("Women's", () => tasteQuizStart("w"), "pill go"));
    if (tasteReady()) row.append(tasteBtn("Back to my picks", () => { TASTE.stage = ""; render(); }, "pill quiet"));
    return say(el("h2", null, "Find clothes you'll like the look of"),
      p("You'll see pairs of photos and pick the one you'd rather wear, " + TASTE_PAIRS + " times. No brands, names or prices: those are shown at the end, so they can't sway you. It takes about a minute."),
      p(tasteReady() ? "Your current picks stay until you finish the new quiz."
        : t ? "The way photos are compared has changed since your last quiz, so it needs taking again."
        : "Then this tab lists what matches your taste across every store, with your sizes and a budget as filters. Your answers stay in this browser."),
      row);
  }
  // the list
  tasteFiles(t.dept).forEach(tasteLoad);
  if (!tasteFiles(t.dept).every(f => TASTE.shards[f])) return say(p("Loading what the photos look like… (about " + mb(...tasteFiles(t.dept)) + " MB, once per visit)"));
  if (tasteWantsFull() && !FULL.all) return say(p("Loading every in-stock item, once per visit…"));
  tastePool();
  const line = el("div", "tastehead"), update = tasteBtn("", () => { TASTE.epoch++; reset(); window.scrollTo(0, 0); }, "pill go");
  line.append(el("span", null, "Picked from your " + ((t.pairs || []).length + TASTE.w.n) + " answers · " + (t.dept === "m" ? "Men's" : "Women's") + " · " +
    (t.cap ? "up to " + money(t.cap, "USD") + " for a T-shirt, other types to scale" : "no budget")));
  update.id = "tasteupdate"; update.hidden = !TASTE.pending; update.textContent = "Update my picks (" + TASTE.pending + " new)";
  line.append(update, tasteBtn("Budget", () => { TASTE.stage = TASTE.stage === "budget" ? "" : "budget"; render(); }),
              tasteBtn("Retake the quiz", () => { TASTE.stage = "intro"; render(); }, "pill quiet"));
  box.replaceChildren(line, TASTE.stage === "budget" ? tasteBudget(() => { TASTE.stage = ""; reset(); })
    : p("♡ follows an item and says you like it: tap again for Love, again for Must have. ✕ says it's not for you. Your picks are re-ranked when you ask, so the page doesn't shuffle under you. The filters and sorts above work here too.", "meta"));
  box.hidden = false;
  return true;
}
// The budget: one number, the most for a T-shirt. Every other type's limit is that times how its typical full
// price compares with a T-shirt's across the catalogue (taste/meta.json), unless the visitor sets it themselves.
function tasteBudget(done) {
  const t = prefs.taste, form = el("div", "budget"), eg = el("p", "meta"), own = el("details"), rows = el("div", "tasterow");
  const m = TASTE.meta.medians || {}, base = m.tshirts || 100, types = Object.keys(BUDGET_TYPES).filter(k => m[k] && (k !== "dresses" || t.dept === "w"));
  const number = (value, label) => { const i = el("input"); i.type = "number"; i.min = 0; i.inputMode = "numeric"; i.value = value ?? ""; i.setAttribute("aria-label", label); return i; };
  const input = number(t.cap, "The most you would pay for a T-shirt, in US dollars"), boxes = {};
  const scaled = k => Math.round(+input.value * m[k] / base / 5) * 5;
  input.placeholder = "no limit";
  for (const k of types) {
    const lab = el("label", null, TYPE_NAMES[k] + " $ ");
    boxes[k] = number((t.caps || {})[k], "The most for " + BUDGET_TYPES[k]); lab.append(boxes[k]); rows.append(lab);
  }
  const show = () => {
    const on = +input.value > 0;
    eg.textContent = on ? "That allows about " + types.map(k => money(scaled(k), "USD") + " for " + BUDGET_TYPES[k]).join(", ") +
      ": each type in proportion to what it usually costs. Sale prices count, so a marked-down coat can fit." : "No limit: taste only.";
    for (const k of types) boxes[k].placeholder = on ? scaled(k) : "no limit";
  };
  input.oninput = show; show();
  own.append(el("summary", null, "Set a type's limit yourself"), rows);
  own.open = Object.keys(t.caps || {}).length > 0;
  const go = tasteBtn("Show my picks", () => {
    t.cap = +input.value > 0 ? +input.value : null; t.caps = {};
    for (const k of types) if (boxes[k].value !== "" && +boxes[k].value >= 0) t.caps[k] = +boxes[k].value;
    savePrefs(); done();
  }, "pill go");
  const lab = el("label", null, "The most you'd pay for a T-shirt  $ "); lab.append(input);
  const top = el("div", "tasterow"); top.append(lab, go);
  form.append(top, eg, own);
  return form;
}
function tasteReveal() {
  const q = TASTE.quiz, picks = q.shown.filter(s => s.won), usd = i => i.usd ?? i.price ?? 0;
  const dearer = picks.filter(s => usd(s.won) > usd(s.lost)).length, half = picks.length / 2, brands = {};
  for (const s of picks) { const b = s.won.brand || s.won.store_name; brands[b] = (brands[b] || 0) + 1; }
  const twice = Object.entries(brands).filter(([, n]) => n > 1).sort((a, b) => b[1] - a[1]).slice(0, 4).map(([b]) => b);
  const both = q.shown.filter(s => s.both), neither = q.shown.length - picks.length - both.length;
  const liked = [...picks.map(s => s.won), ...both.flatMap(s => s.both)], grid = el("div", "grid");
  grid.append(...liked.map(card));
  const lean = dearer > half * 1.3 ? "You leaned toward the dearer piece" : dearer < half * 0.7 ? "You leaned toward the cheaper piece" : "Price made no difference to you";
  return [el("h2", null, "What you picked, unmasked"),
    el("p", null, lean + ": without seeing a price, you chose the dearer of the two in " + dearer + " of " + picks.length + " pairs." +
      (twice.length ? " You picked " + twice.join(", ") + " more than once." : "") +
      (both.length ? " You said both to " + both.length + (neither ? " and neither to " + neither : "") + "." : neither ? " You said neither to " + neither + "." : "")),
    tasteBudget(() => { TASTE.quiz = null; TASTE.stage = ""; reset(); window.scrollTo(0, 0); }),
    el("h3", null, "The " + liked.length + " you liked"), grid];
}
// The tab's turn in render(): draws the box and says whether the list belongs under it. Off the tab, puts it away.
function tasteDraw() {
  const on = tab === "taste", feed = on && tasteBox();
  if (!on) $("tastebox").hidden = true;
  for (const id of ["count", "grid", "more"]) $(id).style.display = on && !feed ? "none" : "";
  return feed;
}

// ---- ♥ and ✕ on a card
// The followed item f keeps what item i's photo looks like, where a file on hand has it. True if it was noted.
function tasteNote(f, i) {
  const row = TASTE.meta && tasteRow(i);
  if (row) f.tv = [TASTE.meta.v, tastePack(tasteVec(row)), row[0].name];
  return !!row;
}
const tastePassed = i => ((prefs.taste && prefs.taste.rated || {})[i.id] || [])[0] === 0;
function tastePending() {                                     // an answer the list has not been ranked with yet
  TASTE.pending++;
  const u = $("tasteupdate");
  if (u) { u.hidden = false; u.textContent = "Update my picks (" + TASTE.pending + " new)"; }
}
// The page's heart was tapped on item i (heart() in index.html), on whichever tab: followed, liked more, or let go.
function tasteLiked(i) {
  const f = prefs.follows[i.id];
  if (f) tasteNote(f, i);
  if (f && tastePassed(i)) delete prefs.taste.rated[i.id];    // liked after all
  tastePending();
}
// ✕ on a card of this tab's list: not for me (again: no opinion after all). A pass lets go of a followed item.
function tasteButtons(i, c) {
  const t = prefs.taste, row = tasteRow(i);
  if (!t || !row || TASTE.quiz) return [];                    // (the reveal's cards have none)
  const pass = el("button", "star pass", "✕"), set = () => pass.setAttribute("aria-pressed", tastePassed(i));
  t.rated = t.rated || {};
  pass.title = "Not for me"; pass.setAttribute("aria-label", "Not for me");
  pass.onclick = () => {
    if (tastePassed(i)) delete t.rated[i.id];
    else { t.rated[i.id] = [0, tastePack(tasteVec(row))]; if (i.id in prefs.follows) { delete prefs.follows[i.id]; counts(pool()); } }
    savePrefs(); set(); c.showLiking(); tastePending();
  };
  set();
  return [pass];
}
