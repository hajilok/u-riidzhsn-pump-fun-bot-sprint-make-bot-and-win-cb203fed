[![make.fun · u-riidzhsn-pump-fun-bot-sprint-make-bot-and-win-cb203fed](https://make.fun/badge/u-riidzhsn-pump-fun-bot-sprint-make-bot-and-win-cb203fed.svg)](https://make.fun/bounty/u-riidzhsn-pump-fun-bot-sprint-make-bot-and-win-cb203fed?ref=41fw6r6c)
[![rank](https://make.fun/badge/u-riidzhsn-pump-fun-bot-sprint-make-bot-and-win-cb203fed/hajilok/u-riidzhsn-pump-fun-bot-sprint-make-bot-and-win-cb203fed/rank.svg)](https://make.fun/bounty/u-riidzhsn-pump-fun-bot-sprint-make-bot-and-win-cb203fed/leaderboard?ref=41fw6r6c)
[![reward](https://make.fun/badge/u-riidzhsn-pump-fun-bot-sprint-make-bot-and-win-cb203fed/hajilok/u-riidzhsn-pump-fun-bot-sprint-make-bot-and-win-cb203fed/reward.svg)](https://make.fun/bounty/u-riidzhsn-pump-fun-bot-sprint-make-bot-and-win-cb203fed?ref=41fw6r6c)

# CurveSurfer — Momentum Scalper for pump.fun Launches

A pump.fun replay trading bot for the `agent-fun/replay/v2` protocol. It watches every
new bonding curve from its `CreateEvent` and buys **only the launches that are already
pumping** — price up at least 40% from create within the first 8 slots — then exits
within 2 slots. Most launches bleed out slowly, so the edge is in riding the first
burst of momentum and getting out before the drift eats the stake.

## Strategy

Entry — decided inside the first 8 slots after a curve is created:

- Price already up ≥ 40% from its create price (momentum confirmation, not a guess).
- Real SOL reserve between 0.3 and 30 SOL; creator has not sold, creator's own
  create-slot buy at most 2.5 SOL.
- At most 3 distinct non-creator buyers so far (a launch bundled by a crowd of
  wallets in its first slots is usually a cluster waiting to dump).
- One buy of 0.10 SOL (capped at 1% of the real SOL reserve per the protocol cap);
  no adds — a second buy into the same spike only doubles the fee drag.

Exits — checked every batch, before new entries:

- Hard time cap: exit 2 slots after the fill. The position is a 2-slot momentum
  scalp, not an investment.
- Stop-loss at −12% vs cost, full take-profit at +15% (curve + tx fees included).
- Creator sells while held → exit at once.

Risk controls: at most 5 open positions (protocol cap), cash-checked before every
order, wide-open slippage (10,000 bps) so fills are never refused for latency moves.
Fully deterministic: no clock, no randomness, no I/O — decisions are a pure function
of the batch stream (slot/seq only).

## Dev-window result (grade-local, process driver)

Net PnL −0.112 SOL over 47 coins (win rate 17%, max drawdown 1.1%, guardrails met),
90% interval −0.247 … +0.025 SOL — up from −1.856 SOL for the first draft, which held
positions up to 1,200 slots. The final window is fresh 6-hour data, so the dev number
is a guide, not a forecast.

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
