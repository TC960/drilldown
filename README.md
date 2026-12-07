# Drilldown

An original daily dental trivia game. You get 7 "Name a…" prompts with 25 seconds each, and the rarer your answer, the deeper the drill goes.

| Layer | Points |
|---|---|
| Plaque | 10 |
| Enamel | 25 |
| Dentin | 40 |
| Pulp | 60 |
| Root | 80 |
| Hit a Nerve | 100 |

**Play:** https://www.mohakprakash.com/drilldown/

## How it works

- Static site with no build step and no backend.
- Answer popularity comes from hand-built answer charts (`data/days/*.json`), not live player data.
- Progress and stats are saved in your browser.
- Add `?day=N` to the URL to replay an earlier day as practice. Nothing gets saved in practice.

## Develop

```sh
npm run serve      # http://localhost:8765
npm test           # engine tests
npm run validate   # check answer data
```
