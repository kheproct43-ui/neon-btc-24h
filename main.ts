import {
  BPS,
  runBars,
  type Bar,
  type BarsState,
  type BuyInput,
  type OrderInput,
  type SellInput,
} from './vendor/makefun-bars.ts';

const MAX_SLIPPAGE_BPS = 100;
const FAST_SPAN = 30;
const MID_SPAN = 90;
const SLOW_SPAN = 240;
const RSI_SPAN = 14;
const ATR_SPAN = 24;
const BB_SPAN = 36;

interface Ema {
  span: number;
  warm: number[];
  value: number | null;
}

interface State24h {
  fast: Ema;
  mid: Ema;
  slow: Ema;
  midHist: number[];
  closes: number[];
  prevClose: number | null;
  avgGain: number | null;
  avgLoss: number | null;
  rsiGains: number[];
  rsiLosses: number[];
  atr: number | null;
  trWarm: number[];
  depthEma: number | null;
  peakClose: number;
  barsHeld: number;
  bounceMode: boolean;
  cooldownUntil: number;
}

function mkEma(span: number): Ema {
  return { span, warm: [], value: null };
}

function stepEma(e: Ema, x: number): number | null {
  if (e.value !== null) {
    e.value += (2 / (e.span + 1)) * (x - e.value);
    return e.value;
  }
  e.warm.push(x);
  if (e.warm.length === e.span) {
    let s = 0;
    for (let i = 0; i < e.warm.length; i++) s += e.warm[i];
    e.value = s / e.span;
  }
  return e.value;
}

function createState(): State24h {
  return {
    fast: mkEma(FAST_SPAN),
    mid: mkEma(MID_SPAN),
    slow: mkEma(SLOW_SPAN),
    midHist: [],
    closes: [],
    prevClose: null,
    avgGain: null,
    avgLoss: null,
    rsiGains: [],
    rsiLosses: [],
    atr: null,
    trWarm: [],
    depthEma: null,
    peakClose: 0,
    barsHeld: 0,
    bounceMode: false,
    cooldownUntil: 0,
  };
}

function updateState(st: State24h, bar: Bar): void {
  const c = Number(bar.c);
  const h = Number(bar.h);
  const l = Number(bar.l);
  const d = bar.c_depth.length > 0 ? Number(bar.c_depth[0]) : 900_000_000_000;

  stepEma(st.fast, c);
  const midVal = stepEma(st.mid, c);
  stepEma(st.slow, c);

  if (midVal !== null) {
    st.midHist.push(midVal);
    if (st.midHist.length > 10) st.midHist.shift();
  }

  if (st.prevClose !== null) {
    const diff = c - st.prevClose;
    const gain = diff > 0 ? diff : 0;
    const loss = diff < 0 ? -diff : 0;
    if (st.avgGain === null || st.avgLoss === null) {
      st.rsiGains.push(gain);
      st.rsiLosses.push(loss);
      if (st.rsiGains.length === RSI_SPAN) {
        let sg = 0;
        let sl = 0;
        for (let i = 0; i < RSI_SPAN; i++) {
          sg += st.rsiGains[i];
          sl += st.rsiLosses[i];
        }
        st.avgGain = sg / RSI_SPAN;
        st.avgLoss = sl / RSI_SPAN;
      }
    } else {
      st.avgGain = (st.avgGain * (RSI_SPAN - 1) + gain) / RSI_SPAN;
      st.avgLoss = (st.avgLoss * (RSI_SPAN - 1) + loss) / RSI_SPAN;
    }

    const tr1 = h - l;
    const tr2 = Math.abs(h - st.prevClose);
    const tr3 = Math.abs(l - st.prevClose);
    const trueRange = tr1 >= tr2 ? (tr1 >= tr3 ? tr1 : tr3) : tr2 >= tr3 ? tr2 : tr3;
    if (st.atr === null) {
      st.trWarm.push(trueRange);
      if (st.trWarm.length === ATR_SPAN) {
        let sum = 0;
        for (let i = 0; i < ATR_SPAN; i++) sum += st.trWarm[i];
        st.atr = sum / ATR_SPAN;
      }
    } else {
      st.atr = (st.atr * (ATR_SPAN - 1) + trueRange) / ATR_SPAN;
    }
  }

  st.depthEma = st.depthEma === null ? d : st.depthEma + (2 / 31) * (d - st.depthEma);
  st.closes.push(c);
  if (st.closes.length > BB_SPAN) st.closes.shift();
  st.prevClose = c;
}

function getRsi(st: State24h): number {
  if (st.avgGain === null || st.avgLoss === null) return 50;
  if (st.avgLoss === 0) return st.avgGain === 0 ? 50 : 100;
  return 100 - 100 / (1 + st.avgGain / st.avgLoss);
}

function getZScore(st: State24h, close: number): number {
  const n = st.closes.length;
  if (n < 16) return 0;
  let sum = 0;
  for (let i = 0; i < n; i++) sum += st.closes[i];
  const mean = sum / n;
  let v = 0;
  for (let i = 0; i < n; i++) {
    const dx = st.closes[i] - mean;
    v += dx * dx;
  }
  const std = Math.sqrt(v / n);
  return std <= 1e-9 ? 0 : (close - mean) / std;
}

function calcBuyTranche(
  cash: bigint,
  equity: bigint,
  posValue: bigint,
  targetWeightBps: number,
  maxTranche: bigint,
  minNotional: bigint,
  maxWeightBps: bigint,
): bigint {
  const capped = BigInt(targetWeightBps) < maxWeightBps ? BigInt(targetWeightBps) : maxWeightBps;
  const targetVal = (equity * capped) / BPS;
  if (targetVal <= posValue) return 0n;
  let delta = targetVal - posValue;
  if (delta > maxTranche) delta = maxTranche;
  if (delta > cash) delta = cash;
  return delta >= minNotional ? delta : 0n;
}

function calcSellTranche(
  heldQty: bigint,
  posValue: bigint,
  equity: bigint,
  targetWeightBps: number,
  maxTranche: bigint,
  minNotional: bigint,
): bigint {
  if (heldQty <= 0n || posValue <= 0n) return 0n;
  const targetVal = (equity * BigInt(targetWeightBps)) / BPS;
  if (targetVal >= posValue) return 0n;
  const gap = posValue - targetVal;
  if (targetWeightBps === 0 && (posValue <= maxTranche || posValue - maxTranche < minNotional)) {
    return heldQty;
  }
  const sellQuote = gap > maxTranche ? maxTranche : gap;
  if (sellQuote < minNotional) return targetWeightBps === 0 ? heldQty : 0n;
  if (posValue - sellQuote < minNotional) return targetWeightBps === 0 ? heldQty : 0n;
  const qty = (heldQty * sellQuote) / posValue;
  return qty > heldQty ? heldQty : qty;
}

const states = new Map<string, State24h>();
let liveBars = 0;
let filledTrades = 0;

await runBars({
  onBatch(state: BarsState, batch) {
    for (const f of batch.fills) {
      if (f.status === 'filled') filledTrades++;
    }

    const freshBars = new Map<string, Bar>();
    for (const bar of batch.bars) {
      let st = states.get(bar.symbol);
      if (st === undefined) {
        st = createState();
        states.set(bar.symbol, st);
      }
      updateState(st, bar);
      freshBars.set(bar.symbol, bar);
    }

    if (state.warmingUp) return [];
    liveBars++;

    const { caps, fees } = state.hello;
    const minNotional = BigInt(fees.min_notional_quote_units);
    const maxWeightBps = BigInt(caps.max_weight_bps);
    const equity = state.equity;
    const cash = state.cash;
    const orders: OrderInput[] = [];

    for (const { symbol } of state.hello.symbols) {
      const bar = freshBars.get(symbol);
      if (!bar) continue;
      const st = states.get(symbol)!;
      const held = state.positions.get(symbol);
      const close = Number(bar.c);
      const open = Number(bar.o);
      const depthQuote = bar.c_depth.length > 0 ? Number(bar.c_depth[0]) : 900_000_000_000;
      const posValue = held ? state.value(symbol, held.qty) : 0n;

      if (held && held.qty > 0n) {
        st.barsHeld++;
        if (close > st.peakClose) st.peakClose = close;
      } else {
        st.barsHeld = 0;
        st.peakClose = close;
        st.bounceMode = false;
      }

      const fast = st.fast.value;
      const mid = st.mid.value;
      const slow = st.slow.value;
      const rsi = getRsi(st);
      const z = getZScore(st, close);
      const atrFrac = st.atr !== null && close > 0 ? st.atr / close : 0.0016;
      const midSlope =
        st.midHist.length >= 10
          ? (st.midHist[st.midHist.length - 1] - st.midHist[0]) / close
          : 0;
      const fastMidBps = fast !== null && mid !== null && mid > 0 ? ((fast - mid) / mid) * 10000 : 0;
      const midSlowBps = mid !== null && slow !== null && slow > 0 ? ((mid - slow) / slow) * 10000 : 0;
      const depthOk = st.depthEma === null || depthQuote >= st.depthEma * 0.6;

      // 5-tranche ultra-low-impact TWAP (~20% equity per bar => ~2 bps price impact!)
      const normalTranche = BigInt(
        Math.max(Number(minNotional) + 1_000_000, Math.floor(Math.min(Number(equity) * 0.21, depthQuote * 0.00028))),
      );
      const urgentTranche = BigInt(
        Math.max(Number(minNotional) + 1_000_000, Math.floor(Number(equity) * 0.45)),
      );

      const unrealizedBps =
        held && held.cost > 0n ? ((Number(posValue) - Number(held.cost)) / Number(held.cost)) * 10000 : 0;

      // 1. Risk stops
      let stopTriggered = false;
      if (held && held.qty > 0n) {
        const hardStopBps = -Math.max(150, Math.min(260, atrFrac * 10000 * 5.0));
        const trailDistFrac = Math.max(0.0095, Math.min(0.022, atrFrac * 3.5));
        if (unrealizedBps <= hardStopBps) {
          stopTriggered = true;
          st.cooldownUntil = liveBars + 24;
        } else if (unrealizedBps >= 150 && close <= st.peakClose * (1 - trailDistFrac)) {
          stopTriggered = true;
          st.cooldownUntil = liveBars + 15;
        } else if (z >= 3.4 && rsi >= 84 && unrealizedBps >= 180) {
          stopTriggered = true;
          st.cooldownUntil = liveBars + 15;
        } else if (st.bounceMode && (z >= 0.6 || unrealizedBps >= 90 || st.barsHeld >= 60)) {
          stopTriggered = true;
          st.cooldownUntil = liveBars + 8;
        }
      }

      // 2. Multi-hour trend + oversold mean-reversion target exposure
      let targetWeightBps = held ? Math.round((Number(posValue) * 10000) / Math.max(1, Number(equity))) : 0;
      let useUrgent = false;

      if (stopTriggered) {
        targetWeightBps = 0;
        useUrgent = true;
      } else if (fast !== null && mid !== null) {
        const slowOk = slow === null ? true : midSlowBps > -8.0;
        const strongUp = fastMidBps > 12.0 && slowOk && midSlope > 0.0002 && rsi < 72 && z < 2.1;
        const holdUp = fastMidBps > 2.0 && slowOk && midSlope > -0.00005;
        const oversoldStabilize =
          z <= -2.4 && rsi <= 24 && close > open && depthOk && liveBars >= st.cooldownUntil;
        const bearBreak = fastMidBps < -16.0 && midSlope < -0.00025;

        if (strongUp && liveBars >= st.cooldownUntil && depthOk) {
          targetWeightBps = 9700;
          st.bounceMode = false;
        } else if (holdUp && held && !st.bounceMode) {
          targetWeightBps = Math.max(targetWeightBps, 9700);
        } else if (oversoldStabilize && !held) {
          targetWeightBps = 5500;
          st.bounceMode = true;
        } else if (bearBreak && !st.bounceMode) {
          targetWeightBps = 0;
          useUrgent = fastMidBps < -28;
        }
      }

      // 3. Execute TWAP rebalance
      const tranche = useUrgent ? urgentTranche : normalTranche;
      let sentOrder = false;

      if (held && held.qty > 0n) {
        const sellQty = calcSellTranche(held.qty, posValue, equity, targetWeightBps, tranche, minNotional);
        if (sellQty > 0n) {
          const sOrder: SellInput = {
            side: 'sell',
            symbol,
            qty: sellQty,
            max_slippage_bps: MAX_SLIPPAGE_BPS,
          };
          orders.push(sOrder);
          sentOrder = true;
        }
      }

      if (!sentOrder && targetWeightBps > 0) {
        const buyNotional = calcBuyTranche(
          cash,
          equity,
          posValue,
          targetWeightBps,
          tranche,
          minNotional,
          maxWeightBps,
        );
        if (buyNotional > 0n) {
          const bOrder: BuyInput = {
            side: 'buy',
            symbol,
            notional_quote_units: buyNotional,
            max_slippage_bps: MAX_SLIPPAGE_BPS,
          };
          orders.push(bOrder);
          sentOrder = true;
        }
      }

      // 4. Minimal 1-trade guardrail safety net in case of an entire 24h bear market
      if (!sentOrder && filledTrades === 0 && !held && liveBars >= 1200 && cash >= minNotional + 4_000_000n) {
        orders.push({
          side: 'buy',
          symbol,
          notional_quote_units: minNotional + 4_000_000n,
          max_slippage_bps: MAX_SLIPPAGE_BPS,
        });
      }

      if (orders.length >= caps.max_orders_per_bar) break;
    }

    return orders;
  },
});
