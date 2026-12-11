// Drilldown UI: screens, timer and flow. Talks to js/engine.js (rules, data,
// storage) and js/tooth.js (SVG art) only through the APIs in SPEC.md.
//
// Safety rule for this file: player input only ever reaches the DOM through
// textContent / text nodes. innerHTML is used solely for SVG markup returned by
// js/tooth.js and the static icon strings defined below.

import { TIERS, PROMPTS_PER_DAY, SECONDS_PER_PROMPT, MAX_SCORE } from './tiers.js';
import { normalize } from './normalize.js';
import {
  LAUNCH_DATE, dayNumber, contentDay, dateKey, loadDay, loadWordList, matchAnswer, scoreRound,
  topAnswers, nerveExamples, shareText, storage, stats, suggest, allAnswers, answerCount,
} from './engine.js';
import { liveLookup } from './live.js';
import { toothSVG, mascotSVG, toothColumnFractions } from './tooth.js';

// ---------------------------------------------------------------------------
// DOM handles and small helpers

const appEl = document.getElementById('app');
const livePolite = document.getElementById('live-polite');
const liveAssertive = document.getElementById('live-assertive');
const headerTag = document.getElementById('header-tag');
const practiceBanner = document.getElementById('practice-banner');
const practiceLabel = document.getElementById('practice-label');

const NERVE = TIERS.length - 1;
const TIMER_MS = SECONDS_PER_PROMPT * 1000;
const ACCIDENTAL_MS = 350;  // ignore Enter/clicks this soon after a screen appears
const REVEAL_KEY_MS = 1000; // the reveal ignores Enter/Space this long (the drill-in runs ~1 s)
const LIVE_WAIT_MS = 1500;  // longest we wait on a live lookup before calling it a miss
const DRAFT_SAVE_MS = 400;  // debounce for saving the typed draft of a daily prompt

const ICONS = {
  drill: '<svg class="drill-icon" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><rect x="6.5" y="2.5" width="11" height="6" rx="3"/><path d="M12 8.5v5"/><path d="M9.6 13.5h4.8l-.9 5.2a1.5 1.5 0 0 1-3 0z"/><path d="M4.5 12c-.9 1-.9 2.6 0 3.6M19.5 12c.9 1 .9 2.6 0 3.6"/></svg>',
  copy: '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><rect x="8.5" y="8.5" width="12" height="12" rx="3"/><path d="M15.5 8.5V6a2.5 2.5 0 0 0-2.5-2.5H6A2.5 2.5 0 0 0 3.5 6v7A2.5 2.5 0 0 0 6 15.5h2.5"/></svg>',
  image: '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3.5v11"/><path d="m7.5 10 4.5 4.5 4.5-4.5"/><path d="M4 16.5v1.5A2.5 2.5 0 0 0 6.5 20.5h11A2.5 2.5 0 0 0 20 18v-1.5"/></svg>',
  bolt: '<svg class="bolt" viewBox="0 0 16 16" aria-hidden="true"><path d="M9.4 1.2 3.2 9.1h4.1l-1 5.7 6.5-8.3H8.6l.8-5.3Z" fill="currentColor" stroke="currentColor" stroke-width="0.8" stroke-linejoin="round"/></svg>',
};

const DEPTH_NOTES = ['not in our chart', 'everyone says it', 'popular pick', 'solid pick', 'uncommon', 'rare', 'almost nobody'];

// h('div', { class: 'x', text: 'safe text' }, child, 'more text')
// Strings become text nodes. `svg` sets trusted SVG markup (tooth.js / ICONS only).
function h(tag, props, ...kids) {
  const el = document.createElement(tag);
  if (props) {
    for (const [k, v] of Object.entries(props)) {
      if (v == null || v === false) continue;
      if (k === 'class') el.className = v;
      else if (k === 'text') el.textContent = String(v);
      else if (k === 'svg') el.innerHTML = v;
      else if (k === 'vars') for (const [name, val] of Object.entries(v)) el.style.setProperty(name, String(val));
      else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
      else el.setAttribute(k, v === true ? '' : String(v));
    }
  }
  for (const kid of kids.flat(Infinity)) {
    if (kid == null || kid === false) continue;
    el.append(kid instanceof Node ? kid : String(kid));
  }
  return el;
}

function tierOf(t) {
  const n = Number(t);
  return Number.isInteger(n) && n >= 0 && n < TIERS.length ? n : 0;
}
function tierClass(t) { return 't-' + TIERS[tierOf(t)].id; }

function tierChip(t) {
  const tier = TIERS[tierOf(t)];
  return h('span', { class: `chip chip--${tier.id}` }, h('span', { class: 'chip__dot', 'aria-hidden': 'true' }), tier.name);
}

function announce(msg, assertive = false) {
  const el = assertive ? liveAssertive : livePolite;
  if (!el) return;
  el.textContent = '';
  setTimeout(() => { el.textContent = msg; }, 40);
}

function prefersReducedMotion() {
  try { return window.matchMedia('(prefers-reduced-motion: reduce)').matches; } catch { return false; }
}

function formatDate(key) {
  const [y, m, d] = String(key).split('-').map(Number);
  try {
    return new Date(y, m - 1, d).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' });
  } catch {
    return key;
  }
}

// ---------------------------------------------------------------------------
// Screen + timer lifecycle. Every timer belongs to the current screen and is
// cleared when the next screen mounts, so nothing from an old screen can fire.

let screenToken = 0;
const timers = new Set();
const frames = new Set();

function clearTimers() {
  for (const id of timers) { clearTimeout(id); clearInterval(id); }
  timers.clear();
  for (const id of frames) cancelAnimationFrame(id);
  frames.clear();
}

function later(fn, ms) {
  const token = screenToken;
  const id = setTimeout(() => { timers.delete(id); if (token === screenToken) fn(); }, ms);
  timers.add(id);
  return id;
}

function every(fn, ms) {
  const token = screenToken;
  const id = setInterval(() => { if (token === screenToken) fn(); else clearInterval(id); }, ms);
  timers.add(id);
  return id;
}

function frame(fn) {
  const token = screenToken;
  const id = requestAnimationFrame((t) => { frames.delete(id); if (token === screenToken) fn(t); });
  frames.add(id);
  return id;
}

let currentScreen = 'loading'; // 'home' | 'prompt' | 'reveal' | 'results' | 'locked' | 'error'
let flushDraft = null;         // saves the prompt's typed draft now (set by renderPrompt)

function mount(screen, focusEl, name = 'other') {
  screenToken++;
  clearTimers();
  flushDraft = null;
  currentScreen = name;
  appEl.replaceChildren(screen);
  appEl.setAttribute('aria-busy', 'false');
  window.scrollTo(0, 0);
  if (focusEl) {
    try { focusEl.focus({ preventScroll: true }); } catch { focusEl.focus(); }
  }
  return performance.now();
}

// ---------------------------------------------------------------------------
// Game context

const game = {
  mode: 'daily',        // 'daily' | 'practice'
  puzzleNumber: 1,      // what share text calls it
  contentDayNum: 1,     // which data/days file
  dayKey: '',           // local date the round belongs to (captured at load)
  prompts: [],
  results: [],
};

function isPractice() { return game.mode === 'practice'; }

function parsePracticeDay(search) {
  let raw = null;
  try { raw = new URLSearchParams(search).get('day'); } catch { raw = null; }
  if (raw == null) return null;
  const s = raw.trim();
  if (!/^\d{1,5}$/.test(s)) return null;
  const n = Number(s);
  return n >= 1 ? n : null;
}

// Practice replays only puzzles that already came out, and never today's
// content (content loops every 30 days), so it can't spoil a daily round.
function practiceAllowed(n, todayNumber) {
  return n < todayNumber && contentDay(n) !== contentDay(todayNumber);
}

// Header pill: the puzzle number during a daily round, empty on Home (the
// title already says it) and in practice (the banner says it).
function setHeaderTag(show) {
  headerTag.textContent = show && !isPractice() ? `#${game.puzzleNumber}` : '';
}

// Typo tolerance never stretches an input that is itself an answer somewhere
// in the game into a different answer. Loaded in the background; matching
// works without it until it arrives.
let realWords = null;
let realWordsLoading = false;
function startWordList() {
  if (realWords || realWordsLoading) return;
  realWordsLoading = true;
  loadWordList()
    .then((set) => { realWords = set; })
    .catch((err) => { console.warn('Word list unavailable; typo matching runs without it.', err); })
    .finally(() => { realWordsLoading = false; });
}

function roundLabel() {
  return isPractice() ? `Practice day ${game.contentDayNum}` : `Drilldown #${game.puzzleNumber}`;
}

function holesFor(results, count = results.length) {
  const holes = new Array(PROMPTS_PER_DAY).fill(null);
  for (let i = 0; i < Math.min(count, PROMPTS_PER_DAY); i++) {
    if (results[i]) holes[i] = tierOf(results[i].tier);
  }
  return holes;
}

function tooth(opts) {
  try { return toothSVG(opts); } catch (err) { console.error('toothSVG failed', err); return ''; }
}
// Moods with generated art in assets/art/; anything else falls back to the SVG mascot.
const ART_MOODS = new Set(['happy', 'wow', 'ouch', 'cheer', 'sleepy']);
function mascot(mood) {
  if (ART_MOODS.has(mood)) {
    return `<img src="assets/art/mascot-${mood}.png" alt="" width="768" height="768" decoding="async">`;
  }
  try { return mascotSVG(mood); } catch (err) { console.error('mascotSVG failed', err); return ''; }
}

function getStoredRound(key) {
  try {
    if (typeof storage.getRound === 'function') return storage.getRound(key);
    const state = storage.load();
    return state && state.rounds ? state.rounds[key] ?? null : null;
  } catch {
    return null;
  }
}

function usablePrompts(day) {
  const list = Array.isArray(day?.prompts) ? day.prompts : [];
  return list
    .filter((p) => p && typeof p.prompt === 'string' && Array.isArray(p.answers) && p.answers.length)
    .slice(0, PROMPTS_PER_DAY);
}

function cleanAttempts(list) {
  return (Array.isArray(list) ? list : [])
    .filter((a) => typeof a === 'string' && a.trim())
    .slice(0, 20)
    .map((a) => a.slice(0, 60));
}

// Stored results, trusted only as far as their shape. Stops at the first gap.
function cleanResults(list) {
  const out = [];
  for (const r of Array.isArray(list) ? list.slice(0, PROMPTS_PER_DAY) : []) {
    if (!r || typeof r !== 'object') break;
    const tier = tierOf(r.tier);
    out.push({
      promptId: r.promptId ?? null,
      input: String(r.input ?? ''),
      answerText: typeof r.answerText === 'string' ? r.answerText : null,
      tier,
      points: TIERS[tier].points,
      timedOut: !!r.timedOut,
      ...(cleanAttempts(r.attempts).length ? { attempts: cleanAttempts(r.attempts) } : {}),
      ...(r.source === 'live' ? { source: 'live' } : {}),
    });
  }
  return out;
}

// ---------------------------------------------------------------------------
// Daily round in progress. Saved after every prompt (and the typed draft while
// a prompt is open) under `inProgress` in the engine's state, so a reload,
// closed tab or discarded mobile tab resumes the round instead of replaying it:
//   { dateKey, puzzleNumber, results: [result…], current: { k, deadline, draft } | null }
// `deadline` is wall-clock ms, so the prompt timer keeps running while away.
// Practice rounds are never saved.

function loadState() {
  try { return storage.load(); } catch { return null; }
}

function getProgress(key) {
  const p = loadState()?.inProgress;
  return p && typeof p === 'object' && p.dateKey === key && Array.isArray(p.results) ? p : null;
}

function saveProgress(mutate) {
  if (isPractice()) return;
  try {
    const state = storage.load();
    const prev = state.inProgress;
    const cur = prev && typeof prev === 'object' && prev.dateKey === game.dayKey && Array.isArray(prev.results)
      ? prev
      : { dateKey: game.dayKey, puzzleNumber: game.puzzleNumber, results: [], current: null };
    mutate(cur);
    state.inProgress = cur;
    storage.save(state);
  } catch (err) {
    console.error('Could not save progress', err);
  }
}

function clearProgress() {
  try {
    const state = storage.load();
    if (state && 'inProgress' in state) {
      delete state.inProgress;
      storage.save(state);
    }
  } catch { /* nothing to clear */ }
}

// A round left unfinished on an earlier day counts as played: prompts never
// answered ran out of time blank (Missed), as they would have on screen.
function finalizeStaleProgress(todayKey) {
  const state = loadState();
  const p = state?.inProgress;
  if (!p || typeof p !== 'object' || p.dateKey === todayKey) return;
  const key = String(p.dateKey);
  if (/^\d{4}-\d{2}-\d{2}$/.test(key) && key < todayKey && !state.rounds?.[key]) {
    const done = cleanResults(p.results);
    const results = [];
    for (let i = 0; i < PROMPTS_PER_DAY; i++) {
      results.push(done[i] || { promptId: null, input: '', answerText: null, tier: 0, points: 0 });
    }
    const n = Number(p.puzzleNumber);
    try {
      storage.recordRound(key, Number.isFinite(n) && n > 0 ? n : dayNumber(key), results);
    } catch (err) {
      console.error('Could not record an unfinished round', err);
    }
  }
  clearProgress();
}

// Another tab may have moved today's round on. Storage wins: show what it
// holds instead of letting two tabs play (and share) different rounds.
// `k` is the prompt this tab is about to answer (-1 = about to start).
function takeOverFromStorage(k) {
  if (isPractice()) return false;
  const rec = getStoredRound(game.dayKey);
  if (rec && Array.isArray(rec.results)) {
    game.results = cleanResults(rec.results);
    renderResults({ fresh: false });
    return true;
  }
  const prog = getProgress(game.dayKey);
  if (prog && (k < 0 || prog.results.length > k)) {
    resumeRound(prog);
    return true;
  }
  return false;
}

function resumeRound(prog) {
  game.results = cleanResults(prog.results);
  const k = game.results.length;
  if (k >= game.prompts.length) { finishRound(); return; }
  const cur = prog.current;
  if (cur && typeof cur === 'object' && Number(cur.k) === k) { renderPrompt(k, { resume: cur }); return; }
  if (k > 0) { renderReveal(k - 1, { timedOut: game.results[k - 1].timedOut }); return; }
  renderHome();
}

// ---------------------------------------------------------------------------
// Boot

function reboot() {
  boot().catch((err) => {
    console.error(err);
    renderError();
  });
}

async function boot() {
  const now = new Date();
  const todayKey = dateKey(now);
  const practiceDay = parsePracticeDay(location.search);
  game.dayKey = todayKey;
  game.results = [];
  game.prompts = [];
  game.mode = practiceDay ? 'practice' : 'daily';
  practiceBanner.hidden = !practiceDay;
  setHeaderTag(false);

  // Before launch there is no puzzle yet (and nothing earlier to practice).
  if (todayKey < LAUNCH_DATE) {
    practiceLabel.textContent = 'Practice';
    renderLocked('prelaunch');
    return;
  }

  const todayNumber = dayNumber(now);
  if (practiceDay) {
    practiceLabel.textContent = 'Practice';
    if (!practiceAllowed(practiceDay, todayNumber)) {
      renderLocked('practice', { requested: practiceDay, todayNumber });
      return;
    }
    game.contentDayNum = contentDay(practiceDay);
    game.puzzleNumber = game.contentDayNum;
    practiceLabel.textContent = `Practice: day ${game.contentDayNum}`;
  } else {
    game.puzzleNumber = todayNumber;
    game.contentDayNum = contentDay(game.puzzleNumber);
    finalizeStaleProgress(todayKey);
  }

  const record = isPractice() ? null : getStoredRound(game.dayKey);

  let day = null;
  let loadError = null;
  try {
    day = await loadDay(game.contentDayNum);
    game.prompts = usablePrompts(day);
    if (!game.prompts.length) throw new Error(`Day ${game.contentDayNum} has no playable prompts`);
  } catch (err) {
    loadError = err;
    game.prompts = [];
  }

  if (record && Array.isArray(record.results)) {
    // Finished today already: straight to Results (prompt text if the file loaded).
    if (Number.isFinite(Number(record.puzzleNumber)) && Number(record.puzzleNumber) > 0) {
      game.puzzleNumber = Number(record.puzzleNumber);
    }
    game.results = cleanResults(record.results);
    clearProgress();
    renderResults({ fresh: false });
    return;
  }
  if (loadError) {
    console.error(loadError);
    renderError();
    return;
  }
  startWordList();
  // Started today already (reload, closed tab, discarded mobile tab): resume.
  const prog = isPractice() ? null : getProgress(game.dayKey);
  if (prog) {
    resumeRound(prog);
    return;
  }
  renderHome();
}

// Back on a tab that sat open: a new day, or today finished in another tab.
function onTabVisible() {
  if (document.visibilityState !== 'visible' || isPractice()) return;
  if (!['home', 'results', 'locked'].includes(currentScreen)) return;
  if (dateKey(new Date()) !== game.dayKey) {
    if (currentScreen !== 'results') reboot();
    return;
  }
  if (currentScreen === 'home') takeOverFromStorage(Number.MAX_SAFE_INTEGER);
}
document.addEventListener('visibilitychange', onTabVisible);

// Save the open prompt's draft when the page is hidden or unloaded.
const flushNow = () => { try { if (flushDraft) flushDraft(); } catch { /* best effort */ } };
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') flushNow(); });
window.addEventListener('pagehide', flushNow);

// ---------------------------------------------------------------------------
// Home

function renderHome() {
  game.results = [];
  const legendRows = [];
  for (let t = 1; t < TIERS.length; t++) {
    const tier = TIERS[t];
    legendRows.push(h('li', { class: `core__layer ${tierClass(t)}` },
      h('span', { class: 'core__name' },
        t === NERVE ? h('span', { svg: ICONS.bolt, class: 'bolt-wrap', 'aria-hidden': 'true' }) : null,
        h('span', { text: tier.name }),
        h('span', { class: 'core__depth', text: DEPTH_NOTES[t] })),
      h('span', { class: 'core__pts', text: `${tier.points}` }, h('span', { class: 'sr-only', text: ' points' }))));
  }

  const start = h('button', { class: 'btn btn--big btn--block', type: 'button' },
    h('span', { svg: ICONS.drill, 'aria-hidden': 'true', class: 'btn-icon' }),
    isPractice() ? 'Start practice' : 'Start drilling');

  const screen = h('section', { class: 'screen screen--home', 'aria-labelledby': 'home-title' },
    h('div', { class: 'home-hero' },
      h('div', { class: 'mascot-wrap', svg: mascot('happy'), 'aria-hidden': 'true' }),
      h('div', null,
        h('h1', { class: 'home-title', id: 'home-title' },
          isPractice()
            ? ['Practice ', h('span', { class: 'home-title__num', text: `day ${game.contentDayNum}` })]
            : ['Drilldown ', h('span', { class: 'home-title__num', text: `#${game.puzzleNumber}` })]),
        h('p', { class: 'home-date', text: isPractice() ? 'Replay an earlier set.' : formatDate(game.dayKey) }))),
    h('p', { class: 'home-rules' },
      h('strong', { text: `${PROMPTS_PER_DAY} prompts, ${SECONDS_PER_PROMPT} seconds each.` }),
      ' Name anything that fits, and ',
      h('em', { text: 'the rarer your answer, the deeper the drill goes.' })),
    h('section', { class: 'card legend', 'aria-labelledby': 'legend-title' },
      h('div', { class: 'legend__head' },
        h('h2', { id: 'legend-title', text: 'How deep can you go?' }),
        h('span', { class: 'eyebrow', text: 'points' })),
      h('ol', { class: 'core' }, legendRows),
      h('p', { class: 'legend__missed' },
        h('span', { text: `${TIERS[0].name}: blank, or not in our chart` }),
        h('span', { class: 'core__pts', text: '0' }))),
    h('div', { class: 'home-start' },
      start,
      h('p', { class: 'home-start__note', text: 'Type an answer and press Enter. Small typos are forgiven.' })));

  start.addEventListener('click', () => {
    if (!isPractice()) {
      // A Home tab left open overnight must not start yesterday's puzzle.
      if (dateKey(new Date()) !== game.dayKey) { reboot(); return; }
      if (takeOverFromStorage(-1)) return;
    }
    game.results = [];
    renderPrompt(0);
  });
  setHeaderTag(false);
  mount(screen, null, 'home');
}

// ---------------------------------------------------------------------------
// Prompt

function progressTop(k, { revealed = false } = {}) {
  const pips = [];
  for (let i = 0; i < PROMPTS_PER_DAY; i++) {
    const done = i < k || (revealed && i === k);
    const r = game.results[i];
    let cls = 'pip';
    if (done && r) cls += ` pip--done ${tierClass(r.tier)}`;
    else if (i === k) cls += ' pip--now';
    pips.push(h('li', { class: cls }));
  }
  return h('div', { class: 'round-top' },
    h('div', null,
      h('p', { class: 'round-top__count' }, `Prompt ${k + 1} `, h('span', { text: `/ ${PROMPTS_PER_DAY}` })),
      h('ol', { class: 'pips', 'aria-hidden': 'true' }, pips)),
    revealed ? null : h('div', { class: 'mini-tooth', 'aria-hidden': 'true', svg: tooth({ holes: holesFor(game.results, k), active: k, size: 'small' }) }));
}

function matchOf(k, raw) {
  return matchAnswer(raw, game.prompts[k], realWords ? { realWords } : undefined);
}

// `extra`: { attempts: rejected texts, live: { text, tier } from a live lookup }
function matchResult(k, raw, timedOut, extra = {}) {
  const prompt = game.prompts[k];
  const m = extra.live ? null : matchOf(k, raw);
  const tier = extra.live ? tierOf(extra.live.tier) : tierOf(m?.tier);
  const attempts = cleanAttempts(extra.attempts);
  return {
    promptId: prompt.id ?? `p${k + 1}`,
    input: String(raw ?? '').trim(),
    answerText: extra.live ? String(extra.live.text) : m?.answer && typeof m.answer.text === 'string' ? m.answer.text : null,
    tier,
    points: TIERS[tier].points,
    timedOut: !!timedOut,
    ...(attempts.length ? { attempts } : {}),
    ...(extra.live ? { source: 'live' } : {}),
  };
}

// Lock in prompt k's answer, save the daily round so far, show the reveal.
function commitAnswer(k, raw, timedOut, extra) {
  if (takeOverFromStorage(k)) return;
  game.results[k] = matchResult(k, raw, timedOut, extra);
  game.results.length = k + 1;
  saveProgress((cur) => {
    cur.results = game.results.slice();
    cur.current = null;
  });
  if (timedOut) announce("Time's up.", true);
  renderReveal(k, { timedOut });
}

function renderPrompt(k, { resume = null } = {}) {
  const prompt = game.prompts[k];
  if (!prompt) { finishRound(); return; }

  // The clock is wall-clock time, saved with the round, so reloading neither
  // resets it nor pauses it. A prompt whose time ran out while away is drilled
  // with whatever draft was saved.
  const nowMs = Date.now();
  let deadlineAt = resume && Number.isFinite(Number(resume.deadline)) ? Number(resume.deadline) : nowMs + TIMER_MS;
  deadlineAt = Math.min(deadlineAt, nowMs + TIMER_MS);
  const draft = resume && typeof resume.draft === 'string' ? resume.draft.slice(0, 60) : '';
  const attempts = cleanAttempts(resume?.attempts); // rejected tries so far (not scored)
  if (deadlineAt <= nowMs) { commitAnswer(k, draft, true, { attempts }); return; }
  if (!resume) saveProgress((cur) => { cur.current = { k, deadline: deadlineAt, draft: '' }; });

  const titleId = `prompt-title-${k}`;
  const hintId = `prompt-hint-${k}`;
  const category = prompt.category === 'general' ? 'general' : 'clinical';
  const hintText = `You have ${SECONDS_PER_PROMPT} seconds. When time runs out, whatever you typed gets drilled.`;

  const input = h('input', {
    class: 'answer-input',
    type: 'text',
    name: 'answer',
    autocomplete: 'off',
    autocapitalize: 'off',
    autocorrect: 'off',
    spellcheck: 'false',
    enterkeyhint: 'go',
    maxlength: '60',
    placeholder: 'Type your answer',
    'aria-labelledby': titleId,
    'aria-describedby': hintId,
  });
  input.value = draft;
  const drillBtn = h('button', { class: 'btn btn--block', type: 'submit' },
    h('span', { svg: ICONS.drill, 'aria-hidden': 'true', class: 'btn-icon' }), 'Drill');
  const form = h('form', { class: 'answer-form', autocomplete: 'off', novalidate: true }, input, drillBtn);
  const hint = h('p', { class: 'answer-hint', id: hintId, text: hintText });
  // Retry area: message, "Did you mean" chips, struck-through rejected tries.
  // Not a live region itself; rejections are announced through #live-assertive.
  const retryMsg = h('p', { class: 'retry__msg' });
  const chipRow = h('div', { class: 'retry__chips', role: 'group', 'aria-label': 'Did you mean' });
  const triedList = h('ul', { class: 'retry__tried', 'aria-label': 'Answers we could not find' });
  const retry = h('div', { class: 'retry', hidden: true }, retryMsg, chipRow, triedList);

  const secs = h('span', { class: 'timer__secs', text: String(SECONDS_PER_PROMPT) });
  const timer = h('div', { class: 'timer', 'aria-hidden': 'true' },
    h('div', { class: 'timer__track' }, h('div', { class: 'timer__fill' })),
    secs);

  const screen = h('section', { class: 'screen screen--prompt', 'aria-labelledby': titleId },
    progressTop(k),
    h('div', { class: 'card prompt-card' },
      h('div', { class: 'prompt-card__meta' },
        h('span', { class: `cat-tag cat-tag--${category}`, text: category === 'general' ? 'General' : 'Clinical' })),
      h('h1', { class: 'prompt-text', id: titleId, text: prompt.prompt }),
      timer,
      form,
      retry,
      hint));

  setHeaderTag(true);
  const shownAt = mount(screen, input, 'prompt');
  const deadline = shownAt + (deadlineAt - Date.now());
  let locked = false;
  let busy = false;     // a live lookup is in flight
  let expired = false;  // the clock ran out while that lookup was in flight
  let warned10 = false;
  let warned5 = false;
  const tried = attempts.slice();
  const triedKeys = new Set(tried.map((t) => normalize(t)));

  // Enter on an empty box does nothing (one stray Enter must not cost a
  // prompt). The timeout still drills a blank as Missed.
  function nudge() {
    hint.textContent = 'Type an answer first. If time runs out with nothing typed, it counts as Missed.';
    hint.classList.add('is-nudge');
    announce('Type an answer first.');
    try { input.focus({ preventScroll: true }); } catch { input.focus(); }
  }

  function lock(raw, timedOut, extra) {
    locked = true;
    clearTimers();
    input.readOnly = true;
    drillBtn.disabled = true;
    for (const b of chipRow.querySelectorAll('button')) b.disabled = true;
    commitAnswer(k, raw, timedOut, { ...extra, attempts: tried });
  }

  function setBusy(on) {
    busy = on;
    drillBtn.disabled = on;
    input.readOnly = on;
    form.classList.toggle('is-checking', on);
    for (const b of chipRow.querySelectorAll('button')) b.disabled = on;
    if (on) {
      retry.hidden = false;
      retryMsg.textContent = 'Checking…';
      retryMsg.className = 'retry__msg is-checking';
      announce('Checking.');
    }
  }

  function renderTried() {
    triedList.replaceChildren(...tried.map((t) => h('li', null, h('s', { text: t }))));
  }

  function reject(raw) {
    const text = raw.trim();
    const key = normalize(text);
    if (text && !triedKeys.has(key)) {
      triedKeys.add(key);
      tried.push(text);
      saveProgress((cur) => { if (cur.current && Number(cur.current.k) === k) cur.current.attempts = tried.slice(); });
    }
    let picks = [];
    try { picks = suggest(text, prompt, 3) || []; } catch (err) { console.error(err); }
    retry.hidden = false;
    retryMsg.className = 'retry__msg';
    retryMsg.textContent = 'Not in our chart. Try another.';
    chipRow.replaceChildren(...(picks.length ? [h('span', { class: 'retry__lead', text: 'Did you mean' })] : []),
      ...picks.map((p) => h('button', {
        class: 'suggest-chip', type: 'button', onclick: () => submitText(p.text),
      }, p.text)));
    renderTried();
    announce(`Not in our chart. Try another.${picks.length ? ' Did you mean ' + picks.map((p) => p.text).join(', or ') + '?' : ''}`, true);
    input.readOnly = false;
    form.classList.remove('is-shaking');
    void form.offsetWidth; // restart the shake
    form.classList.add('is-shaking');
    try { input.focus({ preventScroll: true }); input.select(); } catch { /* ignore */ }
    try { retry.scrollIntoView({ block: 'nearest' }); } catch { /* ignore */ }
  }

  // Ask the live lookup (if the prompt allows it), but never wait past LIVE_WAIT_MS.
  async function lookLive(raw) {
    if (!prompt.live) return null;
    let timer;
    try {
      const hit = await Promise.race([
        Promise.resolve().then(() => liveLookup(raw, prompt)),
        new Promise((resolve) => { timer = setTimeout(() => resolve(null), LIVE_WAIT_MS); }),
      ]);
      const t = Number(hit?.tier);
      return hit && typeof hit.text === 'string' && hit.text && Number.isInteger(t) && t >= 1 && t < TIERS.length
        ? { text: hit.text, tier: t } : null;
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  async function submitText(text, timedOut = false) {
    if (locked || busy) return;
    const raw = String(text ?? '');
    if (!timedOut) {
      if (performance.now() - shownAt < ACCIDENTAL_MS) return;
      if (!raw.trim()) { nudge(); return; }
      input.value = raw;
    }
    // 1. The chart (with typo tolerance).
    if (matchOf(k, raw).answer || !raw.trim()) { lock(raw, timedOut, {}); return; }
    // 2. Live fallback, then 3. retry or (out of time) Missed.
    const token = screenToken;
    const repeat = triedKeys.has(normalize(raw)) && !timedOut;
    let live = null;
    if (prompt.live && !repeat) {
      setBusy(true);
      live = await lookLive(raw);
      if (token !== screenToken || locked) return;
      setBusy(false);
    }
    if (live) { lock(raw, timedOut || expired, { live }); return; }
    if (timedOut || expired) { lock(raw, true, {}); return; }
    reject(raw);
  }

  function submit(timedOut) { return submitText(input.value, timedOut); }

  function tick() {
    if (locked) return;
    const left = deadline - performance.now();
    const s = Math.max(0, Math.ceil(left / 1000));
    timer.style.setProperty('--left', String(Math.max(0, Math.min(1, left / TIMER_MS))));
    secs.textContent = String(s);
    if (s <= 10 && !warned10) {
      warned10 = true;
      timer.classList.add('is-low');
      announce(`${Math.max(s, 1)} seconds left`, true);
    }
    if (s <= 5 && !warned5) {
      warned5 = true;
      timer.classList.add('is-critical');
      announce(`${Math.max(s, 1)} seconds left`, true);
    }
    if (left <= 0) {
      if (busy) expired = true; // the lookup in flight finishes the prompt
      else submit(true);
    }
  }

  // Keep the typed draft with the saved round (debounced, and on page hide).
  const saveDraft = () => {
    if (locked || isPractice()) return;
    const value = String(input.value ?? '').slice(0, 60);
    saveProgress((cur) => {
      if (cur.current && Number(cur.current.k) === k) { cur.current.draft = value; cur.current.attempts = tried.slice(); }
    });
  };
  let draftTimer = null;
  input.addEventListener('input', () => {
    form.classList.remove('is-shaking');
    if (hint.classList.contains('is-nudge') && input.value.trim()) {
      hint.classList.remove('is-nudge');
      hint.textContent = hintText;
    }
    if (isPractice()) return;
    if (draftTimer) clearTimeout(draftTimer);
    draftTimer = later(saveDraft, DRAFT_SAVE_MS);
  });
  flushDraft = saveDraft;
  if (tried.length) { retry.hidden = false; retryMsg.textContent = 'Not in our chart. Try another.'; renderTried(); }

  form.addEventListener('submit', (e) => { e.preventDefault(); submit(false); });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && (e.repeat || e.isComposing)) e.preventDefault();
  });
  every(tick, 100);
  tick();
}

// ---------------------------------------------------------------------------
// Reveal

function sameAnswer(input, answerText) {
  try { return normalize(input) === normalize(answerText); } catch { return false; }
}

function answerLine(result, timedOut) {
  const said = result.input;
  if (!said) {
    return h('p', { class: 'reveal-answer' },
      h('span', { class: 'muted', text: timedOut ? 'Time ran out before you typed anything.' : 'No answer entered.' }));
  }
  const kids = [];
  if (timedOut) kids.push("Time's up. We drilled what you had: ");
  else kids.push('You said ');
  kids.push(h('q', { text: said }));
  if (!result.answerText) {
    kids.push(h('span', { class: 'muted', text: ", which isn't in our answer chart." }));
  } else if (result.source === 'live') {
    kids.push(', found by a live lookup: ', h('q', { text: result.answerText }), '.');
  } else if (!sameAnswer(said, result.answerText)) {
    kids.push(', counted as ', h('q', { text: result.answerText }), '.');
  } else {
    kids.push('.');
  }
  const tries = cleanAttempts(result.attempts).filter((t) => !sameAnswer(t, said));
  if (tries.length) {
    kids.push(h('span', { class: 'reveal-tries' }, ' Not in our chart: ',
      tries.map((t, i) => [i ? ', ' : '', h('s', { text: t })])));
  }
  return h('p', { class: 'reveal-answer' }, kids);
}

function barRow(item, i, maxPm, { isYou = false, rank = i + 1 } = {}) {
  const tier = tierOf(item.tier);
  const w = maxPm > 0 ? Math.max(0.03, Math.min(1, item.perMille / maxPm)) : 0.03;
  return h('li', { class: `bar-row ${tierClass(tier)}${isYou ? ' bar-row--you' : ''}`, vars: { '--w': w.toFixed(4), '--i': i } },
    h('span', { class: 'bar-row__rank', text: String(rank) }),
    h('span', { class: 'bar-row__label' },
      h('span', { class: 'bar-row__text' },
        item.text,
        isYou ? h('span', { class: 'you-tag', text: 'you' }) : null),
      h('span', { class: 'bar-row__tier', text: TIERS[tier].name })),
    h('span', { class: 'bar-row__track', 'aria-hidden': 'true' }, h('span', { class: 'bar-row__fill' })));
}

// ---------------------------------------------------------------------------
// "See all N answers" dialog. Grouped by layer, searchable, and lazy: each
// group paints 100 rows and adds more on request, so thousands stay fast.

const GROUP_PAGE = 100;
let answersDialog = null;

function seeAllButton(prompt, result, label = null) {
  let n = 0;
  try { n = answerCount(prompt); } catch { n = 0; }
  if (!n) return null;
  const btn = h('button', { class: 'see-all', type: 'button' }, label || `See all ${n.toLocaleString()} answers`);
  btn.addEventListener('click', () => openAnswersDialog(prompt, result, btn));
  return btn;
}

function closeAnswersDialog() {
  if (answersDialog) answersDialog.close();
}

function openAnswersDialog(prompt, result, opener) {
  if (answersDialog) return;
  let all = [];
  try { all = allAnswers(prompt) || []; } catch (err) { console.error(err); }
  if (!all.length) return;
  const mine = result && result.answerText ? result.answerText : null;
  const rows = all.map((a) => ({ ...a, hay: normalize(a.text) + ' ' + a.text.toLowerCase() }));

  const titleId = 'answers-title';
  const search = h('input', {
    class: 'answer-input answers-search', type: 'search', placeholder: 'Search answers', autocomplete: 'off',
    autocapitalize: 'off', spellcheck: 'false', 'aria-label': `Search the ${all.length} answers`,
  });
  const summary = h('p', { class: 'answers-summary', role: 'status' });
  const body = h('div', { class: 'answers-body' });
  const closeBtn = h('button', { class: 'answers-close', type: 'button', 'aria-label': 'Close' }, '×');
  const dlg = h('dialog', { class: 'answers-dialog', 'aria-labelledby': titleId },
    h('div', { class: 'answers-head' },
      h('div', { class: 'answers-head__text' },
        h('h2', { class: 'section-title', id: titleId, text: `All ${all.length.toLocaleString()} answers` }),
        h('p', { class: 'section-note', text: prompt.prompt })),
      closeBtn),
    search, summary, body);

  const limits = new Map(); // tier -> rows shown
  let query = '';

  function groupRow(a) {
    const isYou = mine !== null && a.text === mine;
    return h('li', { class: `answers-row${isYou ? ' answers-row--you' : ''}`, ...(isYou ? { 'data-you': '1' } : {}) },
      h('span', { class: 'answers-row__text' }, a.text, isYou ? h('span', { class: 'you-tag', text: 'you' }) : null),
      h('span', { class: 'answers-row__count', title: 'Estimated answers out of about 1000 players' },
        String(a.count), h('span', { class: 'sr-only', text: ' estimated' })));
  }

  function paint(focusMoreTier = null) {
    const matches = query ? rows.filter((r) => r.hay.includes(query)) : rows;
    const byTier = new Map();
    for (const r of matches) {
      if (!byTier.has(r.tier)) byTier.set(r.tier, []);
      byTier.get(r.tier).push(r);
    }
    summary.textContent = query
      ? `${matches.length.toLocaleString()} of ${all.length.toLocaleString()} answers match`
      : 'Estimated counts out of about 1000 players. Most common first.';
    const groups = [];
    for (let t = 1; t < TIERS.length; t++) {
      const list = byTier.get(t) || [];
      if (!list.length) continue;
      const shown = Math.min(list.length, limits.get(t) || GROUP_PAGE);
      const items = list.slice(0, shown).map(groupRow);
      // Keep the player's own answer visible even when it sits past the cut.
      if (!query && mine !== null && shown < list.length) {
        const idx = list.findIndex((a) => a.text === mine);
        if (idx >= shown) items.push(h('li', { class: 'answers-gap', 'aria-hidden': 'true', text: '· · ·' }), groupRow(list[idx]));
      }
      const more = list.length - shown;
      const moreBtn = more > 0
        ? h('button', { class: 'text-link answers-more', type: 'button', 'data-tier': t, onclick: () => {
          limits.set(t, shown + GROUP_PAGE);
          paint(t);
        } }, `Show more (${more.toLocaleString()} left)`)
        : null;
      groups.push(h('section', { class: `answers-group ${tierClass(t)}`, 'aria-labelledby': `ag-${t}` },
        h('h3', { class: 'answers-group__title', id: `ag-${t}` },
          h('span', { class: 'answers-group__dot', 'aria-hidden': 'true' }),
          TIERS[t].name, h('small', { text: ` ${list.length.toLocaleString()}` })),
        h('ol', { class: 'answers-list' }, items),
        moreBtn));
    }
    if (!groups.length) groups.push(h('p', { class: 'answers-empty', text: 'Nothing in our chart matches that.' }));
    body.replaceChildren(...groups);
    if (focusMoreTier !== null) {
      const sel = body.querySelector(`.answers-more[data-tier="${focusMoreTier}"]`) || body.querySelector('.answers-more');
      if (sel) sel.focus({ preventScroll: true });
    }
  }

  let searchTimer = null;
  search.addEventListener('input', () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
      query = normalize(search.value) || search.value.trim().toLowerCase();
      if (!search.value.trim()) query = '';
      paint();
    }, 80);
  });

  function onKey(e) {
    if (e.key !== 'Tab') return;
    const f = [...dlg.querySelectorAll('button, input, [href], [tabindex]:not([tabindex="-1"])')].filter((el) => !el.disabled && el.offsetParent !== null);
    if (!f.length) return;
    const first = f[0], last = f[f.length - 1];
    if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
  }
  dlg.addEventListener('keydown', onKey);
  dlg.addEventListener('click', (e) => { if (e.target === dlg) dlg.close(); }); // backdrop
  closeBtn.addEventListener('click', () => dlg.close());
  dlg.addEventListener('close', () => {
    clearTimeout(searchTimer);
    document.documentElement.classList.remove('has-dialog');
    dlg.remove();
    answersDialog = null;
    if (opener && opener.isConnected) { try { opener.focus({ preventScroll: true }); } catch { opener.focus(); } }
  });

  paint();
  document.body.append(dlg);
  answersDialog = dlg;
  document.documentElement.classList.add('has-dialog');
  if (typeof dlg.showModal === 'function') dlg.showModal(); else dlg.setAttribute('open', '');
  if (typeof dlg.showModal !== 'function') {
    dlg.addEventListener('keydown', (e) => { if (e.key === 'Escape') dlg.dispatchEvent(new Event('close')); });
  }
  const you = body.querySelector('[data-you]');
  if (you) you.scrollIntoView({ block: 'center' });
  closeBtn.focus({ preventScroll: true });
}

function popularityBars(prompt, result) {
  let top = [];
  let all = [];
  try {
    top = topAnswers(prompt, 8) || [];
    all = topAnswers(prompt, 100000) || top;
  } catch (err) {
    console.error(err);
  }
  if (!top.length) return null;
  const maxPm = Math.max(...top.map((a) => Number(a.perMille) || 0), 0);
  const rows = top.map((a, i) => barRow(a, i, maxPm, { isYou: !!result.answerText && a.text === result.answerText }));

  if (result.answerText && !top.some((a) => a.text === result.answerText)) {
    const idx = all.findIndex((a) => a.text === result.answerText);
    if (idx !== -1) {
      rows.push(h('li', { class: 'bars__gap', 'aria-hidden': 'true', text: '· · ·' }));
      rows.push(barRow(all[idx], top.length, maxPm, { isYou: true, rank: idx + 1 }));
    }
  }

  return h('section', { class: 'card card--flat', 'aria-labelledby': 'bars-title' },
    h('h2', { class: 'section-title', id: 'bars-title', text: 'How common each answer is' }),
    h('p', { class: 'section-note', text: 'Estimated from our answer chart, not live player data. Longer bar = more common.' }),
    h('ol', { class: 'bars' }, rows),
    seeAllButton(prompt, result));
}

function deepCuts(prompt, result) {
  let picks = [];
  try {
    picks = nerveExamples(prompt, 3, result.answerText ? [result.answerText] : []) || [];
  } catch (err) {
    console.error(err);
  }
  const texts = picks.map((p) => (typeof p === 'string' ? p : p?.text)).filter((t) => typeof t === 'string' && t);
  if (!texts.length) return null;
  return h('section', { class: 'card card--flat', 'aria-labelledby': 'cuts-title' },
    h('h2', { class: 'section-title', id: 'cuts-title', text: 'Deep cuts' }),
    h('p', { class: 'section-note', text: 'Nerve-level answers you could have said:' }),
    h('ul', { class: 'deep-cuts' },
      texts.map((t) => h('li', { class: 'deep-cut' }, h('span', { svg: ICONS.bolt, 'aria-hidden': 'true', class: 'bolt-wrap' }), t))));
}

function renderReveal(k, { timedOut = false } = {}) {
  const prompt = game.prompts[k];
  const result = game.results[k];
  const tier = tierOf(result.tier);
  const isNerve = tier === NERVE;
  const isLast = k >= game.prompts.length - 1;
  const mood = isNerve ? 'ouch' : tier >= 4 ? 'wow' : tier >= 1 ? 'happy' : null;

  const toothBox = h('div', { class: 'reveal-tooth', 'aria-hidden': 'true' });
  toothBox.innerHTML = tooth({ holes: holesFor(game.results, k + 1), active: k, zap: isNerve, size: 'small' });
  if (isNerve) toothBox.append(h('div', { class: 'zap-flash' }));

  const next = h('button', { class: 'btn btn--big btn--block btn--mint reveal-next', type: 'button' },
    isLast ? 'See my tooth' : 'Next prompt');

  const line = answerLine(result, timedOut);
  const titleId = `reveal-title-${k}`;
  const screen = h('section', { class: 'screen screen--reveal', 'aria-labelledby': titleId },
    progressTop(k, { revealed: true }),
    h('div', { class: `card reveal-hero${isNerve ? ' is-ouch card--gum' : ''}` },
      toothBox,
      h('div', { class: 'reveal-hero__text' },
        h('p', { class: 'reveal-prompt', text: prompt.prompt }),
        h('h1', { class: 'tier-name', id: titleId, text: TIERS[tier].name }),
        h('div', { class: 'reveal-hero__score' },
          h('p', { class: `tier-points ${tierClass(tier)}` },
            tier ? `+${TIERS[tier].points}` : '0', h('small', { text: ' pts' })),
          // The mascot sits beside the points, clear of the drilled tooth.
          mood ? h('div', { class: 'mascot-wrap reveal-mascot', 'aria-hidden': 'true', svg: mascot(mood) }) : null)),
      line),
    popularityBars(prompt, result),
    deepCuts(prompt, result),
    next);

  setHeaderTag(true);
  const shownAt = mount(screen, null, 'reveal');
  // Keyboard: a held Enter (auto-repeat) or a press during the drill-in can't
  // skip the reveal; a fresh press after it works. Pointer clicks only need
  // the short accidental-tap guard.
  next.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    if (e.repeat || performance.now() - shownAt < REVEAL_KEY_MS) e.preventDefault();
  });
  next.addEventListener('click', () => {
    if (performance.now() - shownAt < ACCIDENTAL_MS) return;
    if (isLast) finishRound();
    else renderPrompt(k + 1);
  });
  // Next is sticky at the bottom of the viewport, so its focus ring is visible.
  later(() => { try { next.focus({ preventScroll: true }); } catch { next.focus(); } }, REVEAL_KEY_MS);
  announce(`${TIERS[tier].name}. ${TIERS[tier].points} points.${isNerve ? ' Ouch!' : ''} ${line.textContent}`);
}

// ---------------------------------------------------------------------------
// Finish + Results

function finishRound() {
  if (!isPractice()) {
    try {
      storage.recordRound(game.dayKey, game.puzzleNumber, game.results);
    } catch (err) {
      console.error('Could not save the round', err);
    }
    // The first finished save for a day wins (e.g. another tab got there
    // first): show and share what is stored, so every view agrees.
    const rec = getStoredRound(game.dayKey);
    if (rec && Array.isArray(rec.results) && rec.results.length) game.results = cleanResults(rec.results);
    clearProgress();
  }
  renderResults({ fresh: true });
}

function practiceShareText() {
  const text = shareText(game.puzzleNumber, game.results);
  return isPractice() ? text.replace(/^Drilldown #\d+/, `Drilldown practice day ${game.contentDayNum}`) : text;
}

async function copyText(text) {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch { /* fall through to the textarea path */ }
  const active = document.activeElement;
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.setAttribute('readonly', '');
  ta.setAttribute('aria-hidden', 'true');
  ta.style.cssText = 'position:fixed;top:0;left:-9999px;opacity:0;';
  document.body.append(ta);
  let ok = false;
  try {
    ta.select();
    ta.setSelectionRange(0, text.length);
    ok = document.execCommand('copy');
  } catch {
    ok = false;
  }
  ta.remove();
  if (active && typeof active.focus === 'function') active.focus();
  return ok;
}

function countUp(el, to) {
  if (prefersReducedMotion() || to <= 0) { el.textContent = String(to); return; }
  const dur = 900;
  let start = null;
  const step = (t) => {
    if (start == null) start = t;
    const p = Math.min(1, (t - start) / dur);
    const eased = 1 - Math.pow(1 - p, 3);
    el.textContent = String(Math.round(to * eased));
    if (p < 1) frame(step);
  };
  el.textContent = '0';
  frame(step);
}

function nextMidnightMs() {
  const now = new Date();
  const next = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
  return next.getTime() - now.getTime();
}

function fmtClock(ms) {
  const total = Math.max(0, Math.floor(ms / 1000));
  const pad = (n) => String(n).padStart(2, '0');
  return `${pad(Math.floor(total / 3600))}:${pad(Math.floor((total % 3600) / 60))}:${pad(total % 60)}`;
}

function statsPanel() {
  let s;
  try { s = stats(storage.load()); } catch (err) { console.error(err); s = null; }
  if (!s) return null;
  const hist = Array.isArray(s.tierHistogram) ? s.tierHistogram : new Array(TIERS.length).fill(0);
  const maxH = Math.max(1, ...hist.map((n) => Number(n) || 0));
  const order = [...TIERS.keys()].slice(1).concat(0);
  const tile = (label, value) => h('div', { class: 'stat' }, h('dt', { text: label }), h('dd', { text: String(value ?? 0) }));

  return h('section', { class: 'card card--flat', 'aria-labelledby': 'stats-title' },
    h('h2', { class: 'section-title', id: 'stats-title', text: 'Your chart' }),
    h('p', { class: 'section-note', text: 'Daily rounds on this device.' }),
    h('dl', { class: 'stat-grid' },
      tile('Played', s.played),
      tile('Streak', s.currentStreak),
      tile('Best streak', s.maxStreak),
      tile('Best score', s.best),
      tile('Average', s.average)),
    h('h3', { class: 'hist-title', text: 'Layers reached, all time' }),
    h('ul', { class: 'hist' },
      order.map((t) => {
        const n = Number(hist[t]) || 0;
        return h('li', { class: `hist__row ${tierClass(t)}` },
          h('span', { text: TIERS[t].name }),
          h('span', { class: 'hist__track', 'aria-hidden': 'true' },
            h('span', { class: 'hist__fill', 'data-zero': n === 0 ? '' : null, vars: { '--w': (n / maxH).toFixed(4) } })),
          h('span', { class: 'hist__count', text: String(n) }));
      })),
    isPractice() ? h('p', { class: 'stats-note', text: "Practice rounds don't count toward these." }) : null);
}

// Returns the panel plus start(), which renderResults calls AFTER mount():
// mount() clears every timer of the previous screen, so a ticker created
// while the screen is still being built would be killed straight away.
function countdownPanel({
  label = isPractice() ? 'Next daily puzzle in' : 'Next puzzle in',
  untilMs = nextMidnightMs,
  ready = () => dateKey(new Date()) !== game.dayKey,
  linkText = 'Play the new puzzle',
} = {}) {
  const clock = h('p', { class: 'countdown__clock', text: fmtClock(untilMs()) });
  const panel = h('section', { class: 'card card--flat countdown', 'aria-labelledby': 'countdown-title' },
    h('h2', { class: 'eyebrow', id: 'countdown-title', text: label }),
    clock);
  let done = false;
  // True once the new puzzle is out (the clock hit zero or the date rolled over).
  const update = () => {
    if (done) return true;
    if (ready() || untilMs() <= 0) {
      done = true;
      clock.replaceWith(h('a', { class: 'btn btn--mint', href: './', text: linkText }));
      announce('A new puzzle is ready.');
      return true;
    }
    clock.textContent = fmtClock(untilMs());
    return false;
  };
  const start = () => {
    if (update()) return; // e.g. a round that crossed midnight
    const id = every(() => {
      if (update()) { clearInterval(id); timers.delete(id); }
    }, 1000);
  };
  return { panel, start };
}

// Grid tracks that put square i under the big tooth's hole i (the depth gauge
// makes the tooth's columns off-centre, so a centred row would drift).
function stripVars() {
  try {
    const fr = toothColumnFractions('large');
    const step = fr[1] - fr[0];
    return { '--strip-first': `${((fr[0] - step / 2) * 100).toFixed(3)}%`, '--strip-step': `${(step * 100).toFixed(3)}%` };
  } catch {
    return null;
  }
}

function renderResults({ fresh }) {
  const results = game.results;
  const { score, deepestTier } = scoreRound(results);
  const byId = new Map(game.prompts.map((p) => [p.id, p]));
  const holes = holesFor(results);

  const scoreNum = h('span', { class: 'score__num', 'aria-hidden': 'true', text: String(score) });
  const status = h('p', { class: 'action-status', role: 'status' });
  const copyBtn = h('button', { class: 'btn', type: 'button' }, h('span', { svg: ICONS.copy, 'aria-hidden': 'true', class: 'btn-icon' }), 'Copy result');
  const saveBtn = h('button', { class: 'btn btn--mint', type: 'button' }, h('span', { svg: ICONS.image, 'aria-hidden': 'true', class: 'btn-icon' }), 'Save image');

  const toothLabel = 'Your tooth: ' + results.map((r, i) => `${i + 1} ${TIERS[tierOf(r.tier)].name}`).join(', ');
  const countdown = countdownPanel();

  const logRows = results.map((r, i) => {
    const p = byId.get(r.promptId) || game.prompts[i];
    const t = tierOf(r.tier);
    return h('li', { class: 'log__row' },
      h('span', { class: `log__num ${tierClass(t)}`, 'aria-hidden': 'true', text: String(i + 1) }),
      h('p', { class: 'log__prompt', text: p?.prompt || `Prompt ${i + 1}` }),
      h('p', { class: 'log__pts' }, String(TIERS[t].points), h('span', { class: 'sr-only', text: ' points' })),
      h('div', { class: 'log__detail' },
        h('span', { class: 'log__answer' },
          r.input ? ['You: ', h('q', { text: r.input })] : h('span', { text: 'No answer' }),
          r.answerText && r.input && !sameAnswer(r.input, r.answerText) ? [' as ', h('q', { text: r.answerText })] : null),
        tierChip(t),
        p ? seeAllButton(p, r, 'See all answers') : null));
  });

  const titleText = isPractice() ? `Practice day ${game.contentDayNum}` : `Drilldown #${game.puzzleNumber}`;
  const screen = h('section', { class: 'screen screen--results', 'aria-labelledby': 'results-title' },
    h('header', { class: 'results-head' },
      h('div', { class: 'mascot-wrap results-mascot', 'aria-hidden': 'true', svg: mascot(score >= 350 ? 'cheer' : score < 100 ? 'sleepy' : 'happy') }),
      h('h1', { class: 'eyebrow', id: 'results-title', tabindex: '-1', text: `${titleText} · ${isPractice() ? 'not saved' : formatDate(game.dayKey)}` }),
      h('p', { class: 'score' }, scoreNum,
        h('span', { class: 'score__max', 'aria-hidden': 'true', text: `/${MAX_SCORE}` }),
        h('span', { class: 'sr-only', text: `Score: ${score} out of ${MAX_SCORE}` })),
      h('p', { class: 'deepest' }, 'Deepest layer reached', tierChip(deepestTier))),
    h('div', { class: 'card tooth-stage' },
      h('div', { class: 'big-tooth', role: 'img', 'aria-label': toothLabel, svg: tooth({ holes, size: 'large' }) }),
      h('ol', { class: 'tooth-stage__strip', 'aria-hidden': 'true', vars: stripVars() },
        results.map((r, i) => h('li', { class: tierClass(r.tier), text: String(i + 1) })))),
    h('div', null,
      h('div', { class: 'btn-row' }, copyBtn, saveBtn),
      status),
    h('section', { class: 'card card--flat', 'aria-labelledby': 'log-title' },
      h('h2', { class: 'section-title', id: 'log-title', text: 'Drill log' }),
      h('p', { class: 'section-note', text: 'Each prompt, what you said, and how deep it went.' }),
      h('ol', { class: 'log' }, logRows)),
    statsPanel(),
    countdown.panel,
    isPractice()
      ? h('p', { class: 'home-start__note' }, h('a', { href: './', text: "Play today's puzzle" }))
      : null);

  setHeaderTag(true);
  mount(screen, fresh ? screen.querySelector('#results-title') : null, 'results');
  countdown.start();
  if (fresh) countUp(scoreNum, score); else scoreNum.textContent = String(score);

  let busy = false;
  copyBtn.addEventListener('click', async () => {
    if (busy) return;
    busy = true;
    const text = practiceShareText();
    const ok = await copyText(text);
    status.classList.toggle('is-error', !ok);
    if (ok) {
      status.textContent = 'Copied. Paste it anywhere.';
    } else {
      status.replaceChildren('Copy blocked here. Select and copy this:',
        h('textarea', { class: 'answer-input', readonly: true, rows: '3', style: 'margin-top:8px;font-size:1rem', 'aria-label': 'Result text' }));
      const ta = status.querySelector('textarea');
      ta.value = text;
      ta.focus();
      ta.select();
    }
    busy = false;
  });
  saveBtn.addEventListener('click', async () => {
    if (busy) return;
    busy = true;
    saveBtn.disabled = true;
    try {
      await saveImage({ score, deepestTier, holes });
      status.classList.remove('is-error');
      status.textContent = 'Image saved.';
    } catch (err) {
      console.error(err);
      status.classList.add('is-error');
      status.textContent = "Couldn't make the image in this browser.";
    } finally {
      saveBtn.disabled = false;
      busy = false;
    }
  });
}

// ---------------------------------------------------------------------------
// Save image: tooth SVG + score drawn on a canvas, downloaded as PNG.

function cssVar(name, fallback) {
  try {
    const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
    return v || fallback;
  } catch {
    return fallback;
  }
}

// Replace var(--x[, fallback]) with the computed :root value, since an SVG
// rasterized through <img> cannot see the page's custom properties.
function resolveVars(text) {
  return text.replace(/var\(\s*(--[A-Za-z0-9_-]+)\s*(?:,\s*([^()]*(?:\([^()]*\))?[^()]*))?\)/g,
    (_, name, fb) => cssVar(name, (fb || '').trim() || 'transparent'));
}

async function svgToImage(markup, targetWidth) {
  const host = document.createElement('div');
  host.setAttribute('aria-hidden', 'true');
  host.style.cssText = 'position:fixed;left:-10000px;top:0;width:600px;pointer-events:none;';
  host.innerHTML = markup; // trusted: produced by js/tooth.js
  document.body.append(host);
  try {
    const svg = host.querySelector('svg');
    if (!svg) throw new Error('tooth SVG missing');
    // tooth.js sets all paint as attributes using var(--token, #hex), and
    // resolveVars() below swaps those for the page's computed tokens. Do NOT
    // inline computed styles here: the outline <path> in <defs> would get an
    // explicit fill:black, which every <use fill="none"> of it then inherits,
    // painting the whole tooth black in the PNG.
    const vb = svg.viewBox && svg.viewBox.baseVal;
    let vw = vb && vb.width ? vb.width : 0;
    let vh = vb && vb.height ? vb.height : 0;
    if (!vw || !vh) {
      const r = svg.getBoundingClientRect();
      vw = r.width || 300;
      vh = r.height || 300;
    }
    const w = Math.round(targetWidth);
    const hgt = Math.round((targetWidth * vh) / vw);
    svg.setAttribute('width', String(w));
    svg.setAttribute('height', String(hgt));
    svg.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
    svg.style.removeProperty('max-width');
    const freeze = document.createElementNS('http://www.w3.org/2000/svg', 'style');
    freeze.textContent = '*{animation:none!important;transition:none!important}';
    svg.insertBefore(freeze, svg.firstChild);

    const xml = resolveVars(new XMLSerializer().serializeToString(svg));
    const url = URL.createObjectURL(new Blob([xml], { type: 'image/svg+xml;charset=utf-8' }));
    const img = new Image();
    try {
      await new Promise((resolve, reject) => {
        img.onload = resolve;
        img.onerror = () => reject(new Error('Could not rasterize the tooth'));
        img.src = url;
      });
      if (img.decode) { try { await img.decode(); } catch { /* onload already fired */ } }
    } finally {
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    }
    return { img, w, h: hgt };
  } finally {
    host.remove();
  }
}

function roundRect(c, x, y, w, hgt, r) {
  c.beginPath();
  c.moveTo(x + r, y);
  c.arcTo(x + w, y, x + w, y + hgt, r);
  c.arcTo(x + w, y + hgt, x, y + hgt, r);
  c.arcTo(x, y + hgt, x, y, r);
  c.arcTo(x, y, x + w, y, r);
  c.closePath();
}

async function saveImage({ score, deepestTier, holes }) {
  const W = 1080;
  const H = 1350;
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const c = canvas.getContext('2d');
  if (!c) throw new Error('No 2D canvas');

  const col = {
    bg: cssVar('--bg', '#F3FBF7'), surface: cssVar('--surface', '#FFFFFF'), ink: cssVar('--ink', '#2A1B2D'),
    muted: cssVar('--muted', '#6E5F71'), mint: cssVar('--mint', '#7FD8BE'), gum: cssVar('--gum', '#F28CA8'),
    gumDeep: cssVar('--gum-deep', '#D9577C'),
  };
  const tierColor = (t) => resolveVars(TIERS[tierOf(t)].color);
  const display = "'DynaPuff', 'Trebuchet MS', sans-serif";
  const body = "'Atkinson Hyperlegible Next', 'Segoe UI', sans-serif";

  if (document.fonts && document.fonts.load) {
    try {
      await Promise.race([
        Promise.all([document.fonts.load(`700 64px ${display}`), document.fonts.load(`500 40px ${display}`), document.fonts.load(`600 36px ${body}`)]),
        new Promise((r) => setTimeout(r, 1500)),
      ]);
    } catch { /* draw with fallbacks */ }
  }

  // Paper + dots
  c.fillStyle = col.bg;
  c.fillRect(0, 0, W, H);
  c.fillStyle = 'rgba(47,169,138,0.16)';
  for (let y = 18; y < H; y += 36) {
    for (let x = 18; x < W; x += 36) { c.beginPath(); c.arc(x, y, 2.2, 0, Math.PI * 2); c.fill(); }
  }

  // Gumline band with scallops
  c.fillStyle = col.gum;
  c.fillRect(0, 0, W, 132);
  for (let x = 0; x < W + 48; x += 48) { c.beginPath(); c.arc(x + 24, 128, 24, 0, Math.PI); c.fill(); }
  c.fillStyle = col.ink;
  c.textBaseline = 'middle';
  c.textAlign = 'left';
  c.font = `700 66px ${display}`;
  c.fillText('Drilldown', 64, 70);
  c.textAlign = 'right';
  c.font = `500 44px ${display}`;
  c.fillText(isPractice() ? `Practice day ${game.contentDayNum}` : `#${game.puzzleNumber}`, W - 64, 72);

  // Tooth card
  const cardX = 90, cardY = 200, cardW = W - 180, cardH = 720;
  c.fillStyle = col.mint;
  roundRect(c, cardX, cardY + 12, cardW, cardH, 48); c.fill();
  c.fillStyle = col.surface;
  roundRect(c, cardX, cardY, cardW, cardH, 48); c.fill();
  c.lineWidth = 5; c.strokeStyle = col.ink; c.stroke();

  const { img, w, h: th } = await svgToImage(tooth({ holes, size: 'large' }), 680);
  const maxH = cardH - 130;
  const scale = th > maxH ? maxH / th : 1;
  const dw = w * scale, dh = th * scale;
  const ix = (W - dw) / 2, iy = cardY + 28 + (maxH - dh) / 2;
  c.drawImage(img, ix, iy, dw, dh);

  // 7-square strip, each square centred under its hole.
  const fr = toothColumnFractions('large');
  const sq = Math.round((fr[1] - fr[0]) * dw * 0.86);
  const sy = Math.min(iy + dh + 18, cardY + cardH - sq - 22);
  c.font = `700 ${Math.round(sq * 0.55)}px ${display}`;
  c.textAlign = 'center';
  for (let i = 0; i < PROMPTS_PER_DAY; i++) {
    const t = holes[i];
    const sx = ix + fr[i] * dw - sq / 2;
    c.fillStyle = t == null || t === 0 ? col.surface : tierColor(t);
    roundRect(c, sx, sy, sq, sq, 10); c.fill();
    c.lineWidth = 3.5; c.strokeStyle = col.ink;
    if (t === 0) c.setLineDash([7, 5]);
    c.stroke();
    c.setLineDash([]);
    c.fillStyle = col.ink;
    c.fillText(String(i + 1), sx + sq / 2, sy + sq / 2 + 2);
  }

  // Score
  c.textAlign = 'center';
  c.textBaseline = 'alphabetic';
  c.fillStyle = col.ink;
  c.font = `700 190px ${display}`;
  const scoreStr = String(score);
  const maxStr = `/${MAX_SCORE}`;
  const sw = c.measureText(scoreStr).width;
  c.font = `500 64px ${display}`;
  const mw = c.measureText(maxStr).width;
  const startX = (W - (sw + 10 + mw)) / 2;
  c.textAlign = 'left';
  c.font = `700 190px ${display}`;
  c.fillText(scoreStr, startX, 1118);
  c.fillStyle = col.muted;
  c.font = `500 64px ${display}`;
  c.fillText(maxStr, startX + sw + 10, 1118);

  // Deepest layer pill
  const label = `Deepest layer: ${TIERS[tierOf(deepestTier)].name}`;
  c.font = `800 38px ${body}`;
  const lw = c.measureText(label).width + 64;
  const lx = (W - lw) / 2, ly = 1160;
  c.fillStyle = tierColor(deepestTier);
  roundRect(c, lx, ly, lw, 68, 34); c.fill();
  c.lineWidth = 4; c.strokeStyle = col.ink; c.stroke();
  c.fillStyle = tierOf(deepestTier) === 0 ? '#FFFFFF' : col.ink;
  c.textAlign = 'center';
  c.textBaseline = 'middle';
  c.fillText(label, W / 2, ly + 36);

  // Footer
  let link = '';
  try { link = (shareText(game.puzzleNumber, []).split('\n')[2] || '').replace(/^https?:\/\//, '').replace(/\/$/, ''); } catch { link = ''; }
  c.fillStyle = col.muted;
  c.font = `600 30px ${body}`;
  c.fillText(link ? `Daily dental trivia · ${link}` : 'Daily dental trivia', W / 2, 1290);

  const blob = await new Promise((resolve) => {
    try { canvas.toBlob(resolve, 'image/png'); } catch { resolve(null); }
  });
  if (!blob) throw new Error('PNG export failed');
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = isPractice() ? `drilldown-practice-day-${game.contentDayNum}.png` : `drilldown-${game.puzzleNumber}.png`;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

// ---------------------------------------------------------------------------
// Locked: before launch, or a practice day that isn't out yet / is today's set.

function launchMs() {
  const [y, m, d] = LAUNCH_DATE.split('-').map(Number);
  return new Date(y, m - 1, d).getTime() - Date.now();
}

function renderLocked(kind, { requested = null, todayNumber = 1 } = {}) {
  let title;
  let text;
  let countdown = null;
  const links = [];
  if (kind === 'prelaunch') {
    title = 'The drill is warming up';
    text = `Drilldown #1 opens on ${formatDate(LAUNCH_DATE)}, at midnight your time.`;
    countdown = countdownPanel({
      label: 'Puzzle #1 opens in',
      untilMs: launchMs,
      ready: () => dateKey(new Date()) >= LAUNCH_DATE,
      linkText: 'Play Drilldown #1',
    });
  } else {
    const future = requested > todayNumber;
    title = future ? 'No peeking' : "That's today's set";
    text = future
      ? `Practice replays puzzles that already came out, and day ${requested} hasn't yet.`
      : `Practice day ${contentDay(requested)} has the same prompts as today's puzzle, so it stays locked today.`;
    const last = todayNumber - 1;
    if (last >= 1 && practiceAllowed(last, todayNumber)) {
      links.push(h('a', { href: `./?day=${last}`, text: `Practice yesterday's set (day ${contentDay(last)})` }));
    } else {
      text += ' Nothing earlier has come out yet, so there is nothing to practice.';
    }
    links.unshift(h('a', { class: 'btn btn--block', href: './', text: "Play today's puzzle" }));
  }

  const screen = h('section', { class: 'screen screen--locked', 'aria-labelledby': 'locked-title' },
    h('div', { class: 'card error-card' },
      h('div', { class: 'mascot-wrap', svg: mascot(kind === 'prelaunch' ? 'happy' : 'wow'), 'aria-hidden': 'true' }),
      h('h1', { id: 'locked-title', tabindex: '-1', text: title }),
      h('p', { text }),
      links),
    countdown ? countdown.panel : null);
  setHeaderTag(false);
  mount(screen, screen.querySelector('#locked-title'), 'locked');
  if (countdown) countdown.start();
}

// ---------------------------------------------------------------------------
// Error

function renderError() {
  const retry = h('button', { class: 'btn btn--block', type: 'button', text: 'Try again' });
  const screen = h('section', { class: 'screen', 'aria-labelledby': 'error-title' },
    h('div', { class: 'card error-card' },
      h('div', { class: 'mascot-wrap', svg: mascot('ouch'), 'aria-hidden': 'true' }),
      h('h1', { id: 'error-title', tabindex: '-1', text: 'The drill slipped' }),
      h('p', { text: isPractice()
        ? `We couldn't load practice day ${game.contentDayNum}. Check your connection and try again.`
        : `We couldn't load today's prompts. Check your connection and try again.` }),
      retry,
      isPractice() ? h('a', { href: './', text: "Go to today's puzzle" }) : null));
  retry.addEventListener('click', () => location.reload());
  mount(screen, screen.querySelector('#error-title'));
}

// ---------------------------------------------------------------------------

boot().catch((err) => {
  console.error(err);
  renderError();
});
