// Engine tests. Run with: node --test tests/
// Uses inline fixture prompts only, so it never depends on data/days/*.json.

process.env.TZ = 'America/Los_Angeles'; // fixed zone with DST; set before any Date is made

import { test, describe, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';

import {
  LAUNCH_DATE, CONTENT_DAYS, STORAGE_KEY,
  dayNumber, contentDay, dateKey, msUntilNextPuzzle,
  dayUrl, loadDay, wordListUrl, loadWordList,
  damerauLevenshtein, fuzzyLimit, matchAnswer, resultFor, promptTotal,
  scoreRound, topAnswers, answerRank, nerveExamples, shareText, suggest, allAnswers, answerCount,
  storage, createStorage, emptyState, stats,
} from '../js/engine.js';
import { TIERS, tierForShare, MAX_SCORE } from '../js/tiers.js';

// ---------------------------------------------------------------------------
// Fixtures (counts sum to exactly 1000, so count == per-mille)

const cleaning = () => ({
  id: 'tA1',
  prompt: 'Name something used to clean teeth',
  category: 'clinical',
  answers: [
    { text: 'Toothbrush', aliases: ['tooth brush', 'brush'], count: 359 }, // tier 1
    { text: 'Floss', aliases: ['dental floss'], count: 180 },              // tier 1
    { text: 'Toothpaste', aliases: ['paste', 'dentifrice'], count: 120 },  // tier 1 (boundary)
    { text: 'Mouthwash', aliases: ['mouth rinse'], count: 119 },           // tier 2 (boundary)
    { text: 'Water flosser', aliases: ['oral irrigator'], count: 60 },     // tier 2 (boundary)
    { text: 'Tongue scraper', count: 59 },                                 // tier 3 (boundary)
    { text: 'Interdental brush', aliases: ['proxy brush'], count: 30 },    // tier 3 (boundary)
    { text: 'Electric toothbrush', aliases: ['power toothbrush'], count: 29 }, // tier 4
    { text: 'Floss pick', aliases: ['flosser'], count: 15 },               // tier 4 (boundary)
    { text: 'Chewing stick', count: 14 },                                  // tier 5
    { text: 'Baking soda', aliases: ['bicarb'], count: 5 },                // tier 5 (boundary)
    { text: 'Charcoal powder', count: 4 },                                 // tier 6
    { text: 'Salt water', aliases: ['saline rinse'], count: 3 },           // tier 6
    { text: 'Toothpick', count: 2 },                                       // tier 6
    { text: 'Twig', count: 1 },                                            // tier 6
  ],
});

const rough = () => ({
  id: 'tB1',
  prompt: 'Name something that is hard on teeth',
  category: 'general',
  answers: [
    { text: 'Coffee', aliases: ['black coffee'], count: 250 },
    { text: 'Soda', aliases: ['pop', 'soft drink'], count: 220 },
    { text: 'Candy', aliases: ['sweets'], count: 150 },
    { text: 'Red wine', count: 90 },
    { text: 'Ice', aliases: ['ice cubes', 'chewing ice'], count: 70 },
    { text: 'Toffee', count: 40 },
    { text: 'Gummy bears', aliases: ['gummies'], count: 35 },
    { text: 'Lemon juice', aliases: ['lemons'], count: 30 },
    { text: 'Popcorn kernels', aliases: ['popcorn'], count: 25 },
    { text: 'Teeth grinding', aliases: ['bruxism'], count: 22 },
    { text: 'Crème brûlée', count: 20 },
    { text: 'Peanut brittle', aliases: ['brittle'], count: 18 },
    { text: 'Nail biting', count: 12 },
    { text: 'Pen chewing', count: 8 },
    { text: 'Sports drinks', count: 6 },
    { text: 'Bottle opening', count: 3 },
    { text: 'Hard pretzels', count: 1 },
  ],
});

const sum = (p) => p.answers.reduce((s, a) => s + a.count, 0);

test('fixtures sum to 1000', () => {
  assert.equal(sum(cleaning()), 1000);
  assert.equal(sum(rough()), 1000);
  assert.equal(promptTotal(cleaning()), 1000);
});

// ---------------------------------------------------------------------------
// Matching

describe('matchAnswer: exact matches', () => {
  const p = cleaning();
  const q = rough();
  const text = (input, prompt = p) => matchAnswer(input, prompt).answer?.text ?? null;

  test('exact text, any case', () => {
    const m = matchAnswer('Floss', p);
    assert.equal(m.answer.text, 'Floss');
    assert.equal(m.tier, 1);
    assert.equal(m.points, 10);
    assert.equal(m.normalized, 'floss');
    assert.equal(m.fuzzy, false);
    assert.equal(text('FLOSS'), 'Floss');
    assert.equal(text('  floss  '), 'Floss');
  });

  test('returns the prompt\'s own answer object', () => {
    assert.equal(matchAnswer('mouthwash', p).answer, p.answers[3]);
  });

  test('alias maps to the canonical answer', () => {
    assert.equal(text('dentifrice'), 'Toothpaste');
    assert.equal(text('Dental Floss'), 'Floss');
    assert.equal(text('oral irrigator'), 'Water flosser');
    assert.equal(text('Bruxism', q), 'Teeth grinding');
  });

  test('plural and singular forms match', () => {
    assert.equal(text('toothbrushes'), 'Toothbrush');
    assert.equal(text('tongue scrapers'), 'Tongue scraper');
    assert.equal(text('Gummy Bear', q), 'Gummy bears');
    assert.equal(text('ice cube', q), 'Ice');
    assert.equal(text('sports drink', q), 'Sports drinks');
    assert.equal(text('lemon', q), 'Lemon juice');
  });

  test('leading articles are ignored', () => {
    assert.equal(text('a toothpick'), 'Toothpick');
    assert.equal(text('the toffee', q), 'Toffee');
    assert.equal(text('an ice cube', q), 'Ice');
  });

  test('punctuation and spacing are ignored', () => {
    assert.equal(text('Peanut-Brittle!!!', q), 'Peanut brittle');
    assert.equal(text('red   wine.', q), 'Red wine');
    assert.equal(text('"salt water"'), 'Salt water');
    assert.equal(text('baking-soda?'), 'Baking soda');
  });

  test('accents are ignored both ways', () => {
    assert.equal(text('creme brulee', q), 'Crème brûlée');
    assert.equal(text('CRÈME BRÛLÉE', q), 'Crème brûlée');
    assert.equal(text('Crème-brûlée', q), 'Crème brûlée');
  });

  test('exact match beats a closer-to-popular fuzzy match', () => {
    // "toffee" is one edit from "coffee" (count 250) but exact on Toffee (40).
    const m = matchAnswer('toffee', q);
    assert.equal(m.answer.text, 'Toffee');
    assert.equal(m.fuzzy, false);
  });

  test('same letters with different spacing match', () => {
    const xr = { id: 'x', answers: [{ text: 'X-ray', count: 50 }, { text: 'Gum', count: 950 }] };
    assert.equal(matchAnswer('xray', xr).answer?.text, 'X-ray');
    assert.equal(matchAnswer('xray', xr).fuzzy, false); // spacing is not a typo
    assert.equal(matchAnswer('x ray', xr).answer?.text, 'X-ray');
    assert.equal(text('waterflosser'), 'Water flosser');
    assert.equal(text('toothbrush', q), null);
  });

  test('"the" and possessive pronouns are ignored anywhere', () => {
    const r = { id: 'r', answers: [{ text: 'Ramus of mandible', count: 500 }, { text: 'Brush your teeth', count: 400 }, { text: 'Her', count: 100 }] };
    assert.equal(text('ramus of the mandible', r), 'Ramus of mandible');
    assert.equal(text('brushing my teeth', r), null); // different verb form, not a filler word
    assert.equal(text('brush my teeth', r), 'Brush your teeth');
    assert.equal(text('brush his teeth', r), 'Brush your teeth');
    assert.equal(text('her', r), 'Her');               // never drops the whole phrase
  });

  test('either singular of a plural matches', () => {
    const c = { id: 'c', answers: [{ text: 'Cookies', count: 300 }, { text: 'Brownie', count: 300 }, { text: 'Prizes', count: 200 }, { text: 'Aches', count: 100 }, { text: 'Moss', count: 100 }] };
    assert.equal(text('cookie', c), 'Cookies');
    assert.equal(text('brownies', c), 'Brownie');
    assert.equal(text('prize', c), 'Prizes');
    assert.equal(text('ache', c), 'Aches');
    assert.equal(text('mosses', c), 'Moss');
    assert.equal(matchAnswer('cookie', c).fuzzy, false);
  });

  test('a trailing category word can be added or dropped', () => {
    const m = { id: 'm', answers: [{ text: 'Mozzarella', count: 500 }, { text: 'Subclavian artery', count: 300 }, { text: 'Platysma', count: 200 }] };
    assert.equal(text('mozzarella cheese', m), 'Mozzarella');
    assert.equal(text('subclavian', m), 'Subclavian artery');
    assert.equal(text('platysma muscles', m), 'Platysma');
    assert.equal(text('cheese', m), null);
  });
});

describe('matchAnswer: fuzzy thresholds', () => {
  const p = cleaning();
  const q = rough();
  const text = (input, prompt = p) => matchAnswer(input, prompt).answer?.text ?? null;

  test('fuzzyLimit by normalized length', () => {
    assert.deepEqual([1, 2, 3, 4].map(fuzzyLimit), [0, 0, 0, 0]);
    assert.deepEqual([5, 6, 7, 8].map(fuzzyLimit), [1, 1, 1, 1]);
    assert.deepEqual([9, 10, 20].map(fuzzyLimit), [2, 2, 2]);
  });

  test('length <= 4: no fuzzy at all', () => {
    assert.equal(text('flos'), null);   // 1 deletion from "floss"
    assert.equal(text('flss'), null);
    assert.equal(text('twgi'), null);   // transposition of "twig"
    assert.equal(text('sda', q), null);
    assert.equal(matchAnswer('flos', p).tier, 0);
  });

  test('length 5-8: one edit (insert, delete, substitute)', () => {
    assert.equal(text('flosss'), 'Floss');          // insertion
    assert.equal(text('mouthwsh'), 'Mouthwash');    // deletion (8 chars)
    assert.equal(text('candi', q), 'Candy');        // substitution
    const m = matchAnswer('flosss', p);
    assert.equal(m.fuzzy, true);
    assert.equal(m.tier, 1);
  });

  test('length 5-8: one adjacent transposition counts as one edit', () => {
    assert.equal(text('folss'), 'Floss');
    assert.equal(text('cofefe', q), 'Coffee');
    assert.equal(text('tofefe', q), 'Toffee');
  });

  test('length 5-8: two edits is a miss', () => {
    assert.equal(text('muthwsh'), null);  // 7 chars, 2 deletions from "mouthwash"
    assert.equal(text('flxsxs'), null);
    assert.equal(text('cnady', q), 'Candy'); // sanity: transposition still 1
    assert.equal(text('cnadi', q), null);    // transposition + substitution = 2
  });

  test('length >= 9: up to two edits', () => {
    assert.equal(text('toothbrsh'), 'Toothbrush');        // 9 chars, 1 edit
    assert.equal(text('tonge scrapr'), 'Tongue scraper'); // 2 deletions
    assert.equal(text('toohtpaste'), 'Toothpaste');       // transposition
    assert.equal(text('chewnig stik'), 'Chewing stick');  // transposition + deletion
    assert.equal(text('sport drinks', q), 'Sports drinks');
  });

  test('length >= 9: three edits is a miss', () => {
    assert.equal(text('tonge scrpr'), null);
    assert.equal(text('chwng stik'), null);
  });

  test('keys of 4 chars or fewer are exact-only', () => {
    assert.equal(text('twigz'), null); // 5-char input, 1 edit from "twig"
    assert.equal(text('sodaa', q), null);
  });

  test('smallest distance wins over higher count', () => {
    // "toffe": 1 edit from Toffee (40), 2 edits from Coffee (250).
    assert.equal(text('toffe', q), 'Toffee');
  });

  test('distance tie goes to the higher count, regardless of order', () => {
    // "flasj" is 1 edit from both Flash and Flask (j sits next to h and k).
    const pair = { id: 'f', answers: [{ text: 'Flash', count: 250 }, { text: 'Flask', count: 40 }] };
    assert.equal(text('flasj', pair), 'Flash');
    const reversed = { ...pair, answers: [...pair.answers].reverse() };
    assert.equal(text('flasj', reversed), 'Flash');
    const swapped = { id: 's', answers: [{ text: 'Flash', count: 10 }, { text: 'Flask', count: 90 }] };
    assert.equal(text('flasj', swapped), 'Flask');
  });

  test('a far-apart letter swap is not a typo (keyboard / sound-alike swaps are)', () => {
    const c = { id: 'c', answers: [{ text: 'Crown', count: 300 }, { text: 'Angel', count: 300 }, { text: 'Floss', count: 400 }] };
    assert.equal(text('frown', c), null);   // f and c: far apart, not sound-alike
    assert.equal(text('anger', c), null);   // r and l
    assert.equal(text('flass', c), 'Floss'); // vowel swap
    assert.equal(text('crowm', c), 'Crown'); // m sits next to n
  });

  test('a different first letter is not a typo (a swapped first pair is)', () => {
    assert.equal(text('doffee', q), null);   // not Coffee or Toffee
    assert.equal(text('lfoss'), 'Floss');    // transposed first pair
  });

  test('typos are limited per word in multi-word answers', () => {
    const v = { id: 'v', answers: [{ text: 'Vitamin E', count: 500 }, { text: 'Temporal artery', count: 300 }, { text: 'Holly berry', count: 200 }] };
    assert.equal(text('vitamin c', v), null);        // 1-letter word swapped
    assert.equal(text('femoral artery', v), null);   // 2 edits inside one 7-letter word
    assert.equal(text('halle berry', v), null);
    assert.equal(text('temporl artery', v), 'Temporal artery');
    assert.equal(text('holly bery', v), 'Holly berry');
  });

  test('a 9-letter word gets one edit; 10+ letters get two', () => {
    const w = { id: 'w', answers: [{ text: 'Andrology', count: 500 }, { text: 'Periodontitis', count: 500 }] };
    assert.equal(text('astrology', w), null);        // 2 edits from andrology
    assert.equal(text('andrlogy', w), 'Andrology');
    assert.equal(text('periodntits', w), 'Periodontitis');
  });

  test('typos of -is/-us words still match after the plural rule', () => {
    const g = { id: 'g', answers: [{ text: 'Gingivitis', count: 400 }, { text: 'Pulpitis', count: 300 }, { text: 'Tetanus', count: 200 }, { text: 'Mentalis', count: 100 }] };
    assert.equal(text('gingivits', g), 'Gingivitis');
    assert.equal(text('pulpits', g), 'Pulpitis');
    assert.equal(text('tetans', g), 'Tetanus');
    assert.equal(text('mentals', g), 'Mentalis');
  });

  test('mustContain limits typo tolerance to inputs with those letters', () => {
    const d = { id: 'd', mustContain: 'dent', answers: [{ text: 'Dental', count: 500 }, { text: 'Denture', count: 300 }, { text: 'Student', count: 200 }] };
    assert.equal(text('mental', d), null);
    assert.equal(text('dentall', d), 'Dental');
    assert.equal(text('studnet', d), null);           // the typo broke the "dent" run
    assert.equal(text('Student', d), 'Student');      // exact always counts
    const t = { id: 't', mustContain: ['tooth', 'teeth'], answers: [{ text: 'Toothbrush', count: 600 }, { text: 'Wisdom teeth', count: 400 }] };
    assert.equal(text('toothbrsh', t), 'Toothbrush');
    assert.equal(text('wisdom teth', t), null);
  });

  test('realWords blocks stretching one real answer into another', () => {
    const s = { id: 's', answers: [{ text: 'Stapes', count: 500 }, { text: 'Goggles', count: 500 }] };
    assert.equal(text('staples', s), 'Stapes');
    assert.equal(matchAnswer('staples', s, { realWords: new Set(['staple']) }).answer, null);
    assert.equal(matchAnswer('stapse', s, { realWords: new Set(['staple']) }).answer?.text, 'Stapes');
  });

  test('damerauLevenshtein basics', () => {
    assert.equal(damerauLevenshtein('', ''), 0);
    assert.equal(damerauLevenshtein('abc', ''), 3);
    assert.equal(damerauLevenshtein('floss', 'floss'), 0);
    assert.equal(damerauLevenshtein('floss', 'folss'), 1);
    assert.equal(damerauLevenshtein('kitten', 'sitting'), 3);
    assert.equal(damerauLevenshtein('ca', 'abc'), 2); // unrestricted DL (OSA would say 3)
  });
});

describe('matchAnswer: empty and missed input', () => {
  const p = cleaning();
  for (const input of ['', '   ', null, undefined, '!!!', '\t\n']) {
    test(`empty input ${JSON.stringify(input) ?? 'undefined'} misses`, () => {
      const m = matchAnswer(input, p);
      assert.equal(m.answer, null);
      assert.equal(m.tier, 0);
      assert.equal(m.points, 0);
      assert.equal(m.normalized, '');
    });
  }

  test('unknown answer misses but keeps normalized input', () => {
    const m = matchAnswer('Laser Beam', p);
    assert.deepEqual(
      { answer: m.answer, tier: m.tier, points: m.points, normalized: m.normalized },
      { answer: null, tier: 0, points: 0, normalized: 'laser beam' },
    );
  });

  test('prompt with no answers misses', () => {
    assert.equal(matchAnswer('floss', { id: 'z', answers: [] }).tier, 0);
    assert.equal(matchAnswer('floss', {}).tier, 0);
  });

  test('resultFor builds the stored round result shape', () => {
    assert.deepEqual(resultFor(p, 'Flosss'), {
      promptId: 'tA1', input: 'Flosss', answerText: 'Floss', tier: 1, points: 10,
    });
    assert.deepEqual(resultFor(p, ''), {
      promptId: 'tA1', input: '', answerText: null, tier: 0, points: 0,
    });
  });
});

// ---------------------------------------------------------------------------
// Tiers and scoring

describe('tiers', () => {
  test('tierForShare boundaries (per-mille of total)', () => {
    const cases = [
      [1000, 1], [120, 1], [119, 2], [60, 2], [59, 3], [30, 3], [29, 4],
      [15, 4], [14, 5], [5, 5], [4, 6], [1, 6], [0, 6],
    ];
    for (const [count, tier] of cases) assert.equal(tierForShare(count, 1000), tier, `count ${count}`);
    assert.equal(tierForShare(12, 100), 1);  // 120 per-mille
    assert.equal(tierForShare(5, 0), 6);     // empty total
  });

  test('matched answers carry their tier, points and per-mille', () => {
    const p = cleaning();
    const expected = {
      Toothbrush: 1, Toothpaste: 1, Mouthwash: 2, 'Water flosser': 2, 'Tongue scraper': 3,
      'Interdental brush': 3, 'Electric toothbrush': 4, 'Floss pick': 4, 'Chewing stick': 5,
      'Baking soda': 5, 'Charcoal powder': 6, Twig: 6,
    };
    for (const [answer, tier] of Object.entries(expected)) {
      const m = matchAnswer(answer, p);
      assert.equal(m.tier, tier, answer);
      assert.equal(m.points, TIERS[tier].points, answer);
    }
    assert.equal(matchAnswer('twig', p).perMille, 1);
    assert.equal(matchAnswer('mouthwash', p).perMille, 119);
  });
});

describe('scoreRound', () => {
  test('sums tier points and finds the deepest tier', () => {
    const results = [0, 1, 2, 3, 4, 5, 6].map((tier) => ({ tier }));
    assert.deepEqual(scoreRound(results), { score: 315, deepestTier: 6 });
  });

  test('perfect round is MAX_SCORE', () => {
    assert.deepEqual(scoreRound(Array(7).fill({ tier: 6 })), { score: MAX_SCORE, deepestTier: 6 });
  });

  test('empty, all missed, and bad tiers', () => {
    assert.deepEqual(scoreRound([]), { score: 0, deepestTier: 0 });
    assert.deepEqual(scoreRound(undefined), { score: 0, deepestTier: 0 });
    assert.deepEqual(scoreRound(Array(7).fill({ tier: 0 })), { score: 0, deepestTier: 0 });
    assert.deepEqual(scoreRound([{ tier: 9 }, { tier: -1 }, {}, { tier: 2 }]), { score: 25, deepestTier: 2 });
  });

  test('points come from the tier, not a stored points field', () => {
    assert.deepEqual(scoreRound([{ tier: 3, points: 999 }]), { score: 40, deepestTier: 3 });
  });
});

// ---------------------------------------------------------------------------
// Reveal helpers

describe('topAnswers', () => {
  test('top 8 by count, with tier and per-mille', () => {
    const top = topAnswers(cleaning());
    assert.equal(top.length, 8);
    assert.deepEqual(top.map((a) => a.text), [
      'Toothbrush', 'Floss', 'Toothpaste', 'Mouthwash', 'Water flosser',
      'Tongue scraper', 'Interdental brush', 'Electric toothbrush',
    ]);
    assert.deepEqual(top[0], { text: 'Toothbrush', count: 359, tier: 1, perMille: 359 });
    assert.deepEqual(top[3], { text: 'Mouthwash', count: 119, tier: 2, perMille: 119 });
    assert.deepEqual(Object.keys(top[0]).sort(), ['count', 'perMille', 'text', 'tier']);
  });

  test('per-mille is relative to the prompt total (unrounded)', () => {
    const p = { id: 'h', answers: [{ text: 'Alpha', count: 3 }, { text: 'Beta', count: 1 }] };
    const top = topAnswers(p);
    assert.deepEqual(top.map((a) => a.perMille), [750, 250]);
    const thirds = topAnswers({ id: 't', answers: [{ text: 'A', count: 1 }, { text: 'B', count: 2 }] });
    assert.ok(Math.abs(thirds[1].perMille - 1000 / 3) < 1e-9);
  });

  test('custom n, ties by text, and does not mutate the prompt', () => {
    const p = { id: 'n', answers: [{ text: 'Zeta', count: 5 }, { text: 'Eta', count: 5 }, { text: 'Mu', count: 9 }] };
    const before = JSON.stringify(p);
    assert.deepEqual(topAnswers(p, 2).map((a) => a.text), ['Mu', 'Eta']);
    assert.equal(topAnswers(p, 50).length, 3);
    assert.equal(JSON.stringify(p), before);
  });

  test('answerRank gives the player answer row below the top list', () => {
    const p = cleaning();
    assert.deepEqual(answerRank(p, 'Twig'), { text: 'Twig', count: 1, tier: 6, perMille: 1, rank: 15 });
    assert.equal(answerRank(p, p.answers[1]).rank, 2);
    assert.equal(answerRank(p, 'Nope'), null);
    assert.equal(answerRank(p, null), null);
  });
});

describe('allAnswers / answerCount', () => {
  test('every answer, count desc then A to Z, with tier', () => {
    const p = { id: 'a', answers: [
      { text: 'Zeta', count: 5 }, { text: 'Eta', count: 5 }, { text: 'Mu', count: 990 }, { text: 'Bad' }, { text: 7 },
    ] };
    const all = allAnswers(p);
    assert.deepEqual(all.map((a) => a.text), ['Mu', 'Eta', 'Zeta', 'Bad']);
    assert.deepEqual(Object.keys(all[0]).sort(), ['count', 'text', 'tier']);
    assert.equal(all[0].tier, 1);
    assert.equal(answerCount(p), 4);
  });

  test('is not capped at 8 and matches topAnswers order', () => {
    const p = cleaning();
    assert.equal(allAnswers(p).length, p.answers.length);
    assert.equal(answerCount(p), p.answers.length);
    assert.deepEqual(allAnswers(p).slice(0, 8).map((a) => a.text), topAnswers(p).map((a) => a.text));
  });

  test('empty or missing prompts give nothing', () => {
    assert.deepEqual(allAnswers(null), []);
    assert.equal(answerCount({ answers: [] }), 0);
  });
});

describe('suggest', () => {
  const p = () => ({
    id: 's',
    answers: [
      { text: 'Mirror', aliases: ['mouth mirror'], count: 400 },
      { text: 'Gracey curette', aliases: ['gracey'], count: 6 },
      { text: 'Explorer', count: 200 },
      { text: 'Scaler', count: 150 },
      { text: 'Forceps', count: 100 },
      { text: 'Elevator', count: 90 },
      { text: 'Dremel', count: 1, aliases: [] },
      { text: 'Dental drill', count: 30 },
      { text: 'Dental mirror', count: 20 },
    ],
  });

  test('a valid answer missing from the chart gets no suggestion from nothing', () => {
    assert.deepEqual(suggest('hammer', p()), []);
  });

  test('nothing for short input, noise, empty, or accepted answers', () => {
    assert.deepEqual(suggest('', p()), []);
    assert.deepEqual(suggest('ex', p()), []);
    assert.deepEqual(suggest('  ', p()), []);
    assert.deepEqual(suggest('zzzzzz', p()), []);
    assert.deepEqual(suggest('qwxjkv', p()), []);
    assert.deepEqual(suggest('123', p()), []);
    assert.deepEqual(suggest('mirror', p()), []);   // exact: auto-accepted
    assert.deepEqual(suggest('mirror', p(), 0), []);
  });

  test('word prefix of 3+ chars', () => {
    const s = suggest('cure', p());
    assert.deepEqual(s.map((x) => x.text), ['Gracey curette']);
    assert.equal(s[0].tier, allAnswers(p()).find((a) => a.text === 'Gracey curette').tier);
    assert.deepEqual(suggest('exp', p()).map((x) => x.text), ['Explorer']);
    assert.deepEqual(suggest('de', p()), []);
  });

  test('prefixes rank common answers first and respect n', () => {
    const s = suggest('den', p(), 5);
    assert.deepEqual(s.map((x) => x.text), ['Dental drill', 'Dental mirror']);
    assert.equal(suggest('den', p(), 1).length, 1);
  });

  test('edit distance up to about 35% of the length', () => {
    assert.equal(suggest('fercepz', p())[0].text, 'Forceps');
    assert.equal(suggest('elavatxr', p())[0].text, 'Elevator');
    assert.deepEqual(suggest('xylophone', p()), []);
  });

  test('word overlap', () => {
    const s = suggest('dental thing', p());
    assert.deepEqual(s.map((x) => x.text).sort(), ['Dental drill', 'Dental mirror']);
  });

  test('a typo of a common answer is never ranked behind an obscure one', () => {
    const q = { id: 'safe', answers: [
      { text: 'Floss', count: 600 }, { text: 'Flossing aid', count: 2 }, { text: 'Flosser', count: 1 },
      { text: 'Fossil', count: 1 }, { text: 'Toothbrush', count: 390 },
    ] };
    assert.equal(suggest('flos', q)[0].text, 'Floss');
    for (const typo of ['flos', 'flasss', 'floess', 'flosz', 'lfoss']) {
      const first = suggest(typo, q)[0];
      const accepted = matchAnswer(typo, q).answer;
      assert.ok((accepted && accepted.text === 'Floss') || (first && first.text === 'Floss'), typo);
    }
    // and suggest never changes what matchAnswer auto-accepts
    assert.equal(matchAnswer('flos', q).answer, null);
  });

  test('suggestions are unique answers, with text and tier only', () => {
    const s = suggest('mirr', p(), 10);
    assert.equal(new Set(s.map((x) => x.text)).size, s.length);
    for (const x of s) assert.deepEqual(Object.keys(x).sort(), ['text', 'tier']);
  });

  test('stays fast with thousands of answers', () => {
    const answers = Array.from({ length: 4000 }, (_, i) => ({ text: `Answer number ${i} widget${i % 97}`, count: 1 }));
    const t0 = Date.now();
    suggest('widgit', { id: 'big', answers });
    assert.ok(Date.now() - t0 < 1500);
  });
});

describe('nerveExamples', () => {
  test('returns only tier-6 answers, most common first', () => {
    const ex = nerveExamples(cleaning());
    assert.equal(ex.length, 3);
    for (const a of ex) assert.equal(a.tier, 6);
    assert.deepEqual(ex.map((a) => a.text), ['Charcoal powder', 'Salt water', 'Toothpick']);
    assert.deepEqual(Object.keys(ex[0]).sort(), ['count', 'perMille', 'text', 'tier']);
  });

  test('respects n and exclude, and is deterministic', () => {
    const p = cleaning();
    assert.equal(nerveExamples(p, 10).length, 4);
    assert.deepEqual(nerveExamples(p, 3, 'Salt water').map((a) => a.text), ['Charcoal powder', 'Toothpick', 'Twig']);
    assert.deepEqual(nerveExamples(p, 2, ['Charcoal powder', 'Toothpick']).map((a) => a.text), ['Salt water', 'Twig']);
    assert.deepEqual(nerveExamples(p), nerveExamples(cleaning()));
  });

  test('empty when no nerve answers', () => {
    const p = { id: 'e', answers: [{ text: 'Only', count: 10 }] };
    assert.deepEqual(nerveExamples(p), []);
  });
});

// ---------------------------------------------------------------------------
// Calendar

describe('dayNumber / dateKey / contentDay', () => {
  test('launch constants', () => {
    assert.equal(LAUNCH_DATE, '2026-12-07');
    assert.equal(CONTENT_DAYS, 30);
  });

  test('launch day is #1 all day long', () => {
    assert.equal(dayNumber(new Date(2026, 11, 7, 0, 0, 0)), 1);
    assert.equal(dayNumber(new Date(2026, 11, 7, 23, 59, 59)), 1);
    assert.equal(dayNumber(new Date(2026, 11, 8, 0, 0, 0)), 2);
  });

  test('before launch returns 1', () => {
    assert.equal(dayNumber(new Date(2026, 11, 6, 23, 59)), 1);
    assert.equal(dayNumber(new Date(2026, 0, 1)), 1);
    assert.equal(dayNumber(new Date(2000, 5, 5)), 1);
  });

  test('counts across month and year ends', () => {
    assert.equal(dayNumber(new Date(2026, 11, 31, 12)), 25);
    assert.equal(dayNumber(new Date(2027, 0, 1, 0, 30)), 26);
    assert.equal(dayNumber(new Date(2027, 11, 7, 9)), 366);
  });

  test('DST spring-forward (2027-03-14 in Los Angeles) does not skip or repeat', () => {
    assert.equal(new Date(2027, 2, 15, 0, 15).getTimezoneOffset(), 420); // PDT
    assert.equal(new Date(2026, 11, 7).getTimezoneOffset(), 480);        // PST at launch
    assert.equal(dayNumber(new Date(2027, 2, 13, 23, 59)), 97);
    assert.equal(dayNumber(new Date(2027, 2, 14, 0, 0)), 98);
    assert.equal(dayNumber(new Date(2027, 2, 14, 3, 30)), 98);
    assert.equal(dayNumber(new Date(2027, 2, 14, 23, 59)), 98);
    assert.equal(dayNumber(new Date(2027, 2, 15, 0, 15)), 99); // naive ms/86400000 says 98
  });

  test('DST fall-back (2027-11-07 in Los Angeles) does not skip or repeat', () => {
    assert.equal(dayNumber(new Date(2027, 10, 6, 23, 59)), 335);
    assert.equal(dayNumber(new Date(2027, 10, 7, 0, 30)), 336);
    assert.equal(dayNumber(new Date(2027, 10, 7, 23, 30)), 336); // 25-hour day
    assert.equal(dayNumber(new Date(2027, 10, 8, 0, 0)), 337);
  });

  test('consecutive local midnights always step by exactly 1 for a year', () => {
    let prev = dayNumber(new Date(2026, 11, 7));
    for (let i = 1; i <= 400; i++) {
      const d = new Date(2026, 11, 7 + i, 0, 0, 1);
      const n = dayNumber(d);
      assert.equal(n, prev + 1, dateKey(d));
      prev = n;
    }
  });

  test('dateKey uses the local calendar date', () => {
    assert.equal(dateKey(new Date(2027, 0, 5, 23, 59)), '2027-01-05');
    assert.equal(dateKey(new Date(2027, 0, 5, 0, 0)), '2027-01-05');
    assert.equal(dateKey(new Date(2027, 2, 14, 3, 0)), '2027-03-14');
    // 07:30 UTC on Jan 6 is still Jan 5 in Los Angeles.
    assert.equal(dateKey(new Date(Date.UTC(2027, 0, 6, 7, 30))), '2027-01-05');
  });

  test('dateKey and dayNumber agree', () => {
    assert.equal(dayNumber('2026-12-07'), 1);
    assert.equal(dayNumber(dateKey(new Date(2027, 2, 15, 0, 15))), 99);
  });

  test('contentDay loops every 30 days', () => {
    assert.equal(contentDay(1), 1);
    assert.equal(contentDay(29), 29);
    assert.equal(contentDay(30), 30);
    assert.equal(contentDay(31), 1);
    assert.equal(contentDay(60), 30);
    assert.equal(contentDay(61), 1);
    assert.equal(contentDay(366), 6);
    assert.equal(contentDay(0), 1);
    assert.equal(contentDay(-4), 1);
  });

  test('msUntilNextPuzzle counts to local midnight, DST aware', () => {
    assert.equal(msUntilNextPuzzle(new Date(2027, 0, 5, 23, 0)), 3600000);
    // 2027-03-14 has only 23 hours in Los Angeles.
    assert.equal(msUntilNextPuzzle(new Date(2027, 2, 14, 0, 0)), 23 * 3600000);
  });
});

// ---------------------------------------------------------------------------
// Loading

describe('loadDay', () => {
  const engineUrl = new URL('../js/engine.js', import.meta.url);

  test('fetches data/days/NN.json relative to the engine module', async () => {
    const seen = [];
    const day = { day: 7, prompts: [cleaning()] };
    const fakeFetch = async (url) => { seen.push(String(url)); return { ok: true, status: 200, json: async () => day }; };
    const got = await loadDay(7, fakeFetch);
    assert.equal(got, day);
    assert.equal(seen[0], new URL('../data/days/07.json', engineUrl).href);
    assert.match(seen[0], /\/data\/days\/07\.json$/);
    assert.equal(dayUrl(30).endsWith('/data/days/30.json'), true);
    assert.equal(dayUrl(31).endsWith('/data/days/01.json'), true);
  });

  test('a page under a subpath still resolves next to /js/', () => {
    // Mirrors GitHub Pages: /drilldown/js/engine.js -> /drilldown/data/days/03.json
    const href = new URL('../data/days/03.json', 'https://tc960.github.io/drilldown/js/engine.js').href;
    assert.equal(href, 'https://tc960.github.io/drilldown/data/days/03.json');
  });

  test('rejects on HTTP error and on bad JSON shape', async () => {
    await assert.rejects(loadDay(2, async () => ({ ok: false, status: 404, json: async () => ({}) })), /404/);
    await assert.rejects(loadDay(2, async () => ({ ok: true, status: 200, json: async () => ({ day: 2 }) })), /no prompts/);
    await assert.rejects(loadDay(2, null), /no fetch/);
  });

  test('loadWordList fetches data/words.json and returns a Set usable as realWords', async () => {
    const seen = [];
    const fakeFetch = async (url) => { seen.push(String(url)); return { ok: true, status: 200, json: async () => ['staple', 'goggle', '', 7] }; };
    const words = await loadWordList(fakeFetch);
    assert.equal(seen[0], wordListUrl());
    assert.match(seen[0], /\/data\/words\.json$/);
    assert.deepEqual([...words], ['staple', 'goggle']);
    const s = { id: 's', answers: [{ text: 'Stapes', count: 500 }] };
    assert.equal(matchAnswer('staples', s, { realWords: words }).answer, null);
    await assert.rejects(loadWordList(async () => ({ ok: false, status: 404 })), /404/);
    await assert.rejects(loadWordList(async () => ({ ok: true, status: 200, json: async () => ({}) })), /not a list/);
  });
});

// ---------------------------------------------------------------------------
// Share text

describe('shareText', () => {
  const results = [1, 2, 3, 4, 5, 6, 0].map((tier) => ({ tier }));

  test('format: title, score, emoji row, url', () => {
    assert.equal(
      shareText(3, results),
      'Drilldown #3 🦷 315/700\n🟨⬜🟧🟥🟪⚡⬛\nhttps://www.mohakprakash.com/drilldown/',
    );
  });

  test('custom url, and empty url drops the link line', () => {
    assert.equal(shareText(12, results, 'http://localhost:8765/'), 'Drilldown #12 🦷 315/700\n🟨⬜🟧🟥🟪⚡⬛\nhttp://localhost:8765/');
    assert.equal(shareText(12, results, ''), 'Drilldown #12 🦷 315/700\n🟨⬜🟧🟥🟪⚡⬛');
  });

  test('all nerves and all misses', () => {
    assert.equal(shareText(1, Array(7).fill({ tier: 6 }), '').split('\n')[0], 'Drilldown #1 🦷 700/700');
    assert.equal(shareText(1, Array(7).fill({ tier: 0 }), ''), 'Drilldown #1 🦷 0/700\n⬛⬛⬛⬛⬛⬛⬛');
  });

  test('emoji row follows the TIERS table', () => {
    const row = shareText(5, [0, 1, 2, 3, 4, 5, 6].map((tier) => ({ tier })), '').split('\n')[1];
    assert.equal(row, TIERS.map((t) => t.emoji).join(''));
  });
});

// ---------------------------------------------------------------------------
// Storage

function memoryBackend() {
  const map = new Map();
  return {
    map,
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => { map.set(k, String(v)); },
    removeItem: (k) => { map.delete(k); },
  };
}

const throwingBackend = () => ({
  getItem() { throw new Error('SecurityError'); },
  setItem() { throw new Error('QuotaExceededError'); },
  removeItem() { throw new Error('SecurityError'); },
});

const sampleResults = () => [
  { promptId: 'd01p1', input: 'floss', answerText: 'Floss', tier: 1, points: 10 },
  { promptId: 'd01p2', input: 'twig', answerText: 'Twig', tier: 6, points: 100 },
  { promptId: 'd01p3', input: '', answerText: null, tier: 0, points: 0 },
];

describe('storage', () => {
  test('save/load round trip through a working backend', () => {
    const b = memoryBackend();
    const s = createStorage(() => b);
    assert.deepEqual(s.load(), emptyState());
    const state = s.recordRound('2026-12-07', 1, sampleResults());
    assert.equal(state.rounds['2026-12-07'].score, 110);
    assert.equal(state.rounds['2026-12-07'].deepestTier, 6);
    assert.ok(b.map.has(STORAGE_KEY));
    assert.equal(STORAGE_KEY, 'drilldown:v1');
    // A fresh instance (new page load) reads it back from the backend.
    const again = createStorage(() => b).load();
    assert.deepEqual(again.rounds['2026-12-07'].results, sampleResults());
    assert.equal(again.rounds['2026-12-07'].puzzleNumber, 1);
  });

  test('backend whose methods throw falls back to memory', () => {
    const s = createStorage(throwingBackend);
    assert.deepEqual(s.load(), emptyState());
    assert.equal(s.save({ ...emptyState(), theme: 'dark' }), false);
    assert.equal(s.load().theme, 'dark');
    const st = s.recordRound('2026-12-08', 2, sampleResults());
    assert.equal(st.rounds['2026-12-08'].score, 110);
    assert.equal(s.load().rounds['2026-12-08'].score, 110);
    assert.equal(s.load().theme, 'dark');
    assert.equal(s.getRound('2026-12-08').puzzleNumber, 2);
    assert.equal(s.getRound('2026-12-09'), null);
  });

  test('backend getter that throws, or a missing backend, falls back to memory', () => {
    for (const get of [() => { throw new Error('denied'); }, () => undefined, () => ({})]) {
      const s = createStorage(get);
      assert.deepEqual(s.load(), emptyState());
      s.recordRound('2026-12-07', 1, sampleResults());
      assert.equal(stats(s.load(), '2026-12-07').played, 1);
      assert.doesNotThrow(() => s.clear());
    }
  });

  test('corrupt or odd stored JSON loads as empty, never throws', () => {
    for (const raw of ['{not json', '42', '[]', 'null', '{"rounds":{"bad-key":{"results":[]},"2026-12-07":"x"}}']) {
      const b = memoryBackend();
      b.setItem(STORAGE_KEY, raw);
      assert.deepEqual(createStorage(() => b).load().rounds, {}, raw);
    }
  });

  test('quota failure after a good read keeps the newer state in memory', () => {
    const b = memoryBackend();
    const s = createStorage(() => b);
    s.recordRound('2026-12-07', 1, sampleResults());
    b.setItem = () => { throw new Error('QuotaExceededError'); };
    s.recordRound('2026-12-08', 2, sampleResults());
    assert.deepEqual(Object.keys(s.load().rounds).sort(), ['2026-12-07', '2026-12-08']);
  });

  test('load returns a copy; mutating it does not change storage', () => {
    const s = createStorage(throwingBackend);
    s.recordRound('2026-12-07', 1, sampleResults());
    const st = s.load();
    st.rounds['2026-12-07'].score = 9999;
    delete st.rounds['2026-12-07'];
    assert.equal(s.load().rounds['2026-12-07'].score, 110);
  });

  test('recordRound is idempotent per dateKey', () => {
    const b = memoryBackend();
    const s = createStorage(() => b);
    s.recordRound('2026-12-07', 1, sampleResults());
    const replay = [{ promptId: 'd01p1', input: 'x', answerText: null, tier: 6, points: 100 }];
    const st = s.recordRound('2026-12-07', 1, replay);
    assert.equal(Object.keys(st.rounds).length, 1);
    assert.equal(st.rounds['2026-12-07'].score, 110); // first play kept
    assert.equal(stats(s.load(), '2026-12-07').played, 1);
    assert.equal(stats(s.load(), '2026-12-07').tierHistogram.reduce((a, c) => a + c, 0), 3);
  });

  test('recordRound rejects a malformed dateKey', () => {
    const s = createStorage(() => memoryBackend());
    assert.throws(() => s.recordRound('12/07/2026', 1, []), TypeError);
  });

  describe('default storage with a stubbed global localStorage', () => {
    let saved;
    beforeEach(() => {
      saved = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
    });
    afterEach(() => {
      if (saved) Object.defineProperty(globalThis, 'localStorage', saved);
      else delete globalThis.localStorage;
    });

    test('works when reading localStorage itself throws', () => {
      Object.defineProperty(globalThis, 'localStorage', {
        configurable: true,
        get() { throw new Error('SecurityError: access denied'); },
      });
      assert.doesNotThrow(() => storage.load());
      const st = storage.recordRound('2026-12-10', 4, sampleResults());
      assert.equal(st.rounds['2026-12-10'].score, 110);
      assert.equal(storage.load().rounds['2026-12-10'].puzzleNumber, 4);
      storage.clear();
    });

    test('works when localStorage methods throw', () => {
      Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: throwingBackend() });
      assert.equal(storage.save(emptyState()), false);
      storage.recordRound('2026-12-11', 5, sampleResults());
      assert.equal(storage.getRound('2026-12-11').score, 110);
      storage.clear();
    });

    test('uses localStorage under drilldown:v1 when it works', () => {
      const b = memoryBackend();
      Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: b });
      storage.recordRound('2026-12-12', 6, sampleResults());
      assert.equal(JSON.parse(b.map.get('drilldown:v1')).rounds['2026-12-12'].score, 110);
      storage.clear();
      assert.equal(b.map.has('drilldown:v1'), false);
    });
  });
});

// ---------------------------------------------------------------------------
// Stats

function stateWith(entries) {
  const s = emptyState();
  for (const [key, tiers] of Object.entries(entries)) {
    s.rounds[key] = { puzzleNumber: 1, results: tiers.map((tier) => ({ tier })) };
  }
  return s;
}

describe('storage: attempts and source', () => {
  test('keeps rejected attempts and the live source, drops junk', () => {
    const mem = {};
    const st = createStorage(() => ({ getItem: (k) => mem[k] ?? null, setItem: (k, v) => { mem[k] = v; } }));
    st.recordRound('2026-12-08', 2, [
      { promptId: 'a', input: 'dremel', answerText: 'Drill', tier: 3, points: 1, attempts: ['dremmel', 5, '', 'x'], source: 'live' },
      { promptId: 'b', input: 'z', answerText: null, tier: 0, points: 0, attempts: [], source: 'evil' },
    ]);
    const r = st.getRound('2026-12-08').results;
    assert.deepEqual(r[0].attempts, ['dremmel', 'x']);
    assert.equal(r[0].source, 'live');
    assert.ok(!('attempts' in r[1]) && !('source' in r[1]));
  });
});

describe('stats', () => {
  test('empty state', () => {
    assert.deepEqual(stats(emptyState(), '2026-12-20'), {
      played: 0, currentStreak: 0, maxStreak: 0, best: 0, average: 0,
      tierHistogram: [0, 0, 0, 0, 0, 0, 0],
    });
    assert.equal(stats(undefined).played, 0);
  });

  test('streak ending yesterday still counts', () => {
    const s = stateWith({
      '2026-12-07': [1], '2026-12-08': [1], '2026-12-09': [1], // run of 3
      '2026-12-12': [1],
      '2026-12-18': [1], '2026-12-19': [1],                    // run of 2, ends yesterday
    });
    const st = stats(s, new Date(2026, 11, 20, 9));
    assert.equal(st.currentStreak, 2);
    assert.equal(st.maxStreak, 3);
    assert.equal(st.played, 6);
  });

  test('streak ending today', () => {
    const s = stateWith({ '2026-12-18': [1], '2026-12-19': [1], '2026-12-20': [1] });
    assert.equal(stats(s, new Date(2026, 11, 20, 23, 59)).currentStreak, 3);
    assert.equal(stats(s, '2026-12-20').maxStreak, 3);
  });

  test('streak broken when last play was two or more days ago', () => {
    const s = stateWith({ '2026-12-17': [1], '2026-12-18': [1] });
    assert.equal(stats(s, '2026-12-20').currentStreak, 0);
    assert.equal(stats(s, '2026-12-20').maxStreak, 2);
  });

  test('streaks span month/year ends and DST changes', () => {
    const s = stateWith({
      '2026-12-30': [1], '2026-12-31': [1], '2027-01-01': [1], '2027-01-02': [1],
      '2027-03-13': [1], '2027-03-14': [1], '2027-03-15': [1],
    });
    assert.equal(stats(s, new Date(2027, 2, 15, 0, 15)).currentStreak, 3);
    assert.equal(stats(s, '2027-03-16').currentStreak, 3);
    assert.equal(stats(s, '2027-03-16').maxStreak, 4);
  });

  test('best, average and tier histogram', () => {
    const s = stateWith({
      '2026-12-07': [1, 1, 1, 1, 1, 1, 1],  // 70
      '2026-12-08': [6, 6, 0, 0, 0, 0, 0],  // 200
      '2026-12-09': [2, 3, 4, 5, 6, 0, 1],  // 315
    });
    const st = stats(s, '2026-12-09');
    assert.equal(st.best, 315);
    assert.equal(st.average, 195);
    assert.deepEqual(st.tierHistogram, [6, 8, 1, 1, 1, 1, 3]);
    assert.equal(st.tierHistogram.length, 7);
  });

  test('average is rounded to a whole number', () => {
    const s = stateWith({ '2026-12-07': [1], '2026-12-08': [2] }); // 10, 25 -> 17.5
    assert.equal(stats(s, '2026-12-08').average, 18);
  });
});
