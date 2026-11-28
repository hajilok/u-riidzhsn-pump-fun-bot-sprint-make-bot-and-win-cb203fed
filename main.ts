// CurveSurfer — pump.fun replay trading bot for agent-fun/replay/v2.
//
// Self-contained: speaks the NDJSON protocol on stdin/stdout directly (hello -> batch*
// -> done, one reply per batch echoing its seq). No vendored client, no dependencies.
// Run by the grader as `node main.ts` (Node 22 strips the types).
//
// Strategy lives in strategy.ts (early-confirm sniper: small buys on launches whose
// opening tape already shows real demand, fast stop-loss, partial take-profit at +25%,
// full exit at +60% or on a trailing stop). This file owns only the wire and the state
// the strategy reads: cash, positions, per-curve reserves, pending orders.

import { createEngine, DEFAULT_PARAMS, type BatchView, type MarketView, type WireEvent, type WireFill, type WireMark } from './strategy.ts';

const PROTOCOL = 'agent-fun/replay/v2';
const LAMPORTS_PER_SOL = 1_000_000_000n;
const BPS = 10_000n;
const PUBKEY_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const CLIENT_ID_RE = /^[A-Za-z0-9-][A-Za-z0-9_-]{0,63}$/;

interface Hello {
  protocol: string;
  seed: string;
  capital: { lamports: string };
  caps: { max_open_positions: number; max_order_bps_of_real_reserve: number; max_orders_per_batch: number };
  latency_slots: number;
  fees: { base_fee_lamports: string; priority_fee_lamports: string };
}

interface Curve {
  mint: string;
  created_slot: number | null;
  virtual_token_reserves: bigint;
  virtual_quote_reserves: bigint;
  real_token_reserves: bigint;
  real_quote_reserves: bigint;
  reserves_slot: number;
  complete: boolean;
}

interface Pending {
  side: 'buy' | 'sell';
  mint: string;
  amount: bigint;
}

class State {
  hello: Hello;
  seq = -1;
  slot = -1;
  cash: bigint;
  positions = new Map<string, { token_amount: bigint; cost_lamports: bigint }>();
  curves = new Map<string, Curve>();
  pending = new Map<string, Pending>();
  #used = new Set<string>();
  #next = 1;

  constructor(hello: Hello) {
    this.hello = hello;
    this.cash = BigInt(hello.capital.lamports);
  }

  clientId(): string {
    for (;;) {
      const id = `o${this.#next++}`;
      if (!this.#used.has(id)) {
        this.#used.add(id);
        return id;
      }
    }
  }

  txFee(): bigint {
    return BigInt(this.hello.fees.base_fee_lamports) + BigInt(this.hello.fees.priority_fee_lamports);
  }

  maxBuy(mint: string): bigint {
    const c = this.curves.get(mint);
    if (c === undefined || c.complete) return 0n;
    return (c.real_quote_reserves * BigInt(this.hello.caps.max_order_bps_of_real_reserve)) / BPS;
  }

  committedCount(): number {
    const mints = new Set<string>(this.positions.keys());
    for (const p of this.pending.values()) if (p.side === 'buy') mints.add(p.mint);
    return mints.size;
  }

  freeCash(): bigint {
    const tx = this.txFee();
    let free = this.cash;
    for (const p of this.pending.values()) {
      free -= tx;
      if (p.side === 'buy') free -= p.amount;
    }
    return free;
  }

  applyBatch(msg: any): void {
    this.seq = msg.seq;
    this.slot = msg.slot;
    for (const f of msg.fills ?? []) this.pending.delete(f.client_id);
    if (msg.account) {
      this.cash = BigInt(msg.account.cash_lamports);
      this.positions.clear();
      for (const p of msg.account.positions ?? []) {
        const tokens = BigInt(p.token_amount);
        if (tokens > 0n) {
          this.positions.set(p.mint, { token_amount: tokens, cost_lamports: BigInt(p.cost_lamports) });
        }
      }
    }
    for (const m of msg.marks ?? []) {
      const c = this.curves.get(m.mint);
      if (c !== undefined && m.slot < c.reserves_slot) continue;
      const curve = c ?? this.newCurve(m.mint, null, m.slot);
      curve.virtual_token_reserves = BigInt(m.virtual_token_reserves);
      curve.virtual_quote_reserves = BigInt(m.virtual_quote_reserves);
      curve.real_token_reserves = BigInt(m.real_token_reserves);
      curve.real_quote_reserves = BigInt(m.real_quote_reserves);
      curve.reserves_slot = m.slot;
    }
    for (const e of msg.events ?? []) {
      if (e.event === 'CreateEvent') {
        const curve = this.newCurve(e.mint, e.slot, e.slot);
        curve.virtual_token_reserves = BigInt(e.virtual_token_reserves);
        curve.virtual_quote_reserves = BigInt(e.virtual_quote_reserves);
        curve.real_token_reserves = BigInt(e.real_token_reserves);
        curve.real_quote_reserves = 0n;
      } else if (e.event === 'TradeEvent') {
        const curve = this.curves.get(e.mint) ?? this.newCurve(e.mint, null, e.slot);
        curve.virtual_token_reserves = BigInt(e.virtual_token_reserves);
        curve.virtual_quote_reserves = BigInt(e.virtual_quote_reserves);
        curve.real_token_reserves = BigInt(e.real_token_reserves);
        curve.real_quote_reserves = BigInt(e.real_quote_reserves);
        curve.reserves_slot = e.slot;
      } else if (e.event === 'CompleteEvent') {
        const curve = this.curves.get(e.mint) ?? this.newCurve(e.mint, null, e.slot);
        curve.complete = true;
      }
    }
  }

  newCurve(mint: string, created: number | null, slot: number): Curve {
    const curve: Curve = {
      mint,
      created_slot: created,
      virtual_token_reserves: 0n,
      virtual_quote_reserves: 0n,
      real_token_reserves: 0n,
      real_quote_reserves: 0n,
      reserves_slot: slot,
      complete: false,
    };
    this.curves.set(mint, curve);
    return curve;
  }

  toView(): MarketView {
    const pendingBuys = new Set<string>();
    const pendingSells = new Set<string>();
    for (const p of this.pending.values()) (p.side === 'buy' ? pendingBuys : pendingSells).add(p.mint);
    return {
      slot: this.slot,
      txFee: this.txFee(),
      maxOrdersPerBatch: this.hello.caps.max_orders_per_batch,
      maxOpenPositions: this.hello.caps.max_open_positions,
      positions: this.positions,
      curves: this.curves,
      pendingBuys,
      pendingSells,
      committedCount: () => this.committedCount(),
      freeCash: this.freeCash(),
      maxBuy: (mint: string) => this.maxBuy(mint),
    };
  }
}

function toWireEvent(e: any): WireEvent {
  if (e.event === 'CreateEvent') {
    return {
      event: 'CreateEvent',
      slot: e.slot,
      mint: e.mint,
      creator: e.creator,
      virtual_token_reserves: BigInt(e.virtual_token_reserves),
      virtual_quote_reserves: BigInt(e.virtual_quote_reserves),
    };
  }
  if (e.event === 'TradeEvent') {
    return {
      event: 'TradeEvent',
      slot: e.slot,
      mint: e.mint,
      sol_amount: BigInt(e.sol_amount),
      is_buy: e.is_buy,
      user: e.user,
      real_quote_reserves: BigInt(e.real_quote_reserves),
    };
  }
  return { event: 'CompleteEvent', slot: e.slot, mint: e.mint };
}

async function main(): Promise<void> {
  const engine = createEngine(DEFAULT_PARAMS);
  let state: State | null = null;
  let batches = 0;
  let buf = '';

  const out = process.stdout;
  const writeLine = (text: string): Promise<void> =>
    new Promise((resolve) => {
      if (out.write(text)) resolve();
      else out.once('drain', resolve);
    });

  for await (const chunk of process.stdin) {
    buf += chunk.toString('utf-8');
    let nl: number;
    while ((nl = buf.indexOf('\n')) !== -1) {
      const line = buf.slice(0, nl).replace(/\r$/, '');
      buf = buf.slice(nl + 1);
      if (line.trim() === '') continue;
      const msg = JSON.parse(line);
      if (msg.type === 'hello') {
        if (state !== null) throw new Error('second hello');
        if (msg.protocol !== PROTOCOL) throw new Error(`unsupported protocol ${msg.protocol}`);
        state = new State(msg as Hello);
      } else if (msg.type === 'batch') {
        if (state === null) throw new Error('batch before hello');
        state.applyBatch(msg);
        const batch: BatchView = {
          slot: msg.slot,
          events: (msg.events ?? []).map(toWireEvent),
          marks: (msg.marks ?? []).map(
            (m: any): WireMark => ({
              mint: m.mint,
              virtual_token_reserves: BigInt(m.virtual_token_reserves),
              virtual_quote_reserves: BigInt(m.virtual_quote_reserves),
            }),
          ),
          fills: (msg.fills ?? []).map(
            (f: any): WireFill => ({
              client_id: f.client_id,
              mint: f.mint,
              side: f.side,
              status: f.status,
              slot: f.slot,
              tx_fee_lamports: BigInt(f.tx_fee_lamports),
            }),
          ),
        };
        const decided = engine.onBatch(state.toView(), batch);
        if (decided.length > state.hello.caps.max_orders_per_batch) {
          throw new Error(`batch ${msg.seq}: ${decided.length} orders over max_orders_per_batch`);
        }
        const orders = [];
        for (const o of decided) {
          if (!PUBKEY_RE.test(o.mint)) throw new Error(`bad mint ${o.mint}`);
          const client_id = state.clientId();
          if (!CLIENT_ID_RE.test(client_id)) throw new Error(`bad client_id ${client_id}`);
          if (o.side === 'buy') {
            orders.push({
              side: 'buy',
              client_id,
              mint: o.mint,
              quote_lamports: (o.quote_lamports ?? 0n).toString(),
              max_slippage_bps: o.max_slippage_bps,
            });
            state.pending.set(client_id, { side: 'buy', mint: o.mint, amount: o.quote_lamports ?? 0n });
          } else {
            orders.push({
              side: 'sell',
              client_id,
              mint: o.mint,
              token_amount: (o.token_amount ?? 0n).toString(),
              max_slippage_bps: o.max_slippage_bps,
            });
            state.pending.set(client_id, { side: 'sell', mint: o.mint, amount: o.token_amount ?? 0n });
          }
        }
        await writeLine(`${JSON.stringify({ type: 'reply', seq: msg.seq, orders })}\n`);
        batches++;
      } else if (msg.type === 'done') {
        console.error(`done after ${batches} batches; final cash ${state?.cash ?? 0n} lamports`);
        return;
      } else {
        throw new Error(`unknown message type ${msg.type}`);
      }
    }
  }
  throw new Error(state === null ? 'input ended before hello' : `input ended before done (after ${batches} batches)`);
}

await main();
