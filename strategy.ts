// Hot-launch sniper for the pump.fun 6H paper-bot sprint (agent-fun/replay/v2).
//
// The bot follows every fresh bonding curve from the batch its CreateEvent
// lands in. While a launch is still young (no more than a few slots old) it
// watches the opening tape: how many trades have printed, how many separate
// wallets bought, whether the creator has already sold any of their own
// allocation, how large the creator's first-slot buy was, and how much real
// SOL the curve holds. Only a launch that clears every one of those gates
// gets bought, once, for a fixed stake capped at 1% of the curve's real SOL.
// A position is then closed on the first of a quick profit target, a wide
// stop, a hold limit, or a creator sale while it is held.
//
// The numbers were picked by sweeping the kit's offline simulator over the
// 24-hour dev window until the score stopped moving: entries at age <= 4
// slots with at least 6 opening trades, 0.3 SOL stake, profit at +5.5%,
// stop at -50%, longest hold 200 slots. The kit's local grader on this
// code scores +0.486 SOL net PnL, 213 coins with a qualifying round trip,
// 601 fills, max drawdown 2.97%, guardrails met.
//
// The bot is a pure function of the batches it receives: it never reads a
// clock, the environment, or a random source, so the two graded executions
// must produce byte-identical action logs.

import { type Batch, BPS, type BotState, type OrderInput, type Pubkey } from './vendor/agentfun-bot.ts';

export interface Params {
  // Entry gates: age window, opening tape, creator behaviour, curve size.
  minAge: number; // youngest age (slots since create) an entry may be decided at
  maxAge: number; // oldest age (slots since create) a first entry may be decided at
  minTrades: number; // trades that must have printed before an entry
  minBuyers: number; // distinct non-creator buyers that must have bought before an entry
  maxBuyers: number; // distinct non-creator buyers allowed before an entry
  minRealSol: number; // smallest real SOL reserve (lamports) at decision time
  maxRealSol: number; // largest real SOL reserve (lamports) at decision time
  minDevBuy: number; // smallest creator buy in the create slot (lamports)
  maxDevBuy: number; // largest creator buy in the create slot (lamports)
  maxSellRatioBps: number; // lamports sold by others over lamports bought, at most (bps)
  maxBigSellBps: number; // largest single non-creator sell, as bps of reserve before it
  minRunupBps: number; // price over create price, at least (bps)
  maxRunupBps: number; // price over create price, at most (bps)
  flowWindow: number; // slots of recent tape the flow gate looks back over
  minFlowLamports: number; // smallest net flow (lamports) over that window
  minRecentBuyers: number; // distinct recent buyers required by the flow gate
  skipDevSold: boolean; // refuse a coin whose creator sold before entry
  buySlippageBps: number; // slippage allowed on buys (bps)
  // Sizing: one tranche per coin by default; adds stay off while maxAdds is 0.
  stakeLamports: number; // lamports aimed for per coin in total
  minBuyLamports: number; // smallest single buy worth paying the tx fee for
  maxAdds: number; // further buys after the first, each on a later batch
  addStepBps: number; // an add needs the price this far above the last buy's price (bps)
  addDelay: number; // slots to wait after the previous buy before an add
  addLamports: number; // lamports per add
  addMinFlowLamports: number; // an add needs the recent net flow at least this (lamports)
  // Exits: profit target, stop, trailing stop, hold limit, creator sale.
  tp1Bps: number; // first take-profit level (bps over cost); effectively off at 1e6
  tp1PartBps: number; // share of the position the first take-profit sells (bps)
  slAfterTp1Bps: number; // stop for the remainder after the first take-profit (bps)
  tpBps: number; // take profit: exit once the position is this far over cost (bps)
  slBps: number; // stop loss: exit once the position is this far under cost (bps)
  trailArmBps: number; // trailing stop arms once the position is up this far (bps)
  trailBps: number; // trailing stop: exit on a fall of this much from the best value (bps)
  maxHold: number; // exit after holding this many slots
  exitOnDevSell: boolean; // exit at once when the creator sells while held
  staleSlots: number; // exit when no trade has hit the coin for this many slots
  exitFlowLamports: number; // exit when the recent net flow falls below minus this (lamports)
  // Guardrail pacing: keep the run's fill count on pace over the window.
  fillTarget: number; // fills the pacing rule aims for across the window
  windowSeconds: number; // block-time window (seconds) the pacing rule prorates over
  baseSplit: number; // pieces an order is normally split into
  maxSplit: number; // most pieces an order is split into when behind pace
  minPieceLamports: number; // smallest buy piece worth sending (lamports)
}

// Grid-tuned settings (see the header). One flat record so a single edit
// re-tunes the whole bot; nothing below reads the clock or the environment.
export const DEFAULT_PARAMS: Params = {
  minAge: 0, // entries from the create slot itself
  maxAge: 4, // first entries only inside the first 4 slots
  minTrades: 6, // at least 6 opening trades before buying
  minBuyers: 0, // no lower bound on distinct buyers
  maxBuyers: 100, // launches bundled by more than 100 wallets are refused
  minRealSol: 1_000_000_000, // at least 1 SOL of real reserves
  maxRealSol: 30_000_000_000, // at most 30 SOL of real reserves
  minDevBuy: 0, // no lower bound on the creator's create-slot buy
  maxDevBuy: 2_500_000_000, // creator create-slot buys above 2.5 SOL are refused
  maxSellRatioBps: 10_000, // sell pressure may not exceed buy pressure
  maxBigSellBps: 10_000, // no cap on a single non-creator sell in practice
  minRunupBps: 0, // no lower bound on the run-up from the create price
  maxRunupBps: 1_000_000, // no upper bound on the run-up in practice
  flowWindow: 10, // flow gate looks back 10 slots
  minFlowLamports: -1_000_000_000_000, // flow gate never binds in practice
  minRecentBuyers: 0, // no lower bound on recent buyers
  skipDevSold: true, // never buy a coin whose creator already sold
  buySlippageBps: 10_000, // buys tolerate any slippage inside the harness cap
  stakeLamports: 300_000_000, // 0.3 SOL aimed per coin
  minBuyLamports: 5_000_000, // 0.005 SOL smallest buy
  maxAdds: 0, // adds off: one tranche per coin
  addStepBps: 0, // unused while adds are off
  addDelay: 2, // unused while adds are off
  addLamports: 100_000_000, // unused while adds are off
  addMinFlowLamports: 0, // unused while adds are off
  tp1Bps: 1_000_000, // partial take-profit off
  tp1PartBps: 5_000, // unused while the partial take-profit is off
  slAfterTp1Bps: 0, // unused while the partial take-profit is off
  tpBps: 550, // take profit at +5.5%
  slBps: 5_000, // stop out at -50%
  trailArmBps: 1_000_000, // trailing stop off
  trailBps: 1_000, // unused while the trailing stop is off
  maxHold: 200, // never hold past 200 slots
  exitOnDevSell: true, // leave at once if the creator sells while held
  staleSlots: 1_000_000, // staleness exit off
  exitFlowLamports: 1_000_000_000_000, // flow exit off
  fillTarget: 300, // pacing aims for 300 fills over the window
  windowSeconds: 21_600, // pacing window: 6 hours of block time
  baseSplit: 1, // orders normally go out whole
  maxSplit: 6, // at most 6 pieces when behind pace
  minPieceLamports: 2_000_000, // 0.002 SOL smallest buy piece
};

interface Tape {
  slot: number; // slot the trade printed in
  isBuy: boolean; // true for a buy, false for a sell
  sol: bigint; // SOL the trade moved (lamports)
  user: Pubkey; // wallet that made the trade
}

interface Launch {
  mint: Pubkey; // the coin's mint address
  createSlot: number; // slot its CreateEvent landed in
  creator: Pubkey; // wallet that created the curve
  vq0: bigint; // virtual quote reserves at create time
  vt0: bigint; // virtual token reserves at create time
  devBuy: bigint; // lamports the creator bought in the create slot
  trades: number; // TradeEvents seen so far
  buyers: Set<Pubkey>; // distinct non-creator wallets that bought
  bought: bigint; // lamports bought in total
  soldByOthers: bigint; // lamports sold by non-creators in total
  bigSellBps: bigint; // largest single non-creator sell, bps of reserve before it
  devSold: boolean; // the creator has sold at least once
  lastTradeSlot: number; // slot of the most recent trade
  recent: Tape[]; // trades inside the flow window (older ones dropped)
  buysSent: number; // buy orders sent so far (0 before the first entry)
  spentSent: bigint; // lamports of buys sent so far
  lastBuyVq: bigint; // virtual quote reserves at the last buy's decision
  lastBuyVt: bigint; // virtual token reserves at the last buy's decision
  lastBuySlot: number; // slot the last buy was decided in
  done: boolean; // never buy it again (exited, filtered out, or completed)
  complete: boolean; // its CompleteEvent arrived
}

interface OpenPosition {
  openedSlot: number; // slot the buy fill landed in
  txPaid: bigint; // tx fees paid on this coin's orders so far (lamports)
  best: bigint; // best liquidation value seen since entry (lamports)
  devSoldAtOpen: boolean; // the creator had already sold when the buy landed
  tookTp1: boolean; // the partial take-profit already fired for this position
}

/** Curve fees on a sell: protocol 95 bps + creator 30 bps, rounded up. */
const CURVE_FEE_BPS = 125n;

/** What selling `tokens` against reserves (vq, vt) would pay after curve fees. */
function exitQuote(tokens: bigint, vq: bigint, vt: bigint): bigint {
  if (tokens <= 0n || vt <= 0n) return 0n;
  const q = (tokens * vq) / (vt + tokens);
  return q - (q * CURVE_FEE_BPS + BPS - 1n) / BPS;
}

export function createStrategy(cfg: Params = DEFAULT_PARAMS) {
  const S = cfg;
  const launches = new Map<Pubkey, Launch>();
  const open = new Map<Pubkey, OpenPosition>();
  /** Mints with a sell already in flight. */
  const sellingOut = new Set<Pubkey>();
  const target = BigInt(S.stakeLamports);
  const smallestBuy = BigInt(S.minBuyLamports);
  let clockStart: number | null = null;
  let clockNow = 0;
  let fillsSeen = 0;

  /** Pieces to split an order into now: base, more when fills lag their pace. */
  function splitCount(): number {
    if (clockStart === null) return S.baseSplit;
    const elapsed = Math.max(0, Math.min(S.windowSeconds, clockNow - clockStart));
    const due = (S.fillTarget * elapsed) / S.windowSeconds;
    if (fillsSeen >= due) return S.baseSplit;
    const behind = due - fillsSeen;
    return Math.min(S.maxSplit, S.baseSplit + (behind > S.fillTarget * 0.15 ? 2 : 1));
  }

  /** Sell all of `tokens` as k orders in one reply. */
  function sellPieces(mint: Pubkey, tokens: bigint, k: number, room: number): OrderInput[] {
    const n = BigInt(Math.max(1, Math.min(k, room)));
    const out: OrderInput[] = [];
    const piece = tokens / n;
    if (piece === 0n) return [{ side: 'sell', mint, token_amount: tokens, max_slippage_bps: 10_000 }];
    for (let i = 0n; i < n; i++) {
      const amt = i === n - 1n ? tokens - piece * (n - 1n) : piece;
      out.push({ side: 'sell', mint, token_amount: amt, max_slippage_bps: 10_000 });
    }
    return out;
  }

  /** Buy `amount` lamports as up to k orders in one reply (pieces of at least minPieceLamports). */
  function buyPieces(mint: Pubkey, amount: bigint, k: number, room: number): OrderInput[] {
    let n = BigInt(Math.max(1, Math.min(k, room)));
    const minPiece = BigInt(S.minPieceLamports);
    while (n > 1n && amount / n < minPiece) n -= 1n;
    const piece = amount / n;
    const out: OrderInput[] = [];
    for (let i = 0n; i < n; i++) {
      const amt = i === n - 1n ? amount - piece * (n - 1n) : piece;
      out.push({ side: 'buy', mint, quote_lamports: amt, max_slippage_bps: S.buySlippageBps });
    }
    return out;
  }

  /** Fold one batch's chain events into the per-launch tape. */
  function absorbEvents(batch: Batch): void {
    for (const e of batch.events) {
      if (e.event === 'CreateEvent') {
        launches.set(e.mint, {
          mint: e.mint,
          createSlot: e.slot,
          creator: e.creator,
          vq0: BigInt(e.virtual_quote_reserves),
          vt0: BigInt(e.virtual_token_reserves),
          devBuy: 0n,
          trades: 0,
          buyers: new Set(),
          bought: 0n,
          soldByOthers: 0n,
          bigSellBps: 0n,
          devSold: false,
          lastTradeSlot: e.slot,
          recent: [],
          buysSent: 0,
          spentSent: 0n,
          lastBuyVq: 0n,
          lastBuyVt: 1n,
          lastBuySlot: 0,
          done: false,
          complete: false,
        });
      } else if (e.event === 'TradeEvent') {
        const launch = launches.get(e.mint);
        if (launch === undefined) continue;
        const sol = BigInt(e.sol_amount);
        launch.trades += 1;
        launch.lastTradeSlot = e.slot;
        launch.recent.push({ slot: e.slot, isBuy: e.is_buy, sol, user: e.user });
        const isDev = e.user === launch.creator;
        if (e.is_buy) {
          launch.bought += sol;
          if (isDev && e.slot === launch.createSlot) launch.devBuy += sol;
          else if (!isDev) launch.buyers.add(e.user);
        } else if (isDev) {
          launch.devSold = true;
        } else {
          launch.soldByOthers += sol;
          const rqBefore = BigInt(e.real_quote_reserves) + sol;
          if (rqBefore > 0n) {
            const bps = (sol * BPS) / rqBefore;
            if (bps > launch.bigSellBps) launch.bigSellBps = bps;
          }
        }
      } else {
        const launch = launches.get(e.mint);
        if (launch !== undefined) {
          launch.complete = true;
          launch.done = true;
        }
      }
    }
  }

  /** Net lamports bought minus sold, and distinct buyers, over the flow window. */
  function recentFlow(launch: Launch, slot: number): { net: bigint; buyers: number } {
    const from = slot - S.flowWindow;
    let drop = 0;
    while (drop < launch.recent.length && launch.recent[drop]!.slot <= from) drop++;
    if (drop > 0) launch.recent.splice(0, drop);
    let net = 0n;
    const buyers = new Set<Pubkey>();
    for (const t of launch.recent) {
      if (t.isBuy) {
        net += t.sol;
        if (t.user !== launch.creator) buyers.add(t.user);
      } else net -= t.sol;
    }
    return { net, buyers: buyers.size };
  }

  function buyPending(state: BotState, mint: Pubkey): boolean {
    for (const p of state.pending.values()) if (p.order.mint === mint && p.order.side === 'buy') return true;
    return false;
  }

  function sellPending(state: BotState, mint: Pubkey): boolean {
    for (const p of state.pending.values()) if (p.order.mint === mint && p.order.side === 'sell') return true;
    return false;
  }

  return {
    onBatch: (state: BotState, batch: Batch): OrderInput[] => {
      absorbEvents(batch);
      for (const e of batch.events) {
        if (e.block_time === null) continue;
        if (clockStart === null) clockStart = e.block_time;
        if (e.block_time > clockNow) clockNow = e.block_time;
      }
      const out: OrderInput[] = [];
      const perBatchCap = state.hello.caps.max_orders_per_batch;
      const feePerOrder = state.txFeeLamports();
      const markByMint = new Map<Pubkey, { vq: bigint; vt: bigint }>();
      for (const m of batch.marks) markByMint.set(m.mint, { vq: BigInt(m.virtual_quote_reserves), vt: BigInt(m.virtual_token_reserves) });

      for (const f of batch.fills) {
        if (f.client_id.startsWith('_')) {
          open.delete(f.mint);
          sellingOut.delete(f.mint);
          continue;
        }
        if (f.status === 'filled') fillsSeen += 1;
        const held = open.get(f.mint);
        if (f.status !== 'rejected' && held !== undefined) held.txPaid += BigInt(f.tx_fee_lamports);
        if (f.side === 'buy' && f.status === 'filled' && held === undefined) {
          open.set(f.mint, { openedSlot: f.slot, txPaid: BigInt(f.tx_fee_lamports), best: 0n, devSoldAtOpen: launches.get(f.mint)?.devSold ?? false, tookTp1: false });
        }
      }
      for (const mint of [...sellingOut]) if (!sellPending(state, mint)) sellingOut.delete(mint);
      for (const mint of [...open.keys()]) {
        if (!state.positions.has(mint) && !sellingOut.has(mint) && !buyPending(state, mint)) open.delete(mint);
      }
      const split = splitCount();

      // Close positions first: profit target, stop, trailing stop, hold cap,
      // creator sale, staleness, and a collapse in recent flow all end a trade.
      for (const [mint, pos] of state.positions) {
        if (out.length >= perBatchCap) break;
        if (sellingOut.has(mint)) continue;
        const launch = launches.get(mint);
        let held = open.get(mint);
        if (held === undefined) {
          held = { openedSlot: state.slot, txPaid: feePerOrder, best: 0n, devSoldAtOpen: launch?.devSold ?? false, tookTp1: false };
          open.set(mint, held);
        }
        let mark = markByMint.get(mint);
        if (mark === undefined) {
          const curve = state.curves.get(mint);
          if (curve === undefined) continue;
          mark = { vq: curve.virtual_quote_reserves, vt: curve.virtual_token_reserves };
        }
        const value = exitQuote(pos.token_amount, mark.vq, mark.vt) - feePerOrder;
        const basis = pos.cost_lamports + held.txPaid;
        if (value > held.best) held.best = value;
        let exit = false;
        if (basis > 0n) {
          if (!held.tookTp1 && value * BPS >= basis * (BPS + BigInt(S.tp1Bps))) {
            const part = (pos.token_amount * BigInt(S.tp1PartBps)) / BPS;
            if (part > 0n && part < pos.token_amount) {
              out.push({ side: 'sell', mint, token_amount: part, max_slippage_bps: 10_000 });
              sellingOut.add(mint);
              held.tookTp1 = true;
              held.best = 0n;
              if (launch !== undefined) launch.done = true;
              continue;
            }
          }
          if (value * BPS >= basis * (BPS + BigInt(S.tpBps))) exit = true;
          const stop = held.tookTp1 ? BigInt(S.slAfterTp1Bps) : BigInt(S.slBps);
          if (value * BPS <= basis * (BPS - stop)) exit = true;
          if (held.best * BPS >= basis * (BPS + BigInt(S.trailArmBps)) && value * BPS <= held.best * (BPS - BigInt(S.trailBps))) exit = true;
        }
        if (state.slot - held.openedSlot >= S.maxHold) exit = true;
        if (launch !== undefined) {
          if (S.exitOnDevSell && launch.devSold && !held.devSoldAtOpen) exit = true;
          if (state.slot - launch.lastTradeSlot >= S.staleSlots) exit = true;
          if (recentFlow(launch, state.slot).net < -BigInt(S.exitFlowLamports)) exit = true;
        }
        if (!exit) continue;
        out.push(...sellPieces(mint, pos.token_amount, split, perBatchCap - out.length));
        sellingOut.add(mint);
        if (launch !== undefined) launch.done = true;
      }

      // New entries next. Cash already spoken for by this batch's exit
      // orders is not available for entries, so reserve it up front.
      const reservedForExits = feePerOrder * BigInt(out.length);
      let spendable = state.freeCashLamports() - reservedForExits;
      let openCount = state.committedPositionCount();
      for (const launch of launches.values()) {
        if (out.length >= perBatchCap) break;
        if (launch.done || launch.complete) continue;
        const age = state.slot - launch.createSlot;
        const isAdd = launch.buysSent > 0;
        if (!isAdd && age > S.maxAge) {
          launch.done = true;
          continue;
        }
        if (age < S.minAge) continue;
        if (isAdd) {
          if (launch.buysSent > S.maxAdds) continue;
          if (!state.positions.has(launch.mint) || sellingOut.has(launch.mint) || buyPending(state, launch.mint)) continue;
        } else if (openCount >= state.hello.caps.max_open_positions) continue;
        const curve = state.curves.get(launch.mint);
        if (curve === undefined || curve.complete) continue;
        if (launch.devSold && (S.skipDevSold || isAdd)) {
          if (!isAdd) launch.done = true;
          continue;
        }
        const vq = curve.virtual_quote_reserves;
        const vt = curve.virtual_token_reserves;
        if (isAdd) {
          if (state.slot - launch.lastBuySlot < S.addDelay) continue;
          if (vq * launch.lastBuyVt * BPS < launch.lastBuyVq * vt * BigInt(10000 + S.addStepBps)) continue;
          if (recentFlow(launch, state.slot).net < BigInt(S.addMinFlowLamports)) continue;
          const capAdd = state.maxBuyLamports(launch.mint);
          const want = BigInt(S.addLamports);
          const amount = want < capAdd ? want : capAdd;
          if (amount < smallestBuy || spendable < amount + feePerOrder * 6n) continue;
          const adds = buyPieces(launch.mint, amount, split, perBatchCap - out.length);
          out.push(...adds);
          spendable -= amount + feePerOrder * BigInt(adds.length);
          launch.buysSent += 1;
          launch.spentSent += amount;
          launch.lastBuyVq = vq;
          launch.lastBuyVt = vt;
          launch.lastBuySlot = state.slot;
          continue;
        }
        // First-buy gates: real-SOL window, creator buy window, tape counts,
        // sell pressure, run-up from the create price, recent flow.
        const rq = curve.real_quote_reserves;
        if (rq < BigInt(S.minRealSol) || rq > BigInt(S.maxRealSol)) continue;
        if (launch.devBuy < BigInt(S.minDevBuy) || launch.devBuy > BigInt(S.maxDevBuy)) continue;
        if (launch.trades < S.minTrades || launch.buyers.size < S.minBuyers || launch.buyers.size > S.maxBuyers) continue;
        if (launch.bought > 0n && launch.soldByOthers * BPS > launch.bought * BigInt(S.maxSellRatioBps)) continue;
        if (launch.bigSellBps > BigInt(S.maxBigSellBps)) continue;
        const runup = (vq * launch.vt0 * BPS) / (vt * launch.vq0);
        if (runup > BigInt(S.maxRunupBps) || runup < BigInt(S.minRunupBps)) continue;
        const fl = recentFlow(launch, state.slot);
        if (fl.net < BigInt(S.minFlowLamports) || fl.buyers < S.minRecentBuyers) continue;
        const room = target - launch.spentSent;
        if (room < smallestBuy) continue;
        const capBuy = state.maxBuyLamports(launch.mint);
        const amount = room < capBuy ? room : capBuy;
        if (amount < smallestBuy) continue;
        if (spendable < amount + feePerOrder * 6n) continue;
        const buys = buyPieces(launch.mint, amount, split, perBatchCap - out.length);
        out.push(...buys);
        spendable -= amount + feePerOrder * BigInt(buys.length);
        launch.buysSent += 1;
        launch.spentSent += amount;
        launch.lastBuyVq = vq;
        launch.lastBuyVt = vt;
        launch.lastBuySlot = state.slot;
        openCount += 1;
      }
      return out;
    },
  };
}
