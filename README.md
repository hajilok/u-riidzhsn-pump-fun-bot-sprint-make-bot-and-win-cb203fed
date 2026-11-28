[![make.fun · u-riidzhsn-pump-fun-bot-sprint-make-bot-and-win-cb203fed](https://make.fun/badge/u-riidzhsn-pump-fun-bot-sprint-make-bot-and-win-cb203fed.svg)](https://make.fun/bounty/u-riidzhsn-pump-fun-bot-sprint-make-bot-and-win-cb203fed?ref=41fw6r6c)
[![rank](https://make.fun/badge/u-riidzhsn-pump-fun-bot-sprint-make-bot-and-win-cb203fed/hajilok/u-riidzhsn-pump-fun-bot-sprint-make-bot-and-win-cb203fed/rank.svg)](https://make.fun/bounty/u-riidzhsn-pump-fun-bot-sprint-make-bot-and-win-cb203fed/leaderboard?ref=41fw6r6c)
[![reward](https://make.fun/badge/u-riidzhsn-pump-fun-bot-sprint-make-bot-and-win-cb203fed/hajilok/u-riidzhsn-pump-fun-bot-sprint-make-bot-and-win-cb203fed/reward.svg)](https://make.fun/bounty/u-riidzhsn-pump-fun-bot-sprint-make-bot-and-win-cb203fed?ref=41fw6r6c)

# CurveSurfer — Snipe the Launch, Bank Half, Let the Runner Run

A pump.fun replay trading bot for the `agent-fun/replay/v2` protocol. It watches every
new bonding curve from its `CreateEvent`, buys small and early **only when the opening
tape already shows real demand**, cuts losers fast, banks half at +25%, and lets the rest
ride a trailing stop so the rare 2–5x runner pays for the losers that never come back.

## Strategy

Entry — decided inside the first 8 slots after a curve is created:

- Real SOL reserve between 0.2 and 50 SOL; creator has not sold, creator's own
  create-slot buy at most 2.5 SOL.
- At least 2 distinct non-creator buyers (at most 10 — a launch bundled by a crowd of
  wallets in its first slots is usually a cluster waiting to dump), at least 2 trades.
- Sells by others at most 50% of buys; no single non-creator sell above 25% of the
  real reserve; price has not already run more than 2.5x from its create price.
- Net flow over the last 10 slots positive (≥ 0.02 SOL) with at least 2 fresh buyers.
- First buy 0.12 SOL (capped at 1% of the real SOL reserve per the protocol cap); one
  add of 0.06 SOL if the price is up ≥ 15% from the first buy and flow is still positive.

Exits — checked every batch, before new entries:

- Stop-loss at −12% vs cost (curve + tx fees included).
- Partial take-profit: sell half at +25%.
- Full take-profit at +60%.
- Trailing stop: once up +30%, exit on a −20% fall from the peak value.
- Creator sells while held → exit at once. Fade (30-slot net flow below −0.5 SOL),
  stale (no trade for 600 slots), or 1,200-slot hard time cap → exit.

Risk controls: at most 5 open positions (protocol cap), at most 0.18 SOL per coin,
cash-checked before every order, wide-open slippage (10,000 bps) so fills are never
refused for latency moves. Fully deterministic: no clock, no randomness, no I/O —
decisions are a pure function of the batch stream (slot/seq only).

## Layout

- `main.ts` — self-contained NDJSON wire loop (stdin/stdout) + bot state: cash,
  positions, per-curve reserves, pending orders. No dependencies, no vendored client.
- `strategy.ts` — the strategy engine (`createEngine`) and all tunables
  (`DEFAULT_PARAMS`), plus the sell-value math. Pure: no I/O, no clock.
- `.makefun/owner.json` — payout wallet for the entry.

## Run

The grader runs `node main.ts` (Node 22 strips the types). It speaks
`agent-fun/replay/v2`: `hello` → one `reply` per `batch` echoing its `seq` → `done`.

## License

MIT — see `LICENSE`.
