# EarlyRunner — Pump.fun 6h Paper Sprint bot

![make.fun](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81.svg)
![rank](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81/Akhmad045/pump-fun-6h-20261210/rank.svg)
![reward](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81/Akhmad045/pump-fun-6h-20261210/reward.svg)

Entry for the [Pump.fun 6h Paper Sprint: Free Entry Trading Bot Arena](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81) on [make.fun](https://make.fun).

Referral code: `4g7knchf`

## Strategy

Most new pump.fun coins spike and fade within minutes, and a bonding-curve
price can never fall below its creation price. EarlyRunner buys the coins
that prove themselves immediately: within their first ~45 slots they have
already run 20–30% above creation on 3+ SOL of real reserves, with buyers
stepping in trade after trade. One fixed 0.03 SOL tranche per coin, then
take-profit at +50%, stop-loss at −25%, or a 600-slot (~4 minute) hold
limit. Two entry tiers (see `strategy.ts`): a tight tier for the youngest
coins and a slightly wider tier that keeps the trade count high enough to
clear the 20-coin guardrail.

Paper money only — 10 SOL, max 5 open positions, no shorts or leverage.
Fully deterministic: every decision comes from harness state and slot
numbers, no clock, no randomness, no network.

## Layout

- `main.ts` — entrypoint: hands the strategy to the kit's bot shim.
- `strategy.ts` — the strategy (two entry tiers, TP/SL/hold exits).
- `vendor/makefun-bot.ts` — the kit's SDK shim, copied unchanged.

## Dev result

On the kit's dev window (2–3 Nov 2026, 128,058 events, 1,222 mints):
net **+0.089 SOL**, 202 fills over 101 coins, max drawdown 0.009,
9 rejected (max slippage). Still positive at 2x fees (+0.002 SOL).
Guardrails met (101 distinct mints, drawdown well under 50%).
