# Drilldown design (2026-12-07)

Original daily dental trivia game. Rarer answers drill deeper into a tooth and score more.

- 7 "Name a…" prompts/day, 25 s each, typed answers with fuzzy matching.
- Tiers (depth order): Missed 0 · Plaque 10 · Enamel 25 · Dentin 40 · Pulp 60 · Root 80 · Hit a Nerve 100. Max 700.
- Rarity comes from pre-seeded, estimated answer pools (static site, no backend).
- Results: tooth cross-section with 7 drill holes (reads like a bar chart), share text + image, local stats/streak.
- 30 days of content (210 prompts), ~half clinical / half general, loops after day 30.
- Original art (tooth mascot, cross-section). No borrowed assets, names, prompts or ocean theme.
- Static HTML/CSS/JS modules, node:test for engine. Public repo TC960/drilldown on GitHub Pages.

Build contract: see SPEC.md.
