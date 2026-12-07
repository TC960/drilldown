// Canonical form used for matching player input against answers and aliases.
// Shared by the game engine and the data validator, so both agree on collisions.

const LEADING_ARTICLE = /^(a|an)\s+/;
// Filler words dropped anywhere in a phrase, so "ramus of the mandible" meets
// "ramus of mandible" and "brushing my teeth" meets "brushing your teeth".
// ("a"/"an" are only dropped at the start: "vitamin a" must stay "vitamin a".)
const FILLER = new Set(['the', 'my', 'your', 'his', 'her', 'their']);

// Lowercased, accent-free, punctuation-free, filler-free phrase. No plural rule.
export function baseForm(input) {
  const s = String(input ?? '')
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '') // strip accents
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/['’`]/g, '') // "wisdom tooth's" -> "wisdom tooths"
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .replace(LEADING_ARTICLE, '');
  if (!s) return s;
  const words = s.split(' ');
  const kept = words.filter((w) => !FILLER.has(w));
  // Never drop everything: "Her" (the film) stays "her".
  return kept.length ? kept.join(' ') : words.join(' ');
}

export function normalize(input) {
  const s = baseForm(input);
  if (!s) return s;
  const words = s.split(' ');
  words[words.length - 1] = singulars(words[words.length - 1])[0];
  return words.join(' ');
}

// Every key a phrase could reasonably stand for: the normalized form first,
// then other readings of a plural last word ("cookies" -> cooky / cookie,
// "prizes" -> priz / prize) and the unsingularized form ("gingivits").
export function keyVariants(input) {
  const s = baseForm(input);
  if (!s) return [];
  const words = s.split(' ');
  const head = words.slice(0, -1).join(' ');
  const join = (w) => (head ? `${head} ${w}` : w);
  const out = singulars(words[words.length - 1]).map(join);
  out.push(s);
  return [...new Set(out)];
}

// Candidate singulars of one word, most likely first. The first entry is the
// canonical one used by normalize(). Short words and words ending in
// "ss"/"us"/"is" are left alone ("floss", "calculus", "gingivitis").
function singulars(w) {
  if (w === 'teeth') return ['tooth'];
  if (w.length <= 3 || /(ss|us|is)$/.test(w)) return [w];
  if (/ies$/.test(w)) return [w.slice(0, -3) + 'y', w.slice(0, -1)];          // cavities, cookies
  if (/sses$/.test(w)) return [w.slice(0, -1), w.slice(0, -2)];               // glasses (vs glass)
  if (/(ches|shes|xes|zes)$/.test(w)) return [w.slice(0, -2), w.slice(0, -1)]; // brushes, aches, prizes
  if (/oes$/.test(w)) return [w.slice(0, -1), w.slice(0, -2)];                 // shoes, potatoes
  if (/ves$/.test(w)) return [w.slice(0, -1), w.slice(0, -3) + 'f', w.slice(0, -3) + 'fe']; // gloves, leaves, knives
  if (/s$/.test(w)) return [w.slice(0, -1)];
  return [w];
}
