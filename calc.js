// Perp cockpit maths. Pure functions, no network. Linear USDT-margined perpetuals.
(function (root) {
  'use strict';
  const fin = x => typeof x === 'number' && isFinite(x);

  // Pick Bybit's risk-limit tier for a position value. Bybit reports rates either
  // as decimals (0.005) or as percents (0.5); detect the unit from IM x max leverage.
  function normTiers(list) {
    return (list || []).map(t => {
      const mm = +t.maintenanceMargin, im = +t.initialMargin, ml = +t.maxLeverage;
      const scale = (im && ml && im * ml > 10) ? 100 : 1;
      return { limit: +t.riskLimitValue, mmr: mm / scale, imr: im / scale, maxLev: ml, ded: +t.mmDeduction || 0 };
    }).filter(t => fin(t.limit) && fin(t.mmr)).sort((a, b) => a.limit - b.limit);
  }
  function pickTier(tiers, notional) {
    if (!tiers || !tiers.length) return null;
    return tiers.find(t => notional <= t.limit) || tiers[tiers.length - 1];
  }

  // Bybit's published isolated-margin formula (USDT perpetual), extra margin = 0.
  function liqIsolated(side, E, Q, L, mmr, ded) {
    ded = ded || 0;
    if (side === 'long') return (E * Q - E * Q / L - ded) / (Q * (1 - mmr));
    return (E * Q + E * Q / L + ded) / (Q * (1 + mmr));
  }
  // Cross margin, assuming this is the only open position and the whole wallet backs it.
  // Liquidates when equity (wallet - fees + unrealised P&L) falls to maintenance margin,
  // with maintenance margin = value x MMR - deduction + estimated fee to close.
  function liqCross(side, E, Q, wallet, mmr, ded, fee) {
    ded = ded || 0; fee = fee || 0;
    const eq = wallet - Q * E * fee;            // after the opening fee
    const fc = Q * E * fee;                     // estimated fee to close
    if (side === 'long') { const p = (Q * E - eq - ded + fc) / (Q * (1 - mmr)); return p > 0 ? p : 0; }
    return (Q * E + eq + ded - fc) / (Q * (1 + mmr));
  }
  // Leverage at which isolated liquidation lands exactly on the stop.
  function levAtStop(side, E, S, Q, mmr, ded) {
    ded = ded || 0;
    const d = side === 'long' ? (E * Q - ded - S * Q * (1 - mmr)) : (S * Q * (1 + mmr) - E * Q - ded);
    return d > 0 ? E * Q / d : Infinity;
  }
  const floorStep = (q, step) => step > 0 ? Math.floor(q / step + 1e-9) * step : q;

  /* plan({side, entry, stop, risk, account, lev, fee, mode, mmr, ded, tiers, qtyStep, minQty}) */
  function plan(p) {
    const out = { errors: [], warnings: [] };
    const { side, entry: E, stop: S, lev: L } = p;
    const fee = (p.fee || 0);
    if (!(E > 0) || !(S > 0)) { out.errors.push('Enter an entry and a stop price.'); return out; }
    if (side === 'long' && S >= E) { out.errors.push('For a long, the stop has to sit below the entry.'); return out; }
    if (side === 'short' && S <= E) { out.errors.push('For a short, the stop has to sit above the entry.'); return out; }
    if (!(p.risk > 0)) { out.errors.push('Enter how much you are willing to lose.'); return out; }
    if (!(L >= 1)) { out.errors.push('Leverage has to be 1x or more.'); return out; }
    const dist = Math.abs(E - S);
    let Q = p.risk / dist;
    const raw = Q;
    if (p.qtyStep > 0) Q = floorStep(Q, p.qtyStep);
    if (!(Q > 0)) { out.errors.push('Your risk is too small for the minimum size step at this stop distance.'); return out; }
    const N = Q * E;
    let mmr = p.mmr, ded = p.ded || 0, tier = null;
    if (p.tiers && p.tiers.length && p.mmrAuto !== false) { tier = pickTier(p.tiers, N); mmr = tier.mmr; ded = tier.ded; }
    if (fin(p.dedOverride)) ded = p.dedOverride;
    if (!fin(mmr)) mmr = 0.005;
    const im = N / L;
    const openFee = N * fee, closeFeeStop = Q * S * fee;
    const lossAtStop = Q * dist + openFee + closeFeeStop;
    const liq = p.mode === 'cross' ? liqCross(side, E, Q, p.account, mmr, ded, fee) : liqIsolated(side, E, Q, L, mmr, ded);
    const beforeStop = side === 'long' ? liq >= S : liq <= S;
    const stopToLiq = side === 'long' ? S - liq : liq - S;
    const tps = [1, 2, 3].map(k => {
      const px = side === 'long' ? E + k * dist : E - k * dist;
      const gross = Q * k * dist;
      return { k, px, gross, net: gross - openFee - Q * px * fee };
    });
    Object.assign(out, {
      qty: Q, rawQty: raw, notional: N, im, openFee, lossAtStop, riskActual: Q * dist,
      liq, liqDistPct: Math.abs(E - liq) / E * 100, stopDistPct: dist / E * 100,
      stopToLiq, stopToLiqPct: stopToLiq / E * 100, beforeStop, mmr, ded, tier,
      levAtStop: p.mode === 'cross' ? null : levAtStop(side, E, S, Q, mmr, ded),
      marginPct: p.account > 0 ? im / p.account * 100 : null, effLev: p.account > 0 ? N / p.account : null, tps
    });
    if (beforeStop) out.warnings.push('Liquidation comes before your stop. The stop would never fill.');
    if (p.mode !== 'cross' && p.account > 0 && im > p.account) out.warnings.push('The margin needed is more than your account size.');
    if (tier && L > tier.maxLev) out.warnings.push(`Bybit allows at most ${tier.maxLev}x at this position size.`);
    if (p.minQty > 0 && Q < p.minQty) out.warnings.push(`Size is below Bybit's minimum order of ${p.minQty}.`);
    return out;
  }

  // Funding over a holding period. Positive rate: longs pay shorts.
  // Returns signed USDT: negative = you pay.
  function carry(side, notional, rate, intervalH, hours) {
    const n = hours / (intervalH || 8);
    const pay = notional * rate * n;
    return side === 'long' ? -pay : pay;
  }
  const annualise = (rate, intervalH) => rate * (24 / (intervalH || 8)) * 365 * 100;

  // Journal maths.
  function tradeStats(t) {
    const sgn = t.side === 'short' ? -1 : 1;
    const rpu = Math.abs(t.entry - t.stop);
    if (!(t.exit > 0)) return { open: true, r: null, pnl: null };
    const move = sgn * (t.exit - t.entry);
    return { open: false, r: rpu > 0 ? move / rpu : null, pnl: move * (t.qty || 0) - (t.fees || 0) };
  }
  function journalStats(trades) {
    const closed = trades.map(t => ({ t, s: tradeStats(t) })).filter(x => !x.s.open);
    const wins = closed.filter(x => x.s.pnl > 0), losses = closed.filter(x => x.s.pnl < 0);
    const rs = closed.map(x => x.s.r).filter(fin);
    const gw = wins.reduce((a, x) => a + x.s.pnl, 0), gl = -losses.reduce((a, x) => a + x.s.pnl, 0);
    return {
      total: trades.length, closed: closed.length, open: trades.length - closed.length,
      winRate: closed.length ? wins.length / closed.length * 100 : null,
      avgR: rs.length ? rs.reduce((a, b) => a + b, 0) / rs.length : null,
      pnl: closed.reduce((a, x) => a + x.s.pnl, 0),
      profitFactor: gl > 0 ? gw / gl : (gw > 0 ? Infinity : null),
      bestR: rs.length ? Math.max(...rs) : null, worstR: rs.length ? Math.min(...rs) : null
    };
  }

  const api = { normTiers, pickTier, liqIsolated, liqCross, levAtStop, plan, carry, annualise, tradeStats, journalStats, floorStep };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.PC = api;
})(typeof window !== 'undefined' ? window : this);
