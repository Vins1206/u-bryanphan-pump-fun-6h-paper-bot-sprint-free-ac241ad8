[![make.fun](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8)
[![Rank](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8/Vins1206/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8/rank.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8)
[![Reward](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8/Vins1206/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8/reward.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8)

# Pump.fun 6H Paper Bot Sprint — Hot-Launch Sniper

A deterministic paper-trading bot for make.fun's `pumpfun-replay` template (`pumpfun-forward-6h`,
ranked by `net_pnl`). It watches every new pump.fun launch from its `CreateEvent` and, in the
launch's first few slots, reads the opening tape: how many trades printed, how many distinct
non-creator wallets bought, whether the creator already sold, how big the creator's own
create-slot buy was, and how much real SOL the curve holds. It buys only launches that pass
all of those filters — one 0.3 SOL tranche per coin, capped at 1% of the curve's real SOL
reserve — then exits on a quick +5.5% take-profit, a wide −50% stop, a 200-slot hold limit,
or a creator sell.

Paper trading only. No real money, no network calls, no clock, no randomness: the bot is a
pure function of the batches the harness feeds it, so the two graded executions produce
byte-identical action logs.

## Strategy (grid-tuned on the kit dev window)

- Entry: age ≤ 4 slots, ≥ 6 trades, ≤ 100 distinct buyers, creator not sold, real SOL 1–30,
  creator create-slot buy ≤ 2.5 SOL, stake 0.3 SOL per coin, max 5 open positions.
- Exit: take-profit +5.5%, stop-loss −50%, max hold 200 slots, exit at once on a creator sell.
- Dev-window result (kit simulator): **+0.625 SOL net PnL, 216 distinct mints, 608 fills,
  max drawdown 2.7%**, window halves −0.047 / +0.673 SOL. The 216 mints per 24h imply
  ~54 qualifying coins in the 6h final window, above the 20-coin guardrail.

## Files

- `main.ts` — entrypoint (run by the grader as `node /bot/main.ts`).
- `strategy.ts` — the sniper strategy and its tuned parameters.
- `vendor/agentfun-bot.ts` — the kit's protocol shim (byte-identical copy of the kit SDK file).
- `.makefun/owner.json` — claim file naming the entrant wallet.

## Run it

Requires Node 22.18+ (the grader runs Node 22.23.4). No dependencies to install, no build step:

```sh
node main.ts
```

Grade locally with the competition kit (from the kit directory):

```sh
node cli/makefun.mjs grade-local --kit . --bot <path-to-this-repo> --driver process
```
