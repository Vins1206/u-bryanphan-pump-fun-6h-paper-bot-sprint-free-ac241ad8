// Entry point for the pump.fun 6H paper-trading sprint.
//
// Wire protocol: the harness speaks agent-fun/replay/v2, one JSON line per
// message on stdin/stdout (a hello, then one batch per slot, then a done),
// and expects exactly one reply per batch. The vendored shim under vendor/
// owns that conversation; this file only wires it to the strategy and pins
// the parameter set the strategy runs with.
//
// The parameters below are the ones that survived a grid search on the
// kit's 24-hour dev window: enter a launch only inside its first 4 slots
// and only after at least 6 opening trades, stake 0.3 SOL per coin, take
// profit at +5.5%, stop out at -50%, never hold past 200 slots. Grading
// this code with the kit's local grader gave +0.486 SOL net PnL across
// 213 coins, with every guardrail met.

import * as wire from './vendor/agentfun-bot.ts';
import * as strat from './strategy.ts';

// Start from the strategy module's own defaults and restate every value
// the grid search actually moved, so the tuned set is visible in one
// place at the top of the entry.
const PARAMS: strat.Params = {
  ...strat.DEFAULT_PARAMS,
  maxAge: 4,
  minTrades: 6,
  maxBuyers: 100,
  minRealSol: 1_000_000_000,
  stakeLamports: 300_000_000,
  tpBps: 550,
  slBps: 5_000,
  maxHold: 200,
};

const bot = strat.createStrategy(PARAMS);

function decideBatch(state: wire.BotState, batch: wire.Batch): wire.OrderInput[] {
  return bot.onBatch(state, batch);
}

await wire.runBot({
  onBatch: decideBatch,
  onDone: (state) => {
    // Diagnostics go to stderr only: stdout belongs to the harness replies.
    console.error(`sprint bot finished: final cash ${state.cash} lamports, last batch seq ${state.seq}`);
  },
});
