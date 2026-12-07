# Drilldown — build contract

Drilldown is an **original** daily dental trivia game: 7 open-ended "Name a…" prompts a day, 25 seconds each, and **the rarer your answer, the deeper the drill goes into the tooth** (more points). Static site, no build step, hosted on GitHub Pages.

Originality rule for every agent: all art, copy, prompts, names and code are written from scratch. Do not reference, look up, or borrow from any other trivia game (no names, prompts, answer lists, tier names, layouts or assets). No ocean/sea theme — the metaphor is purely dental.

## Files and owners

| Path | Owner | Notes |
|---|---|---|
| `js/tiers.js` | done | `TIERS`, `tierForShare`, constants. Don't change the API. |
| `js/normalize.js` | done | `normalize(str)` — shared by engine + validator. |
| `scripts/validate-data.mjs` | done | `node scripts/validate-data.mjs [days…]` |
| `data/plan.json` | planner | 30 days × 7 prompt titles |
| `data/days/NN.json` | content writers | one file per day, `01.json` … `30.json` |
| `js/engine.js` + `tests/engine.test.js` | engine | matching, scoring, daily selection, storage, share text |
| `js/tooth.js` + `assets/*.svg` | art | tooth cross-section renderer + mascot/favicon |
| `index.html`, `css/style.css`, `js/app.js` | UI | screens, timer, flow |

## Data format — `data/days/NN.json`

```json
{
  "day": 1,
  "prompts": [
    {
      "id": "d01p1",
      "prompt": "Name a dental instrument",
      "category": "clinical",
      "answers": [
        { "text": "Mirror", "aliases": ["mouth mirror", "dental mirror"], "count": 210 },
        { "text": "Explorer", "aliases": ["probe explorer", "shepherds hook"], "count": 140 },
        { "text": "Gracey curette", "aliases": ["gracey"], "count": 3 }
      ]
    }
  ]
}
```

- Exactly 7 prompts per day, ids `dNNp1`…`dNNp7`. `category` is `clinical` or `general` (aim ~3–4 of each per day).
- `count` = estimated answers out of ~1000 imagined players (sum ≈ 1000). It is an **estimate of how common** an answer is, not real player data, and the UI must never call it "% of players".
- 40–120 answers per prompt for open sets (min 25 for genuinely closed sets). Make pools **comprehensive**: any answer not listed scores 0, so a valid-but-missing answer is a bug.
- `aliases`: alternate spellings, abbreviations, brand vs generic, common misspellings. No alias may normalize to the same key as another answer's text/alias in the same prompt (validator enforces).
- Tier per answer comes from its share (see `js/tiers.js`, thresholds in per-mille of the prompt total):
  Plaque ≥120 · Enamel 60–119 · Dentin 30–59 · Pulp 15–29 · Root 5–14 · Hit a Nerve 1–4.
  Each prompt needs ≥1 Plaque, ≥2 Enamel, ≥3 Dentin, ≥3 Pulp, ≥3 Root, ≥6 Nerve answers. A realistic long tail has many Nerve answers.

## Engine API — `js/engine.js` (ES module, no DOM access)

```js
export const LAUNCH_DATE = '2026-12-07';           // Day #1, player's local date
export function dayNumber(date = new Date()): number            // 1-based puzzle number, min 1
export function contentDay(puzzleNumber): number                 // 1..30, loops: ((n-1) % 30) + 1
export function dateKey(date = new Date()): string               // 'YYYY-MM-DD' local
export async function loadDay(contentDayNum, fetchImpl = fetch)  // fetches data/days/NN.json, returns parsed object
export function matchAnswer(input, prompt)  // -> { answer: {text,count,...} | null, tier: 0..6, points, normalized }
export function scoreRound(results)         // results: [{tier}] -> { score, deepestTier }
export function topAnswers(prompt, n = 8)   // [{text, count, tier, perMille}] sorted by count desc
export function nerveExamples(prompt, n = 3)// a few tier-6 answers for the reveal ("deep cuts you could have said")
export function shareText(puzzleNumber, results) // "Drilldown #3 🦷 420/700\n⬜🟨🟧🟥🟪⚡⬛\n<url>"
export const storage = { load(), save(state), recordRound(dateKey, puzzleNumber, results) }
                                            // localStorage key 'drilldown:v1', every access try/catch, works when storage throws
export function stats(state)               // { played, currentStreak, maxStreak, best, average, tierHistogram: [7] }
```

Matching rules: empty/whitespace → tier 0. Exact normalized match on text or alias wins. Otherwise fuzzy: Damerau-Levenshtein ≤1 for normalized length 5–8, ≤2 for ≥9, none for ≤4; pick the smallest distance, ties → higher count. No match → tier 0 ("Missed the tooth").

Round result shape stored and passed around: `{ promptId, input, answerText|null, tier, points }`.

## Tooth renderer — `js/tooth.js` (ES module, returns SVG markup strings)

```js
export function toothSVG({ holes, active = null, zap = false, size = 'large' | 'small' }) -> string
// holes: array of length 7, each null (not drilled yet) or a tier index 0..6.
// Renders a stylized molar cross-section with horizontal layers top→bottom:
//   plaque film, enamel, dentin, pulp chamber, root, nerve (at the bottom/apex).
// Each non-null hole is a vertical drill shaft at column i (left→right) whose bottom ends inside the layer for its tier
// (tier 0 = a tiny scuff on the surface). `active` highlights the hole being drilled now (for the drill-in animation:
// the shaft has class "hole-active" and CSS can animate it). `zap` adds a nerve-zap burst element (class "zap").
// All 7 columns at full depth must stay inside the tooth silhouette. Uses CSS variables below for colors.
export function mascotSVG(mood = 'happy' | 'wow' | 'ouch') -> string   // original tooth mascot
```

Also ship `assets/favicon.svg` and `assets/mascot.svg` (static copies).

## Visual tokens (in `css/style.css`, art reads them)

```css
:root {
  --bg: #F3FBF7; --surface: #FFFFFF; --ink: #2A1B2D; --muted: #6E5F71;
  --mint: #7FD8BE; --mint-deep: #2FA98A; --gum: #F28CA8; --gum-deep: #D9577C;
  --tier-missed: #3A3340; --tier-plaque: #EFE6B0; --tier-enamel: #FFFDF4; --tier-dentin: #F2CF8E;
  --tier-pulp: #F08A9B; --tier-root: #B98ACF; --tier-nerve: #FFD23F;
}
```
Light theme primary; dark theme optional via `prefers-color-scheme` if it stays legible. Mobile-first, works at 360px wide, no horizontal scroll.

## Screens (`js/app.js`)

1. **Home** — mascot, "Drilldown #N", one-line rules, tier legend, Start. If today is already played → jump to Results.
2. **Prompt** — prompt k/7, 25 s countdown bar, text input (autofocus, Enter submits), small tooth showing holes so far. Timeout submits whatever is typed (empty → Missed).
3. **Reveal** — drill animation into the tooth to the tier's layer, tier name + points, "How common each answer is" bars (top 8, player's answer highlighted, shown below if not in top 8), 3 Nerve-level examples. Hit a Nerve → zap + mascot "ouch". Next button.
4. **Results** — big drilled tooth (the 7 holes read like a bar chart), score /700, deepest layer reached, per-prompt list, Copy result (share text), Save image (SVG → PNG via canvas), stats panel, countdown to next puzzle.

Accessibility: keyboard-only playable, visible focus, `prefers-reduced-motion` disables drill/zap animation, timer announced via aria-live at 10 s and 5 s.

## Run locally

`python3 -m http.server 8765` from the repo root → http://localhost:8765 (fetch needs http, not file://). Tests: `node --test tests/`.
