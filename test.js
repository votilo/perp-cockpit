// node test.js : checks the cockpit maths against hand-worked numbers and Bybit's published example.
const PC = require('./calc.js');
let fails = 0;
const near = (a, b, tol, msg) => { const ok = Math.abs(a - b) <= tol; if (!ok) { fails++; console.log('FAIL', msg, a, '!=', b); } else console.log('ok  ', msg, +a.toFixed(6)); };
const is = (c, msg) => { if (!c) { fails++; console.log('FAIL', msg); } else console.log('ok  ', msg); };

// Bybit help-centre example: long 1 BTC @40,000, 50x, MMR 0.5%, extra margin 3,000, fee 0.055% -> 36,380.25.
// Extra margin is equivalent to a larger wallet backing the position: check the same algebra via liqCross-like maths.
const E = 40000, Q = 1, L = 50, mmr = 0.005;
const withExtra = (E * Q - E * Q / L - 3000 / (1 - 0.00055) - 0) / (Q - Q * mmr);
near(withExtra, 36380.25, 0.01, 'Bybit published isolated example');
near(PC.liqIsolated('long', E, Q, L, mmr, 0), (40000 - 800) / 0.995, 1e-6, 'isolated long, no extra');
near(PC.liqIsolated('short', E, Q, L, mmr, 0), (40000 + 800) / 1.005, 1e-6, 'isolated short');
// 25x long BTC at 50,000, MMR 0.5%: liq = 50,000 x 0.96 / 0.995
near(PC.liqIsolated('long', 50000, 0.1, 25, 0.005, 0), 48241.206, 0.001, '25x long liq ~3.5% below');
// cross with wallet = IM and zero fees equals isolated
near(PC.liqCross('long', E, Q, E * Q / L, mmr, 0, 0), PC.liqIsolated('long', E, Q, L, mmr, 0), 1e-6, 'cross == isolated when wallet = IM');
near(PC.liqCross('short', E, Q, E * Q / L, mmr, 0, 0), PC.liqIsolated('short', E, Q, L, mmr, 0), 1e-6, 'cross == isolated (short)');
// cross with big wallet sits further away
is(PC.liqCross('long', E, Q, 20000, mmr, 0, 0.00055) < PC.liqIsolated('long', E, Q, L, mmr, 0), 'cross with larger wallet is further away');

// Tier unit detection: decimals and percents give the same MMR
const t1 = PC.normTiers([{ riskLimitValue: '2000000', maintenanceMargin: '0.005', initialMargin: '0.01', maxLeverage: '100', mmDeduction: '' }]);
const t2 = PC.normTiers([{ riskLimitValue: '2000000', maintenanceMargin: '0.5', initialMargin: '1', maxLeverage: '100', mmDeduction: '' }]);
near(t1[0].mmr, 0.005, 1e-12, 'tier MMR as decimal'); near(t2[0].mmr, 0.005, 1e-12, 'tier MMR as percent');
const tiers = PC.normTiers([
  { riskLimitValue: '2000000', maintenanceMargin: '0.005', initialMargin: '0.01', maxLeverage: '100', mmDeduction: '0' },
  { riskLimitValue: '2600000', maintenanceMargin: '0.0056', initialMargin: '0.0122', maxLeverage: '82', mmDeduction: '1200' }]);
is(PC.pickTier(tiers, 2500000).ded === 1200, 'picks second tier above first limit');

// Full plan: long BTC 50,000, stop 49,000, risk 100 USDT, 25x, account 2,000, fee 0.055%, step 0.001
const p = PC.plan({ side: 'long', entry: 50000, stop: 49000, risk: 100, account: 2000, lev: 25, fee: 0.00055, mode: 'isolated', tiers, qtyStep: 0.001, minQty: 0.001 });
near(p.rawQty, 100 / (1000 + 0.00055 * 99000), 1e-9, 'size = risk / (distance + fees both ways)');
near(p.qty, 0.094, 1e-9, 'rounded down to the size step');
near(p.notional, 4700, 1e-6, 'notional'); near(p.im, 188, 1e-6, 'margin at 25x');
const pf = PC.plan({ side: 'short', entry: 50000, stop: 50250, risk: 100, account: 2000, lev: 25, fee: 0.00055, mode: 'isolated', mmr: 0.005, mmrAuto: false });
near(pf.lossAtStop, 100, 1e-9, 'a stop-out costs exactly the risk you typed, fees included');
near(p.liq, 48241.206, 0.001, 'plan liq'); is(!p.beforeStop, 'liq is beyond the stop');
near(p.stopToLiq, 49000 - 48241.206, 0.001, 'stop-to-liq distance');
near(p.tps[1].px, 52000, 1e-9, '2R target'); near(p.tps[1].gross, 188, 1e-9, '2R P&L');
near(p.lossAtStop, 0.094 * (1000 + 0.00055 * 99000), 1e-9, 'loss at stop incl fees'); is(p.lossAtStop <= 100, 'loss never exceeds the risk');
// lev at stop: liq == stop
const L2 = p.levAtStop; near(PC.liqIsolated('long', 50000, 0.1, L2, 0.005, 0), 49000, 1e-6, 'levAtStop puts liq on the stop');
// Wide stop at high leverage: warning
const w = PC.plan({ side: 'long', entry: 50000, stop: 47000, risk: 100, account: 2000, lev: 25, fee: 0.00055, mode: 'isolated', tiers });
is(w.beforeStop && w.warnings.length, 'warns when liq is before stop');
// short side
const s = PC.plan({ side: 'short', entry: 3000, stop: 3060, risk: 60, account: 1000, lev: 25, fee: 0.00055, mode: 'isolated', mmr: 0.005, mmrAuto: false });
near(s.qty, 60 / (60 + 0.00055 * 6060), 1e-9, 'short qty'); near(s.liq, 3000 * 1.04 / 1.005, 1e-6, 'short liq'); is(!s.beforeStop, 'short liq beyond stop');
is(PC.plan({ side: 'long', entry: 100, stop: 101, risk: 10, lev: 10 }).errors.length === 1, 'rejects stop above entry on a long');
is(PC.plan({ side: 'long', entry: 100, stop: 99, risk: 10, lev: 10, mode: 'cross' }).errors.length === 1, 'cross asks for an account size');
is(PC.plan({ side: 'long', entry: 100, stop: 99.9, risk: 100, account: 500, lev: 10, mode: 'cross', mmr: 0.005 }).warnings.some(x => /margin needed/.test(x)), 'cross also warns when margin is more than the account');

// Carry: long 10,000 notional, 0.01% per 8h -> pays 3/day, 21/week
near(PC.carry('long', 10000, 0.0001, 8, 24), -3, 1e-9, 'long pays 1 day'); near(PC.carry('short', 10000, 0.0001, 8, 168), 21, 1e-9, 'short receives 1 week');
near(PC.carry('long', 10000, 0.0001, 1, 24), -24, 1e-9, '1h interval');
near(PC.annualise(0.0001, 8), 10.95, 1e-9, 'annualised 0.01%/8h');

// Journal
const tr = [
  { side: 'long', entry: 100, stop: 90, exit: 120, qty: 2, fees: 1 },   // +2R, +39
  { side: 'short', entry: 100, stop: 110, exit: 110, qty: 1, fees: 0 }, // -1R, -10
  { side: 'long', entry: 100, stop: 95, qty: 1 }                         // open
];
const js = PC.journalStats(tr);
is(js.closed === 2 && js.open === 1, 'journal counts'); near(js.winRate, 50, 1e-9, 'win rate');
near(js.avgR, (39 / 20 - 1) / 2, 1e-9, 'average R is after fees'); near(js.pnl, 29, 1e-9, 'total P&L'); near(js.profitFactor, 3.9, 1e-9, 'profit factor');


// ---- setup analysis ----
// ATR on a flat series with constant range 10 and no gaps = 10
const flat = Array.from({ length: 30 }, (_, k) => ({ t: k, o: 100, h: 105, l: 95, c: 100 }));
near(PC.atr(flat, 14), 10, 1e-9, 'ATR of constant 10-point range');
// gap: true range uses previous close
const gap = [{ t: 0, o: 100, h: 101, l: 99, c: 100 }, { t: 1, o: 110, h: 111, l: 109, c: 110 }];
near(PC.atr(gap.concat(Array.from({ length: 14 }, (_, k) => ({ t: k + 2, o: 110, h: 111, l: 109, c: 110 }))), 14), ((11 + 13 * 2) / 14 * 13 + 2) / 14, 1e-9, 'ATR counts the gap from the prior close');
const zig = [5, 6, 7, 10, 7, 6, 5, 4, 3, 1, 3, 4, 5].map((v, k) => ({ t: k, o: v, h: v + 0.5, l: v - 0.5, c: v }));
const pv = PC.pivots(zig, 3);
is(pv.highs.length === 1 && pv.highs[0].px === 10.5, 'finds the swing high'); is(pv.lows.length === 1 && pv.lows[0].px === 0.5, 'finds the swing low');
near(PC.roundStep(49338), 1000, 1e-9, 'round step BTC'); near(PC.roundStep(1565), 100, 1e-9, 'round step ETH'); near(PC.roundStep(182.3), 10, 1e-9, 'round step stock');
const rv = PC.realisedVol([{ c: 100 }, { c: 101 }, { c: 100 }, { c: 101 }], 365); is(rv > 0, 'realised vol positive');
const fmt = x => x.toFixed(2), when = x => String(x);
const lv = PC.levels({ price: 100, tfName: '1h', c1: zig.map(x => ({ ...x, h: x.h * 10, l: x.l * 10, c: x.c * 10 })), day: [{ t: 1, h: 108, l: 92 }], week: [{ t: 1, h: 120, l: 80 }], atrV: 2 });
is(lv.some(l => l.label === 'Prior day high' && l.px === 108), 'prior day high level');
const an = PC.analyse({ side: 'long', entry: 100, stop: 96, target: 115, atrV: 2, lv, tfName: '1h', fmt, when });
near(an.stopZones.find(z => z.label === '1.5 ATR').px, 97, 1e-9, '1.5 ATR stop zone');
{ // stop suggestions after the backtest: 2 ATR leads on 15m and 1h, level stops need 1 ATR of room
  const L = [97.5, 96, 94, 90].map((px, i) => ({ px, kind: 'swing', label: 'L' + i, why: { rule: 'x' } })), z = tf => PC.analyse({ side: 'long', entry: 100, stop: 96, atrV: 4, lv: L, tfName: tf, fmt, when }).stopZones;
  is(z('15m')[0].label === '2 ATR' && z('1h')[0].label === '2 ATR' && z('4h')[0].label !== '2 ATR', '2 ATR is first on 15m and 1h, by distance on 4h');
  is(z('1h').filter(x => x.level).map(x => x.level.label).join() === 'L1,L2', 'a level stop closer than 1 ATR is skipped for the next ones');
  const s = PC.analyse({ side: 'short', entry: 100, stop: 104, atrV: 4, lv: L.map(l => ({ ...l, px: 200 - l.px })), tfName: '1h', fmt, when }).stopZones; is(s.filter(x => x.level).map(x => x.level.label).join() === 'L1,L2' && s[0].label === '2 ATR', 'the same for a short');
}
is(an.stopZones.some(z => /prior day low/.test(z.label) && Math.abs(z.px - 91.5) < 1e-9), 'stop below prior day low with 0.25 ATR buffer');
const pdh = an.targetZones.find(z => z.label === 'Prior day high'); near(pdh.r, 2, 1e-9, 'prior day high is 2R');
is(an.inWay.some(l => l.label === 'Prior day high'), 'prior day high is in the way of a 115 target');


// equal highs count as one swing, not none
const dbl = [1, 2, 3, 9, 4, 9, 3, 2, 1].map((v, k) => ({ t: k, o: v, h: v, l: v - 0.5, c: v }));
is(PC.pivots(dbl, 3).highs.length === 1, 'a double top at the same price is still a level');

// ---- asymmetry after costs ----
const n2 = PC.netTrade({ side: 'long', entry: 100, stop: 99.5, target: 101, fee: 0.00055 });
near(n2.rr, 1.46, 0.005, '0.5% stop, 2R before costs -> about 1.46 to 1'); near(n2.breakEven, 0.407, 0.001, 'needs about 41% wins, not 33%');
near(PC.netTrade({ side: 'long', entry: 100, stop: 99.5, target: 101.5, fee: 0.00055 }).rr, 2.28, 0.005, '3R before costs -> about 2.28 to 1');
const sh = PC.netTrade({ side: 'short', entry: 100, stop: 101, target: 95, fee: 0.001, fund: 0.05 });
near(sh.win, 5 - 0.195 - 0.05, 1e-9, 'short win: fee on its own exit price, funding off'); near(sh.loss, 1 + 0.201 + 0.05, 1e-9, 'short loss');
for (const side of ['long', 'short']) for (const k of [1, 3, 8]) {
  const b = { side, entry: 100, stop: side === 'long' ? 99 : 101, fee: 0.00055, fund: 0.03 }, px = PC.targetForNet(b, k);
  near(PC.netTrade({ ...b, target: px }).rr, k, 1e-9, `${side}: target price for ${k} to 1`);
}
is(PC.targetForNet({ side: 'short', entry: 100, stop: 140, fee: 0.001 }, 3) === null, 'no target when a short would need a price below zero');
const T0 = 1.8e12, hh = 36e5;
is(PC.fundingCount(T0, T0 + 3 * hh, 8, 2) === 0, 'hold ends before the next payment: none'); is(PC.fundingCount(T0, T0 + 3 * hh, 8, 24) === 3, '24h hold: three payments');
is(PC.fundingCount(T0, T0 + 3 * hh, 8, 3) === 1, 'payment on the last hour counts'); near(PC.fundingCount(T0, null, 8, 12), 1.5, 1e-9, 'unknown next time: pro rata');
near(PC.fundingPerCoin('long', 100, 0.0001, 3), 0.03, 1e-12, 'long pays positive funding'); is(PC.fundingPerCoin('short', 100, 0.0001, 3) === 0, 'funding received is not counted');

near(PC.ncdf(1.96), 0.975, 1e-4, 'normal distribution');
const rq = PC.reach(50, 100, 24); near(rq.range, 100, 1e-9, 'range over 24h = daily ATR'); near(PC.reach(50, 100, 6).range, 50, 1e-9, 'range over 6h is half');
is(rq.st === 'pass' && PC.reach(80, 100, 24).st === 'warn' && PC.reach(120, 100, 24).st === 'fail', 'reach rule at half and full range');
near(PC.reach(100, 100, 24).typicalHold, 96, 1e-9, 'twice the distance takes four times as long'); near(PC.reach(80, 100, PC.reach(80, 100, 24).typicalHold).ratio, 0.5, 1e-9, 'typical hold puts the target at half the range');

// two-barrier odds: limits, then against a seeded simulation
const lim = PC.twoBarrier(3, 1, 100); near(lim.target, 0.25, 1e-9, 'unlimited time: target chance = stop / (stop + target)'); near(lim.neither, 0, 1e-9, 'nothing left open');
near(PC.twoBarrier(1e6, 1, 2).stop, 2 * (1 - PC.ncdf(0.5)), 2e-3, 'far target: stop chance matches the one-level formula');
let seed = 12345; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
{ const up = 3, dn = 1, sd = 2, step = 0.05, steps = Math.round((sd / step) ** 2), N = 20000; let a = 0, b = 0;
  for (let i = 0; i < N; i++) { let x = 0; for (let j = 0; j < steps; j++) { x += rnd() < 0.5 ? step : -step; if (x >= up - 1e-9) { a++; break; } if (x <= -dn + 1e-9) { b++; break; } } }
  const q = PC.twoBarrier(up, dn, sd); near(q.target, a / N, 0.01, 'target-first chance against 20,000 simulated paths'); near(q.stop, b / N, 0.012, 'stop-first chance against the same paths'); }

// losing runs
near(PC.runChance(0.5, 2, 3), 3 / 8, 1e-12, '2 losses in a row in 3 coin flips'); near(PC.runChance(0.25, 1, 2), 1 - 0.0625, 1e-12, 'at least one loss in 2');
{ let c = 0; const N = 20000; for (let i = 0; i < N; i++) { let r = 0, m = 0; for (let j = 0; j < 50; j++) { if (rnd() < 0.25) r = 0; else if (++r > m) m = r; } if (m >= 10) c++; } near(PC.runChance(0.25, 10, 50), c / N, 0.012, '10 in a row in 50 trades against simulation'); }
is(PC.runChance(0.25, PC.longestRun(0.25, 50, 0.1), 50) >= 0.1 && PC.runChance(0.25, PC.longestRun(0.25, 50, 0.1) + 1, 50) < 0.1, 'longest 1-in-10 run');
near(PC.runDrop(0.02, 10, true), 1 - 0.98 ** 10, 1e-12, 'compounding drop'); near(PC.runDrop(0.05, 10, false), 0.5, 1e-12, 'fixed-amount drop'); near(PC.runDrop(PC.riskForDrop(0.2, 12, true), 12, true), 0.2, 1e-12, 'risk that keeps the drop to 20%');

// exits: with no edge every way out averages the same loss, the costs
for (const side of ['long', 'short']) {
  const ex = PC.exitPlans({ side, entry: 100, stop: side === 'long' ? 99 : 101, target: side === 'long' ? 104 : 96, fee: 0.00055 });
  for (const x of ex) near(x.outs.reduce((q, y) => q + y.p, 0), 1, 1e-12, `${side} ${x.key}: chances add to 1`);
  near(ex[1].ev, ex[0].ev, 1e-9, 'half off early: same average by chance'); near(ex[2].ev, ex[0].ev, 1e-9, 'stop to entry: same average by chance'); near(ex[0].ev, -0.11, 1e-3, 'and that average is the fees');
  is(ex[1].bestRr < ex[0].bestRr && ex[1].pFull < ex[0].pFull, 'part off: smaller best case, fewer full losses');
}
is(PC.exitPlans({ side: 'long', entry: 100, stop: 99, target: 101.2, fee: 0 }) === null, 'no split shown when the target is near 1R');
// a farther target earns nothing by itself
{ const b = { side: 'long', entry: 100, stop: 99, fee: 0.00055 }, ev = k => { const n = PC.netTrade({ ...b, target: PC.targetForNet(b, k) }); return n.chance * n.win - (1 - n.chance) * n.loss; }; near(ev(8), ev(1), 1e-3, 'chance alone: 8 to 1 loses the same per trade as 1 to 1'); }

// own record: only trades aimed about as far count, and only at 20 or more
const mkT = (R, win) => ({ side: 'long', entry: 100, stop: 99, target: 100 + R, exit: win ? 100 + R : 99, qty: 1, fees: 0.1 });
const mix = [...Array.from({ length: 30 }, (_, i) => mkT(1, i % 10 < 7)), ...Array.from({ length: 12 }, (_, i) => mkT(4, i < 3))];
is(PC.similarTrades(mix, 4).n === 12 && !PC.similarTrades(mix, 4).enough, 'near-target wins are not used to judge a far target');
const sm = PC.similarTrades(mix, 1); near(sm.win, 0.7, 1e-9, 'similar win rate'); near(sm.mean, 0.7 - 0.3 - 0.1, 1e-9, 'similar average after fees'); is(sm.winLo < 0.7 && sm.winHi > 0.7 && sm.enough, 'range around the win rate');
is(PC.tradeStats({ side: 'long', entry: 100, stop: 99, exit: 102 }).pnl === null && PC.tradeStats({ side: 'long', entry: 100, stop: 99, exit: 102 }).win, 'a trade without a size still counts as a win');

// zones after costs, with daily and weekly swings
const dayC = zig.map((x, i) => ({ t: i, o: x.o + 100, h: x.h * 3 + 100, l: x.l + 97, c: x.c + 100 }));
const lv2 = PC.levels({ price: 100, tfName: '1h', day: dayC, week: dayC.map(x => ({ ...x, h: x.h + 20 })), atrV: 2 });
is(lv2.some(l => l.label === 'Daily swing high' && l.kind === 'swingD') && lv2.some(l => l.label === 'Weekly swing high'), 'daily and weekly swings are levels');
const a2 = PC.analyse({ side: 'long', entry: 100, stop: 98, target: 131, atrV: 2, lv: lv2, tfName: '1h', fmt, when, fee: 0.00055, fund: 0, minRr: 3, atrD: 15, hold: 24 });
is(a2.targetZones.every(z => z.group === (z.reach.ratio > 1 ? 'far' : z.net.rr < 3 ? 'near' : 'pays')), 'targets grouped by pay and reach'); is(['far', 'near', 'pays'].every(g => a2.targetZones.some(z => z.group === g)), 'all three groups appear');
is(a2.stopZones.every(z => z.pays > 100 && z.costR > 0 && z.why.length > 3), 'every stop zone says what it costs and where it pays');
is(!PC.analyse({ side: 'long', entry: 100, stop: 102, atrV: 2, lv: lv2, tfName: '1h', fmt, when }).targetZones.some(z => z.net), 'no payoff shown for a stop on the wrong side');

// US liquidity: the weekly reading, its date and when it goes out of date
{ const D = 864e5, wed = Date.UTC(2026, 11, 16), day = t => new Date(t).toISOString().slice(0, 10), mk = (n, f) => Array.from({ length: n }, (_, i) => { const t = wed - (n - 1 - i) * 7 * D; return [day(t), ...f(i, n), day(t + D)]; });
  const W = mk(20, (i, n) => [6700000 + i * 1000, 850000, 5]), at = (y, m, d, h = 0) => PC.liquidityAt(W, Date.UTC(y, m - 1, d, h));
  let r = at(2026, 12, 19); is(r.state === 'ok' && r.date === '2026-12-16' && r.dir === 'up', 'Saturday 00:00 UTC uses that week\'s Wednesday'); near(r.chg, 8, 1e-9, 'change is against 8 weeks earlier'); near(r.now.net, 6719 - 850 - 5, 1e-9, 'net = Fed assets - Treasury cash - reverse repo'); is(r.then.date === '2026-10-21', 'and the comparison week is 8 weeks back');
  r = at(2026, 12, 18, 23); is(r.date === '2026-12-09' && r.state === 'ok', 'the hour before, last week\'s reading still holds, so nothing is used early');
  is(at(2026, 12, 25, 23).state === 'ok', 'it holds to the end of the week'); r = at(2026, 12, 26); is(r.state === 'late' && r.dir === 'up' && r.due === '2026-12-23' && r.date === '2026-12-16', 'one missing week: last reading, marked late');
  r = at(2027, 1, 2); is(r.state === 'old' && r.dir === null, 'two missing weeks: no direction at all'); is(PC.liquidityAt(W, Date.UTC(2020, 0, 1)) === null && PC.liquidityAt([], wed) === null && PC.liquidityAt(null, wed) === null, 'no reading before the figures start or without them');
  is(PC.liquidityAt(W, Date.UTC(2026, 7, 29)) === null, 'and none without a week 8 weeks earlier'); is(PC.liquidityAt(mk(20, i => [6700000, 850000 + i * 1000, 5]), Date.UTC(2026, 11, 20)).dir === 'down', 'more Treasury cash is falling liquidity'); is(PC.liquidityAt(mk(20, () => [6700000, 850000, 5]), Date.UTC(2026, 11, 20)).dir === 'down', 'no change does not count as rising');
  const L = (side, dir) => PC.withLiquidity({ side, liq: dir && { dir } }); is(L('long', 'up') && L('short', 'down') && L('long', 'down') === false && L('short', 'up') === false && L('long') === null, 'with and against');
  const tr = (w, n, x) => Array.from({ length: n }, (_, i) => ({ side: 'long', entry: 100, stop: 99, exit: i % 2 ? 100 + x : 99, qty: 1, fees: 0, liq: { dir: w ? 'up' : 'down' } }));
  let q = PC.liquidityRecord([...tr(1, 19, 3), ...tr(0, 25, 1), { side: 'long', entry: 100, stop: 99, exit: 101, qty: 1 }]); is(!q.enough && q.with.n === 19 && q.tagged === 44 && q.diff === undefined, 'no comparison before 20 on each side; trades without a reading are left out');
  q = PC.liquidityRecord([...tr(1, 20, 3), ...tr(0, 20, 1)]); is(q.enough, 'comparison from 20 each'); near(q.diff, 1 - 0, 1e-9, 'difference in average R'); near(q.with.win, 0.5, 1e-9, 'win rate');
  // the weekly job's file builder
  const U = require('./tools/update-liquidity.js'), rows = (n, f) => 'observation_date,X\n' + Array.from({ length: n }, (_, i) => f(i)).join('\n'), wk = i => day(wed - (69 - i) * 7 * D);
  const fa = U.parse(rows(70, i => `${wk(i)},${6700000 + i}`), 'a'), tg = U.parse(rows(70, i => `${wk(i)},850000`), 'b'), rp = U.parse(rows(490, i => `${day(wed + 2 * D - (489 - i) * D)},${i % 7 === 0 ? '.' : i}`), 'c'), B = U.build(fa, tg, rp);
  is(B.length === 70 && B[69][0] === '2026-12-16' && B[69][4] <= '2026-12-17', 'builder: one row a week, reverse repo no later than Thursday'); let bad = 0; for (const f of [() => U.parse('<html>', 'x'), () => U.check(B.slice(0, 10)), () => U.check(B.map(w => [w[0], w[1] / 1000, w[2], w[3], w[4]]))]) try { f(); } catch (e) { bad++; } U.check(B); is(bad === 3, 'builder refuses a web page, a short file and a change of units');
  const J = JSON.parse(require('fs').readFileSync(__dirname + '/liquidity.json', 'utf8')); U.check(J.weeks); is(J.weeks.every((w, i) => !i || Date.parse(w[0]) - Date.parse(J.weeks[i - 1][0]) === 7 * D), 'saved file: every week present');
}

// crowding: 7-day premium ranked in its year, read at 00:00 UTC from full days only
{ const D = 864e5, t0 = Date.UTC(2026, 11, 26), day = t => new Date(t).toISOString().slice(0, 10), mk = (n, f, skip = []) => Object.fromEntries(Array.from({ length: n }, (_, i) => [day(t0 - (n - i) * D), f(i, n)]).filter((_, i) => !skip.includes(n - i)));
  const up = mk(400, i => i * 1e-6); let r = PC.crowdAt(up, t0 + 5 * 36e5);
  is(r.state === 'ok' && r.asOf === '2026-12-25' && r.n === 365, 'the reading uses full days up to yesterday'); near(r.rank, 1, 1e-12, 'highest of its year is 1'); near(r.avg, 396e-6, 1e-12, 'average of the last 7 days');
  near(PC.crowdAt(mk(400, i => -i * 1e-6), t0).rank, 1 / 365, 1e-12, 'lowest of its year is 1 in 365'); near(PC.crowdAt(mk(400, () => 1e-4), t0).rank, 183 / 365, 1e-12, 'ties share the middle place');
  is(PC.crowdAt({ ...up, '2026-12-26': 9 }, t0 + 23 * 36e5).rank === r.rank, 'a day still running is never used'); is(PC.crowdAt({ ...up, '2026-12-26': 0 }, t0 + D).rank < 1, 'and counts once it has ended');
  r = PC.crowdAt(up, t0 + D); is(r.state === 'late' && r.asOf === '2026-12-25' && r.due === '2026-12-26' && r.rank === 1, 'one day missing: the day before, marked late'); r = PC.crowdAt(up, t0 + 2 * D); is(r.state === 'old' && r.rank === null, 'two days missing: no reading');
  is(PC.crowdAt(mk(300, i => i), t0) === null && PC.crowdAt({}, t0) === null && PC.crowdAt(null, t0) === null && PC.crowdAt(up, NaN) === null, 'no reading without a year of days');
  is(PC.crowdAt(mk(400, i => i * 1e-6, [2, 3]), t0)?.n > 350 && PC.crowdAt(mk(400, i => i * 1e-6, [2, 3, 4]), t0) === null, 'two of the seven days may be missing, not three');
  const C = PC.isCrowded; is(C('long', 0.67) && !C('long', 2 / 3) && C('short', 0.33) && !C('short', 1 / 3) && C('long', 0.1) === false && C('short', 0.9) === false && C('long', null) === null, 'long crowded in the top third, short in the bottom third');
  const tr = (rank, n, x) => Array.from({ length: n }, (_, i) => ({ side: 'long', entry: 100, stop: 99, exit: i % 2 ? 100 + x : 99, qty: 1, fees: 0, cr: { rank } }));
  let q = PC.crowdRecord([...tr(0.9, 19, 1), ...tr(0.5, 30, 3), { side: 'long', entry: 100, stop: 99, exit: 101, qty: 1 }]); is(!q.enough && q.with.n === 19 && q.against.n === 30 && q.tagged === 49, 'no comparison before 20 on each side; trades without a reading are left out');
  q = PC.crowdRecord([...tr(0.9, 20, 1), ...tr(0.5, 20, 3)]); is(q.enough, 'comparison from 20 each'); near(q.diff, -1, 1e-9, 'crowded less not crowded');
  // the test's own figures (factor-ranking, Binance, Python), as known at 00:00 UTC on each date
  const F = JSON.parse(require('fs').readFileSync(__dirname + '/crowding.json', 'utf8')), at = (k, d) => PC.crowdAt(Object.fromEntries(F.days.map(x => [x[0], x[k]])), Date.parse(d + 'T00:00:00Z'))?.rank;
  if (F.days[0][0] <= '2025-12-05') { near(at(1, '2026-12-26'), 0.928767, 1e-5, 'BTC on Dec 26 as in the test'); near(at(2, '2026-12-26'), 0.882192, 1e-5, 'ETH on Dec 26 as in the test'); }
  const U = require('./tools/update-crowding.js'), z = require('zlib'), body = Buffer.from('open_time,open,high,low,close,volume\n' + Array.from({ length: 24 }, (_, i) => `${Date.UTC(2026, 11, 25, i)},0,0,0,${(i * 1e-5).toFixed(8)},0`).join('\n')), name = Buffer.from('a.csv'), comp = z.deflateRawSync(body);
  const lh = Buffer.alloc(30), ch = Buffer.alloc(46), en = Buffer.alloc(22); lh.writeUInt32LE(0x04034b50); lh.writeUInt16LE(name.length, 26); ch.writeUInt32LE(0x02014b50); ch.writeUInt16LE(8, 10); ch.writeUInt32LE(comp.length, 20); en.writeUInt32LE(0x06054b50); en.writeUInt32LE(30 + name.length + comp.length, 16);
  const csv = U.unzip(Buffer.concat([lh, name, comp, ch, name, en])); near(U.dayMean(csv, '2026-12-25'), 11.5e-5, 1e-12, 'job: unzips a file and averages its 24 closes'); is(U.dayMean(csv.split('\n').slice(0, 15).join('\n'), '2026-12-25') === null, 'job: a day with 14 hours is not a full day');
  let bad = 0; for (const f of [() => U.dayMean(csv, '2026-12-24'), () => U.dayMean(csv.replace('0.00001000', '7'), '2026-12-25'), () => U.unzip(Buffer.from('<html>not a zip file at all</html>')), () => U.check(F.days.slice(0, 50)), () => U.check(F.days.filter((_, i) => i !== 5))]) try { f(); } catch (e) { bad++; } is(bad === 5, 'job refuses the wrong day, a silly number, a web page, a short file and a gap'); U.check(F.days); }

// loss rules for BTC and ETH: the worked example (10,000 account, 0.5%, stop 5% away), checked by hand
{ const o = { side: 'long', entry: 100, stop: 95, risk: 50, account: 10000, lev: 15, fee: 0.00055, mode: 'isolated', mmr: 0.005 }, r = PC.lossRules(o);
  near(r.first.notional, 15 / (5 + 0.00055 * 195) * 100, 1e-9, 'first part: 15 at risk, about 300 of position'); near(r.add.notional, 35 / (10 + 0.00055 * 200) * 105, 1e-9, 'add at 105: 35 at risk, about 350'); near(r.loss, 50, 1e-9, 'both parts lose 50 at the first stop, fees included');
  is(r.now.cap === 15 && !r.now.liqFirst, 'a 5% stop allows 15x for the first part'); near(r.all.entry, 102.705, 0.001, 'average entry after the add'); near(r.all.liq, 102.70508 * (1 - 1 / 15) / 0.995, 0.001, 'liquidation at 15x after the add'); is(r.all.liqFirst && r.all.cap === 9, '15x after the add is liquidated before the stop; the limit falls to 9x at exactly 5%');
  is(!PC.lossRules({ ...o, lev: 9 }).all.liqFirst, 'and at that limit the stop comes first'); const s1 = PC.lossRules({ ...o, side: 'short', stop: 105 }); is(s1.add.px === 95 && Math.abs(s1.loss - 50) < 1e-9 && s1.now.cap === 15 && s1.all.cap < 15 && !PC.lossRules({ ...o, side: 'short', stop: 105, lev: s1.all.cap }).all.liqFirst, 'shorts mirror it: ' + s1.all.cap + 'x');
  let bad = 0; for (const side of ['long', 'short']) for (let d = 0.3; d < 40; d += 0.1) for (const parts of [true, false]) { const q = { ...o, side, stop: side === 'long' ? 100 - d : 100 + d, parts }, c = PC.lossRules(q).all.cap, z = PC.lossRules({ ...q, lev: c }); if (z.all.liqFirst || z.now.liqFirst || c * z.all.stopPct > 75 + 1e-6 && c > 1) bad++; } is(bad === 0, 'at the limit it gives, the stop always comes before liquidation, 0.3% to 40% stops, both sides');
  const one = PC.lossRules({ ...o, parts: false }); is(!one.two && one.add === null && one.all.cap === 15 && Math.abs(one.first.loss - 50) < 1e-9, 'all at once: one entry, the full risk'); is(PC.lossRules({ ...o, qtyStep: 5 }).small && PC.lossRules({ ...o, minQty: 3 }).small, 'too small to split is said'); is(PC.lossRules({ ...o, stop: 101 }) === null && PC.lossRules({ ...o, risk: 0 }) === null, 'nothing without a valid stop or risk');
  const a = PC.addFor('long', 100, 95, r.first.qty, 0.00055); near(a.qty, r.add.qty, 1e-9, 'the add can be worked out from the first part'); near(a.px, 105, 1e-9, 'at the same price');
  const t = { side: 'long', entry: 100, stop: 95, qty: r.first.qty }; near(PC.openRisk(t, 0.00055), 15, 1e-9, 'an open first part risks 15'); near(PC.openRisk({ ...t, add: a }, 0.00055), 50, 1e-9, 'with its add to come, 50'); is(PC.openRisk({ ...t, exit: 99 }, 0) === 0 && PC.openRisk({ ...t, stop: 101 }, 0) === 0 && PC.openRisk({ ...t, qty: null }, 0) === null, 'closed or stopped in profit risks nothing; no size is unknown');
  const c = Array.from({ length: 40 }, (_, i) => ({ t: i, o: 100, h: 104 + (i === 12 ? 3 : 0) + (i === 5 ? 50 : 0), l: 96 - (i === 20 ? 2 : 0) - (i === 9 ? 50 : 0), c: 100 }));
  let v = PC.fiveDayStop('long', 100, c, 1); is(v.ext === 94 && v.at === 20 && !v.byAtr, '5-day low from the last 30 candles only'); near(v.px, 94 * 0.999, 1e-9, '0.1% beyond it'); v = PC.fiveDayStop('short', 100, c, 1); is(v.ext === 107, '5-day high for a short'); near(v.px, 107 * 1.001, 1e-9, '0.1% above it'); v = PC.fiveDayStop('long', 100, c, 8); is(v.byAtr && v.px === 92, 'never closer than one 4h ATR'); is(PC.fiveDayStop('long', 100, c.slice(0, 29), 1) === null, 'no 5-day stop without 5 days of candles'); }

console.log(fails ? `\n${fails} FAILED` : '\nAll maths checks passed');
process.exit(fails ? 1 : 0);
