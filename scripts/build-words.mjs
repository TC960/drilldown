#!/usr/bin/env node
// Builds data/words.json: every answer TEXT in the game (normalized, sorted).
// The engine uses it as `realWords`: an input that is itself a real answer
// somewhere in the game is never stretched by typo tolerance into a different
// answer ("clapping" is not a typo of "capping"). Aliases are left out on
// purpose, because many of them are deliberate misspellings.
//
// Usage: node scripts/build-words.mjs        (validate-data.mjs checks it is fresh)
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { normalize } from '../js/normalize.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
export const WORDS_FILE = join(root, 'data', 'words.json');

export function buildWordList(dir = join(root, 'data', 'days')) {
  const keys = new Set();
  for (const file of readdirSync(dir).filter((f) => /^\d{2}\.json$/.test(f)).sort()) {
    let day;
    try { day = JSON.parse(readFileSync(join(dir, file), 'utf8')); } catch { continue; }
    for (const p of Array.isArray(day?.prompts) ? day.prompts : []) {
      for (const a of Array.isArray(p?.answers) ? p.answers : []) {
        const k = typeof a?.text === 'string' ? normalize(a.text) : '';
        if (k) keys.add(k);
      }
    }
  }
  return [...keys].sort();
}

export function wordListJSON(list = buildWordList()) {
  return JSON.stringify(list) + '\n';
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const list = buildWordList();
  writeFileSync(WORDS_FILE, wordListJSON(list));
  console.log(`data/words.json: ${list.length} answer words`);
}
