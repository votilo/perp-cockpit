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
    if (p.mode === 'cross' && !(p.account > 0)) { out.errors.push('Cross margin needs your account size.'); return out; }
    const dist = Math.abs(E - S);
    let Q = p.risk / (dist + fee * (E + S));       // so that the loss at the stop, both fees included, equals the risk you typed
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
    if (p.account > 0 && im > p.account) out.warnings.push('The margin needed is more than your account size.');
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

  // ---------- asymmetry after costs ----------
  // Funding is only charged if you hold through a payment time, so count the payments that fall inside the hold.
  function fundingCount(now, next, intervalH, hold, continuous) {
    const ih = intervalH || 8;
    if (!(hold > 0)) return 0;
    if (continuous || !(next > 0) || !(now > 0)) return hold / ih;
    let first = (next - now) / 36e5;
    if (first < 0) first = ((first % ih) + ih) % ih;
    return hold < first ? 0 : 1 + Math.floor((hold - first) / ih + 1e-9);
  }
  // Funding you would pay per coin over the hold. Funding you would receive counts as zero: the rate can flip.
  function fundingPerCoin(side, E, rate, n) { return Math.max(0, (side === 'long' ? 1 : -1) * (rate || 0) * (n || 0) * E); }
  /* One trade per coin, all exits at the fee rate of their own exit price.
     loss = distance to stop + fees + funding; win = distance to target - fees - funding. */
  function netTrade(o) {
    const dir = o.side === 'long' ? 1 : -1, f = o.fee || 0, fund = o.fund || 0, d = Math.abs(o.entry - o.stop), g = dir * (o.target - o.entry);
    const loss = d + f * (o.entry + o.stop) + fund, win = g - f * (o.entry + o.target) - fund;
    return { loss, win, gross: g / d, rr: win / loss, breakEven: win > 0 ? loss / (loss + win) : 1, chance: g > 0 ? d / (d + g) : null,
      feesLoss: f * (o.entry + o.stop), feesWin: f * (o.entry + o.target), fund, d, g };
  }
  // The price where win = k x loss after costs.
  function targetForNet(o, k) {
    const f = o.fee || 0, fund = o.fund || 0, d = Math.abs(o.entry - o.stop), loss = d + f * (o.entry + o.stop) + fund;
    const px = o.side === 'long' ? (o.entry * (1 + f) + fund + k * loss) / (1 - f) : (o.entry * (1 - f) - fund - k * loss) / (1 + f);
    return px > 0 ? px : null;
  }
  // Normal distribution, Abramowitz and Stegun 26.2.17 (error under 1e-7).
  function ncdf(x) {
    const t = 1 / (1 + 0.2316419 * Math.abs(x)), p = Math.exp(-x * x / 2) / Math.sqrt(2 * Math.PI) * t * (0.319381530 + t * (-0.356563782 + t * (1.781477937 + t * (-1.821255978 + t * 1.330274429))));
    return x >= 0 ? 1 - p : p;
  }
  const RANGE_SD = Math.sqrt(8 / Math.PI);        // a random walk's average high-to-low range is 1.596 standard deviations
  /* Reach: how far a target is against the high-to-low range expected over the hold (daily ATR x sqrt(hold / 24)). */
  function reach(dist, atrD, hold) {
    if (!(atrD > 0) || !(hold > 0)) return null;
    const range = atrD * Math.sqrt(hold / 24), sd = range / RANGE_SD, ratio = dist / range;
    return { range, sd, ratio, touch: Math.min(1, 2 * (1 - ncdf(dist / sd))), typicalHold: 24 * Math.pow(2 * dist / atrD, 2), st: ratio <= 0.5 ? 'pass' : ratio <= 1 ? 'warn' : 'fail' };
  }
  /* A price that moves at random from entry, target up away, stop down away, sd = standard deviation over the hold.
     Returns the chance that target comes first, that the stop comes first, and that neither is hit in time. */
  function twoBarrier(up, down, sd) {
    const L = up + down, y = down / L;
    if (!(sd > 0)) return { target: 0, stop: 0, neither: 1 };
    const one = x => Math.min(1, 2 * (1 - ncdf(x / sd)));                       // chance of touching a single level in time
    if (up > 8 * sd) { const b = one(down); return { target: 0, stop: b, neither: 1 - b }; }
    if (down > 8 * sd) { const a = one(up); return { target: a, stop: 0, neither: 1 - a }; }
    let a = y, b = 1 - y;
    for (let n = 1; n <= 200; n++) {
      const e = Math.exp(-n * n * Math.PI * Math.PI * sd * sd / (2 * L * L)); if (e < 1e-12) break;
      const q = 2 / Math.PI / n * Math.sin(n * Math.PI * y) * e;
      a += (n % 2 ? -1 : 1) * q; b -= q;
    }
    a = Math.min(1, Math.max(0, a)); b = Math.min(1 - a, Math.max(0, b));
    return { target: a, stop: b, neither: Math.max(0, 1 - a - b) };
  }
  // Chance of at least k losses in a row somewhere in n trades, each won with probability p.
  function runChance(p, k, n) {
    if (k <= 0) return 1; if (k > n) return 0;
    let st = new Array(k).fill(0), done = 0; st[0] = 1;
    for (let i = 0; i < n; i++) {
      const nx = new Array(k).fill(0);
      for (let j = 0; j < k; j++) { nx[0] += st[j] * p; if (j + 1 === k) done += st[j] * (1 - p); else nx[j + 1] += st[j] * (1 - p); }
      st = nx;
    }
    return done;
  }
  function longestRun(p, n, alpha) { let k = 0; while (k < n && runChance(p, k + 1, n) >= alpha) k++; return k; }
  // Account drop after k straight losses: compounding when risk is a % of the account, straight addition when it is a fixed amount.
  const runDrop = (share, k, compound) => compound ? 1 - Math.pow(1 - Math.min(1, share), k) : Math.min(1, share * k);
  const riskForDrop = (drop, k, compound) => compound ? 1 - Math.pow(1 - drop, 1 / k) : drop / k;

  /* Three ways to exit the same trade, if price moves at random with no time limit. Amounts are per coin, after costs. */
  function exitPlans(o) {
    const dir = o.side === 'long' ? 1 : -1, d = Math.abs(o.entry - o.stop), R = dir * (o.target - o.entry) / d;
    if (!(R >= 1.5)) return null;
    const w = px => netTrade({ ...o, target: px }).win, T = w(o.target), one = w(o.entry + dir * d), flat = w(o.entry), loss = netTrade(o).loss;
    const mk = (key, label, outs) => ({ key, label, outs, loss, best: Math.max(...outs.map(x => x.v)), bestRr: Math.max(...outs.map(x => x.v)) / loss,
      pWin: outs.filter(x => x.v > 0).reduce((s, x) => s + x.p, 0), pFull: outs.filter(x => x.v <= -loss + 1e-9).reduce((s, x) => s + x.p, 0), ev: outs.reduce((s, x) => s + x.p * x.v, 0) });
    return [
      mk('all', 'All at the target', [{ p: 1 / (1 + R), v: T, n: 'target' }, { p: R / (1 + R), v: -loss, n: 'stop' }]),
      mk('half', 'Half off at 1R, stop stays', [{ p: 0.5, v: -loss, n: 'stop' }, { p: 1 / (1 + R), v: (one + T) / 2, n: '1R, then target' }, { p: 0.5 - 1 / (1 + R), v: (one - loss) / 2, n: '1R, then stop' }]),
      mk('be', 'Half off at 1R, stop to entry', [{ p: 0.5, v: -loss, n: 'stop' }, { p: 0.5 / R, v: (one + T) / 2, n: '1R, then target' }, { p: 0.5 * (1 - 1 / R), v: (one + flat) / 2, n: '1R, then entry' }])
    ];
  }

  // Journal maths. r is price only; rn is after the fees and funding you logged.
  function tradeStats(t) {
    const sgn = t.side === 'short' ? -1 : 1;
    const rpu = Math.abs(t.entry - t.stop);
    if (!(t.exit > 0)) return { open: true, r: null, rn: null, pnl: null, win: null };
    const move = sgn * (t.exit - t.entry), r = rpu > 0 ? move / rpu : null, pnl = t.qty > 0 ? move * t.qty - (t.fees || 0) : null;
    const rn = pnl != null && rpu > 0 ? pnl / (rpu * t.qty) : r;
    return { open: false, r, rn, pnl, win: (pnl ?? move) > 0 };
  }
  function journalStats(trades) {
    const closed = trades.map(t => ({ t, s: tradeStats(t) })).filter(x => !x.s.open);
    const wins = closed.filter(x => x.s.win), losses = closed.filter(x => x.s.pnl < 0);
    const rs = closed.map(x => x.s.rn).filter(fin);
    const gw = wins.reduce((a, x) => a + (x.s.pnl || 0), 0), gl = -losses.reduce((a, x) => a + x.s.pnl, 0);
    return {
      total: trades.length, closed: closed.length, open: trades.length - closed.length,
      winRate: closed.length ? wins.length / closed.length * 100 : null,
      avgR: rs.length ? rs.reduce((a, b) => a + b, 0) / rs.length : null,
      pnl: closed.reduce((a, x) => a + (x.s.pnl || 0), 0),
      profitFactor: gl > 0 ? gw / gl : (gw > 0 ? Infinity : null),
      bestR: rs.length ? Math.max(...rs) : null, worstR: rs.length ? Math.min(...rs) : null
    };
  }
  /* Closed trades whose own planned target was about as far as this one (within 1.5 times either way, in R).
     A win rate only means something next to targets of a similar size. */
  const MIN_SAMPLE = 20;
  function similarTrades(trades, R) {
    const planned = t => t.target > 0 && t.entry !== t.stop ? (t.side === 'short' ? -1 : 1) * (t.target - t.entry) / Math.abs(t.entry - t.stop) : null;
    const x = trades.filter(t => { const k = planned(t); return k > 0 && k >= R / 1.5 - 1e-9 && k <= R * 1.5 + 1e-9; }).map(tradeStats).filter(s => !s.open && fin(s.rn));
    const n = x.length, out = { n, enough: n >= MIN_SAMPLE, need: MIN_SAMPLE };
    if (!n) return out;
    const m = x.reduce((s, y) => s + y.rn, 0) / n, sd = n > 1 ? Math.sqrt(x.reduce((s, y) => s + (y.rn - m) ** 2, 0) / (n - 1)) : 0, se = sd / Math.sqrt(n);
    const p = x.filter(y => y.win).length / n, z = 1.96, c = (p + z * z / (2 * n)) / (1 + z * z / n), h = z * Math.sqrt(p * (1 - p) / n + z * z / (4 * n * n)) / (1 + z * z / n);
    return Object.assign(out, { mean: m, lo: m - 1.96 * se, hi: m + 1.96 * se, win: p, winLo: Math.max(0, c - h), winHi: Math.min(1, c + h) });
  }


  // ---------- US liquidity: the rule from the backtest ----------
  /* Net liquidity = Fed total assets - Treasury cash - overnight reverse repo. Read once a week, on Saturday 00:00 UTC, from that week's
     Wednesday figures (reverse repo: Thursday), and compared with 8 weeks earlier. Higher is rising. It holds until the next Saturday.
     weeks: [[wednesday, fed $m, treasury $m, reverse repo $bn, reverse repo date]] ascending.
     state: ok = this week's reading; late = one week's figures are missing, so this is last week's; old = more than that, no direction given. */
  const DAY = 864e5, LIQ_WEEKS = 8, isoDay = t => new Date(t).toISOString().slice(0, 10), dayMs = d => Date.parse(d + 'T00:00:00Z');
  function liquidityAt(weeks, now) {
    if (!weeks || !weeks.length || !fin(now)) return null;
    const by = new Map(weeks.map(w => [w[0], w])), day = Math.floor(now / DAY), sat = (day - (day + 5) % 7) * DAY, due = isoDay(sat - 3 * DAY);   // day 0 was a Thursday, day 2 a Saturday
    const cur = by.get(due) || [...weeks].reverse().find(w => w[0] < due); if (!cur) return null;
    const missed = Math.round((dayMs(due) - dayMs(cur[0])) / (7 * DAY)), at = w => ({ date: w[0], fed: w[1] / 1e3, tga: w[2] / 1e3, rrp: w[3], rrpDate: w[4], net: w[1] / 1e3 - w[2] / 1e3 - w[3] });
    const now_ = at(cur), old = by.get(isoDay(dayMs(cur[0]) - LIQ_WEEKS * 7 * DAY)); if (!old && missed < 2) return null;
    const state = missed >= 2 ? 'old' : missed ? 'late' : 'ok', then = old ? at(old) : null, chg = then ? now_.net - then.net : null;
    return { state, date: cur[0], due, now: now_, then, chg, dir: state === 'old' ? null : chg > 0 ? 'up' : 'down' };
  }
  const withLiquidity = t => t.liq && (t.liq.dir === 'up' || t.liq.dir === 'down') ? (t.side === 'short') === (t.liq.dir === 'down') : null;
  /* Your closed trades split in two by a yes/no reading saved with each. Says nothing until both sides have 20. */
  function splitRecord(trades, of) {
    const side = w => { const s = trades.filter(t => of(t) === w).map(tradeStats).filter(x => !x.open && fin(x.rn)), n = s.length, m = n ? s.reduce((a, x) => a + x.rn, 0) / n : null;
      return { n, win: n ? s.filter(x => x.win).length / n : null, mean: m, v: n > 1 ? s.reduce((a, x) => a + (x.rn - m) ** 2, 0) / (n - 1) / n : null }; };
    const a = side(true), b = side(false), enough = a.n >= MIN_SAMPLE && b.n >= MIN_SAMPLE, out = { with: a, against: b, need: MIN_SAMPLE, enough, tagged: trades.filter(t => of(t) != null).length };
    if (enough) { const h = 1.96 * Math.sqrt(a.v + b.v); out.diff = a.mean - b.mean; out.lo = out.diff - h; out.hi = out.diff + h; }
    return out;
  }
  const liquidityRecord = trades => splitRecord(trades, withLiquidity);

  // ---------- crowding: the rule from the factor test ----------
  /* The perp's premium over spot, hourly closes averaged by UTC day, then over the last 7 days (at least 5 present). Read at 00:00 UTC from full days
     only, and ranked among the last 365 daily readings, itself included, ties sharing their place: 1 is the highest of the year.
     A long is crowded in the top third, a short in the bottom third.
     days: { 'YYYY-MM-DD': average premium as a fraction }.
     state: ok = this day's reading; late = the last full day is missing, so this is the day before's; old = more than that, no reading. */
  const CROWD_YEAR = 365, CROWD_MIN = 350, CROWD_WEEK = 7;
  function crowdAt(days, now) {
    const last = Object.keys(days || {}).filter(d => fin(days[d]) && dayMs(d) < now - DAY + 1).sort().pop(); if (!last || !fin(now)) return null;
    const due = Math.floor(now / DAY) * DAY, t = Math.min(due, dayMs(last) + DAY), missed = Math.round((due - t) / DAY);
    const week = u => { let s = 0, n = 0; for (let k = 1; k <= CROWD_WEEK; k++) { const v = days[isoDay(u - k * DAY)]; if (fin(v)) { s += v; n++; } } return n >= 5 ? s / n : null; };
    const out = { state: missed >= 2 ? 'old' : missed ? 'late' : 'ok', asOf: last, due: isoDay(due - DAY), rank: null }; if (missed >= 2) return out;
    const cur = week(t), year = []; for (let k = 0; k < CROWD_YEAR; k++) { const v = week(t - k * DAY); if (v != null) year.push(v); }
    if (cur == null || year.length < CROWD_MIN) return null;
    const less = year.filter(v => v < cur).length, same = year.filter(v => v === cur).length, sorted = year.sort((a, b) => a - b), at = q => sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))];
    return Object.assign(out, { rank: (less + (same + 1) / 2) / year.length, avg: cur, n: year.length, low: at(1 / 3), high: at(2 / 3) });
  }
  const isCrowded = (side, rank) => fin(rank) ? (side === 'short' ? rank < 1 / 3 : rank > 2 / 3) : null;
  const crowdedTrade = t => t.cr ? isCrowded(t.side, t.cr.rank) : null;
  const crowdRecord = trades => splitRecord(trades, crowdedTrade);

  // ---------- loss rules for BTC and ETH, from the loss rules test ----------
  const RULES = { risk: 0.005, both: 0.01, first: 0.3, lev: 75, patience: 12, days: 5 };
  /* Just beyond the 5-day low (long) or high (short): 0.1% past it, from the last 30 finished 4h candles, and at least one 4h ATR from entry. */
  function fiveDayStop(side, E, c4, atr4) {
    const c = (c4 || []).slice(-RULES.days * 6); if (!(E > 0) || !(atr4 > 0) || c.length < RULES.days * 6) return null;
    const dir = side === 'long' ? 1 : -1, bar = c.reduce((a, b) => dir > 0 ? (b.l < a.l ? b : a) : (b.h > a.h ? b : a)), ext = dir > 0 ? bar.l : bar.h, x = ext * (1 - dir * 0.001), y = E - dir * atr4;
    const px = dir > 0 ? Math.min(x, y) : Math.max(x, y); return px > 0 ? { px, ext, at: bar.t, byAtr: px !== x } : null;
  }
  /* The whole plan in one or two parts. risk = all you would lose at the stop, fees included. In two parts, 30% of it goes on now and 70% once price
     has moved your way by the stop distance; both parts leave at the first stop. The highest leverage is 75 / stop distance in %, measured from the
     average entry once both parts are on, and never so high that liquidation sits closer than the stop. */
  function lossRules(p) {
    const { side, entry: E, stop: S, risk: R, lev: L } = p, dir = side === 'long' ? 1 : -1, d = dir * (E - S), fee = p.fee || 0;
    if (!(E > 0) || !(S > 0) || !(d > 0) || !(R > 0) || !(L >= 1)) return null;
    const auto = p.tiers && p.tiers.length && p.mmrAuto !== false, tier = N => auto ? pickTier(p.tiers, N) : null;
    const part = (e, r) => { const q = floorStep(r / (dir * (e - S) + fee * (e + S)), p.qtyStep); return { px: e, qty: q, notional: q * e, margin: q * e / L, loss: q * (dir * (e - S) + fee * (e + S)) }; };
    const see = (e, Q) => { const N = Q * e, t = tier(N), mmr = t ? t.mmr : fin(p.mmr) ? p.mmr : 0.005, ded = fin(p.dedOverride) ? p.dedOverride : t ? t.ded : p.ded || 0;
      const liq = p.mode === 'cross' ? liqCross(side, e, Q, p.account, mmr, ded, fee) : liqIsolated(side, e, Q, L, mmr, ded), pc = dir * (e - S) / e * 100;
      const cap = Math.min(RULES.lev / pc, levAtStop(side, e, S, Q, mmr, ded) * 0.9, t && t.maxLev || Infinity);
      return { entry: e, qty: Q, notional: N, margin: N / L, stopPct: pc, liq, liqFirst: dir * (liq - S) >= 0, cap: Math.max(1, Math.floor(cap + 1e-6)) }; };
    const A = E + dir * d, two = p.parts !== false && A > 0, first = part(E, two ? RULES.first * R : R), out = { two, risk: R, first, add: null, loss: first.loss, now: null, all: null };
    if (!(first.qty > 0)) return Object.assign(out, { small: true });
    out.now = out.all = see(E, first.qty);
    if (two) { const add = part(A, (1 - RULES.first) * R); out.add = add; if (!(add.qty > 0)) return Object.assign(out, { small: true });
      const Q = first.qty + add.qty; out.all = see((first.notional + add.notional) / Q, Q); out.loss = first.loss + add.loss; }
    if (p.minQty > 0 && (first.qty < p.minQty * (1 - 1e-9) || (out.add && out.add.qty < p.minQty * (1 - 1e-9)))) out.small = true;
    return out;
  }
  /* The add that belongs to a first part already sized: 70% of the risk where the first part is 30%. */
  function addFor(side, E, S, qty, fee) {
    const dir = side === 'long' ? 1 : -1, d = dir * (E - S), A = E + dir * d; if (!(d > 0) || !(A > 0) || !(qty > 0)) return null;
    const r = qty * (d + fee * (E + S)) * (1 - RULES.first) / RULES.first; return { px: A, qty: r / (2 * d + fee * (A + S)) };
  }
  /* What an open trade still loses if its stop hits, fees and any add still to come included. A stop past entry risks nothing. null = no size saved. */
  function openRisk(t, fee) {
    if (t.exit > 0) return 0; if (!(t.qty > 0) || !(t.entry > 0) || !(t.stop > 0)) return null;
    const dir = t.side === 'short' ? -1 : 1, one = (e, q) => Math.max(0, q * (dir * (e - t.stop) + fee * (e + t.stop)));
    return one(t.entry, t.qty) + (t.add && t.add.qty > 0 ? one(t.add.px, t.add.qty) : 0);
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
      for (let j = i - k; j <= i + k; j++) { if (j === i) continue; if (c[j].h > c[i].h || (j < i && c[j].h === c[i].h)) hi = false; if (c[j].l < c[i].l || (j < i && c[j].l === c[i].l)) lo = false; }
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
    const tfp = (c, name, k, n, kind = 'swing') => {
      const recent = c.slice(-n); const pv = pivots(recent, k);
      for (const x of pv.highs) add(x.px, kind, `${name} swing high`, { rule: `High above the ${k} candles either side, within the last ${recent.length} closed ${name.toLowerCase()} candles`, at: x.t });
      for (const x of pv.lows) add(x.px, kind, `${name} swing low`, { rule: `Low below the ${k} candles either side, within the last ${recent.length} closed ${name.toLowerCase()} candles`, at: x.t });
    };
    if (o.c1 && o.c1.length > 10) tfp(o.c1, o.tfName, 3, 120);
    if (o.c4 && o.c4.length > 10 && o.tfName !== '4h') tfp(o.c4, '4h', 3, 120);
    if (o.day && o.day.length > 5) tfp(o.day, 'Daily', 2, 180, 'swingD');
    if (o.week && o.week.length > 5) tfp(o.week, 'Weekly', 2, 104, 'swingW');
    if (o.day && o.day.length) { const d = o.day[o.day.length - 1]; add(d.h, 'day', 'Prior day high', { rule: 'High of the last completed UTC day', at: d.t }); add(d.l, 'day', 'Prior day low', { rule: 'Low of the last completed UTC day', at: d.t }); }
    if (o.week && o.week.length) { const w = o.week[o.week.length - 1]; add(w.h, 'week', 'Prior week high', { rule: 'High of the last completed week (Monday 00:00 UTC start)', at: w.t }); add(w.l, 'week', 'Prior week low', { rule: 'Low of the last completed week', at: w.t }); }
    const st = roundStep(o.price), base = Math.floor(o.price / st) * st;
    for (const m of [-1, 0, 1, 2]) add(base + m * st, 'round', 'Round number', { rule: `Nearest multiples of ${+st.toFixed(8)}, a step of one tenth of the price's order of magnitude` });
    // drop near-duplicates: within 0.1 ATR keep the stronger kind
    const rank = { swingW: 6, week: 5, swingD: 4, day: 3, swing: 2, round: 1 };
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

  const MAJOR = { swingW: 1, week: 1, swingD: 1, day: 1 };
  /* analyse({side, entry, stop, target, atrV, lv, tfName, fmt, when, fee, fund, minRr, atrD, hold})
     -> {stopZones, targetZones, inWay}. All prices in quote currency; reward to risk is after costs. */
  function analyse(o) {
    const { side, entry: E, stop: S, target: T, atrV, lv } = o;
    const dir = side === 'long' ? 1 : -1;
    const res = { stopZones: [], targetZones: [], inWay: [] };
    if (!(E > 0) || !fin(atrV)) return res;
    const tf = o.tfName, fee = o.fee || 0, fund = o.fund || 0, k = o.minRr || 3, base = { side, entry: E, fee, fund };
    // stop zones, each with what it costs and how far price must run to pay the minimum
    const stopZ = z => {
      const d = dir * (E - z.px); if (!(d > 0) || !(z.px > 0)) return;
      z.noise = d / atrV; z.costR = (fee * (E + z.px) + fund) / d; z.pays = targetForNet({ ...base, stop: z.px }, k);
      if (z.pays) z.reach = reach(Math.abs(z.pays - E), o.atrD, o.hold);
      z.why.push(`Costs: fees ${o.fmt(fee * (E + z.px))}${fund ? ` and funding ${o.fmt(fund)}` : ''} per coin ÷ ${o.fmt(d)} to the stop = ${(z.costR * 100).toFixed(0)}% on top of the price risk. A closer stop makes this share bigger.`);
      if (z.pays) z.why.push(`To pay ${k} to 1 after costs from here, price has to reach ${o.fmt(z.pays)}${z.reach ? `, ${z.reach.ratio.toFixed(2)} of the high-to-low range expected over ${o.hold}h` : ''}.`);
      res.stopZones.push(z);
    };
    for (const m of [1, 1.5, 2]) {
      const px = E - dir * m * atrV;
      stopZ({ px, label: `${m} ATR`, why: [`${tf} ATR(14) = ${o.fmt(atrV)}`, `entry ${o.fmt(E)} ${dir > 0 ? '−' : '+'} ${m} × ${o.fmt(atrV)} = ${o.fmt(px)}`, `Rule: a stop ${m} average ${tf} range${m === 1 ? '' : 's'} away is outside one candle of ordinary movement.`], lead: m === 2 && (tf === '15m' || tf === '1h') });
    }
    if (o.five) {                                   // BTC and ETH: the 5-day stop comes first
      const v = o.five, hi = dir > 0 ? 'low' : 'high';
      for (const z of res.stopZones) z.lead = false;
      stopZ({ px: v.px, label: `Just beyond the 5-day ${hi}`, five: true, lead: true, why: [`5-day ${hi}: ${o.fmt(v.ext)} (${o.when(v.at)}), from the last 30 finished 4h candles`, `0.1% beyond it = ${o.fmt(v.ext * (1 - dir * 0.001))}${v.byAtr ? `, which is closer than one 4h ATR (${o.fmt(o.atr4)}), so the stop goes one ATR from entry: ${o.fmt(v.px)}` : ''}`,
        'Sensible, not proven better. None of the 11 stop positions tested beat another, but having no stop cost about 330 per 100 planned on the trades that lost.', 'Set it on Bybit when you enter, and never move it further away.'] });
    }
    const buf = 0.25 * atrV;
    const behind = lv.filter(l => l.kind !== 'round' && (dir > 0 ? l.px < E : l.px > E)).sort((a, b) => dir > 0 ? b.px - a.px : a.px - b.px);
    // the two nearest levels whose stop is at least 1 ATR away: closer ones mostly pay fees
    const roomy = behind.map(l => ({ l, px: l.px - dir * buf })).filter(x => dir * (E - x.px) >= 0.995 * atrV);
    for (const { l, px } of roomy.slice(0, 2)) {
      stopZ({ px, label: `${dir > 0 ? 'Below' : 'Above'} ${l.label.toLowerCase()}`, level: l, why: [`${l.label} at ${o.fmt(l.px)}${l.why.at ? ' (' + o.when(l.why.at) + ')' : ''}`, `Rule: ${l.why.rule}`, `buffer 0.25 × ${tf} ATR = ${o.fmt(buf)}, so ${o.fmt(l.px)} ${dir > 0 ? '−' : '+'} ${o.fmt(buf)} = ${o.fmt(px)}`, 'Rule: just past the level, plus a small buffer, and at least 1 ATR from entry. The level is a landmark, not protection: on past BTC and ETH prices, stops past a level did no better than stops at the same distance with no level behind them.'] });
    }
    res.stopZones.sort((a, b) => (b.lead ? 1 : 0) - (a.lead ? 1 : 0) || (dir > 0 ? b.px - a.px : a.px - b.px));   // 2 ATR first on 15m and 1h
    // targets: every level ahead, priced after costs and set against the expected range
    const ok = S > 0 && dir * (E - S) > 0, risk = ok ? Math.abs(E - S) : null;
    const ahead = lv.filter(l => dir > 0 ? l.px > E : l.px < E).sort((a, b) => dir > 0 ? a.px - b.px : b.px - a.px);
    for (const l of ahead) {
      const n = ok ? netTrade({ ...base, stop: S, target: l.px }) : null, q = reach(Math.abs(l.px - E), o.atrD, o.hold);
      const group = q && q.ratio > 1 ? 'far' : n && n.rr < k ? 'near' : 'pays';
      res.targetZones.push({ px: l.px, label: l.label, r: n ? n.gross : null, net: n, reach: q, group, major: !!MAJOR[l.kind], level: l, why: [
        `${l.label} at ${o.fmt(l.px)}${l.why.at ? ' (' + o.when(l.why.at) + ')' : ''}`, `Rule: ${l.why.rule}`,
        ...(n ? [`Before costs: |${o.fmt(l.px)} − ${o.fmt(E)}| ÷ |${o.fmt(E)} − ${o.fmt(S)}| = ${n.gross.toFixed(2)}R`,
          `Win per coin: ${o.fmt(n.g)} − fees ${o.fmt(n.feesWin)}${fund ? ` − funding ${o.fmt(fund)}` : ''} = ${o.fmt(n.win)}`,
          `Loss per coin: ${o.fmt(n.d)} + fees ${o.fmt(n.feesLoss)}${fund ? ` + funding ${o.fmt(fund)}` : ''} = ${o.fmt(n.loss)}`,
          `After costs: ${o.fmt(n.win)} ÷ ${o.fmt(n.loss)} = ${n.rr.toFixed(2)} to 1. Your minimum is ${k}.`] : ['Set a stop to see what this level pays.']),
        ...(q ? [`Reach: ${o.fmt(Math.abs(l.px - E))} away ÷ ${o.fmt(q.range)} expected range over ${o.hold}h = ${q.ratio.toFixed(2)}. Up to 0.5 is a normal run, up to 1 is a stretch, above 1 is unlikely in time.`] : []),
        ...(l.near ? [`Merged with ${l.near}, within 0.1 ATR.`] : [])] });
    }
    if (T > 0 && risk) res.inWay = res.targetZones.filter(z => dir > 0 ? z.px < T : z.px > T);
    return res;
  }

  const api = { fundingCount, fundingPerCoin, netTrade, targetForNet, ncdf, reach, twoBarrier, runChance, longestRun, runDrop, riskForDrop, exitPlans, similarTrades, MIN_SAMPLE, liquidityAt, withLiquidity, liquidityRecord, crowdAt, isCrowded, crowdedTrade, crowdRecord, RULES, fiveDayStop, lossRules, addFor, openRisk, atr, realisedVol, pivots, roundStep, levels, analyse, normTiers, pickTier, liqIsolated, liqCross, levAtStop, plan, carry, annualise, tradeStats, journalStats, floorStep };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.PC = api;
})(typeof window !== 'undefined' ? window : this);
