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
near(p.qty, 0.1, 1e-9, 'qty = risk / distance');
near(p.notional, 5000, 1e-6, 'notional'); near(p.im, 200, 1e-6, 'margin at 25x');
near(p.liq, 48241.206, 0.001, 'plan liq'); is(!p.beforeStop, 'liq is beyond the stop');
near(p.stopToLiq, 49000 - 48241.206, 0.001, 'stop-to-liq distance');
near(p.tps[1].px, 52000, 1e-9, '2R target'); near(p.tps[1].gross, 200, 1e-9, '2R P&L');
near(p.lossAtStop, 100 + 5000 * 0.00055 + 0.1 * 49000 * 0.00055, 1e-9, 'loss at stop incl fees');
// lev at stop: liq == stop
const L2 = p.levAtStop; near(PC.liqIsolated('long', 50000, 0.1, L2, 0.005, 0), 49000, 1e-6, 'levAtStop puts liq on the stop');
// Wide stop at high leverage: warning
const w = PC.plan({ side: 'long', entry: 50000, stop: 47000, risk: 100, account: 2000, lev: 25, fee: 0.00055, mode: 'isolated', tiers });
is(w.beforeStop && w.warnings.length, 'warns when liq is before stop');
// short side
const s = PC.plan({ side: 'short', entry: 3000, stop: 3060, risk: 60, account: 1000, lev: 25, fee: 0.00055, mode: 'isolated', mmr: 0.005, mmrAuto: false });
near(s.qty, 1, 1e-9, 'short qty'); near(s.liq, 3000 * 1.04 / 1.005, 1e-6, 'short liq'); is(!s.beforeStop, 'short liq beyond stop');
is(PC.plan({ side: 'long', entry: 100, stop: 101, risk: 10, lev: 10 }).errors.length === 1, 'rejects stop above entry on a long');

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
near(js.avgR, 0.5, 1e-9, 'average R'); near(js.pnl, 29, 1e-9, 'total P&L'); near(js.profitFactor, 3.9, 1e-9, 'profit factor');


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
is(an.stopZones.some(z => /prior day low/.test(z.label) && Math.abs(z.px - 91.5) < 1e-9), 'stop below prior day low with 0.25 ATR buffer');
const pdh = an.targetZones.find(z => z.label === 'Prior day high'); near(pdh.r, 2, 1e-9, 'prior day high is 2R');
is(an.inWay.some(l => l.label === 'Prior day high'), 'prior day high is in the way of a 115 target');

console.log(fails ? `\n${fails} FAILED` : '\nAll maths checks passed');
process.exit(fails ? 1 : 0);
