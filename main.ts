// Breadth-Tilt: a deterministic bot for the hourly Solana bars replay.
//
// Beating equal-weight buy-and-hold over 72 hours is mostly exposure
// timing: be fully invested when the broad tape rises, mostly in cash when
// it falls, and tilt toward the strongest symbols while invested. Churn is
// the enemy (10bps fee plus slippage per fill), so this bot trades on a
// slow clock with wide deadbands and only a disaster stop in between.
//
// - Probe: a modest equal-weight stake on the first tradeable bar, so an
//   immediate rally is participated in before any history exists.
// - Every 8 bars from bar 12, each symbol is scored by a
//   volatility-penalised blend of its 6h/12h/24h returns.
// - Market breadth (share of symbols above their 12-bar EMA) and the
//   median 12h return set the gross exposure target: about 95% in a broad
//   uptrend, 55% when mixed, 25% when weak, cash in a broad decline.
// - The target is split over the top 3 positive-momentum symbols above
//   trend, score-proportionally and water-filled under the weight cap.
// - Sells go first; buys follow one bar later when proceeds have landed.
// - Between checks, only a 7% drop from the peak close since entry can
//   force an exit; ordinary noise is ignored.
//
// Decisions depend only on bar closes and account state — no clock,
// randomness, or network — so two runs produce byte-identical action logs.

import { runBars, type BarsState, type OrderInput } from './vendor/makefun-bars.ts';

const CHECK_EVERY = 8;
const FIRST_CHECK = 12;
const HOLD_AT_MOST = 3;
const DEADBAND = 0.04;
const STOP = 0.07;
const PROBE = 0.35;
const SLIPPAGE_BPS = 1500;

interface Series {
  closes: number[];
  ema: number;
  peak: number;
}

const series = new Map<string, Series>();
let probed = false;
let deferred: Map<string, number> | null = null;

function get(symbol: string): Series {
  let s = series.get(symbol);
  if (!s) {
    s = { closes: [], ema: 0, peak: 0 };
    series.set(symbol, s);
  }
  return s;
}

function trailing(s: Series, bars: number): number | null {
  const n = s.closes.length;
  if (n <= bars || s.closes[n - 1 - bars]! <= 0) return null;
  return s.closes[n - 1]! / s.closes[n - 1 - bars]! - 1;
}

function vol(s: Series): number {
  const c = s.closes;
  const rs: number[] = [];
  for (let i = Math.max(1, c.length - 24); i < c.length; i++) {
    if (c[i - 1]! > 0) rs.push(Math.log(c[i]! / c[i - 1]!));
  }
  if (rs.length < 4) return 0.02;
  const mean = rs.reduce((a, b) => a + b, 0) / rs.length;
  return Math.sqrt(rs.reduce((a, r) => a + (r - mean) ** 2, 0) / rs.length);
}

function momentumScore(s: Series): number | null {
  const r6 = trailing(s, 6);
  const r12 = trailing(s, 12);
  if (r6 === null || r12 === null) return null;
  const r24 = trailing(s, 24) ?? r12;
  return (0.4 * r6 + 0.4 * r12 + 0.2 * r24) / (1 + 20 * vol(s));
}

function grossTarget(state: BarsState): number {
  let above = 0;
  let seen = 0;
  const r12: number[] = [];
  for (const { symbol } of state.hello.symbols) {
    const s = get(symbol);
    const last = s.closes[s.closes.length - 1];
    if (last === undefined) continue;
    seen++;
    if (last > s.ema) above++;
    const r = trailing(s, 12);
    if (r !== null) r12.push(r);
  }
  if (seen === 0) return 0;
  const breadth = above / seen;
  const sorted = [...r12].sort((a, b) => a - b);
  const med = sorted.length ? sorted[Math.floor(sorted.length / 2)]! : 0;
  if (breadth >= 0.57 && med > -0.01) return 0.95;
  if (breadth >= 0.43 && med > -0.04) return 0.55;
  if (breadth >= 0.29) return 0.25;
  return 0;
}

function targets(state: BarsState): Map<string, number> {
  const gross = grossTarget(state);
  const ranked: { symbol: string; score: number }[] = [];
  for (const { symbol } of state.hello.symbols) {
    const s = get(symbol);
    const score = momentumScore(s);
    const last = s.closes[s.closes.length - 1];
    if (score === null || last === undefined) continue;
    if (score > 0 && last > s.ema) ranked.push({ symbol, score });
  }
  ranked.sort((a, b) => b.score - a.score || (a.symbol < b.symbol ? -1 : 1));
  const picked = ranked.slice(0, HOLD_AT_MOST);
  const out = new Map<string, number>();
  if (!picked.length || gross <= 0) return out;
  const cap = state.hello.caps.max_weight_bps / 10000 - 0.01;
  let left = gross;
  let pool = picked.map((p) => ({ symbol: p.symbol, w: p.score + 0.01 }));
  while (pool.length && left > 0.0001) {
    const total = pool.reduce((a, p) => a + p.w, 0);
    let spent = 0;
    for (const p of pool) {
      const want = (left * p.w) / total;
      const room = cap - (out.get(p.symbol) ?? 0);
      const give = Math.min(want, room);
      out.set(p.symbol, (out.get(p.symbol) ?? 0) + give);
      spent += give;
    }
    if (spent <= 0.0001) break;
    left -= spent;
    pool = pool.filter((p) => (out.get(p.symbol) ?? 0) < cap - 0.0001);
  }
  return out;
}

function weightNow(state: BarsState, symbol: string): number {
  const pos = state.positions.get(symbol);
  if (!pos || state.equity === 0n) return 0;
  return Number(state.value(symbol, pos.qty)) / Number(state.equity);
}

function buys(state: BarsState, want: Map<string, number>): OrderInput[] {
  const orders: OrderInput[] = [];
  const minNotional = BigInt(state.hello.fees.min_notional_quote_units);
  let cash = (state.cash * 995n) / 1000n;
  for (const [symbol, w] of [...want.entries()].sort((a, b) => b[1] - a[1])) {
    const deficit = w - weightNow(state, symbol);
    if (deficit <= DEADBAND) continue;
    let amount = BigInt(Math.floor(deficit * Number(state.equity)));
    const room = state.weightRoom(symbol);
    if (amount > room) amount = room;
    if (amount > cash) amount = cash;
    if (amount < minNotional) continue;
    orders.push({ side: 'buy', symbol, notional_quote_units: amount, max_slippage_bps: SLIPPAGE_BPS });
    cash -= amount;
  }
  return orders;
}

function sells(state: BarsState, want: Map<string, number>): OrderInput[] {
  const orders: OrderInput[] = [];
  for (const [symbol, pos] of state.positions) {
    const held = weightNow(state, symbol);
    const excess = held - (want.get(symbol) ?? 0);
    if (excess <= DEADBAND || held <= 0) continue;
    const fraction = Math.min(1, excess / held);
    const qty = fraction >= 0.999 ? pos.qty : BigInt(Math.floor(Number(pos.qty) * fraction));
    if (qty > 0n) orders.push({ side: 'sell', symbol, qty, max_slippage_bps: SLIPPAGE_BPS });
  }
  return orders;
}

await runBars({
  onBatch(state, batch) {
    for (const { symbol } of state.hello.symbols) {
      const s = get(symbol);
      const close = state.close(symbol);
      if (close === null) continue;
      const price = Number(close);
      s.closes.push(price);
      s.ema = s.ema === 0 ? price : s.ema + (2 / 13) * (price - s.ema);
      s.peak = state.positions.has(symbol) ? Math.max(s.peak, price) : 0;
    }
    if (state.warmingUp) return [];

    if (deferred !== null) {
      const want = deferred;
      deferred = null;
      return buys(state, want);
    }

    if (!probed) {
      probed = true;
      const symbols = state.hello.symbols.map((x) => x.symbol).filter((x) => state.close(x) !== null);
      if (!symbols.length || state.positions.size > 0) return [];
      const each = BigInt(Math.floor((PROBE * Number(state.equity)) / symbols.length));
      if (each < BigInt(state.hello.fees.min_notional_quote_units)) return [];
      return symbols.map((symbol) => ({
        side: 'buy' as const,
        symbol,
        notional_quote_units: each,
        max_slippage_bps: SLIPPAGE_BPS,
      }));
    }

    const seq = batch.seq - state.warmupBars;
    if (seq < FIRST_CHECK || (seq - FIRST_CHECK) % CHECK_EVERY !== 0) {
      const stops: OrderInput[] = [];
      for (const [symbol, pos] of state.positions) {
        const s = get(symbol);
        const last = s.closes[s.closes.length - 1];
        if (last !== undefined && s.peak > 0 && last < s.peak * (1 - STOP)) {
          stops.push({ side: 'sell', symbol, qty: pos.qty, max_slippage_bps: SLIPPAGE_BPS });
          s.peak = 0;
        }
      }
      return stops;
    }

    const want = targets(state);
    const sellOrders = sells(state, want);
    if (sellOrders.length) {
      deferred = want;
      return sellOrders;
    }
    return buys(state, want);
  },
});
