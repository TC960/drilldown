// Rarity tiers. An answer's tier comes from its share of all answers for
// that prompt, in per-mille (count / total * 1000). Rarer = drilled deeper.
// Index order is depth order: 0 = missed the tooth, 6 = hit the nerve.

export const TIERS = [
  { id: 'missed', name: 'Missed the tooth', points: 0,   emoji: '⬛', color: 'var(--tier-missed)' },
  { id: 'plaque', name: 'Plaque',           points: 10,  emoji: '🟨', color: 'var(--tier-plaque)', minPerMille: 120 },
  { id: 'enamel', name: 'Enamel',           points: 25,  emoji: '⬜', color: 'var(--tier-enamel)', minPerMille: 60 },
  { id: 'dentin', name: 'Dentin',           points: 40,  emoji: '🟧', color: 'var(--tier-dentin)', minPerMille: 30 },
  { id: 'pulp',   name: 'Pulp',             points: 60,  emoji: '🟥', color: 'var(--tier-pulp)',   minPerMille: 15 },
  { id: 'root',   name: 'Root',             points: 80,  emoji: '🟪', color: 'var(--tier-root)',   minPerMille: 5 },
  { id: 'nerve',  name: 'Hit a Nerve',      points: 100, emoji: '⚡', color: 'var(--tier-nerve)',  minPerMille: 0 },
];

export const PROMPTS_PER_DAY = 7;
export const SECONDS_PER_PROMPT = 25;
export const MAX_SCORE = PROMPTS_PER_DAY * 100;

// Tier index (1..6) for an answer with `count` out of `total` for its prompt.
export function tierForShare(count, total) {
  const perMille = total > 0 ? (count / total) * 1000 : 0;
  for (let i = 1; i < TIERS.length; i++) {
    if (perMille >= TIERS[i].minPerMille) return i;
  }
  return TIERS.length - 1;
}
