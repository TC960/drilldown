// Live answer lookup for answers that aren't in a prompt's curated chart.
// Contract (the engine/UI call this; the live-lookup agent replaces the body):
//
//   liveLookup(input, prompt, fetchImpl = fetch)
//     -> Promise<null | { text: string, tier: 1..6, source: 'datamuse' | 'wikidata' }>
//
// - Only called after matchAnswer misses, and only when prompt.live is set.
// - Never throws; resolves null on any failure, timeout (~1.5 s) or no match.
// - tier comes from real frequency/popularity: common = low tier, rare = deep.
//
// `prompt.live` shapes (both sources are CORS-open and keyless):
//
//   { "source": "datamuse", "sp": "*dent*" }            // word must match the pattern
//   { "source": "datamuse", "sp": ["*tooth*", "*teeth*"] }
//   { "source": "datamuse", "rel_rhy": "drill" }        // word must rhyme with "drill"
//   { "source": "wikidata", "classes": ["Q..."], "label": "chocolate bar",
//     "path": "class" | "taxon" | "occupation" | "part",   // default "class"
//     "not": ["Q..."] }                                   // optional excluded classes
//
// Datamuse: we ask for the exact word (sp=<word>&md=f) and only accept an
// exact hit that also satisfies the local pattern, so typos are rejected, never
// "corrected". The `f:` tag is the word's frequency in occurrences per million.
//   f >= 50 -> tier 2   (everyday words: "student")
//   f >= 15 -> tier 3
//   f >= 4  -> tier 4
//   f >= 1  -> tier 5
//   f <  1 or missing -> tier 6 (rare/technical words)
// Tier 1 (Plaque) is never produced live: it means "a big share of players said
// this", and an answer missing from the curated chart is by definition not that.
//
// Wikidata: wbsearchentities finds items whose label/alias EXACTLY equals the
// input (prefix hits like "Dremel Europe" for "dremel" are ignored), then ONE
// SPARQL query checks, for all candidates at once, membership in the configured
// classes and returns each item's sitelink count. The relation walked is:
//   class      ?item (P31/P279* | P279+) ?class    (instance of, or itself a subclass of)
//   taxon      ?item wdt:P171* ?class              (parent taxon chain)
//   occupation ?item wdt:P106/wdt:P279* ?class
//   part       ?item wdt:P361+ ?class              (part of, transitively)
// The class itself never counts ("cheese" is not a type of cheese).
// Popularity = number of Wikimedia sitelinks (language editions + sister
// projects). It comes back in the same query, needs no extra request, and is far
// less noisy than pageviews (which spike with news). Tiers:
//   >= 100 -> tier 2, >= 50 -> 3, >= 25 -> 4, >= 10 -> 5, else 6.

import { normalize, baseForm, keyVariants } from './normalize.js';

export const LIVE_TIMEOUT_MS = 1500;

const DATAMUSE = 'https://api.datamuse.com/words';
const WIKIDATA_API = 'https://www.wikidata.org/w/api.php';
const WDQS = 'https://query.wikidata.org/sparql';
const MAX_CACHE = 500;
const cache = new Map(); // `${prompt.id}|${normalized}` -> result | null (definitive answers only)

const PATHS = {
  class: '((wdt:P31/wdt:P279*)|wdt:P279+)',
  taxon: 'wdt:P171*',
  occupation: 'wdt:P106/wdt:P279*',
  part: 'wdt:P361+',
};

export function datamuseTier(f) {
  if (!(f >= 1)) return 6;
  if (f >= 50) return 2;
  if (f >= 15) return 3;
  if (f >= 4) return 4;
  return 5;
}

export function sitelinkTier(n) {
  if (n >= 100) return 2;
  if (n >= 50) return 3;
  if (n >= 25) return 4;
  if (n >= 10) return 5;
  return 6;
}

export async function liveLookup(input, prompt, fetchImpl = fetch) {
  try {
    const cfg = prompt && prompt.live;
    if (!cfg || typeof cfg !== 'object') return null;
    const raw = String(input ?? '').trim();
    const key = `${prompt.id}|${baseForm(raw)}`;
    if (normalize(raw).length < 2) return null;
    if (cache.has(key)) return cache.get(key);

    const ctl = new AbortController();
    let timer;
    const deadline = new Promise((_, rej) => {
      timer = setTimeout(() => { ctl.abort(); rej(new Error('timeout')); }, LIVE_TIMEOUT_MS);
    });
    let result;
    try {
      const work = cfg.source === 'datamuse' ? lookupDatamuse(raw, cfg, fetchImpl, ctl.signal)
        : cfg.source === 'wikidata' ? lookupWikidata(raw, cfg, fetchImpl, ctl.signal)
        : Promise.resolve(null);
      work.catch(() => {}); // a late rejection after the deadline must not go unhandled
      result = await Promise.race([work, deadline]);
    } catch {
      return null; // failures (timeout, network, bad JSON) are not cached: retry may work
    } finally {
      clearTimeout(timer);
    }
    if (cache.size >= MAX_CACHE) cache.delete(cache.keys().next().value);
    cache.set(key, result);
    return result;
  } catch {
    return null;
  }
}

export function clearLiveCache() { cache.clear(); }

async function getJSON(fetchImpl, url, signal) {
  const res = await fetchImpl(url, { signal });
  if (!res || !res.ok) throw new Error('http');
  return res.json();
}

// ---------------------------------------------------------------- Datamuse

function patternRegex(sp) {
  const esc = String(sp).toLowerCase().replace(/[.+^${}()|[\]\\]/g, '\\$&');
  return new RegExp('^' + esc.replace(/\*/g, '.*').replace(/\?/g, '.') + '$');
}

async function lookupDatamuse(raw, cfg, fetchImpl, signal) {
  const word = raw.toLowerCase().replace(/\s+/g, ' ');
  if (!/^[a-z][a-z' -]*[a-z]$/.test(word)) return null;

  let query;
  if (cfg.rel_rhy) {
    if (word === String(cfg.rel_rhy).toLowerCase()) return null;
    query = { rel_rhy: String(cfg.rel_rhy), md: 'f', max: '1000' };
  } else if (cfg.sp) {
    const pats = (Array.isArray(cfg.sp) ? cfg.sp : [cfg.sp]).map(patternRegex);
    if (!pats.some((re) => re.test(word))) return null;
    query = { sp: word, md: 'f', max: '5' };
  } else {
    return null;
  }

  const rows = await getJSON(fetchImpl, `${DATAMUSE}?${new URLSearchParams(query)}`, signal);
  if (!Array.isArray(rows)) return null;
  const hit = rows.find((r) => r && typeof r.word === 'string' && r.word.toLowerCase() === word);
  if (!hit) return null;
  const tag = (hit.tags || []).find((t) => typeof t === 'string' && t.startsWith('f:'));
  const f = tag ? parseFloat(tag.slice(2)) : NaN;
  return { text: hit.word, tier: datamuseTier(f), source: 'datamuse' };
}

// ---------------------------------------------------------------- Wikidata

const isQid = (q) => typeof q === 'string' && /^Q\d+$/.test(q);

async function lookupWikidata(raw, cfg, fetchImpl, signal) {
  const classes = Array.isArray(cfg.classes) ? cfg.classes.filter(isQid) : [];
  const path = PATHS[cfg.path || 'class'];
  if (!classes.length || !path) return null;
  const excluded = Array.isArray(cfg.not) ? cfg.not.filter(isQid) : [];

  const search = await getJSON(fetchImpl, `${WIKIDATA_API}?${new URLSearchParams({
    action: 'wbsearchentities', search: raw, language: 'en', uselang: 'en', type: 'item',
    limit: '7', format: 'json', origin: '*',
  })}`, signal);
  const wanted = new Set(keyVariants(raw).concat(normalize(raw)));
  const cands = new Map(); // id -> label
  for (const s of (search && search.search) || []) {
    if (!s || !isQid(s.id)) continue;
    const matched = (s.match && s.match.text) || s.label || '';
    if (keyVariants(matched).concat(normalize(matched)).some((k) => wanted.has(k))) {
      cands.set(s.id, s.label || matched);
    }
  }
  if (!cands.size) return null;

  const v = (ids) => ids.map((i) => `wd:${i}`).join(' ');
  const sparql = `SELECT ?item (MAX(?sl) AS ?links) WHERE {
  VALUES ?item { ${v([...cands.keys()])} }
  VALUES ?c { ${v(classes)} }
  ?item ${path} ?c . FILTER(?item != ?c)
  ${excluded.length ? `FILTER NOT EXISTS { VALUES ?n { ${v(excluded)} } ?item ${path} ?n }` : ''}
  ?item wikibase:sitelinks ?sl .
} GROUP BY ?item`;
  const out = await getJSON(fetchImpl, `${WDQS}?${new URLSearchParams({ query: sparql, format: 'json' })}`, signal);
  const rows = (out && out.results && out.results.bindings) || [];
  let best = null;
  for (const r of rows) {
    const id = String(r.item && r.item.value).split('/').pop();
    const n = Number(r.links && r.links.value);
    if (cands.has(id) && Number.isFinite(n) && (!best || n > best.n)) best = { id, n };
  }
  if (!best) return null;
  return { text: cands.get(best.id), tier: sitelinkTier(best.n), source: 'wikidata' };
}
