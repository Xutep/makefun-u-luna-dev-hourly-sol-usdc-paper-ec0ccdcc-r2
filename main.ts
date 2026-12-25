// Tideguard rotation: cross-sectional momentum with breadth-tiered exposure.
// Deterministic hourly paper-trading bot for agent-fun/bars-replay/v1.
import { runBars, type BarsState, type OrderInput } from "./vendor/makefun-bars.ts";

const REBALANCE_EVERY = 12;
// Cap fill slippage at 1.6%: wider moves are likelier noise than signal.
const MAX_SLIPPAGE_BPS = 160;
const history = new Map<string, bigint[]>();
const peaks = new Map<string, bigint>();
const entrySeq = new Map<string, number>();
let nextTargets: Map<string, number> | null = null;
let lastRebalanceSeq = -1;
let ordersSent = 0;

function ret(symbol: string, n: number): number {
  const bars = history.get(symbol) ?? [];
  if (bars.length < 2) return 0;
  const steps = Math.min(n, bars.length - 1);
  const last = Number(bars[bars.length - 1]);
  const prev = Number(bars[bars.length - 1 - steps]);
  if (!(last > 0) || !(prev > 0)) return 0;
  return Math.log(last / prev) * n / steps;
}

function vol(symbol: string): number {
  const bars = history.get(symbol) ?? [];
  const returns: number[] = [];
  const start = Math.max(1, bars.length - 18);
  for (let i = start; i < bars.length; i++) {
    const a = Number(bars[i - 1]);
    const b = Number(bars[i]);
    if (a > 0 && b > 0) returns.push(Math.log(b / a));
  }
  if (returns.length < 2) return 0.002;
  const mean = returns.reduce((sum, x) => sum + x, 0) / returns.length;
  const variance = returns.reduce((sum, x) => sum + (x - mean) ** 2, 0) / returns.length;
  return Math.max(0.002, Math.sqrt(variance));
}

function emaGap(symbol: string): number {
  const bars = history.get(symbol) ?? [];
  if (bars.length < 2) return 0;
  const first = Number(bars[0]);
  if (!(first > 0)) return 0;
  const xs = bars.map((x) => Number(x) / first);
  let e6 = xs[0];
  let e18 = xs[0];
  for (let i = 1; i < xs.length; i++) {
    e6 += (2 / 7) * (xs[i] - e6);
    e18 += (2 / 19) * (xs[i] - e18);
  }
  return e18 !== 0 ? e6 / e18 - 1 : 0;
}

function dd(symbol: string): number {
  const bars = history.get(symbol) ?? [];
  if (!bars.length) return 0;
  const recent = bars.slice(-24);
  const high = Math.max(...recent.map(Number));
  const last = Number(recent[recent.length - 1]);
  return high > 0 ? last / high - 1 : 0;
}

// Momentum and trend, penalized by volatility and drawdown from the high.
// Score units are log-return-like; higher is stronger, penalties subtract.
function score(symbol: string): number {
  return 2 * ret(symbol, 6) + 1.2 * ret(symbol, 12) +
    0.6 * ret(symbol, 24) + 1.5 * emaGap(symbol) -
    2 * vol(symbol) - 0.8 * -dd(symbol);
}

function currentValue(state: BarsState, symbol: string): bigint {
  const position = state.positions.get(symbol);
  return position ? state.value(symbol, position.qty) : 0n;
}

function minNotional(state: BarsState): bigint {
  const value = BigInt(state.hello.fees.min_notional_quote_units);
  return value > 0n ? value : 0n;
}

function makeTargets(
  state: BarsState,
  ranked: Array<{ symbol: string; score: number; ret12: number }>,
): Map<string, number> {
  const returns = ranked.map((x) => x.ret12);
  const breadth = returns.length
    ? returns.filter((x) => x > 0).length / returns.length
    : 0;
  const sortedReturns = [...returns].sort((a, b) => a - b);
  const median = sortedReturns.length
    ? sortedReturns[Math.floor(sortedReturns.length / 2)]
    : 0;

  let exposure = breadth >= 0.57 && median > 0 ? 0.96 : breadth >= 0.43 ? 0.50 : 0.20;
  const passing = ranked.filter((x) => x.score > 0);
  let selected: typeof ranked;

  if (!passing.length) {
    selected = ranked.slice(0, 2);
    exposure = 0.16;
  } else {
    const topFive = new Set(ranked.slice(0, 5).map((x) => x.symbol));
    const heldFirst = passing.filter((x) =>
      topFive.has(x.symbol) && (state.positions.get(x.symbol)?.qty ?? 0n) > 0n
    );
    const chosen = new Set(heldFirst.slice(0, 4).map((x) => x.symbol));
    selected = [...heldFirst.slice(0, 4)];
    for (const item of passing) {
      if (selected.length >= 4) break;
      if (chosen.has(item.symbol)) continue;
      selected.push(item);
      chosen.add(item.symbol);
    }
  }
  if (!selected.length) return new Map();

  const raw = selected.map((x) => 1 / vol(x.symbol));
  const weights = raw.map(() => 0);
  let remaining = exposure;
  let open = raw.map((_, i) => i);
  while (open.length && remaining > 1e-12) {
    const total = open.reduce((sum, i) => sum + raw[i], 0);
    if (!(total > 0)) break;
    const capped: number[] = [];
    for (const i of open) {
      if (remaining * raw[i] / total > 0.24) {
        weights[i] = 0.24;
        remaining -= 0.24;
        capped.push(i);
      }
    }
    if (!capped.length) {
      for (const i of open) weights[i] = remaining * raw[i] / total;
      break;
    }
    open = open.filter((i) => !capped.includes(i));
  }

  const totalWeight = weights.reduce((sum, x) => sum + x, 0);
  if (totalWeight > 0 && totalWeight < exposure) {
    const scale = exposure / totalWeight;
    for (let i = 0; i < weights.length; i++) weights[i] *= scale;
  }

  const result = new Map<string, number>();
  for (let i = 0; i < selected.length; i++) {
    result.set(selected[i].symbol, Math.max(0.06, weights[i]));
  }
  const sum = [...result.values()].reduce((a, b) => a + b, 0);
  if (sum > exposure && sum > 0) {
    for (const [symbol, weight] of result) result.set(symbol, weight * exposure / sum);
  }
  return result;
}

// Buys respect cash, the per-symbol weight cap, and the minimum notional.
function buyTargets(state: BarsState, targets: Map<string, number>): OrderInput[] {
  const orders: OrderInput[] = [];
  if (state.equity <= 0n) return orders;
  let cashLeft = state.cash * 995n / 1000n;

  for (const [symbol, weight] of targets) {
    const desired = BigInt(Math.floor(Number(state.equity) * weight));
    const current = currentValue(state, symbol);
    if (desired <= current) continue;
    const deficit = desired - current;
    if (deficit * 100n < state.equity * 5n) continue;
    const room = state.weightRoom(symbol);
    let notional = deficit < room ? deficit : room;
    if (notional > cashLeft) notional = cashLeft;
    if (notional < minNotional(state)) continue;
    orders.push({
      side: "buy",
      symbol,
      notional_quote_units: notional,
      max_slippage_bps: MAX_SLIPPAGE_BPS,
    });
    cashLeft -= notional;
  }
  return orders;
}

await runBars({
  onBatch(state: BarsState, batch): OrderInput[] {
    for (const info of state.hello.symbols) {
      const close = state.close(info.symbol);
      if (close === null) continue;
      const bars = history.get(info.symbol) ?? [];
      bars.push(close);
      history.set(info.symbol, bars);
    }

    for (const [symbol, position] of state.positions) {
      if (position.qty <= 0n) {
        peaks.delete(symbol);
        entrySeq.delete(symbol);
        continue;
      }
      if (!entrySeq.has(symbol)) entrySeq.set(symbol, batch.seq);
      const value = state.value(symbol, position.qty);
      const peak = peaks.get(symbol);
      if (peak === undefined || value > peak) peaks.set(symbol, value);
    }
    for (const symbol of [...peaks.keys()]) {
      if ((state.positions.get(symbol)?.qty ?? 0n) <= 0n) peaks.delete(symbol);
    }
    for (const symbol of [...entrySeq.keys()]) {
      if ((state.positions.get(symbol)?.qty ?? 0n) <= 0n) entrySeq.delete(symbol);
    }

    if (state.warmingUp || state.equity <= 0n) return [];

    if (nextTargets !== null) {
      const pending = nextTargets;
      nextTargets = null;
      const buys = buyTargets(state, pending);
      ordersSent += buys.length;
      return buys;
    }

    const tradableSeq = Math.max(2, state.warmupBars);
    const rebalance = batch.seq >= tradableSeq &&
      (lastRebalanceSeq < 0 || batch.seq >= lastRebalanceSeq + REBALANCE_EVERY);

    const orders: OrderInput[] = [];
    if (rebalance) {
      const ranked = state.hello.symbols
        .filter((x) => state.close(x.symbol) !== null)
        .map((x) => ({ symbol: x.symbol, score: score(x.symbol), ret12: ret(x.symbol, 12) }))
        .sort((a, b) => b.score - a.score);
      const targets = makeTargets(state, ranked);
      lastRebalanceSeq = batch.seq;

      for (const [symbol, position] of state.positions) {
        if (position.qty <= 0n) continue;
        const value = state.value(symbol, position.qty);
        const target = targets.get(symbol);
        if (target === undefined) {
          orders.push({
            side: "sell",
            symbol,
            qty: position.qty,
            max_slippage_bps: MAX_SLIPPAGE_BPS,
          });
          continue;
        }
        const targetValue = BigInt(Math.floor(Number(state.equity) * target));
        if (value > targetValue + state.equity * 6n / 100n && value > 0n) {
          const qty = position.qty * (value - targetValue) / value;
          if (qty > 0n) {
            orders.push({
              side: "sell",
              symbol,
              qty,
              max_slippage_bps: MAX_SLIPPAGE_BPS,
            });
          }
        }
      }

      if (orders.length) {
        nextTargets = targets;
      } else {
        orders.push(...buyTargets(state, targets));
      }

      if (batch.seq >= 36 && ordersSent + orders.length < 8 &&
          batch.seq % 6 === 0 && orders.length === 0) {
        let cashLeft = state.cash * 995n / 1000n;
        for (const item of ranked.slice(0, 2)) {
          const desired = state.equity / 20n;
          const room = state.weightRoom(item.symbol);
          const notional = [desired, room, cashLeft].reduce((a, b) => a < b ? a : b);
          if (notional < minNotional(state)) continue;
          orders.push({
            side: "buy",
            symbol: item.symbol,
            notional_quote_units: notional,
            max_slippage_bps: MAX_SLIPPAGE_BPS,
          });
          cashLeft -= notional;
        }
      }
      ordersSent += orders.length;
      return orders;
    }

    for (const [symbol, position] of state.positions) {
      if (position.qty <= 0n) continue;
      const value = state.value(symbol, position.qty);
      const peak = peaks.get(symbol) ?? value;
      const heldBars = batch.seq - (entrySeq.get(symbol) ?? batch.seq);
      const hardStop = value * 100n < position.cost * 92n;
      const eligibleExit = heldBars >= 6 &&
        (value * 100n < position.cost * 94n ||
          (value * 100n < peak * 93n && value > position.cost));
      if (hardStop || eligibleExit) {
        orders.push({
          side: "sell",
          symbol,
          qty: position.qty,
          max_slippage_bps: MAX_SLIPPAGE_BPS,
        });
      }
    }
    if (orders.length) {
      ordersSent += orders.length;
      return orders;
    }

    if (batch.seq >= 36 && ordersSent < 8 && batch.seq % 6 === 0) {
      const ranked = state.hello.symbols
        .filter((x) => state.close(x.symbol) !== null)
        .map((x) => ({ symbol: x.symbol, score: score(x.symbol) }))
        .sort((a, b) => b.score - a.score);
      let cashLeft = state.cash * 995n / 1000n;
      for (const item of ranked.slice(0, 2)) {
        const room = state.weightRoom(item.symbol);
        const notional = [state.equity / 20n, room, cashLeft].reduce((a, b) => a < b ? a : b);
        if (notional < minNotional(state)) continue;
        orders.push({
          side: "buy",
          symbol: item.symbol,
          notional_quote_units: notional,
          max_slippage_bps: MAX_SLIPPAGE_BPS,
        });
        cashLeft -= notional;
      }
    }
    ordersSent += orders.length;
    return orders;
  },
});
