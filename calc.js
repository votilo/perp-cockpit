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


  // ---------- setup analysis ----------
  // Candles: [{t,o,h,l,c}] ascending. The newest bar is still forming, so ATR and swings use closed bars only.
  function atr(c, n) {
    n = n || 14;
    if (!c || c.length < n + 1) return null;
    const tr = [];
    for (let k = 1; k < c.length; k++) tr.push(Math.max(c[k].h - c[k].l, Math.abs(c[k].h - c[k - 1].c), Math.abs(c[k].l - c[k - 1].c)));
    let a = tr.slice(0, n).reduce((s, x) => s + x, 0) / n;           // Wilder: seed with a simple mean, then smooth
    for (let k = n; k < tr.length; k++) a = (a * (n - 1) + tr[k]) / n;
    return a;
  }
  function realisedVol(c, perYear) {
    if (!c || c.length < 3) return null;
    const r = []; for (let k = 1; k < c.length; k++) r.push(Math.log(c[k].c / c[k - 1].c));
    const m = r.reduce((s, x) => s + x, 0) / r.length;
    const v = r.reduce((s, x) => s + (x - m) ** 2, 0) / (r.length - 1);
    return Math.sqrt(v * perYear) * 100;
  }
  // A swing high is a bar whose high is above the k bars on each side (a "fractal"); same for lows.
  function pivots(c, k) {
    k = k || 3; const highs = [], lows = [];
    for (let i = k; i < c.length - k; i++) {
      let hi = true, lo = true;
      for (let j = i - k; j <= i + k; j++) { if (j === i) continue; if (c[j].h >= c[i].h) hi = false; if (c[j].l <= c[i].l) lo = false; }
      if (hi) highs.push({ t: c[i].t, px: c[i].h });
      if (lo) lows.push({ t: c[i].t, px: c[i].l });
    }
    return { highs, lows };
  }
  function roundStep(px) { return Math.pow(10, Math.floor(Math.log10(px)) - 1); }

  /* levels({price, tfName, c1 (chosen tf closed), c4 (4h closed), day (closed daily), week (closed weekly), atrV})
     -> [{px, kind, label, why}] */
  function levels(o) {
    const out = [];
    const add = (px, kind, label, why) => { if (fin(px) && px > 0) out.push({ px, kind, label, why }); };
    const tfp = (c, name, k, n) => {
      const recent = c.slice(-n); const pv = pivots(recent, k);
      for (const x of pv.highs) add(x.px, 'swing', `${name} swing high`, { rule: `High above the ${k} candles either side, within the last ${recent.length} closed ${name} candles`, at: x.t });
      for (const x of pv.lows) add(x.px, 'swing', `${name} swing low`, { rule: `Low below the ${k} candles either side, within the last ${recent.length} closed ${name} candles`, at: x.t });
    };
    if (o.c1 && o.c1.length > 10) tfp(o.c1, o.tfName, 3, 120);
    if (o.c4 && o.c4.length > 10 && o.tfName !== '4h') tfp(o.c4, '4h', 3, 120);
    if (o.day && o.day.length) { const d = o.day[o.day.length - 1]; add(d.h, 'day', 'Prior day high', { rule: 'High of the last completed UTC day', at: d.t }); add(d.l, 'day', 'Prior day low', { rule: 'Low of the last completed UTC day', at: d.t }); }
    if (o.week && o.week.length) { const w = o.week[o.week.length - 1]; add(w.h, 'week', 'Prior week high', { rule: 'High of the last completed week (Monday 00:00 UTC start)', at: w.t }); add(w.l, 'week', 'Prior week low', { rule: 'Low of the last completed week', at: w.t }); }
    const st = roundStep(o.price), base = Math.floor(o.price / st) * st;
    for (const m of [-1, 0, 1, 2]) add(base + m * st, 'round', 'Round number', { rule: `Nearest multiples of ${+st.toFixed(8)}, a step of one tenth of the price's order of magnitude` });
    // drop near-duplicates: within 0.1 ATR keep the stronger kind
    const rank = { week: 4, day: 3, swing: 2, round: 1 };
    out.sort((a, b) => a.px - b.px);
    const keep = [];
    for (const l of out) {
      const prev = keep[keep.length - 1];
      if (prev && o.atrV && Math.abs(l.px - prev.px) < 0.1 * o.atrV) {
        if (rank[l.kind] > rank[prev.kind] || (rank[l.kind] === rank[prev.kind] && l.kind === 'swing' && /4h/.test(l.label))) { l.near = prev.label; keep[keep.length - 1] = l; } else prev.near = l.label;
      } else keep.push(l);
    }
    return keep;
  }

  /* analyse(...) -> {atrV, stopZones, targetZones, inWay, checks}. All prices in quote currency. */
  function analyse(o) {
    const { side, entry: E, stop: S, target: T, atrV, lv } = o;
    const dir = side === 'long' ? 1 : -1;
    const res = { stopZones: [], targetZones: [], inWay: [], checks: [] };
    if (!(E > 0) || !fin(atrV)) return res;
    const tf = o.tfName;
    // stop zones
    for (const m of [1, 1.5, 2]) {
      const px = E - dir * m * atrV;
      res.stopZones.push({ px, label: `${m} ATR`, why: [`${tf} ATR(14) = ${o.fmt(atrV)}`, `entry ${o.fmt(E)} ${dir > 0 ? '−' : '+'} ${m} × ${o.fmt(atrV)} = ${o.fmt(px)}`, `Rule: a stop ${m} average ${tf} ranges away is outside one candle of ordinary movement.`] });
    }
    const buf = 0.25 * atrV;
    const behind = lv.filter(l => (l.kind === 'swing' || l.kind === 'day' || l.kind === 'week') && (dir > 0 ? l.px < E : l.px > E))
      .sort((a, b) => dir > 0 ? b.px - a.px : a.px - b.px);
    for (const l of behind.slice(0, 2)) {
      const px = l.px - dir * buf;
      res.stopZones.push({ px, label: `${dir > 0 ? 'Below' : 'Above'} ${l.label.toLowerCase()}`, level: l, why: [`${l.label} at ${o.fmt(l.px)}${l.why.at ? ' (' + o.when(l.why.at) + ')' : ''}`, `Rule: ${l.why.rule}`, `buffer 0.25 × ${tf} ATR = ${o.fmt(buf)}, so ${o.fmt(l.px)} ${dir > 0 ? '−' : '+'} ${o.fmt(buf)} = ${o.fmt(px)}`, 'Rule: a stop just past a level the market has already turned at, plus a small buffer so a wick to the level itself does not fill it.'] });
    }
    res.stopZones.sort((a, b) => dir > 0 ? b.px - a.px : a.px - b.px);
    const risk = S > 0 ? Math.abs(E - S) : null;
    // target zones: levels ahead of entry
    const ahead = lv.filter(l => dir > 0 ? l.px > E : l.px < E).sort((a, b) => dir > 0 ? a.px - b.px : b.px - a.px).slice(0, 6);
    for (const l of ahead) {
      const r = risk ? Math.abs(l.px - E) / risk : null;
      res.targetZones.push({ px: l.px, label: l.label, r, level: l, why: [`${l.label} at ${o.fmt(l.px)}${l.why.at ? ' (' + o.when(l.why.at) + ')' : ''}`, `Rule: ${l.why.rule}`, r != null ? `R = |${o.fmt(l.px)} − ${o.fmt(E)}| ÷ |${o.fmt(E)} − ${o.fmt(S)}| = ${r.toFixed(2)}R` : 'Set a stop to see this level in R.', l.near ? `Merged with ${l.near}, within 0.1 ATR.` : ''].filter(Boolean) });
    }
    if (T > 0 && risk) res.inWay = ahead.filter(l => dir > 0 ? l.px < T : l.px > T).map(l => ({ ...l, r: Math.abs(l.px - E) / risk }));
    return res;
  }

  const api = { atr, realisedVol, pivots, roundStep, levels, analyse, normTiers, pickTier, liqIsolated, liqCross, levAtStop, plan, carry, annualise, tradeStats, journalStats, floorStep };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.PC = api;
})(typeof window !== 'undefined' ? window : this);
