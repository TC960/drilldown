import test from 'node:test';
import assert from 'node:assert/strict';
import { liveLookup, clearLiveCache, datamuseTier, sitelinkTier } from '../js/live.js';

const json = (body, ok = true) => ({ ok, json: async () => body });
const DM = { id: 'dm1', live: { source: 'datamuse', sp: '*dent*' } };
const WD = { id: 'wd1', live: { source: 'wikidata', classes: ['Q12280'], label: 'bridge' } };

// Routes requests by host; records every URL it saw.
function stub(routes) {
  const calls = [];
  const fn = async (url, opts) => {
    calls.push(String(url));
    const u = new URL(url);
    const h = routes[u.hostname];
    if (!h) throw new Error('unexpected host ' + u.hostname);
    return h(u, opts);
  };
  fn.calls = calls;
  return fn;
}

const wdRoutes = (searchHits, bindings) => ({
  'www.wikidata.org': () => json({ search: searchHits }),
  'query.wikidata.org': () => json({ results: { bindings } }),
});
const hit = (id, label, matchText = label) => ({ id, label, match: { type: 'label', text: matchText } });
const row = (id, n) => ({ item: { value: `http://www.wikidata.org/entity/${id}` }, links: { value: String(n) } });

test('tier helpers: thresholds', () => {
  assert.equal(datamuseTier(80), 2);
  assert.equal(datamuseTier(20), 3);
  assert.equal(datamuseTier(5), 4);
  assert.equal(datamuseTier(1.5), 5);
  assert.equal(datamuseTier(0.2), 6);
  assert.equal(datamuseTier(NaN), 6);
  assert.equal(sitelinkTier(300), 2);
  assert.equal(sitelinkTier(60), 3);
  assert.equal(sitelinkTier(30), 4);
  assert.equal(sitelinkTier(12), 5);
  assert.equal(sitelinkTier(2), 6);
});

test('datamuse hit: exact word, tier from frequency', async () => {
  clearLiveCache();
  const f = stub({ 'api.datamuse.com': () => json([{ word: 'trident', tags: ['f:0.56'] }, { word: 'trident', score: 1 }]) });
  const r = await liveLookup('Trident', DM, f);
  assert.deepEqual(r, { text: 'trident', tier: 6, source: 'datamuse' });
  assert.match(f.calls[0], /sp=trident/);
  assert.match(f.calls[0], /md=f/);
});

test('datamuse: common word is shallow', async () => {
  clearLiveCache();
  const f = stub({ 'api.datamuse.com': () => json([{ word: 'student', tags: ['f:67.3'] }]) });
  assert.equal((await liveLookup('student', DM, f)).tier, 2);
});

test('datamuse miss: nearest spelling is not accepted', async () => {
  clearLiveCache();
  const f = stub({ 'api.datamuse.com': () => json([{ word: 'student', tags: ['f:67'] }]) });
  assert.equal(await liveLookup('studdent', DM, f), null);
});

test('datamuse: word failing the local pattern never hits the network', async () => {
  clearLiveCache();
  const f = stub({ 'api.datamuse.com': () => json([{ word: 'pencil', tags: ['f:5'] }]) });
  assert.equal(await liveLookup('pencil', DM, f), null);
  assert.equal(f.calls.length, 0);
});

test('datamuse rhyme mode', async () => {
  clearLiveCache();
  const p = { id: 'r1', live: { source: 'datamuse', rel_rhy: 'drill' } };
  const f = stub({ 'api.datamuse.com': () => json([{ word: 'thrill', tags: ['f:2.5'] }, { word: 'krill', tags: ['f:0.2'] }]) });
  assert.deepEqual(await liveLookup('krill', p, f), { text: 'krill', tier: 6, source: 'datamuse' });
  assert.equal(await liveLookup('drill', p, f), null); // the prompt word itself
  assert.equal(await liveLookup('table', p, f), null);
});

test('input under 2 chars, empty, no live config -> null without fetching', async () => {
  clearLiveCache();
  const f = stub({});
  assert.equal(await liveLookup('a', DM, f), null);
  assert.equal(await liveLookup('', DM, f), null);
  assert.equal(await liveLookup(null, DM, f), null);
  assert.equal(await liveLookup('student', { id: 'x' }, f), null);
  assert.equal(await liveLookup('student', { id: 'x', live: { source: 'nope' } }, f), null);
  assert.equal(await liveLookup('student', null, f), null);
  assert.equal(f.calls.length, 0);
});

test('wikidata hit: label match + class membership, tier from sitelinks', async () => {
  clearLiveCache();
  const f = stub(wdRoutes([hit('Q44440', 'Golden Gate Bridge'), hit('Q1', 'Golden Gate Bridge Park')], [row('Q44440', 120)]));
  const r = await liveLookup('golden gate bridge', WD, f);
  assert.deepEqual(r, { text: 'Golden Gate Bridge', tier: 2, source: 'wikidata' });
  const sparql = new URL(f.calls[1]).searchParams.get('query');
  assert.match(sparql, /wd:Q12280/);
  assert.match(sparql, /wdt:P31\/wdt:P279\*/);
  assert.match(sparql, /wd:Q44440/);
  assert.doesNotMatch(sparql, /wd:Q1 /); // non-matching prefix hit is never queried
});

test('wikidata: prefix-only search hits are ignored (no SPARQL)', async () => {
  clearLiveCache();
  const f = stub(wdRoutes([hit('Q15055252', 'Dremel Europe', 'Dremel Europe')], []));
  assert.equal(await liveLookup('dremel', WD, f), null);
  assert.equal(f.calls.length, 1);
});

test('wikidata: matching item outside the class -> null', async () => {
  clearLiveCache();
  const f = stub(wdRoutes([hit('Q9', 'Bridge')], [])); // SPARQL returns nothing
  assert.equal(await liveLookup('bridge', WD, f), null);
});

test('wikidata: alias match counts, best sitelinks wins', async () => {
  clearLiveCache();
  const f = stub(wdRoutes(
    [{ id: 'Q5', label: 'Tower Bridge', match: { type: 'alias', text: 'London Bridge' } },
     { id: 'Q6', label: 'London Bridge', match: { type: 'label', text: 'London Bridge' } }],
    [row('Q5', 30), row('Q6', 60)],
  ));
  const r = await liveLookup('London Bridge', WD, f);
  assert.equal(r.text, 'London Bridge');
  assert.equal(r.tier, 3);
});

test('wikidata: invalid QIDs in config are dropped (no SPARQL injection)', async () => {
  clearLiveCache();
  const p = { id: 'inj', live: { source: 'wikidata', classes: ['Q1 } ; DROP'] } };
  const f = stub(wdRoutes([hit('Q9', 'Bridge')], [row('Q9', 5)]));
  assert.equal(await liveLookup('bridge', p, f), null);
  assert.equal(f.calls.length, 0);
});

test('timeout: a hanging fetch resolves null at ~1.5 s and aborts', async () => {
  clearLiveCache();
  let aborted = false;
  const f = (url, { signal }) => new Promise((_, rej) => {
    signal.addEventListener('abort', () => { aborted = true; rej(new Error('aborted')); });
  });
  const t = Date.now();
  assert.equal(await liveLookup('student', DM, f), null);
  const ms = Date.now() - t;
  assert.ok(ms >= 1400 && ms < 2500, `took ${ms}ms`);
  assert.ok(aborted);
});

test('timeout: a fetch that ignores the signal still resolves null', async () => {
  clearLiveCache();
  const f = () => new Promise(() => {});
  assert.equal(await liveLookup('student', DM, f), null);
});

test('bad JSON / non-ok / network error -> null, never throws', async () => {
  clearLiveCache();
  const bad = stub({ 'api.datamuse.com': () => ({ ok: true, json: async () => { throw new SyntaxError('x'); } }) });
  assert.equal(await liveLookup('student', DM, bad), null);
  const notOk = stub({ 'api.datamuse.com': () => json([], false) });
  assert.equal(await liveLookup('student', DM, notOk), null);
  const net = async () => { throw new TypeError('Failed to fetch'); };
  assert.equal(await liveLookup('student', DM, net), null);
  const weird = stub({ 'api.datamuse.com': () => json({ not: 'an array' }) });
  assert.equal(await liveLookup('student', DM, weird), null);
  const nothing = async () => undefined;
  assert.equal(await liveLookup('student', DM, nothing), null);
});

test('cache: same (prompt, input) hits the network once, misses are cached too', async () => {
  clearLiveCache();
  const f = stub({ 'api.datamuse.com': () => json([{ word: 'student', tags: ['f:67'] }]) });
  const a = await liveLookup('student', DM, f);
  const b = await liveLookup('  Student ', DM, f);
  assert.deepEqual(a, b);
  assert.equal(f.calls.length, 1);
  const g = stub({ 'api.datamuse.com': () => json([]) });
  assert.equal(await liveLookup('indentation', DM, g), null);
  assert.equal(await liveLookup('indentation', DM, g), null);
  assert.equal(g.calls.length, 1);
  // different prompt id -> separate entry
  await liveLookup('student', { ...DM, id: 'other' }, f);
  assert.equal(f.calls.length, 2);
});

test('cache: failures are not cached, so a retry can succeed', async () => {
  clearLiveCache();
  let n = 0;
  const f = async () => { if (n++ === 0) throw new TypeError('offline'); return json([{ word: 'student', tags: ['f:67'] }]); };
  assert.equal(await liveLookup('student', DM, f), null);
  assert.equal((await liveLookup('student', DM, f)).text, 'student');
});
