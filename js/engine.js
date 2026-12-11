// Drilldown game engine: answer matching, scoring, daily puzzle selection,
// local storage and share text. Pure ES module, no DOM access, so it runs in
// the browser and under `node --test`.

import { TIERS, tierForShare, MAX_SCORE } from './tiers.js';
import { normalize, baseForm, keyVariants } from './normalize.js';

export const LAUNCH_DATE = '2026-12-07'; // Day #1, in the player's local calendar
export const CONTENT_DAYS = 30;          // data/days/01.json … 30.json, then loops
export const STORAGE_KEY = 'drilldown:v1';
export const SHARE_URL = 'https://www.mohakprakash.com/drilldown/';

const DAY_MS = 86400000;
const KEY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

// ---------------------------------------------------------------------------
// Calendar

// Whole-day index of a local calendar date. Built from the local Y/M/D through
// Date.UTC, so DST shifts (23h / 25h days) never change the count.
function localDayIndex(date) {
  return Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / DAY_MS;
}

function keyDayIndex(key) {
  const m = KEY_RE.exec(String(key));
  if (!m) return NaN;
  return Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) / DAY_MS;
}

function toDate(value) {
  if (value instanceof Date) return value;
  if (typeof value === 'string' && KEY_RE.test(value)) {
    const [y, m, d] = value.split('-').map(Number);
    return new Date(y, m - 1, d, 12); // local noon of that calendar day
  }
  return new Date(value);
}

// 1-based puzzle number for the player's local date. Never below 1.
export function dayNumber(date = new Date()) {
  const n = localDayIndex(toDate(date)) - keyDayIndex(LAUNCH_DATE) + 1;
  return Number.isFinite(n) ? Math.max(1, n) : 1;
}

// Which content file (1..30) a puzzle number plays. Loops after day 30.
export function contentDay(puzzleNumber) {
  const n = Math.max(1, Math.floor(Number(puzzleNumber)) || 1);
  return ((n - 1) % CONTENT_DAYS) + 1;
}

// 'YYYY-MM-DD' for the player's local calendar date.
export function dateKey(date = new Date()) {
  const d = toDate(date);
  const pad = (x) => String(x).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

// Milliseconds until the next local midnight (when the next puzzle unlocks).
export function msUntilNextPuzzle(date = new Date()) {
  const now = toDate(date);
  const next = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
  return Math.max(0, next.getTime() - now.getTime());
}

// ---------------------------------------------------------------------------
// Data loading

// URL of a day's JSON, resolved against this module (not the page), so it
// works under any subpath such as GitHub Pages' /drilldown/.
export function dayUrl(contentDayNum) {
  const nn = String(contentDay(contentDayNum)).padStart(2, '0');
  return new URL('../data/days/' + nn + '.json', import.meta.url).href;
}

export async function loadDay(contentDayNum, fetchImpl = globalThis.fetch) {
  if (typeof fetchImpl !== 'function') throw new Error('loadDay: no fetch available');
  const url = dayUrl(contentDayNum);
  const res = await fetchImpl(url);
  if (!res || !res.ok) {
    throw new Error(`loadDay: could not load ${url} (${res ? res.status : 'no response'})`);
  }
  const data = await res.json();
  if (!data || !Array.isArray(data.prompts)) throw new Error(`loadDay: ${url} has no prompts`);
  return data;
}

// data/words.json: every answer text in the game, normalized (built by
// scripts/build-words.mjs). Pass the Set as matchAnswer's `realWords` option.
export function wordListUrl() {
  return new URL('../data/words.json', import.meta.url).href;
}

export async function loadWordList(fetchImpl = globalThis.fetch) {
  if (typeof fetchImpl !== 'function') throw new Error('loadWordList: no fetch available');
  const url = wordListUrl();
  const res = await fetchImpl(url);
  if (!res || !res.ok) throw new Error(`loadWordList: could not load ${url} (${res ? res.status : 'no response'})`);
  const list = await res.json();
  if (!Array.isArray(list)) throw new Error(`loadWordList: ${url} is not a list`);
  return new Set(list.filter((w) => typeof w === 'string' && w));
}

// ---------------------------------------------------------------------------
// Matching

// True (unrestricted) Damerau-Levenshtein distance: insertions, deletions,
// substitutions and adjacent transpositions each cost 1.
export function damerauLevenshtein(a, b) {
  a = String(a); b = String(b);
  const n = a.length, m = b.length;
  if (!n) return m;
  if (!m) return n;
  const INF = n + m;
  const d = Array.from({ length: n + 2 }, () => new Array(m + 2).fill(0));
  d[0][0] = INF;
  for (let i = 0; i <= n; i++) { d[i + 1][0] = INF; d[i + 1][1] = i; }
  for (let j = 0; j <= m; j++) { d[0][j + 1] = INF; d[1][j + 1] = j; }
  const lastRow = new Map(); // char -> last row (1-based) in `a` where it appeared
  for (let i = 1; i <= n; i++) {
    let lastMatchCol = 0;
    for (let j = 1; j <= m; j++) {
      const i1 = lastRow.get(b[j - 1]) || 0;
      const j1 = lastMatchCol;
      let cost = 1;
      if (a[i - 1] === b[j - 1]) { cost = 0; lastMatchCol = j; }
      d[i + 1][j + 1] = Math.min(
        d[i][j] + cost,                                  // substitute / match
        d[i + 1][j] + 1,                                 // insert
        d[i][j + 1] + 1,                                 // delete
        d[i1][j1] + (i - i1 - 1) + 1 + (j - j1 - 1),     // transpose
      );
    }
    lastRow.set(a[i - 1], i);
  }
  return d[n + 1][m + 1];
}

// Typo-weighted Damerau-Levenshtein used for matching. Same as above, except a
// substitution only costs 1 when it looks like a slip or a spelling confusion:
// neighbouring keys, two vowels, or a sound-alike pair. Any other swap costs 2,
// so "anger" is not a typo of "angel" and "frown" is not a typo of "crown".
const KEY_ROWS = ['qwertyuiop', 'asdfghjkl', 'zxcvbnm'];
const NEAR = new Map();
function link(a, b) {
  if (!NEAR.has(a)) NEAR.set(a, new Set());
  if (!NEAR.has(b)) NEAR.set(b, new Set());
  NEAR.get(a).add(b);
  NEAR.get(b).add(a);
}
KEY_ROWS.forEach((row, r) => {
  for (let i = 0; i < row.length; i++) {
    if (i + 1 < row.length) link(row[i], row[i + 1]);
    const below = KEY_ROWS[r + 1];
    if (below) {
      // QWERTY rows are staggered: key i touches keys i-1 and i of the row below.
      if (below[i - 1]) link(row[i], below[i - 1]);
      if (below[i]) link(row[i], below[i]);
    }
  }
});
for (const group of ['aeiouy', 'ckqsxz', 'fv', 'bp', 'dt', 'gj', 'mn', 'iy', 'sz']) {
  for (const a of group) for (const b of group) if (a !== b) link(a, b);
}
const subCost = (a, b) => (a === b ? 0 : NEAR.get(a)?.has(b) ? 1 : 2);

export function typoEditDistance(a, b) {
  a = String(a); b = String(b);
  const n = a.length, m = b.length;
  if (!n) return m;
  if (!m) return n;
  const INF = 2 * (n + m);
  const d = Array.from({ length: n + 2 }, () => new Array(m + 2).fill(0));
  d[0][0] = INF;
  for (let i = 0; i <= n; i++) { d[i + 1][0] = INF; d[i + 1][1] = i; }
  for (let j = 0; j <= m; j++) { d[0][j + 1] = INF; d[1][j + 1] = j; }
  const lastRow = new Map();
  for (let i = 1; i <= n; i++) {
    let lastMatchCol = 0;
    for (let j = 1; j <= m; j++) {
      const i1 = lastRow.get(b[j - 1]) || 0;
      const j1 = lastMatchCol;
      const cost = subCost(a[i - 1], b[j - 1]);
      if (cost === 0) lastMatchCol = j;
      d[i + 1][j + 1] = Math.min(
        d[i][j] + cost,
        d[i + 1][j] + 1,
        d[i][j + 1] + 1,
        d[i1][j1] + (i - i1 - 1) + 1 + (j - j1 - 1),
      );
    }
    lastRow.set(a[i - 1], i);
  }
  return d[n + 1][m + 1];
}

// Max edits allowed for a normalized input of this length.
export function fuzzyLimit(length) {
  if (length <= 4) return 0;
  if (length <= 8) return 1;
  return 2;
}

// Max edits allowed inside one word, by the shorter of the two words. Stops a
// multi-word answer from matching when one word is swapped for another
// ("vitamin c" is not "vitamin e", "femoral artery" is not "temporal artery"),
// and keeps 2 edits for genuinely long words only.
export function wordLimit(length) {
  if (length <= 2) return 0;
  if (length <= 9) return 1;
  return 2;
}

// Trailing category words players add or leave off ("platysma muscle",
// "subclavian" for "Subclavian artery"). Tried only after exact matching fails.
const CATEGORY_TAILS = [
  'muscle', 'nerve', 'artery', 'vein', 'bone', 'gland', 'ligament', 'syndrome', 'disease',
  'disorder', 'reflex', 'sign', 'cyst', 'cheese', 'tea', 'magazine', 'donut', 'doughnut', 'ice cream',
];

function stripCategory(key) {
  for (const tail of CATEGORY_TAILS) {
    if (key.length > tail.length + 1 && key.endsWith(' ' + tail)) return key.slice(0, -(tail.length + 1));
  }
  return null;
}

const compactOf = (s) => s.replace(/ /g, '');

// Typos rarely touch the first letter; a swapped first pair still counts.
function sameStart(a, b) {
  if (!a || !b) return false;
  if (a[0] === b[0]) return true;
  return a.length > 1 && b.length > 1 && a[0] === b[1] && a[1] === b[0];
}

// Edit distance between two normalized phrases under the fuzzy rules, or
// Infinity when they are too far apart to count as a typo.
function typoDistance(input, key) {
  const limit = fuzzyLimit(input.length);
  if (limit === 0 || key.length <= 4) return Infinity; // short keys are exact-only
  if (Math.abs(key.length - input.length) > limit) return Infinity;
  const ci = compactOf(input), ck = compactOf(key);
  if (!sameStart(ci, ck)) return Infinity;
  const iw = input.split(' '), kw = key.split(' ');
  if (iw.length === kw.length) {
    let total = 0;
    for (let i = 0; i < iw.length; i++) {
      if (iw[i] === kw[i]) continue;
      const wl = wordLimit(Math.min(iw[i].length, kw[i].length));
      if (wl === 0 || Math.abs(iw[i].length - kw[i].length) > wl) return Infinity;
      const d = typoEditDistance(iw[i], kw[i]);
      if (d > wl) return Infinity;
      total += d;
      if (total > limit) return Infinity;
    }
    return total;
  }
  // Different word counts ("tooth brsh"): one edit at most, spacing ignored.
  const d = typoEditDistance(ci, ck);
  return d <= Math.min(1, limit) ? d : Infinity;
}

// Per-prompt cache of totals and normalized keys.
const indexCache = new WeakMap();

function promptIndex(prompt) {
  const answers = Array.isArray(prompt?.answers) ? prompt.answers : [];
  const cached = prompt && typeof prompt === 'object' ? indexCache.get(prompt) : null;
  if (cached && cached.answers === answers && cached.length === answers.length) return cached;

  const total = answers.reduce((s, a) => s + (Number(a?.count) > 0 ? Number(a.count) : 0), 0);
  const entries = [];
  for (const answer of answers) {
    if (!answer || typeof answer.text !== 'string') continue;
    const count = Number(answer.count) > 0 ? Number(answer.count) : 0;
    const tier = tierForShare(count, total);
    const seen = new Set();
    for (const s of [answer.text, ...(Array.isArray(answer.aliases) ? answer.aliases : [])]) {
      const key = normalize(s);
      if (!key || seen.has(key)) continue;
      seen.add(key);
      const variants = keyVariants(s);
      const raw = baseForm(s);
      entries.push({
        answer, count, tier, key,
        compact: compactOf(key),
        variants: new Set(variants),
        forms: raw && raw !== key ? [key, raw] : [key],
        category: stripCategory(key),
      });
    }
  }
  const must = prompt?.mustContain;
  const mustContain = (Array.isArray(must) ? must : must ? [must] : [])
    .map((m) => compactOf(baseForm(m))).filter(Boolean);
  const index = { answers, length: answers.length, total, entries, mustContain };
  if (prompt && typeof prompt === 'object') indexCache.set(prompt, index);
  return index;
}

export function promptTotal(prompt) {
  return promptIndex(prompt).total;
}

function perMilleOf(count, total) {
  return total > 0 ? (count / total) * 1000 : 0;
}

// Best entry among candidates: smallest distance, ties -> higher count.
function better(cand, best) {
  if (!best) return true;
  if (cand.distance !== best.distance) return cand.distance < best.distance;
  return cand.entry.count > best.entry.count;
}

function bestWhere(entries, test) {
  let best = null;
  for (const entry of entries) {
    if (test(entry)) {
      const cand = { entry, distance: 0 };
      if (better(cand, best)) best = cand;
    }
  }
  return best;
}

// -> { answer, tier, points, normalized, perMille, fuzzy }
// `answer` is the prompt's own answer object (or null). `fuzzy` is true when
// the input was accepted as a near-miss spelling rather than an exact key.
// Options: `realWords` (Set of normalized keys): inputs in it are real answers
// somewhere in the game, so they are never stretched into a different answer
// here by typo tolerance.
//
// Order: exact key -> same letters, different spacing -> other plural/singular
// readings -> trailing category word added or dropped -> typo tolerance.
// A prompt may set `mustContain` (string or array): typo tolerance then only
// applies to inputs that contain one of those letter runs.
export function matchAnswer(input, prompt, options = {}) {
  const normalized = normalize(input);
  const miss = { answer: null, tier: 0, points: TIERS[0].points, normalized, perMille: 0, fuzzy: false };
  if (!normalized) return miss;

  const { total, entries, mustContain } = promptIndex(prompt);
  if (!entries.length) return miss;

  const done = (best, fuzzy) => {
    const { answer, count, tier } = best.entry;
    return { answer, tier, points: TIERS[tier].points, normalized, perMille: perMilleOf(count, total), fuzzy };
  };

  // 1. Exact normalized match on text or alias.
  let best = bestWhere(entries, (e) => e.key === normalized);
  if (best) return done(best, false);

  // 2. Same letters, different spacing ("xray" vs "x ray", "tooth brush").
  const compact = compactOf(normalized);
  best = bestWhere(entries, (e) => e.compact === compact);
  if (best) return done(best, false);

  // 3. Other readings of a plural ("cookie" vs "Cookies", "prize" vs "Prizes").
  const variants = keyVariants(input);
  best = bestWhere(entries, (e) => variants.some((v) => e.variants.has(v)));
  if (best) return done(best, false);

  // 4. Category word added ("mozzarella cheese") or dropped ("subclavian").
  const stripped = stripCategory(normalized);
  best = bestWhere(entries, (e) => (stripped !== null && (e.key === stripped || e.variants.has(stripped)))
    || (e.category !== null && variants.includes(e.category)));
  if (best) return done(best, false);

  // 5. Typo tolerance (see typoDistance).
  const raw = baseForm(input);
  if (mustContain.length && !mustContain.some((m) => compactOf(raw).includes(m))) return miss;
  const realWords = options && options.realWords;
  if (realWords && typeof realWords.has === 'function' && (realWords.has(normalized) || realWords.has(raw))) return miss;
  const forms = raw !== normalized ? [normalized, raw] : [normalized];
  for (const entry of entries) {
    let distance = Infinity;
    for (const a of forms) {
      for (const b of entry.forms) distance = Math.min(distance, typoDistance(a, b));
    }
    if (distance === Infinity) continue;
    const cand = { entry, distance };
    if (better(cand, best)) best = cand;
  }
  return best ? done(best, true) : miss;
}

// The stored/passed-around round result for one prompt:
// { promptId, input, answerText|null, tier, points }.
export function resultFor(prompt, input) {
  const m = matchAnswer(input, prompt);
  return {
    promptId: prompt?.id ?? null,
    input: String(input ?? ''),
    answerText: m.answer ? m.answer.text : null,
    tier: m.tier,
    points: m.points,
  };
}

// ---------------------------------------------------------------------------
// Suggestions ("Did you mean ...?")
//
// Offered only for input that matchAnswer did NOT auto-accept, so they never
// change scoring: the player has to tap one. Three kinds of near miss, best
// first: a word-prefix of a chart answer ("grac" -> Gracey curette), a small
// edit distance (about 35% of the input's length), and shared whole words.
// Within a kind the closer spelling wins, and only then the more common answer,
// so a typo of a common answer is never ranked behind an obscure one.

const SUGGEST_STOP = new Set(['and', 'the', 'for', 'with', 'of', 'to', 'in', 'on', 'my', 'your']);

function suggestEditLimit(length) {
  if (length < 4) return 0;
  return Math.max(1, Math.floor(length * 0.35));
}

function significantWords(phrase) {
  return phrase.split(' ').filter((w) => w.length >= 3 && !SUGGEST_STOP.has(w));
}

// Best near-miss reading of one input form against one key, or null.
function nearMiss(f, key) {
  const cf = compactOf(f);
  const ck = compactOf(key);
  if (!cf || !ck) return null;
  const kw = key.split(' ');

  // 1. Word-prefix: the input starts the whole answer or one of its words.
  if (cf.length >= 3 && ck !== cf) {
    if (key.startsWith(f) || ck.startsWith(cf) || (!f.includes(' ') && kw.some((w) => w.length > f.length && w.startsWith(f)))) {
      return { kind: 0, dist: 0 };
    }
  }

  // 2. Edit distance, whole phrase (spacing ignored) or one word of the answer.
  const limit = suggestEditLimit(cf.length);
  if (limit > 0) {
    let best = null;
    if (Math.abs(ck.length - cf.length) <= limit) {
      const d = damerauLevenshtein(cf, ck);
      if (d <= limit) best = d;
    }
    if (!f.includes(' ')) {
      for (const w of kw) {
        if (w.length < 4 || Math.abs(w.length - cf.length) > limit) continue;
        const d = damerauLevenshtein(cf, w) + 0.5; // partial: a bit weaker than the whole answer
        if (d - 0.5 <= limit && (best === null || d < best)) best = d;
      }
    }
    if (best !== null) return { kind: 1, dist: best };
  }

  // 3. Shared whole words ("dental mirror thing" -> Dental mirror).
  const iw = significantWords(f);
  const kws = significantWords(key);
  if (iw.length && kws.length && (kws.length > 1 || iw.length > 1)) {
    let shared = 0;
    for (const w of iw) {
      if (kws.some((k) => k === w || (w.length >= 5 && k.length >= 5 && damerauLevenshtein(w, k) <= 1))) shared++;
    }
    if (shared) return { kind: 2, dist: 1 - shared / Math.max(iw.length, kws.length) };
  }
  return null;
}

// -> [{ text, tier }] up to n near misses from the prompt's own answers. Empty
// for input under 3 letters, keyboard noise, or anything matchAnswer accepts.
export function suggest(input, prompt, n = 3) {
  const max = Math.max(0, Math.floor(Number(n)) || 0);
  if (!max) return [];
  const raw = baseForm(input);
  const compact = compactOf(raw);
  if (compact.length < 3 || !/[a-z]/.test(compact) || new Set(compact).size < 2) return [];
  const { entries } = promptIndex(prompt);
  if (!entries.length) return [];
  if (matchAnswer(input, prompt).answer) return [];

  const normalized = normalize(input);
  const forms = raw !== normalized ? [normalized, raw] : [normalized];
  const bestByAnswer = new Map();
  for (const entry of entries) {
    for (const f of forms) {
      for (const key of entry.forms) {
        const hit = nearMiss(f, key);
        if (!hit) continue;
        const cand = { answer: entry.answer, tier: entry.tier, count: entry.count, ...hit };
        const prev = bestByAnswer.get(entry.answer);
        if (!prev || cand.kind < prev.kind || (cand.kind === prev.kind && cand.dist < prev.dist)) {
          bestByAnswer.set(entry.answer, cand);
        }
      }
    }
  }
  return [...bestByAnswer.values()]
    .sort((a, b) => a.kind - b.kind || a.dist - b.dist || b.count - a.count || a.answer.text.localeCompare(b.answer.text))
    .slice(0, max)
    .map((c) => ({ text: c.answer.text, tier: c.tier }));
}

// ---------------------------------------------------------------------------
// Scoring and reveal

function validTier(t) {
  const n = Number(t);
  return Number.isInteger(n) && n >= 0 && n < TIERS.length ? n : 0;
}

// results: [{ tier }] -> { score, deepestTier }. Points always come from the tier.
export function scoreRound(results) {
  let score = 0;
  let deepestTier = 0;
  for (const r of Array.isArray(results) ? results : []) {
    const tier = validTier(r?.tier);
    score += TIERS[tier].points;
    if (tier > deepestTier) deepestTier = tier;
  }
  return { score, deepestTier };
}

function describe(entryAnswer, total) {
  const count = Number(entryAnswer.count) > 0 ? Number(entryAnswer.count) : 0;
  return {
    text: entryAnswer.text,
    count,
    tier: tierForShare(count, total),
    perMille: perMilleOf(count, total),
  };
}

function rankedAnswers(prompt) {
  const { answers, total } = promptIndex(prompt);
  return answers
    .filter((a) => a && typeof a.text === 'string')
    .map((a) => describe(a, total))
    .sort((x, y) => y.count - x.count || x.text.localeCompare(y.text));
}

// [{ text, count, tier, perMille }] sorted by count desc (ties: text A→Z).
// perMille is unrounded (count / prompt total * 1000); round it for display.
export function topAnswers(prompt, n = 8) {
  return rankedAnswers(prompt).slice(0, Math.max(0, n));
}

// Every answer in the chart: [{ text, count, tier }], count desc then A to Z.
export function allAnswers(prompt) {
  return rankedAnswers(prompt).map(({ text, count, tier }) => ({ text, count, tier }));
}

export function answerCount(prompt) {
  return rankedAnswers(prompt).length;
}

// One answer's row plus its 1-based rank, for showing the player's answer
// below the top list. Accepts an answer object or its text. Null if unknown.
export function answerRank(prompt, answer) {
  const text = typeof answer === 'string' ? answer : answer?.text;
  if (typeof text !== 'string') return null;
  const ranked = rankedAnswers(prompt);
  const i = ranked.findIndex((r) => r.text === text);
  return i === -1 ? null : { ...ranked[i], rank: i + 1 };
}

// Small stable string hash, so tie order is fixed per prompt but not alphabetical.
function hash(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

// A few tier-6 ("Hit a Nerve") answers for the reveal. Most common deep cuts
// first; ties ordered by a per-prompt hash. `exclude` is an answer text (or
// array of texts) to skip, e.g. the player's own answer.
export function nerveExamples(prompt, n = 3, exclude = []) {
  const skip = new Set((Array.isArray(exclude) ? exclude : [exclude]).filter(Boolean));
  const id = String(prompt?.id ?? '');
  return rankedAnswers(prompt)
    .filter((a) => a.tier === TIERS.length - 1 && !skip.has(a.text))
    .sort((x, y) => y.count - x.count || hash(id + '|' + x.text) - hash(id + '|' + y.text))
    .slice(0, Math.max(0, n));
}

// "Drilldown #3 🦷 420/700\n🟨⬜🟧🟥🟪⚡⬛\n<url>". Pass url = '' to drop the link line.
export function shareText(puzzleNumber, results, url = SHARE_URL) {
  const list = Array.isArray(results) ? results : [];
  const { score } = scoreRound(list);
  const row = list.map((r) => TIERS[validTier(r?.tier)].emoji).join('');
  const lines = [`Drilldown #${puzzleNumber} 🦷 ${score}/${MAX_SCORE}`, row];
  if (url) lines.push(url);
  return lines.join('\n');
}

// ---------------------------------------------------------------------------
// Storage
//
// State shape (JSON under localStorage 'drilldown:v1'):
//   { version: 1, rounds: { 'YYYY-MM-DD': { puzzleNumber, score, deepestTier, results: [result…] } } }
// Unknown top-level keys are kept, so the UI may store its own extras.

export function emptyState() {
  return { version: 1, rounds: {} };
}

function clone(x) {
  return typeof structuredClone === 'function' ? structuredClone(x) : JSON.parse(JSON.stringify(x));
}

function cleanResult(r) {
  const tier = validTier(r?.tier);
  return {
    promptId: r?.promptId ?? null,
    input: String(r?.input ?? ''),
    answerText: typeof r?.answerText === 'string' ? r.answerText : null,
    tier,
    points: TIERS[tier].points,
    ...(Array.isArray(r?.attempts) && r.attempts.length
      ? { attempts: r.attempts.filter((a) => typeof a === 'string' && a).slice(0, 20).map((a) => a.slice(0, 60)) }
      : {}),
    ...(r?.source === 'live' ? { source: 'live' } : {}),
  };
}

function sanitizeState(raw) {
  const state = raw && typeof raw === 'object' && !Array.isArray(raw) ? { ...raw } : {};
  const rounds = {};
  const src = state.rounds && typeof state.rounds === 'object' ? state.rounds : {};
  for (const [key, rec] of Object.entries(src)) {
    if (!KEY_RE.test(key) || !rec || typeof rec !== 'object' || !Array.isArray(rec.results)) continue;
    const results = rec.results.map(cleanResult);
    rounds[key] = {
      ...rec,
      puzzleNumber: Number.isFinite(Number(rec.puzzleNumber)) ? Number(rec.puzzleNumber) : null,
      results,
      ...scoreRound(results),
    };
  }
  return { ...state, version: 1, rounds };
}

// Storage over any localStorage-like backend. `getBackend` is called on every
// access (inside try/catch) so a missing, blocked or throwing localStorage
// falls back to an in-memory copy for the rest of the session.
export function createStorage(getBackend = () => globalThis.localStorage, key = STORAGE_KEY) {
  let memory = null;       // latest state saved this session
  let memoryNewer = false; // true when the last save could not reach the backend

  function backend() {
    try {
      const b = getBackend();
      return b && typeof b.getItem === 'function' && typeof b.setItem === 'function' ? b : null;
    } catch {
      return null;
    }
  }

  function load() {
    if (!(memoryNewer && memory)) {
      let raw = null;
      try { raw = backend()?.getItem(key) ?? null; } catch { raw = null; }
      if (raw != null) {
        try { return sanitizeState(JSON.parse(raw)); } catch { /* corrupt: fall through */ }
      }
    }
    return memory ? clone(memory) : emptyState();
  }

  // Returns true when the state reached localStorage, false when memory-only.
  function save(state) {
    const clean = sanitizeState(state);
    memory = clone(clean);
    try {
      const b = backend();
      if (!b) { memoryNewer = true; return false; }
      b.setItem(key, JSON.stringify(clean));
      memoryNewer = false;
      return true;
    } catch {
      memoryNewer = true;
      return false;
    }
  }

  // Records a finished round once per dateKey; replays of the same day keep the
  // first record. Returns the (possibly unchanged) state.
  function recordRound(dayKey, puzzleNumber, results) {
    if (!KEY_RE.test(String(dayKey))) throw new TypeError(`recordRound: bad dateKey "${dayKey}"`);
    const state = load();
    if (state.rounds[dayKey]) return state;
    const clean = (Array.isArray(results) ? results : []).map(cleanResult);
    state.rounds[dayKey] = { puzzleNumber: Number(puzzleNumber), results: clean, ...scoreRound(clean) };
    save(state);
    return state;
  }

  // The stored record for a day, or null (use to skip straight to Results).
  function getRound(dayKey) {
    return load().rounds[dayKey] ?? null;
  }

  function clear() {
    memory = null;
    memoryNewer = false;
    try { backend()?.removeItem?.(key); } catch { /* ignore */ }
  }

  return { load, save, recordRound, getRound, clear };
}

export const storage = createStorage();

// ---------------------------------------------------------------------------
// Stats

// { played, currentStreak, maxStreak, best, average, tierHistogram: [7] }
// currentStreak counts consecutive played days ending today or yesterday.
// `today` (Date or 'YYYY-MM-DD') is optional, defaulting to now.
export function stats(state, today = new Date()) {
  const rounds = sanitizeState(state).rounds;
  const keys = Object.keys(rounds);
  const tierHistogram = new Array(TIERS.length).fill(0);
  let best = 0;
  let sum = 0;
  for (const k of keys) {
    const rec = rounds[k];
    sum += rec.score;
    if (rec.score > best) best = rec.score;
    for (const r of rec.results) tierHistogram[r.tier]++;
  }

  const days = [...new Set(keys.map(keyDayIndex))].sort((a, b) => a - b);
  let maxStreak = 0;
  let run = 0;
  for (let i = 0; i < days.length; i++) {
    run = i > 0 && days[i] === days[i - 1] + 1 ? run + 1 : 1;
    if (run > maxStreak) maxStreak = run;
  }

  let currentStreak = 0;
  const todayIdx = typeof today === 'string' && KEY_RE.test(today) ? keyDayIndex(today) : localDayIndex(toDate(today));
  const last = days[days.length - 1];
  if (days.length && (last === todayIdx || last === todayIdx - 1)) {
    currentStreak = 1;
    for (let i = days.length - 1; i > 0 && days[i - 1] === days[i] - 1; i--) currentStreak++;
  }

  return {
    played: keys.length,
    currentStreak,
    maxStreak,
    best,
    average: keys.length ? Math.round(sum / keys.length) : 0,
    tierHistogram,
  };
}
