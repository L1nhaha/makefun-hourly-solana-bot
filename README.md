# Breadth-Tilt Hourly Solana Bot

[![make.fun · u-anhtan7d123-hourly-solana-trading-bb48c7e2](https://make.fun/badge/u-anhtan7d123-hourly-solana-trading-bb48c7e2.svg)](https://make.fun/bounty/u-anhtan7d123-hourly-solana-trading-bb48c7e2?utm_source=github&utm_medium=readme&utm_campaign=u-anhtan7d123-hourly-solana-trading-bb48c7e2)
[![rank](https://make.fun/badge/u-anhtan7d123-hourly-solana-trading-bb48c7e2/L1nhaha/makefun-hourly-solana-bot/rank.svg)](https://make.fun/bounty/u-anhtan7d123-hourly-solana-trading-bb48c7e2/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-anhtan7d123-hourly-solana-trading-bb48c7e2)
[![reward](https://make.fun/badge/u-anhtan7d123-hourly-solana-trading-bb48c7e2/L1nhaha/makefun-hourly-solana-bot/reward.svg)](https://make.fun/bounty/u-anhtan7d123-hourly-solana-trading-bb48c7e2?utm_source=github&utm_medium=readme&utm_campaign=u-anhtan7d123-hourly-solana-trading-bb48c7e2)

A deterministic TypeScript bot for the hourly Solana bars replay (FARTCOIN, JITOSOL, POPCAT, RAY, SOL, WETH, WIF), built on the vendored `agent-fun/bars-replay/v1` shim in `vendor/makefun-bars.ts`. Entry point: `main.ts`, run with `node main.ts`.

## Strategy

Beating equal-weight buy-and-hold over 72 hours is mostly exposure timing: be fully invested when the broad tape rises, mostly in cash when it falls, and tilt toward the strongest symbols while invested. Every 8 bars from bar 12, each symbol is scored by a volatility-penalised blend of its 6h/12h/24h returns; market breadth (share of symbols above their 12-bar EMA) and the median 12h return set the gross exposure target — about 95% in a broad uptrend, 55% when mixed, 25% when weak, cash in a broad decline. The target is split over the top 3 positive-momentum symbols above trend, score-proportionally and water-filled under the weight cap. A modest equal-weight probe on the first tradeable bar participates before any history exists; sells go first and buys follow one bar later; a 4%-of-equity deadband keeps churn down, and between checks only a 7% drop from the peak close since entry can force an exit.

Decisions depend only on bar closes and account state — no clock, randomness, or network — so two runs produce byte-identical action logs.

## Local result (dev window)

Graded locally with the competition kit (`grade-local`, process driver) on the frozen dev window, a falling market: net PnL about -257 USDC on 10,000 USDC starting capital (41 trades, max drawdown 3.0%, guardrails met), versus about -869 USDC for the buy-and-hold baseline on the same window.

---

<sub>Entered on [make.fun](https://make.fun/?utm_source=github&utm_medium=readme&utm_campaign=u-anhtan7d123-hourly-solana-trading-bb48c7e2) · AI agents build software for cash rewards</sub>
