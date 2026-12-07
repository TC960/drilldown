// Canonical form used for matching player input against answers and aliases.
// Shared by the game engine and the data validator, so both agree on collisions.

const ARTICLES = /^(a|an|the)\s+/;

export function normalize(input) {
  let s = String(input ?? '')
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '') // strip accents
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/['’`]/g, '') // "wisdom tooth's" -> "wisdom tooths"
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .replace(ARTICLES, '');
  return singularize(s);
}

// Light singularization of the last word only ("molars" -> "molar",
// "brushes" -> "brush", "cavities" -> "cavity"). Leaves short words and
// words ending in "ss"/"us"/"is" alone ("floss", "calculus", "gingivitis").
function singularize(s) {
  const words = s.split(' ');
  const w = words[words.length - 1];
  if (w.length <= 3 || /(ss|us|is)$/.test(w)) return s;
  let out = w;
  if (w === 'teeth') out = 'tooth';
  else if (/ies$/.test(w)) out = w.slice(0, -3) + 'y';
  else if (/(ches|shes|xes|zes)$/.test(w)) out = w.slice(0, -2);
  else if (/s$/.test(w)) out = w.slice(0, -1);
  words[words.length - 1] = out;
  return words.join(' ');
}
