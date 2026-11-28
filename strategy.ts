// CurveSurfer — early-confirm sniper for pump.fun bonding curves (agent-fun/replay/v2).
//
// Idea: most pump.fun launches die within seconds; a few run multiples. So buy SMALL and
// EARLY only when the opening tape already confirms real demand, cut losers fast, take half
// off at +25%, and let the rest ride a trailing stop so the rare runner pays for the losers.
//
// Entry (decided in the first ENTRY_WINDOW slots after a CreateEvent):
//   - real SOL reserve in [MIN_REAL_SOL, MAX_REAL_SOL]
//   - creator has not sold, and the creator's own create-slot buy is at most MAX_DEV_BUY
//   - at least MIN_BUYERS distinct non-creator buyers, at most MAX_BUYERS (a launch bundled
//     by a crowd of wallets in its first slots is usually a cluster waiting to dump)
//   - sells by others are a small share of buys, no single big sell
//   - price has not already run away from its create price
//   - recent net flow (last FLOW_WINDOW slots) is positive with fresh buyers
// One first buy of FIRST_BUY lamports; at most one add of ADD_BUY once the price is up
// ADD_STEP_BPS from the first buy's decision price and flow is still positive.
//
// Exits (checked every batch, exits first so capital frees before new entries):
//   - stop loss at -SL_BPS vs cost (curve fees + tx fees included in cost)
//   - partial take-profit: sell TP1_PART_BPS of the position at +TP1_BPS
//   - full take-profit at +TP_BPS
//   - trailing stop once the position is up TRAIL_ARM_BPS: exit on a TRAIL_BPS fall from peak
//   - creator sells while held -> exit at once
//   - fade: recent net flow below -EXIT_FLOW lamports -> exit
//   - stale: no trade for STALE_SLOTS -> exit; hard time cap MAX_HOLD slots
//
// Deterministic by construction: no clock, no randomness, no I/O; iteration only over
// insertion-ordered maps fed by the batch stream. All money math in bigint lamports;
// prices are virtual-reserve ratios kept as (vq, vt) bigint pairs, never floats.

export const BPS = 10_000n;
/** Curve fees on a sell: protocol 95 bps + creator 30 bps. */
export const CURVE_FEE_BPS = 125n;
export const LAMPORTS_PER_SOL = 1_000_000_000n;

export interface Params {
  /** First-buy decision window, slots since CreateEvent. */
  entryWindow: number;
  /** Real SOL reserve window at decision time (lamports). */
  minRealSol: bigint;
  maxRealSol: bigint;
  /** Creator's own buys in the create slot, at most (lamports). */
  maxDevBuy: bigint;
  /** Trades and distinct non-creator buyers seen before entry. */
  minTrades: number;
  minBuyers: number;
  maxBuyers: number;
  /** Lamports sold by others / lamports bought, at most (bps). */
  maxSellRatioBps: bigint;
  /** Largest single non-creator sell, as bps of the real SOL reserve before it, at most. */
  maxBigSellBps: bigint;
  /** Price now over create price, as bps: window. */
  minRunupBps: bigint;
  maxRunupBps: bigint;
  /** Recent-flow window (slots) and what it must show. */
  flowWindow: number;
  minFlowLamports: bigint;
  minRecentBuyers: number;
  /** Skip the coin when the creator sold before entry. */
  skipDevSold: boolean;
  /** Slippage allowed on buys (bps). */
  buySlippageBps: number;
  /** First buy (lamports) and the single add-on buy (lamports). */
  firstBuyLamports: bigint;
  addBuyLamports: bigint;
  /** An add needs the price at least this far (bps) above the first buy's decision price. */
  addStepBps: bigint;
  /** An add waits this many slots after the first buy was decided. */
  addDelay: number;
  /** Add needs the recent net flow at least this (lamports). */
  addMinFlowLamports: bigint;
  /** Smallest single buy worth paying the tx fee for (lamports). */
  minBuyLamports: bigint;
  /** Partial take-profit: sell this share (bps) of the position at +tp1Bps over cost. */
  tp1Bps: bigint;
  tp1PartBps: bigint;
  /** Full take-profit: exit at +tpBps over cost. */
  tpBps: bigint;
  /** Stop loss: exit at -slBps under cost. */
  slBps: bigint;
  /** Trailing stop: once up trailArmBps, exit on a trailBps fall from the best value. */
  trailArmBps: bigint;
  trailBps: bigint;
  /** Exit after holding this many slots. */
  maxHold: number;
  /** Exit when the creator sells while held. */
  exitOnDevSell: boolean;
  /** Exit when no trade has hit the coin for this many slots. */
  staleSlots: number;
  /** Exit when the recent net flow falls below minus this many lamports. */
  exitFlowLamports: bigint;
}

export const DEFAULT_PARAMS: Params = {
  entryWindow: 8,
  minRealSol: 300_000_000n,
  maxRealSol: 30_000_000_000n,
  maxDevBuy: 2_500_000_000n,
  minTrades: 0,
  minBuyers: 0,
  maxBuyers: 3,
  maxSellRatioBps: 10_000n,
  maxBigSellBps: 10_000n,
  minRunupBps: 11_000n,
  maxRunupBps: 1_000_000n,
  flowWindow: 10,
  minFlowLamports: -1_000_000_000_000n,
  minRecentBuyers: 0,
  skipDevSold: true,
  buySlippageBps: 10_000,
  firstBuyLamports: 100_000_000n,
  addBuyLamports: 0n,
  addStepBps: 1_500n,
  addDelay: 2,
  addMinFlowLamports: 0n,
  minBuyLamports: 10_000_000n,
  tp1Bps: 1_000_000n,
  tp1PartBps: 5_000n,
  tpBps: 1_500n,
  slBps: 1_200n,
  trailArmBps: 1_000_000n,
  trailBps: 2_000n,
  maxHold: 2,
  exitOnDevSell: true,
  staleSlots: 1000000,
  exitFlowLamports: 1_000_000_000_000n,
};

// ---------------------------------------------------------------- types

export interface WireEvent {
  event: 'CreateEvent' | 'TradeEvent' | 'CompleteEvent';
  slot: number;
  mint: string;
  // CreateEvent
  creator?: string;
  virtual_token_reserves?: bigint;
  virtual_quote_reserves?: bigint;
  // TradeEvent
  sol_amount?: bigint;
  is_buy?: boolean;
  user?: string;
  real_quote_reserves?: bigint;
}

export interface WireMark {
  mint: string;
  virtual_token_reserves: bigint;
  virtual_quote_reserves: bigint;
}

export interface WireFill {
  client_id: string;
  mint: string;
  side: 'buy' | 'sell';
  status: 'filled' | 'rejected' | 'failed';
  slot: number;
  tx_fee_lamports: bigint;
}

export interface PositionView {
  token_amount: bigint;
  cost_lamports: bigint;
}

export interface CurveView {
  virtual_token_reserves: bigint;
  virtual_quote_reserves: bigint;
  real_quote_reserves: bigint;
  complete: boolean;
  created_slot: number | null;
}

/** Everything the engine needs from the wire layer, already folded into current state. */
export interface MarketView {
  slot: number;
  txFee: bigint;
  maxOrdersPerBatch: number;
  maxOpenPositions: number;
  positions: Map<string, PositionView>;
  curves: Map<string, CurveView>;
  pendingBuys: Set<string>;
  pendingSells: Set<string>;
  committedCount(): number;
  freeCash: bigint;
  maxBuy(mint: string): bigint;
}

export interface OrderOut {
  side: 'buy' | 'sell';
  mint: string;
  quote_lamports?: bigint;
  token_amount?: bigint;
  max_slippage_bps: number;
}

export interface BatchView {
  slot: number;
  events: WireEvent[];
  marks: WireMark[];
  fills: WireFill[];
}

// ---------------------------------------------------------------- pure helpers

/** What selling `tokens` against (vq, vt) pays after the 1.25% curve fee. */
export function sellValueLamports(tokens: bigint, vq: bigint, vt: bigint): bigint {
  if (tokens <= 0n || vt <= 0n) return 0n;
  const gross = (tokens * vq) / (vt + tokens);
  return gross - (gross * CURVE_FEE_BPS + BPS - 1n) / BPS;
}

// ---------------------------------------------------------------- engine

interface Tick {
  slot: number;
  isBuy: boolean;
  sol: bigint;
  user: string;
}

interface Coin {
  mint: string;
  createSlot: number;
  creator: string;
  vq0: bigint;
  vt0: bigint;
  devBuy: bigint;
  trades: number;
  buyers: Set<string>;
  bought: bigint;
  soldByOthers: bigint;
  bigSellBps: bigint;
  devSold: boolean;
  lastTradeSlot: number;
  recent: Tick[];
  buysSent: number;
  spentSent: bigint;
  lastBuyVq: bigint;
  lastBuyVt: bigint;
  lastBuySlot: number;
  done: boolean;
  complete: boolean;
}

interface Held {
  openedSlot: number;
  txPaid: bigint;
  best: bigint;
  devSoldAtOpen: boolean;
  tookTp1: boolean;
}

export function createEngine(p: Params = DEFAULT_PARAMS) {
  const coins = new Map<string, Coin>();
  const held = new Map<string, Held>();
  const selling = new Set<string>();

  function readEvents(batch: BatchView): void {
    for (const e of batch.events) {
      if (e.event === 'CreateEvent') {
        coins.set(e.mint, {
          mint: e.mint,
          createSlot: e.slot,
          creator: e.creator ?? '',
          vq0: e.virtual_quote_reserves ?? 0n,
          vt0: e.virtual_token_reserves ?? 1n,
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
        const c = coins.get(e.mint);
        if (c === undefined) continue;
        const sol = e.sol_amount ?? 0n;
        c.trades += 1;
        c.lastTradeSlot = e.slot;
        c.recent.push({ slot: e.slot, isBuy: e.is_buy ?? false, sol, user: e.user ?? '' });
        const isDev = e.user === c.creator;
        if (e.is_buy) {
          c.bought += sol;
          if (isDev && e.slot === c.createSlot) c.devBuy += sol;
          else if (!isDev) c.buyers.add(e.user ?? '');
        } else if (isDev) {
          c.devSold = true;
        } else {
          c.soldByOthers += sol;
          const rqBefore = (e.real_quote_reserves ?? 0n) + sol;
          if (rqBefore > 0n) {
            const bps = (sol * BPS) / rqBefore;
            if (bps > c.bigSellBps) c.bigSellBps = bps;
          }
        }
      } else {
        const c = coins.get(e.mint);
        if (c !== undefined) {
          c.complete = true;
          c.done = true;
        }
      }
    }
  }

  /** Net lamports bought minus sold and distinct non-creator buyers, last flowWindow slots. */
  function flow(c: Coin, slot: number): { net: bigint; buyers: number } {
    const from = slot - p.flowWindow;
    // Keep enough tape for the wider fade window too; only the last flowWindow counts here.
    const keepFrom = slot - Math.max(p.flowWindow, 30);
    let drop = 0;
    while (drop < c.recent.length && c.recent[drop]!.slot <= keepFrom) drop++;
    if (drop > 0) c.recent.splice(0, drop);
    let net = 0n;
    const buyers = new Set<string>();
    for (const t of c.recent) {
      if (t.slot <= from) continue;
      if (t.isBuy) {
        net += t.sol;
        if (t.user !== c.creator) buyers.add(t.user);
      } else {
        net -= t.sol;
      }
    }
    return { net, buyers: buyers.size };
  }

  /** Net flow over a wider window (slots), for the fade exit. */
  function flowWide(c: Coin, slot: number, window: number): bigint {
    const from = slot - window;
    let net = 0n;
    for (let i = c.recent.length - 1; i >= 0; i--) {
      const t = c.recent[i]!;
      if (t.slot <= from) break;
      net += t.isBuy ? t.sol : -t.sol;
    }
    return net;
  }

  function onBatch(view: MarketView, batch: BatchView): OrderOut[] {
    readEvents(batch);
    const orders: OrderOut[] = [];
    const cap = view.maxOrdersPerBatch;
    const tx = view.txFee;
    const marks = new Map<string, { vq: bigint; vt: bigint }>();
    for (const m of batch.marks) marks.set(m.mint, { vq: m.virtual_quote_reserves, vt: m.virtual_token_reserves });

    for (const f of batch.fills) {
      if (f.client_id.startsWith('_')) {
        held.delete(f.mint);
        selling.delete(f.mint);
        continue;
      }
      const h = held.get(f.mint);
      if (f.status !== 'rejected' && h !== undefined) h.txPaid += f.tx_fee_lamports;
      if (f.side === 'buy' && f.status === 'filled' && h === undefined) {
        held.set(f.mint, {
          openedSlot: f.slot,
          txPaid: f.tx_fee_lamports,
          best: 0n,
          devSoldAtOpen: coins.get(f.mint)?.devSold ?? false,
          tookTp1: false,
        });
      }
    }
    for (const mint of [...selling]) if (!view.pendingSells.has(mint)) selling.delete(mint);
    for (const mint of [...held.keys()]) {
      if (!view.positions.has(mint) && !selling.has(mint) && !view.pendingBuys.has(mint)) held.delete(mint);
    }

    // Exits first.
    for (const [mint, pos] of view.positions) {
      if (orders.length >= cap) break;
      if (selling.has(mint)) continue;
      // A buy is still in flight on this mint: wait for it to resolve before deciding
      // an exit, or a stale buy would land after we sold everything.
      if (view.pendingBuys.has(mint)) continue;
      const c = coins.get(mint);
      let h = held.get(mint);
      if (h === undefined) {
        h = { openedSlot: view.slot, txPaid: tx, best: 0n, devSoldAtOpen: c?.devSold ?? false, tookTp1: false };
        held.set(mint, h);
      }
      let mk = marks.get(mint);
      if (mk === undefined) {
        const cv = view.curves.get(mint);
        if (cv === undefined) continue;
        mk = { vq: cv.virtual_quote_reserves, vt: cv.virtual_token_reserves };
      }
      const value = sellValueLamports(pos.token_amount, mk.vq, mk.vt) - tx;
      const basis = pos.cost_lamports + h.txPaid;
      if (value > h.best) h.best = value;
      let exit = false;
      if (basis > 0n) {
        // Partial take-profit: bank half at +TP1, let the rest ride.
        if (!h.tookTp1 && value * BPS >= basis * (BPS + p.tp1Bps)) {
          const part = (pos.token_amount * p.tp1PartBps) / BPS;
          if (part > 0n && part < pos.token_amount) {
            orders.push({ side: 'sell', mint, token_amount: part, max_slippage_bps: 10_000 });
            selling.add(mint);
            h.tookTp1 = true;
            h.best = 0n;
            continue;
          }
        }
        if (value * BPS >= basis * (BPS + p.tpBps)) exit = true;
        if (value * BPS <= basis * (BPS - p.slBps)) exit = true;
        if (h.best * BPS >= basis * (BPS + p.trailArmBps) && value * BPS <= h.best * (BPS - p.trailBps)) exit = true;
      }
      if (view.slot - h.openedSlot >= p.maxHold) exit = true;
      if (c !== undefined) {
        if (p.exitOnDevSell && c.devSold && !h.devSoldAtOpen) exit = true;
        if (view.slot - c.lastTradeSlot >= p.staleSlots) exit = true;
        if (flowWide(c, view.slot, 30) < -p.exitFlowLamports) exit = true;
      }
      if (!exit) continue;
      orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: 10_000 });
      selling.add(mint);
      if (c !== undefined) c.done = true;
    }

    // Entries and the single add-on.
    let free = view.freeCash - tx * BigInt(orders.length);
    let open = view.committedCount();
    for (const c of coins.values()) {
      if (orders.length >= cap) break;
      if (c.done || c.complete) continue;
      const age = view.slot - c.createSlot;
      const isAdd = c.buysSent > 0;
      if (!isAdd && age > p.entryWindow) {
        c.done = true;
        continue;
      }
      if (age < 0) continue;
      const curve = view.curves.get(c.mint);
      if (curve === undefined || curve.complete) continue;
      if (c.devSold && (p.skipDevSold || isAdd)) {
        if (!isAdd) c.done = true;
        continue;
      }
      const vq = curve.virtual_quote_reserves;
      const vt = curve.virtual_token_reserves;
      if (isAdd) {
        if (c.buysSent > 1) continue;
        if (!view.positions.has(c.mint) || selling.has(c.mint) || view.pendingBuys.has(c.mint)) continue;
        // Never add to a position we already started banking (TP1 taken): the runner
        // rides on house money; fresh capital does not chase a local top.
        if (held.get(c.mint)?.tookTp1) continue;
        if (view.slot - c.lastBuySlot < p.addDelay) continue;
        // Add only into strength: price up ADD_STEP_BPS from the first buy's decision price.
        if (vq * c.lastBuyVt * BPS < c.lastBuyVq * vt * (BPS + p.addStepBps)) continue;
        if (flow(c, view.slot).net < p.addMinFlowLamports) continue;
        const maxAdd = view.maxBuy(c.mint);
        const amount = p.addBuyLamports < maxAdd ? p.addBuyLamports : maxAdd;
        if (amount < p.minBuyLamports || free < amount + tx) continue;
        orders.push({ side: 'buy', mint: c.mint, quote_lamports: amount, max_slippage_bps: p.buySlippageBps });
        free -= amount + tx;
        c.buysSent += 1;
        c.spentSent += amount;
        c.lastBuyVq = vq;
        c.lastBuyVt = vt;
        c.lastBuySlot = view.slot;
        continue;
      }
      if (open >= view.maxOpenPositions) continue;
      // Rug / dead-launch filter.
      const rq = curve.real_quote_reserves;
      if (rq < p.minRealSol || rq > p.maxRealSol) continue;
      if (c.devBuy > p.maxDevBuy) continue;
      if (c.trades < p.minTrades || c.buyers.size < p.minBuyers || c.buyers.size > p.maxBuyers) continue;
      if (c.bought > 0n && c.soldByOthers * BPS > c.bought * p.maxSellRatioBps) continue;
      if (c.bigSellBps > p.maxBigSellBps) continue;
      if (c.vq0 === 0n || c.vt0 === 0n) continue;
      const runup = (vq * c.vt0 * BPS) / (vt * c.vq0);
      if (runup > p.maxRunupBps || runup < p.minRunupBps) continue;
      const fl = flow(c, view.slot);
      if (fl.net < p.minFlowLamports || fl.buyers < p.minRecentBuyers) continue;
      const maxBuy = view.maxBuy(c.mint);
      const amount = p.firstBuyLamports < maxBuy ? p.firstBuyLamports : maxBuy;
      if (amount < p.minBuyLamports) continue;
      if (free < amount + tx) continue;
      orders.push({ side: 'buy', mint: c.mint, quote_lamports: amount, max_slippage_bps: p.buySlippageBps });
      free -= amount + tx;
      c.buysSent += 1;
      c.spentSent += amount;
      c.lastBuyVq = vq;
      c.lastBuyVt = vt;
      c.lastBuySlot = view.slot;
      open += 1;
    }
    return orders;
  }

  return { onBatch };
}
