// EarlyRunner — buy the hottest new pump.fun launches in their first minute.
//
// Idea: most new pump.fun coins spike and fade within minutes, and a
// bonding-curve price can never fall below its creation price. The coins
// that pay are the ones that prove themselves immediately: within their
// first ~45 slots they have already run 20-30% above creation on 3+ SOL
// of real reserves with buyers stepping in trade after trade. Buy one
// fixed 0.03 SOL tranche as soon as that shows up, then let the spike
// run to +50% or cut it at -25%.
//
// Entry — a coin qualifies under tier 1 OR tier 2 (all must hold at
// decision time):
//   tier 1: age <= 30 slots, run-up over creation price within [5%, 25%],
//           real SOL reserves >= 3 SOL, >= 4 buys among its last 6 trades
//   tier 2: age <= 45 slots, run-up within [5%, 30%],
//           real SOL reserves >= 3 SOL, >= 5 buys among its last 8 trades
//   both tiers: not held, no buy pending, not inside the post-exit
//   cooldown, the buy fits the 1%-of-real-reserve size cap, cash allows it.
// One fixed tranche per coin, never split; one buy in flight per coin.
// (In practice the price jumps in big steps on these tiny curves, so
// almost every entry lands at a 20-30% run-up; the lower run bound
// rarely binds.)
//
// Exits (full position, first trigger wins):
//   - take-profit at +50% over entry cost
//   - stop-loss at -25% under entry cost
//   - hold limit of 600 slots (~4 minutes)
// After any exit the coin is on cooldown for 300 slots.
//
// What did NOT work on the dev window (kept out deliberately):
//   - buying higher run-ups (30-40%+) or older coins — the spike is over
//   - dip-buying after a pullback, momentum-chasing, sniping the first
//     trades — all lost money in sweeps
//   - a rebound exit (sell on a bounce after a drawdown) — it fired on
//     noise and cost ~0.03 SOL, so it is not in this bot
//   - smaller tranches / lower reserve floors — the 2-3 SOL coins lost
//
// Deterministic: every decision comes from harness state and slot numbers
// only. No clock, no randomness, no network, no environment.

import type { Batch, BotState, OrderInput } from './vendor/makefun-bot.ts';

export interface EntryTier {
  maxAgeSlots: number;
  minRealLamports: bigint;
  runMinBps: number;
  runMaxBps: number;
  flowWindow: number;
  flowMinBuys: number;
  requireLastBuy: boolean;
}

export interface Params {
  tier1: EntryTier;
  tier2: EntryTier;
  trancheLamports: bigint;
  takeProfitBps: number;
  stopLossBps: number;
  maxHoldSlots: number;
  cooldownSlots: number;
  slippageBps: number;
}

export const DEFAULT_PARAMS: Params = {
  tier1: {
    maxAgeSlots: 30,
    minRealLamports: 3_000_000_000n,
    runMinBps: 500,
    runMaxBps: 2500,
    flowWindow: 6,
    flowMinBuys: 4,
    requireLastBuy: false,
  },
  tier2: {
    maxAgeSlots: 45,
    minRealLamports: 3_000_000_000n,
    runMinBps: 500,
    runMaxBps: 3000,
    flowWindow: 8,
    flowMinBuys: 5,
    requireLastBuy: false,
  },
  trancheLamports: 30_000_000n,
  takeProfitBps: 5000,
  stopLossBps: 2500,
  maxHoldSlots: 600,
  cooldownSlots: 300,
  slippageBps: 500,
};

// Price as a fraction (virtual quote reserves / virtual token reserves).
interface Price {
  n: bigint;
  d: bigint;
}

interface MintTrack {
  first: Price;
  createdSlot: number;
  firstSeenSlot: number;
  buys: boolean[];
  lastIsBuy: boolean;
  cooldownUntil: number;
}

interface PosTrack {
  buySlot: number;
  cost: bigint;
  tokens: bigint;
}

// priceA >= priceB ?
function gte(a: Price, b: Price): boolean {
  return a.n * b.d >= b.n * a.d;
}

// (a - b) / b in bps, rounded toward zero; negative when a < b.
function bpsDiff(a: Price, b: Price): bigint {
  const num = a.n * b.d - b.n * a.d;
  return (num * 10000n) / (b.n * a.d);
}

export function createStrategy(params: Params = DEFAULT_PARAMS) {
  const mints = new Map<string, MintTrack>();
  const held = new Map<string, PosTrack>();
  const maxFlowWindow = Math.max(params.tier1.flowWindow, params.tier2.flowWindow);

  function trackMint(mint: string, slot: number): MintTrack {
    let t = mints.get(mint);
    if (t === undefined) {
      t = { first: { n: 0n, d: 1n }, createdSlot: slot, firstSeenSlot: slot, buys: [], lastIsBuy: false, cooldownUntil: -1 };
      mints.set(mint, t);
    }
    return t;
  }

  function onBatch(state: BotState, batch: Batch): OrderInput[] {
    const slot = state.slot;
    const orders: OrderInput[] = [];
    const pendingBuy = new Set<string>();
    const pendingSell = new Set<string>();
    for (const p of state.pending.values()) {
      if (p.order.side === 'buy') pendingBuy.add(p.order.mint);
      else pendingSell.add(p.order.mint);
    }

    // --- fold this batch's fills into our books ---
    for (const f of batch.fills) {
      if (f.status !== 'filled') continue;
      if (f.side === 'buy') {
        const price = priceOf(state, f.mint);
        if (price !== null) {
          held.set(f.mint, { buySlot: f.slot, cost: BigInt(f.quote_lamports), tokens: BigInt(f.token_amount) });
        }
      } else if (!f.client_id.startsWith('_')) {
        // Our own sell: start the cooldown; a harness close needs none.
        const t = mints.get(f.mint);
        if (t !== undefined) t.cooldownUntil = f.slot + params.cooldownSlots;
        held.delete(f.mint);
      } else {
        held.delete(f.mint);
      }
    }

    // --- fold this batch's events into per-mint tracks ---
    for (const e of batch.events) {
      if (e.event === 'CreateEvent') {
        const t = trackMint(e.mint, e.slot);
        t.createdSlot = e.slot;
        t.firstSeenSlot = e.slot;
        t.first = { n: BigInt(e.virtual_quote_reserves), d: BigInt(e.virtual_token_reserves) };
      } else if (e.event === 'TradeEvent') {
        const t = trackMint(e.mint, e.slot);
        const price: Price = { n: BigInt(e.virtual_quote_reserves), d: BigInt(e.virtual_token_reserves) };
        if (t.first.n === 0n) t.first = price;
        t.buys.push(e.is_buy);
        if (t.buys.length > maxFlowWindow) t.buys.shift();
        t.lastIsBuy = e.is_buy;
      }
    }

    // --- sync held positions with the account (covers fills we missed) ---
    for (const [mint, pos] of state.positions) {
      if (held.has(mint)) continue;
      const price = priceOf(state, mint);
      if (price === null) continue;
      held.set(mint, { buySlot: slot, cost: pos.cost_lamports, tokens: pos.token_amount });
    }
    for (const mint of [...held.keys()]) {
      if (!state.positions.has(mint)) held.delete(mint);
    }

    // --- exits: take-profit, stop-loss, hold limit ---
    const selling = new Set<string>();
    for (const [mint, pos] of held) {
      if (pendingSell.has(mint)) continue;
      const price = priceOf(state, mint);
      if (price === null) continue;
      // Current value of the holding vs its cost, in bps.
      const valueNum = pos.tokens * price.n;
      const valueDen = price.d;
      const gainBps = ((valueNum - pos.cost * valueDen) * 10000n) / (pos.cost * valueDen);
      const exit =
        gainBps >= BigInt(params.takeProfitBps) ||
        gainBps <= -BigInt(params.stopLossBps) ||
        slot - pos.buySlot >= params.maxHoldSlots;
      if (exit) {
        orders.push({ side: 'sell', mint, token_amount: pos.tokens, max_slippage_bps: params.slippageBps });
        selling.add(mint);
      }
    }

    // --- entries: tier 1 or tier 2 ---
    const txFee = state.txFeeLamports();
    for (const [mint, curve] of state.curves) {
      if (orders.length >= 16) break;
      if (selling.has(mint)) continue;
      if (state.positions.has(mint) || held.has(mint) || pendingBuy.has(mint)) continue;
      if (curve.complete) continue;
      const t = mints.get(mint);
      if (t === undefined) continue;
      if (slot < t.cooldownUntil) continue;
      const age = slot - (curve.created_slot ?? t.firstSeenSlot);
      if (age < 0) continue;
      const price: Price = { n: curve.virtual_quote_reserves, d: curve.virtual_token_reserves };
      if (price.d === 0n || t.first.n === 0n) continue;
      const runBps = bpsDiff(price, t.first);
      const buysIn = (w: number): number => {
        let c = 0;
        for (let i = Math.max(0, t.buys.length - w); i < t.buys.length; i++) if (t.buys[i]) c++;
        return c;
      };
      const tierOk = (tier: EntryTier): boolean => {
        if (age > tier.maxAgeSlots) return false;
        if (curve.real_quote_reserves < tier.minRealLamports) return false;
        if (runBps < BigInt(tier.runMinBps) || runBps > BigInt(tier.runMaxBps)) return false;
        if (t.buys.length < tier.flowWindow || (tier.requireLastBuy && !t.lastIsBuy)) return false;
        return buysIn(tier.flowWindow) >= tier.flowMinBuys;
      };
      if (!tierOk(params.tier1) && !tierOk(params.tier2)) continue;
      if (state.maxBuyLamports(mint) < params.trancheLamports) continue;
      if (state.committedPositionCount() >= state.hello.caps.max_open_positions) break;
      if (state.freeCashLamports() < params.trancheLamports + txFee) break;
      orders.push({ side: 'buy', mint, quote_lamports: params.trancheLamports, max_slippage_bps: params.slippageBps });
    }

    return orders;
  }

  function priceOf(state: BotState, mint: string): Price | null {
    const c = state.curves.get(mint);
    if (c === undefined || c.virtual_token_reserves === 0n) return null;
    return { n: c.virtual_quote_reserves, d: c.virtual_token_reserves };
  }

  return { onBatch };
}
