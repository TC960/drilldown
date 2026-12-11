#!/usr/bin/env node
// Validates data/days/*.json against the contract in SPEC.md.
// Usage: node scripts/validate-data.mjs [day numbers...]   (default: all files present)
import { readFileSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { normalize, baseForm } from '../js/normalize.js';
import { tierForShare, PROMPTS_PER_DAY } from '../js/tiers.js';
import { WORDS_FILE, wordListJSON } from './build-words.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const dir = join(root, 'data', 'days');
const only = process.argv.slice(2).map(Number).filter(Boolean);
const files = readdirSync(dir).filter((f) => /^\d{2}\.json$/.test(f))
  .filter((f) => !only.length || only.includes(Number(f.slice(0, 2))))
  .sort();

const errors = [];
const warnings = [];
const seenPrompts = new Map(); // normalized prompt -> file
const seenIds = new Set();

for (const file of files) {
  const where = (msg) => `${file}: ${msg}`;
  let day;
  try { day = JSON.parse(readFileSync(join(dir, file), 'utf8')); }
  catch (e) { errors.push(where(`invalid JSON (${e.message})`)); continue; }

  if (day.day !== Number(file.slice(0, 2))) errors.push(where(`"day" is ${day.day}, expected ${Number(file.slice(0, 2))}`));
  if (!Array.isArray(day.prompts) || day.prompts.length !== PROMPTS_PER_DAY) {
    errors.push(where(`needs exactly ${PROMPTS_PER_DAY} prompts`)); continue;
  }

  day.prompts.forEach((p, i) => {
    const at = (msg) => where(`prompt ${i + 1} (${p.id ?? '?'}): ${msg}`);
    if (!/^d\d{2}p[1-7]$/.test(p.id ?? '')) errors.push(at('id must look like d01p1'));
    if (seenIds.has(p.id)) errors.push(at('duplicate id')); seenIds.add(p.id);
    if (typeof p.prompt !== 'string' || p.prompt.length < 8) errors.push(at('missing prompt text'));
    if (!['clinical', 'general'].includes(p.category)) errors.push(at('category must be clinical|general'));

    const np = normalize(p.prompt);
    if (seenPrompts.has(np)) errors.push(at(`same prompt as ${seenPrompts.get(np)}`));
    seenPrompts.set(np, file);

    // Optional letter-run rule ("Name a word that contains dent"): every answer
    // and alias must contain one of the runs, spaces and punctuation ignored.
    let must = [];
    if (p.mustContain !== undefined) {
      const list = Array.isArray(p.mustContain) ? p.mustContain : [p.mustContain];
      must = list.map((m) => (typeof m === 'string' ? baseForm(m).replace(/ /g, '') : ''));
      if (!list.length || must.some((m) => !m)) errors.push(at('mustContain must be a non-empty string or array of strings'));
      must = must.filter(Boolean);
    }
    const fits = (s) => !must.length || must.some((m) => baseForm(s).replace(/ /g, '').includes(m));

    // Optional live lookup config (see js/live.js): consulted only after the chart misses.
    if (p.live !== undefined) {
      const L = p.live;
      const isQ = (q) => typeof q === 'string' && /^Q\d+$/.test(q);
      const strs = (v) => (typeof v === 'string' && v) || (Array.isArray(v) && v.length && v.every((x) => typeof x === 'string' && x));
      if (!L || typeof L !== 'object' || Array.isArray(L)) errors.push(at('live must be an object'));
      else if (L.source === 'datamuse') {
        if (!(strs(L.sp) || (typeof L.rel_rhy === 'string' && L.rel_rhy))) errors.push(at('live datamuse needs "sp" (string|array) or "rel_rhy"'));
        if (L.sp !== undefined && !strs(L.sp)) errors.push(at('live.sp must be a non-empty string or array of strings'));
      } else if (L.source === 'wikidata') {
        if (!Array.isArray(L.classes) || !L.classes.length || !L.classes.every(isQ)) errors.push(at('live.classes must be a non-empty array of QIDs'));
        if (L.not !== undefined && !(Array.isArray(L.not) && L.not.every(isQ))) errors.push(at('live.not must be an array of QIDs'));
        if (L.path !== undefined && !['class', 'taxon', 'occupation', 'part'].includes(L.path)) errors.push(at('live.path must be class|taxon|occupation|part'));
      } else errors.push(at('live.source must be datamuse|wikidata'));
    }

    const answers = Array.isArray(p.answers) ? p.answers : [];
    if (answers.length < 25) errors.push(at(`only ${answers.length} answers (min 25)`));
    const total = answers.reduce((s, a) => s + (a.count || 0), 0);
    if (total < 950 || total > 1050) warnings.push(at(`counts sum to ${total} (aim for 1000)`));

    const keys = new Map(); // normalized text/alias -> answer text
    const tierCounts = [0, 0, 0, 0, 0, 0, 0];
    for (const a of answers) {
      if (typeof a.text !== 'string' || !a.text.trim()) { errors.push(at('answer missing text')); continue; }
      if (!Number.isInteger(a.count) || a.count < 1) errors.push(at(`"${a.text}" count must be an integer >= 1`));
      if (a.aliases !== undefined && !Array.isArray(a.aliases)) errors.push(at(`"${a.text}" aliases must be an array`));
      for (const s of [a.text, ...(a.aliases || [])]) {
        if (!fits(s)) errors.push(at(`"${s}" (${a.text}) does not contain ${JSON.stringify(p.mustContain)}`));
        const k = normalize(s);
        if (!k) { errors.push(at(`"${a.text}" has an alias that normalizes to empty`)); continue; }
        const owner = keys.get(k);
        if (owner && owner !== a.text) errors.push(at(`"${s}" collides with answer "${owner}"`));
        keys.set(k, a.text);
      }
      tierCounts[tierForShare(a.count || 0, total)]++;
    }
    const need = { 1: 1, 2: 2, 3: 3, 4: 3, 5: 3, 6: 6 };
    for (const [t, n] of Object.entries(need)) {
      if (tierCounts[t] < n) errors.push(at(`tier ${t} has ${tierCounts[t]} answers (min ${n}); tiers=${tierCounts.slice(1).join('/')}`));
    }
  });
}

// data/words.json (the engine's real-answer word list) must match the data.
if (!only.length) {
  let current = null;
  try { current = readFileSync(WORDS_FILE, 'utf8'); } catch { current = null; }
  if (current !== wordListJSON()) errors.push('data/words.json is missing or stale: run node scripts/build-words.mjs');
}

for (const w of warnings) console.warn('WARN ' + w);
for (const e of errors) console.error('ERROR ' + e);
console.log(`${files.length} day file(s) checked: ${errors.length} error(s), ${warnings.length} warning(s)`);
process.exit(errors.length ? 1 : 0);
