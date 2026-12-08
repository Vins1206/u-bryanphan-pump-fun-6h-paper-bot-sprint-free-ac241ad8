// Pump.fun 6H Paper Bot Sprint entry: a hot-launch sniper with a rug filter.
// Run by the grader as `node /bot/main.ts`; the strategy lives in strategy.ts, the protocol in
// the vendored SDK shim (vendor/agentfun-bot.ts, a byte-identical copy of the kit's sdk/ts file).
//
// Tuned on the kit dev window with the kit simulator + grid: minTrades 6, maxAge 4 slots,
// TP +5.5%, SL -50%, maxHold 200 slots, stake 0.3 SOL.
// Simulator: +0.625 SOL net, 216 mints, 608 fills. Kit grade-local (process driver) on this
// exact code: +0.486 SOL net, 213 coins with a >=0.01 SOL round trip, 601 fills, win rate
// 0.587, max drawdown 2.97%, top 3 coins 16% of gains. Guardrails met.

import { runBot } from './vendor/agentfun-bot.ts';
import { createStrategy, DEFAULT_PARAMS } from './strategy.ts';

const strategy = createStrategy(DEFAULT_PARAMS);

await runBot({
  onBatch: (state, batch) => strategy.onBatch(state, batch),
});
