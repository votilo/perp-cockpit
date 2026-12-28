(() => {
'use strict';
const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const num = v => { if (v === '' || v == null) return null; const x = +String(v).replace(/,/g, ''); return isFinite(x) ? x : null; };
const fin = x => typeof x === 'number' && isFinite(x);
const store = {
  get(k, d) { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} }
};

async function j(url, ms = 8000) {
  const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), ms);
  try { const r = await fetch(url, { signal: ctl.signal }); if (!r.ok) throw new Error('HTTP ' + r.status); return await r.json(); }
  finally { clearTimeout(t); }
}

// ---------- Bybit (primary) ----------
const BYBIT_HOSTS = ['https://api.bybit.com', 'https://api.bytick.com'];
let bybitHost = null;
async function by(path) {
  const hosts = bybitHost ? [bybitHost, ...BYBIT_HOSTS.filter(h => h !== bybitHost)] : BYBIT_HOSTS;
  let err;
  for (const h of hosts) {
    try {
      const r = await j(h + path);
      if (r.retCode !== 0) throw new Error(r.retMsg || 'Bybit error');
      bybitHost = h; return r.result;
    } catch (e) { err = e; }
  }
  throw err;
}

const CORE = ['BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'XRPUSDT', 'DOGEUSDT', 'BNBUSDT'];
let inst = store.get('pc-inst', null);   // {at, list:{SYM:{base,stock,qtyStep,minQty,tick,fundMin,name,maxLev}}}
async function loadInstruments() {
  if (inst && Date.now() - inst.at < 6 * 36e5) return;
  const list = {}; let cursor = '';
  for (let page = 0; page < 3; page++) {
    const r = await by(`/v5/market/instruments-info?category=linear&limit=1000${cursor ? '&cursor=' + encodeURIComponent(cursor) : ''}`);
    for (const x of r.list || []) {
      if (x.quoteCoin !== 'USDT' || x.contractType !== 'LinearPerpetual' || x.status !== 'Trading') continue;
      list[x.symbol] = {
        base: x.baseCoin, stock: !!(x.marketRegion || x.underlyingTicker), name: x.fullName || x.displayName || '',
        qtyStep: +x.lotSizeFilter?.qtyStep || 0, minQty: +x.lotSizeFilter?.minOrderQty || 0,
        tick: +x.priceFilter?.tickSize || 0, fundMin: +x.fundingInterval || 0, maxLev: +x.leverageFilter?.maxLeverage || 0
      };
    }
    cursor = r.nextPageCursor; if (!cursor) break;
  }
  if (Object.keys(list).length) { inst = { at: Date.now(), list }; store.set('pc-inst', inst); }
}
const info = s => inst?.list?.[s] || { base: s.replace(/USDT$/, ''), stock: false, qtyStep: 0, minQty: 0, tick: 0, fundMin: 0 };

// ---------- venue readers: {venue, mark, index, rate, intervalH, next, oiUsd, chg24, fund:[{t,r}], oi:[{t,usd}], ls:[{t,v}], tiers} ----------
const histN = ih => Math.min(200, Math.ceil(7 * 24 / (ih || 8)) + 1);
const asc = a => a.sort((x, y) => x.t - y.t);
const gapH = f => { if (f.length < 2) return null; const g = (f[f.length - 1].t - f[f.length - 2].t) / 36e5; return g > 0 ? Math.round(g * 100) / 100 : null; };

const READ = {
  async Bybit(sym) {
    const i = info(sym);
    const t = (await by(`/v5/market/tickers?category=linear&symbol=${sym}`)).list[0];
    if (!t) throw new Error('not listed');
    const ih = num(t.fundingIntervalHour) || (i.fundMin ? i.fundMin / 60 : 8);
    const [fh, oih, lsr, rl] = await Promise.all([
      by(`/v5/market/funding/history?category=linear&symbol=${sym}&limit=${histN(ih)}`).catch(() => null),
      by(`/v5/market/open-interest?category=linear&symbol=${sym}&intervalTime=1h&limit=25`).catch(() => null),
      by(`/v5/market/account-ratio?category=linear&symbol=${sym}&period=1h&limit=25`).catch(() => null),
      by(`/v5/market/risk-limit?category=linear&symbol=${sym}`).catch(() => null)]);
    const mark = +t.markPrice;
    return {
      mark, index: num(t.indexPrice), last: num(t.lastPrice), rate: +t.fundingRate, intervalH: ih, next: num(t.nextFundingTime),
      oiUsd: num(t.openInterestValue), chg24: num(t.price24hPcnt) != null ? +t.price24hPcnt * 100 : null,
      fund: asc((fh?.list || []).map(x => ({ t: +x.fundingRateTimestamp, r: +x.fundingRate }))),
      oi: asc((oih?.list || []).map(x => ({ t: +x.timestamp, usd: +x.openInterest * mark }))),
      ls: asc((lsr?.list || []).map(x => ({ t: +x.timestamp, v: +x.sellRatio > 0 ? +x.buyRatio / +x.sellRatio : null }))),
      tiers: PC.normTiers((rl?.list || []).filter(x => !x.symbol || x.symbol === sym))
    };
  },
  async OKX(sym) {
    const i = info(sym); if (i.stock) throw new Error('not listed');
    const b = 'https://www.okx.com/api/v5/', id = `${i.base}-USDT-SWAP`;
    const fr = (await j(`${b}public/funding-rate?instId=${id}`)).data?.[0];
    if (!fr) throw new Error('not listed');
    const ih = ((+fr.nextFundingTime - +fr.fundingTime) / 36e5) || 8;
    const [mk, ix, fh, oih, lsr] = await Promise.all([
      j(`${b}public/mark-price?instType=SWAP&instId=${id}`).catch(() => null),
      j(`${b}market/index-tickers?instId=${i.base}-USDT`).catch(() => null),
      j(`${b}public/funding-rate-history?instId=${id}&limit=${Math.min(100, histN(ih))}`).catch(() => null),
      j(`${b}rubik/stat/contracts/open-interest-history?instId=${id}&period=1H&limit=25`).catch(() => null),
      j(`${b}rubik/stat/contracts/long-short-account-ratio-contract?instId=${id}&period=1H&limit=25`).catch(() => null)]);
    const oi = asc((oih?.data || []).map(x => ({ t: +x[0], usd: +x[3] })));
    return {
      mark: num(mk?.data?.[0]?.markPx), index: num(ix?.data?.[0]?.idxPx), rate: +fr.fundingRate, intervalH: ih, next: +fr.fundingTime,
      oiUsd: oi.length ? oi[oi.length - 1].usd : null,
      fund: asc((fh?.data || []).map(x => ({ t: +x.fundingTime, r: +x.realizedRate || +x.fundingRate }))),
      oi, ls: asc((lsr?.data || []).map(x => ({ t: +x[0], v: +x[1] })))
    };
  },
  async Bitget(sym) {
    const i = info(sym); if (i.stock) throw new Error('not listed');
    const b = 'https://api.bitget.com/api/v2/mix/market/', q = `symbol=${i.base}USDT&productType=USDT-FUTURES`;
    const t = (await j(`${b}ticker?${q}`)).data?.[0];
    if (!t) throw new Error('not listed');
    const [cf, fh] = await Promise.all([
      j(`${b}current-fund-rate?${q}`).catch(() => null),
      j(`${b}history-fund-rate?${q}&pageSize=${Math.min(100, histN(8))}`).catch(() => null)]);
    const c = cf?.data?.[0] || {};
    const fund = asc((fh?.data || []).map(x => ({ t: +x.fundingTime, r: +x.fundingRate })));
    const mark = +t.markPrice;
    return {
      mark, index: num(t.indexPrice), rate: +t.fundingRate, intervalH: num(c.fundingRateInterval) || gapH(fund) || 8, next: num(c.nextUpdate),
      oiUsd: num(t.holdingAmount) != null ? +t.holdingAmount * mark : null, fund, oi: [], ls: []
    };
  },
  async Deribit(sym) {
    const i = info(sym); if (!['BTC', 'ETH'].includes(i.base)) throw new Error('not listed');
    const b = 'https://www.deribit.com/api/v2/public/', name = `${i.base}-PERPETUAL`, now = Date.now();
    const [t, fh] = await Promise.all([
      j(`${b}ticker?instrument_name=${name}`),
      j(`${b}get_funding_rate_history?instrument_name=${name}&start_timestamp=${now - 7 * 864e5}&end_timestamp=${now}`).catch(() => null)]);
    const r = t.result;
    return {
      mark: r.mark_price, index: r.index_price, rate: r.funding_8h, intervalH: 8, next: null, continuous: true,
      oiUsd: r.open_interest, fund: asc((fh?.result || []).map(x => ({ t: x.timestamp, r: x.interest_8h }))).filter((x, k, a) => k % 8 === (a.length - 1) % 8),
      oi: [], ls: []
    };
  },
  async Binance(sym) {
    const i = info(sym); if (i.stock) throw new Error('not listed');
    const b = 'https://fapi.binance.com/fapi/v1/', s = `${i.base}USDT`;
    const p = await j(`${b}premiumIndex?symbol=${s}`);
    const [fh, oi] = await Promise.all([
      j(`${b}fundingRate?symbol=${s}&limit=${histN(8)}`).catch(() => null),
      j(`${b}openInterest?symbol=${s}`).catch(() => null)]);
    const fund = asc((fh || []).map(x => ({ t: +x.fundingTime, r: +x.fundingRate })));
    const mark = +p.markPrice;
    return {
      mark, index: num(p.indexPrice), rate: +p.lastFundingRate, intervalH: gapH(fund) || 8, next: num(p.nextFundingTime),
      oiUsd: oi?.openInterest ? +oi.openInterest * mark : null, fund, oi: [], ls: []
    };
  }
};
const VENUES = ['Bybit', 'OKX', 'Bitget', 'Deribit', 'Binance'];

// ---------- candles: Bybit first, OKX fallback ----------
const TFS = { '15': { by: '15', okx: '15m', ms: 9e5, n: 200, name: '15m' }, '60': { by: '60', okx: '1H', ms: 36e5, n: 200, name: '1h' }, '240': { by: '240', okx: '4H', ms: 144e5, n: 200, name: '4h' },
  'D': { by: 'D', okx: '1Dutc', ms: 864e5, n: 200, name: '1d' }, 'W': { by: 'W', okx: '1Wutc', ms: 6048e5, n: 104, name: '1w' } };
const rowsToC = rows => rows.map(r => ({ t: +r[0], o: +r[1], h: +r[2], l: +r[3], c: +r[4] })).filter(x => fin(x.c)).sort((p, q) => p.t - q.t);
async function loadCandles(sym) {
  const i = info(sym), keys = Object.keys(TFS);
  try {
    const got = await Promise.all(keys.map(k => by(`/v5/market/kline?category=linear&symbol=${sym}&interval=${TFS[k].by}&limit=${TFS[k].n}`)));
    const tf = {}; keys.forEach((k, n) => tf[k] = rowsToC(got[n].list || []));
    if (tf['60'].length) return { src: 'Bybit', at: Date.now(), tf };
  } catch (e) {}
  if (i.stock) throw new Error('no candles');
  const got = await Promise.all(keys.map(k => j(`https://www.okx.com/api/v5/market/candles?instId=${i.base}-USDT-SWAP&bar=${TFS[k].okx}&limit=${TFS[k].n}`)));
  const tf = {}; keys.forEach((k, n) => tf[k] = rowsToC(got[n].data || []));
  if (!tf['60'].length) throw new Error('no candles');
  return { src: 'OKX', at: Date.now(), tf };
}
const closed = (c, k) => (c || []).filter(x => x.t + TFS[k].ms <= (snapAt || Date.now()));

// ---------- US liquidity: weekly figures saved next to the page by a job on GitHub (FRED can't be read from a browser) ----------
let liq = store.get('pc-liq', null), liqTried = 0;
const LIQ_URLS = ['liquidity.json', 'https://raw.githubusercontent.com/votilo/perp-cockpit/main/liquidity.json'];
const liqOk = x => Array.isArray(x?.weeks) && x.weeks.length > 9 && x.weeks.every(w => /^\d{4}-\d\d-\d\d$/.test(w[0]) && [1, 2, 3].every(k => fin(w[k])));
const lastWeek = x => x.weeks[x.weeks.length - 1][0];
if (!liqOk(liq)) liq = null;
async function loadLiq(force) {
  if (!force && Date.now() - liqTried < 36e5) return;
  liqTried = Date.now();
  const got = (await Promise.all(LIQ_URLS.map(u => j(u).catch(() => null)))).filter(liqOk).concat(liq || []);
  if (got.length) { liq = got.reduce((a, b) => lastWeek(b) > lastWeek(a) ? b : a); store.set('pc-liq', liq); }
  renderLiq(); noteLiq();
}
const liqNow = () => liq ? PC.liquidityAt(liq.weeks, Date.now()) : null;
const fDay = d => new Date(d + 'T12:00:00Z').toLocaleDateString([], { month: 'short', day: 'numeric', timeZone: 'UTC', ...(Math.abs(Date.now() - Date.parse(d)) > 3e10 ? { year: 'numeric' } : {}) });
const WAY = { up: 'rising', down: 'falling' };
// What a trade gets stamped with: the reading that applied on its own date. Stock perps and out-of-date figures get none.
function liqFor(sym, date) {
  const t = Date.parse(date), r = liq && !info(sym).stock && fin(t) ? PC.liquidityAt(liq.weeks, Math.min(t, Date.now())) : null;
  return r?.dir ? { dir: r.dir, chg: Math.round(r.chg * 10) / 10, asOf: r.date } : null;
}
function renderLiq() {
  $('d-liq').hidden = info(S.sym).stock;
  const r = liqNow(), show = (t, x) => { $('liqTitle').textContent = t; $('liqSum').textContent = x; };
  if (!r) { show('US liquidity: no reading', liqTried ? "The figures didn't load. Try Refresh." : 'Reading the figures…'); $('liqBody').innerHTML = ''; return; }
  const side = `${PC.withLiquidity({ side: S.side, liq: { dir: r.dir } }) ? 'with' : 'against'} your ${S.side}`, bn = x => fu(x, 0), move = r.chg == null ? '' : `${r.chg >= 0 ? 'Up' : 'Down'} $${bn(Math.abs(r.chg))}bn in 8 weeks.`;
  if (r.state === 'old') show('US liquidity: out of date', `The last figures are for ${fDay(r.date)}, so there is no reading.`);
  else if (r.state === 'late') show(`US liquidity was last ${WAY[r.dir]}, ${side}`, `Fed figures for ${fDay(r.date)}. Newer ones are due.`);
  else show(`US liquidity is ${WAY[r.dir]}, ${side}`, `${move} Fed figures for ${fDay(r.date)}.`);
  const row = (n, k, me) => `<tr class="${me ? 'me' : ''}"><td>${n}</td><td>${bn(r.now[k])}</td><td>${bn(r.then[k])}</td><td>${fsign(r.now[k] - r.then[k], 0)}</td></tr>`;
  setHtml('liqBody', `<p><b>For information. It is not a proven edge.</b> On past BTC and ETH prices, random 4h trades taken with liquidity made about 14 per 100 risked at 3 to 1, while all of them together lost 2. Nearly all of the gain came from longs, and 2026 was a loss of 15. On 1h they lost about 1.</p>
    <p>Between 2020 and 2026 BTC rose 1.25% in an average week with liquidity rising and 0.13% with it falling. Luck does that well about 1 time in 10, and the gap was gone after 2022.${/^(BTC|ETH)USDT$/.test(S.sym) ? '' : ' Only BTC and ETH were tested.'}</p>
    ${r.then ? `<table><thead><tr><th>$bn</th><th>${fDay(r.date)}</th><th>${fDay(r.then.date)}</th><th>Change</th></tr></thead><tbody>${row('Fed assets', 'fed')}${row('Less Treasury cash', 'tga')}${row('Less reverse repo', 'rrp')}${row('Net liquidity', 'net', true)}</tbody></table>` : ''}
    ${how('liq', ['Net liquidity = Fed total assets − the Treasury\'s cash account at the Fed − overnight reverse repo', r.then && r.dir ? `${fu(r.now.net, 1)} − ${fu(r.then.net, 1)} = ${fsign(r.chg, 1)}bn against 8 weeks earlier, so it is ${WAY[r.dir]}` : '',
      'With liquidity means a long while it is rising or a short while it is falling. It never passes or fails a trade.',
      'Read once a week, Saturday 00:00 UTC, and held until the next Saturday, the same way it was tested. Wednesday figures for the Fed and Treasury, Thursday for reverse repo.',
      `Source: Federal Reserve figures from FRED (WALCL, WTREGEN, RRPONTSYD). They come out on Thursdays, or a few days later around holidays. This copy was saved ${fT(Date.parse(liq.updated))}.`,
      r.state === 'ok' ? 'These are the latest figures that apply this week.' : `Figures for ${fDay(r.due)} have not arrived. ${r.state === 'late' ? 'After one more missed week this line stops giving a direction.' : 'More than one week is missing, so no direction is shown or saved with your trades.'}`,
      'Test: BTC and ETH, 2020 to 2026, 2 ATR stop on 4h, 0.055% a side and real funding. 8 weeks was picked on 2011 to 2019 only. 4 of the 24 trade filters tried did this well, so the best one is flattered.'])}`);
}

// ---------- crowding: is the perp's premium unusually far your way? Bybit's own history, and a saved copy of Binance's, the exchange it was tested on ----------
const CROWD_SYMS = ['BTCUSDT', 'ETHUSDT'], CROWD_URLS = ['crowding.json', 'https://raw.githubusercontent.com/votilo/perp-cockpit/main/crowding.json'], CROWD_DAYS = 385;
const dayOf = t => new Date(t).toISOString().slice(0, 10), premOk = v => fin(v) && Math.abs(v) < 0.05;
let crowdBy = store.get('pc-crowd-by', {}), crowdBn = store.get('pc-crowd-bn', null), crowdTried = {}, crowdBusy = {};
const bnOk = x => Array.isArray(x?.days) && x.days.length > 300 && x.days.every(r => /^\d{4}-\d\d-\d\d$/.test(r[0]) && [1, 2].every(k => r[k] === null || premOk(r[k])));
const lastOf = x => x.days[x.days.length - 1][0];
if (!bnOk(crowdBn)) crowdBn = null;
if (!crowdBy || typeof crowdBy !== 'object') crowdBy = {};
// Bybit: only full days not read before, 41 days a call, so about 10 calls the first time and one a day after that.
async function readCrowdBybit(sym) {
  const today = Math.floor(Date.now() / 864e5) * 864e5, have = crowdBy[sym] || {}, need = [];
  for (let k = CROWD_DAYS; k >= 1; k--) if (have[dayOf(today - k * 864e5)] === undefined) need.push(today - k * 864e5);
  if (!need.length) return;
  const parts = []; for (const t of need) { const p = parts[parts.length - 1]; if (p && t - p[0] < 41 * 864e5) p.push(t); else parts.push([t]); }
  const add = {}, one = async p => {
    const r = await by(`/v5/market/premium-index-price-kline?category=linear&symbol=${sym}&interval=60&start=${p[0]}&end=${p[p.length - 1] + 23 * 36e5}&limit=1000`), sum = {};
    for (const x of r.list || []) { const v = num(x[4]); if (premOk(v)) (sum[dayOf(+x[0])] ||= []).push(v); }
    if (!Object.keys(sum).length) return;
    for (const t of p) { const a = sum[dayOf(t)]; if (a?.length >= 20) add[dayOf(t)] = +avg(a).toFixed(10); else if (today - t > 3 * 864e5) add[dayOf(t)] = null; }
  };
  await one(parts.pop());                          // the newest days first: if Bybit doesn't answer, the rest isn't asked for
  await Promise.allSettled(parts.map(one));
  if (!Object.keys(add).length) return;
  const all = { ...have, ...add }, from = dayOf(today - 500 * 864e5);
  crowdBy[sym] = Object.fromEntries(Object.keys(all).filter(d => d >= from).sort().map(d => [d, all[d]])); store.set('pc-crowd-by', crowdBy);
}
async function readCrowdBinance() {
  const got = (await Promise.all(CROWD_URLS.map(u => j(u).catch(() => null)))).filter(bnOk).concat(crowdBn || []);
  if (got.length) { crowdBn = got.reduce((a, b) => lastOf(b) > lastOf(a) ? b : a); store.set('pc-crowd-bn', crowdBn); }
}
async function loadCrowd(sym, force) {
  if (!CROWD_SYMS.includes(sym)) return;
  const go = async (k, wait, f) => { if (crowdBusy[k] || (!force && Date.now() - (crowdTried[k] || 0) < wait)) return; crowdBusy[k] = true; crowdTried[k] = Date.now(); try { await f(); } catch (e) {} crowdBusy[k] = false; renderCrowd(); noteLiq(); };
  await Promise.all([go(sym, 6e5, () => readCrowdBybit(sym)), go('bn', 36e5, readCrowdBinance)]);
}
/* The reading that applied at a time, from full days before it. Bybit's when it is as fresh as Binance's, otherwise Binance's. other = the second exchange, as a cross-check. */
function crowdFor(sym, at) {
  const c = CROWD_SYMS.indexOf(sym); if (c < 0 || !fin(at)) return null;
  const t = Math.min(at, Date.now()), read = (src, days) => { const r = days && PC.crowdAt(days, t); return r ? { ...r, src } : null; };
  const a = read('Bybit', crowdBy[sym]), b = read('Binance', crowdBn && Object.fromEntries(crowdBn.days.map(r => [r[0], r[c + 1]])));
  const best = [a, b].filter(Boolean).sort((x, y) => (y.rank != null) - (x.rank != null) || y.asOf.localeCompare(x.asOf))[0]; if (!best) return null;
  const other = best === a ? b : a; return { ...best, other: other?.rank != null ? other : null };
}
const crowdSave = (sym, date) => { const r = crowdFor(sym, Date.parse(date)); return r?.rank == null ? null : { rank: +r.rank.toFixed(4), src: r.src, asOf: r.asOf, ...(r.other ? { other: { rank: +r.other.rank.toFixed(4), src: r.other.src, asOf: r.other.asOf } } : {}) }; };
const place = r => { const n = Math.round(r * 100); return n >= 50 ? `higher than ${Math.min(99, n)}%` : `lower than ${Math.min(99, 100 - n)}%`; };   // of the past year's days
const crowdWord = (side, rank) => PC.isCrowded(side, rank) ? 'crowded' : 'not crowded';
function renderCrowd() {
  const on = CROWD_SYMS.includes(S.sym); $('d-crowd').hidden = !on; if (!on) return;
  const r = crowdFor(S.sym, Date.now()), show = (t, x) => { $('crowdTitle').textContent = t; $('crowdSum').textContent = x; }, coin = info(S.sym).base, busy = crowdBusy[S.sym] || crowdBusy.bn;
  if (!r || r.rank == null) { show(r ? 'Crowding: out of date' : 'Crowding: no reading', r ? `The last figures are for ${fDay(r.asOf)}, so there is no reading and nothing is saved with a trade.` : busy || !crowdTried.bn ? 'Reading the figures…' : "The figures didn't load. Try Refresh."); $('crowdBody').innerHTML = ''; return; }
  const p4 = v => spct(v * 100, 3), yes = PC.isCrowded(S.side, r.rank), o = r.other, split = o && PC.isCrowded(S.side, o.rank) !== yes;
  show(`Your ${S.side} is ${crowdWord(S.side, r.rank)}`, `${coin} premium is ${place(r.rank)} of the past year. ${r.src}, to ${fDay(r.asOf)}.${split ? ` ${o.src} says ${crowdWord(S.side, o.rank)}.` : ''}`);
  const row = x => `<tr class="${x === r ? 'me' : ''}"><td>${x.src}<small>to ${fDay(x.asOf)}</small></td><td>${p4(x.avg)}</td><td>${(x.rank * 100).toFixed(0)}</td><td>${crowdWord(S.side, x.rank)}</td></tr>`;
  setHtml('crowdBody', `<p><b>For information. It is not a proven edge.</b> On past multi-day trades that chased a breakout, crowded ones lost about 13 per 100 risked and the rest made about 34. Luck does that well about 1 time in 11, and 2026 went the other way on 11 trades. It was weaker on ETH.</p>
    <p>Crowded means the perp is priced unusually high against spot for a long, or unusually low for a short: others are already leaning your way.${r.avg < 0 && r.rank > 2 / 3 ? ' It is below spot now, but less than on most days of the past year, so it counts as high.' : r.avg > 0 && r.rank < 1 / 3 ? ' It is above spot now, but less than on most days of the past year, so it counts as low.' : ''}</p>
    <table><thead><tr><th>Exchange</th><th>7-day premium</th><th>Place, of 100</th><th>Your ${S.side}</th></tr></thead><tbody>${row(r)}${o ? row(o) : ''}</tbody></table>
    ${how('crowd', ['Premium = the perp\'s price against the spot index, from the exchange\'s own premium index. Hourly closes, averaged by UTC day, then over the last 7 full days.',
      `${r.src}: 7-day average ${p4(r.avg)}. Ranked among the last ${r.n} daily readings it sits at ${(r.rank * 100).toFixed(1)} of 100, where 100 is the highest.`,
      `A long is crowded in the top third, above about ${p4(r.high)} today. A short is crowded in the bottom third, below about ${p4(r.low)}.`,
      `Read at 00:00 UTC from full days only, the same way it was tested. This one uses days up to ${fDay(r.asOf)}.${r.state === 'late' ? ` Figures for ${fDay(r.due)} are not in yet, so it is a day behind. In the test a day-old reading agreed 9 times in 10. After two missing days there is no reading.` : ''}`,
      r.src === 'Bybit' ? 'Bybit is where you trade, so its reading comes first. The test used Binance prices, so Binance is shown beside it when it has loaded.' : 'Bybit\'s history didn\'t load, so this is Binance\'s, the exchange the test used. Its figures come out about half a day after each day ends.',
      `Test: 266 multi-day breakout trades on BTC and ETH, 2020 to 2026, after fees and funding. 9% chance of luck against a pass mark of 1%, and about half the gap also showed on random entries. Funding rates gave nearly the same split, so they are not a second vote.`,
      'It never passes or fails a trade. Stock perps were not tested, so they have no reading.'])}`);
}

// ---------- state ----------
const S = Object.assign({ sym: 'BTCUSDT', side: 'long', mode: 'isolated', risk: '100', riskUnit: 'usdt', account: '2000', fee: '0.055', hold: '', minRr: '3', tf: '60', lev: {}, recent: [], coreRisk: '0.5', coreUnit: 'pct', parts: true },
  store.get('pc-settings', {}));
if (S.v !== 2 && S.hold === '24') S.hold = '';   // the old default for every chart; a hold you typed is kept
S.v = 2;
// Hours a hold defaults to on each chart: about how long winning 3 to 1 trades took in the backtest with a 1.5 to 2 ATR stop.
const HOLD = { '15': 12, '60': 36, '240': 96 };
/* Backtest of these rules on Binance BTC and ETH perps, July 2020 to November 2026, random entries, 0.055% a side and real funding.
   win: % that reached the target first by payoff (1h chart, 1.5 ATR stop). lost: average loss per 100 risked at 3 to 1, by chart and stop in ATR. */
const BT = { win: { 1: 45, 2: 30, 3: 22, 5: 15 }, lost: { '15': { 1: 21.5, 1.5: 16.3, 2: 13.2 }, '60': { 1: 11.6, 1.5: 9.5, 2: 5.6 }, '240': { 1: 4.9, 1.5: 2.3, 2: 1.8 } } };
const COST_OK = 0.1, COST_BAD = 0.2;             // costs as a share of the distance to the stop
// BTC and ETH follow the loss rules: their own risk setting (0.5% of the account until you change it) and, by default, two parts. Other coins keep theirs.
const isCore = (s = S.sym) => CROWD_SYMS.includes(s), unit = () => isCore() ? S.coreUnit : S.riskUnit, showRisk = () => { $('risk').value = isCore() ? S.coreRisk : S.risk; };
let data = {}, candles = null, snapAt = null, readAt = null, timer = null, loadSeq = 0, tab = store.get('pc-tab', 'risk');
const save = () => store.set('pc-settings', S);

const defaultLev = sym => S.lev[sym] ?? (info(sym).stock ? 10 : /^(BTC|ETH)USDT$/.test(sym) ? 25 : 10);
const markOf = () => { for (const v of VENUES) if (data[v]?.ok && fin(data[v].d.mark)) return { v, px: data[v].d.mark }; return null; };
const dpN = x => !fin(x) || !(x > 0) ? 2 : x >= 1000 ? 1 : x >= 10 ? 2 : x >= 1 ? 4 : Math.min(10, 4 - Math.floor(Math.log10(x) + 1e-9) - 1);
function dp(px) {
  const t = info(S.sym).tick;
  if (t > 0) return Math.min(10, Math.max(0, -Math.floor(Math.log10(t) + 1e-9)));
  if (!fin(px)) return 2;
  return dpN(px);
}
const fp = (x, d) => fin(x) ? x.toLocaleString(undefined, { minimumFractionDigits: d, maximumFractionDigits: d }) : '–';
const fu = (x, d = 2) => fin(x) ? (x < 0 ? '−' : '') + Math.abs(x).toLocaleString(undefined, { minimumFractionDigits: d, maximumFractionDigits: d }) : '–';
const fsign = (x, d = 2) => fin(x) ? (x > 0 ? '+' : x < 0 ? '−' : '') + Math.abs(x).toLocaleString(undefined, { minimumFractionDigits: d, maximumFractionDigits: d }) : '–';
// Swap a block's HTML without closing the "How this was worked out" sections the reader has open.
function setHtml(id, html) {
  const el = $(id), key = x => x.dataset.k || '', open = new Set([...el.querySelectorAll('details[open]')].map(key));
  const f = document.activeElement, was = f && el.contains(f) && f.dataset?.px ? f.dataset.px : null;
  el.innerHTML = html;
  if (open.size) el.querySelectorAll('details').forEach(x => { if (open.has(key(x))) x.open = true; });
  if (was) el.querySelector(`[data-px="${was}"]`)?.focus({ preventScroll: true });
}
const how = (k, why, label = 'Show working') => `<details class="how" data-k="${esc(k)}"><summary>${label}</summary><ol>${why.filter(Boolean).map(w => `<li>${esc(w)}</li>`).join('')}</ol></details>`;
const pc0 = x => `${(x * 100).toFixed(x > 0 && x < 0.095 ? 1 : 0)}%`;
const pct = (x, d = 2) => fin(x) ? (x < 0 ? '−' : '') + Math.abs(x).toFixed(d) + '%' : '–';
const spct = (x, d = 2) => fin(x) ? (x > 0 ? '+' : x < 0 ? '−' : '') + Math.abs(x).toFixed(d) + '%' : '–';
const mUsd = x => !fin(x) ? '–' : x >= 1e9 ? '$' + (x / 1e9).toFixed(2) + 'bn' : '$' + (x / 1e6).toFixed(x >= 1e8 ? 0 : 1) + 'm';
const fT = ms => new Date(ms).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
const fClock = ms => new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
const until = ms => { const m = Math.round((ms - Date.now()) / 6e4); if (m < 0) return 'due'; return m >= 60 ? `in ${Math.floor(m / 60)}h ${m % 60}m` : `in ${m}m`; };
const qtyDp = () => { const s = info(S.sym).qtyStep; return s > 0 ? Math.min(8, Math.max(0, -Math.floor(Math.log10(s) + 1e-9))) : 4; };
const fq = q => fp(q, info(S.sym).qtyStep > 0 ? qtyDp() : q >= 1000 ? 0 : q >= 10 ? 2 : 4);

// ---------- loading ----------
async function load(first) {
  const seq = ++loadSeq, sym = S.sym;
  $('status').textContent = `Reading ${sym}…`; loadLiq(first); loadCrowd(sym, first);
  if (first) { try { await loadInstruments(); fillSymbols(); } catch (e) { fillSymbols(); } }
  const [res, cnd] = await Promise.all([
    Promise.all(VENUES.map(v => READ[v](sym).then(d => ({ v, ok: true, d })).catch(e => ({ v, ok: false, why: /not listed/.test(e.message) ? 'not listed' : 'unavailable' })))),
    loadCandles(sym).catch(() => null)]);
  if (seq !== loadSeq) return;
  data = Object.fromEntries(res.map(r => [r.v, r])); readAt = Date.now(); candles = cnd; snapAt = null;
  if (!res.some(r => r.ok) && !cnd) {           // nothing live (for example inside a Claude preview): use the saved snapshot
    const sn = await j('snapshot.json').catch(() => null);
    if (sn && sn.sym === sym) {
      data = Object.fromEntries(VENUES.map(v => [v, sn.venues[v] ? { v, ok: true, d: sn.venues[v] } : { v, ok: false, why: 'not in snapshot' }]));
      candles = { src: sn.candleSrc, at: sn.readAt, tf: Object.fromEntries(Object.entries(sn.candles).map(([k, r]) => [k, rowsToC(r)])) };
      snapAt = sn.readAt; readAt = sn.readAt;
    }
  }
  const m = markOf();
  if (m && !num($('entry').value)) $('entry').value = m.px.toFixed(dp(m.px));
  renderAll();
  clearTimeout(timer); if (snapAt) return; timer = setTimeout(() => { if (document.visibilityState === 'visible') load(); else timer = setTimeout(load, 60000); }, 60000);
}
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && readAt && Date.now() - readAt > 55000) load(); });

function fillSymbols() {
  const l = inst?.list ? Object.keys(inst.list).sort() : CORE;
  $('symList').innerHTML = l.map(s => `<option value="${esc(s)}">${esc(info(s).stock ? (info(s).name || 'stock perp') : '')}</option>`).join('');
  renderQuick();
}
function renderQuick() {
  const stocks = inst?.list ? Object.keys(inst.list).filter(s => inst.list[s].stock) : [];
  const set = [...new Set(['BTCUSDT', 'ETHUSDT', ...S.recent])].slice(0, 8);
  $('quick').innerHTML = set.map(s => `<button type="button" data-s="${esc(s)}" aria-pressed="${s === S.sym}">${esc(s.replace(/USDT$/, ''))}</button>`).join('')
    + (stocks.length ? `<button type="button" id="stockBtn">Stocks (${stocks.length})</button>` : '');
}
function setSym(s) {
  s = String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (!s) return;
  if (!s.endsWith('USDT') && !(inst?.list?.[s])) s += 'USDT';
  if (inst?.list && !inst.list[s]) { $('status').textContent = `${s} isn't a Bybit USDT perpetual. Pick one from the list.`; return; }
  S.sym = s; S.recent = [s, ...S.recent.filter(x => x !== s)].slice(0, 6); save();
  $('symIn').value = s; $('entry').value = ''; $('stop').value = ''; $('target').value = ''; candles = null; renderMin();
  $('lev').value = defaultLev(s); showRisk();
  data = {}; renderAll(); load();
}

// ---------- render ----------
function renderAll() { renderHeader(); renderRisk(); renderCarry(); renderPos(); }
const renderPlan = () => { renderRisk(); renderCarry(); };
function renderHeader() {
  $('symIn').classList.toggle('tight', S.sym.length > 10);
  const b = data.Bybit, m = markOf(), d = m ? dp(m.px) : 2, i = info(S.sym);
  if (snapAt) for (const v of VENUES) if (data[v] && !data[v].ok) data[v].why = 'not saved';
  $('px').innerHTML = m ? `<b>${fp(m.px, d)}</b>` : '';
  const ok = VENUES.filter(v => data[v]?.ok), chg = b?.ok && fin(b.d.chg24) ? `, <span class="${b.d.chg24 >= 0 ? 'pos' : 'neg'}">${spct(b.d.chg24)}</span> today` : '';
  $('status').innerHTML = !readAt ? `Reading ${esc(S.sym)}…` : snapAt ? `Not live. Saved ${fT(snapAt)}` : b?.ok ? `Bybit live${chg}${i.stock ? `<br>${esc(i.name || i.base)} stock perp` : ''}`
    : ok.length ? `${ok[0]} price. Bybit didn't answer.` : 'No price. Check your connection, then Refresh.';
  $('chips').textContent = readAt ? `Data now: ${VENUES.map(v => `${v} ${data[v]?.ok ? (snapAt ? 'saved' : 'live') : data[v]?.why || 'reading'}`).join(', ')}.` : '';
}
const gone = () => VENUES.filter(v => data[v] && !data[v].ok);
const goneTxt = () => { const g = gone(); return g.length ? `No data right now from ${g.join(', ')}.` : ''; };

const minRr = () => { const k = num($('minRr').value); return k > 0 ? k : 3; };
const holdH = () => { const h = num($('hold').value); return h > 0 ? h : HOLD[S.tf] || 24; };
const renderHold = () => { $('hold').placeholder = `${HOLD[S.tf] || 24} (${TFS[S.tf].name} chart)`; };
const pageNow = () => snapAt || Date.now();
// Funding over the expected hold: Bybit's rate first, otherwise the first venue that answered.
function fundingOf(E) {
  const v = VENUES.find(x => data[x]?.ok && fin(data[x].d.rate)); if (!v) return null;
  const x = data[v].d, hold = holdH(), n = PC.fundingCount(pageNow(), x.next, x.intervalH, hold, x.continuous);
  return { v, rate: x.rate, intervalH: x.intervalH, next: x.next, n, signed: PC.carry(S.side, E, x.rate, x.intervalH, n * x.intervalH), perCoin: PC.fundingPerCoin(S.side, E, x.rate, n) };
}
/* The target in play: yours, or, with the box blank, the price that pays your minimum after costs. */
function targetOf(p) {
  if (!p || p.errors?.length) return null;
  const T = num($('target').value), E = p.inputs.e, dir = S.side === 'long' ? 1 : -1, k = minRr(), fd = fundingOf(E);
  const base = { side: S.side, entry: E, stop: p.inputs.st, fee: p.inputs.fee, fund: fd?.perCoin || 0 };
  if (T > 0 && dir * (T - E) <= 0) return { wrong: true, custom: true, px: T, base, fd, k };
  const px = T > 0 ? T : PC.targetForNet(base, k); if (!(px > 0)) return null;
  const net = PC.netTrade({ ...base, target: px });
  return { px, custom: T > 0, r: net.gross, net, k, base, fd, winUsd: net.win * p.qty, lossUsd: net.loss * p.qty };
}
function planInputs() {
  const acct = num($('account').value), rv = num($('risk').value), i = info(S.sym), b = data.Bybit?.ok ? data.Bybit.d : null;
  const mo = num($('mmrOv').value), dov = num($('dedOv').value), tiers = mo == null && b?.tiers?.length ? b.tiers : null;
  return { side: S.side, entry: num($('entry').value), stop: num($('stop').value), risk: unit() === 'pct' ? (acct > 0 && rv != null ? acct * rv / 100 : null) : rv,
    account: acct, lev: num($('lev').value), fee: (num($('fee').value) ?? 0) / 100, mode: S.mode, tiers, mmr: mo != null ? mo / 100 : 0.005, mmrAuto: mo == null,
    ded: dov ?? 0, dedOverride: dov, qtyStep: i.qtyStep, minQty: i.minQty };
}
/* The trade you would place now. On BTC and ETH in two parts that is the first 30% of the risk; p.rules holds the whole plan and p.whole what all of it loses at the stop. */
function currentPlan() {
  const q = planInputs(), core = isCore(), rules = core ? PC.lossRules({ ...q, parts: S.parts }) : null, two = !!rules?.two;
  const p = PC.plan(two ? { ...q, risk: q.risk * PC.RULES.first } : q);
  p.inputs = { e: q.entry, st: q.stop, acct: q.account, lev: q.lev, fee: q.fee, risk: q.risk, mmrSource: q.mmr != null && !q.mmrAuto ? 'override' : q.tiers ? 'bybit' : 'default' };
  p.rules = rules; p.whole = two && rules.all && !rules.small ? rules.loss : p.lossAtStop; p.two = two;
  if (two && rules.small) { p.tooSmall = true; p.errors = ["Your risk is too small to split: one part would be below Bybit's smallest order. Enter all at once instead."]; }
  return p;
}
// Your other open BTC and ETH trades in the journal, and what they still risk.
function openCore() {
  const fee = (num($('fee').value) ?? 0) / 100, l = J.filter(t => isCore(t.sym) && !(t.exit > 0)).map(t => ({ t, risk: PC.openRisk(t, fee) }));
  return { list: l, total: l.reduce((a, x) => a + (x.risk || 0), 0), same: l.filter(x => x.t.sym === S.sym).reduce((a, x) => a + (x.risk || 0), 0), unknown: l.filter(x => x.risk == null).length };
}

function renderRisk() { renderNumbers(); renderAnalysis(); renderLiq(); renderCrowd(); }
function renderNumbers() {
  document.querySelectorAll('.seg.long button').forEach(x => x.setAttribute('aria-pressed', x.dataset.v === S.side));
  document.querySelectorAll('#modeSeg button').forEach(x => x.setAttribute('aria-pressed', x.dataset.v === S.mode));
  $('riskUnit').textContent = unit() === 'pct' ? '%' : 'USDT'; $('partSeg').hidden = !isCore();
  document.querySelectorAll('#partSeg button').forEach(x => x.setAttribute('aria-pressed', (x.dataset.v === 'two') === S.parts));
  const p = currentPlan(), src = p.inputs.mmrSource, k = minRr();
  const E = num($('entry').value), Sx = num($('stop').value), Tx = num($('target').value), away = x => E > 0 && x > 0 ? pct(Math.abs(x - E) / E * 100) : '';
  $('stopHint').textContent = away(Sx); $('targetHint').textContent = away(Tx);
  const acct = p.inputs.acct; $('riskHint').textContent = unit() === 'pct' ? (p.inputs.risk > 0 ? `${fu(p.inputs.risk, 0)} USDT` : '') : acct > 0 && p.inputs.risk > 0 ? `${pct(p.inputs.risk / acct * 100, 1)}` : '';
  $('setLine').innerHTML = [['Account', acct > 0 ? fu(acct, 0) : 'not set'], [S.mode === 'cross' ? 'Cross' : 'Isolated', `${p.inputs.lev ?? '–'}x`], ['Hold', `${holdH()}h`], ['Minimum', `${k} to 1`], ['Fee', `${+(p.inputs.fee * 100).toFixed(4)}%`]].map(([a, b]) => `<span>${a} <b>${esc(b)}</b></span>`).join('');
  $('mmrNote').textContent = src === 'bybit' && p.tier ? `Bybit tier for positions up to ${mUsd(p.tier.limit)}: maintenance margin ${(p.tier.mmr * 100).toFixed(2)}%${p.tier.ded ? `, deduction ${fu(p.tier.ded, 0)} USDT` : ''}, max ${p.tier.maxLev}x.`
    : src === 'override' ? 'Using your own maintenance margin.' : "Bybit's tiers didn't load, so this uses 0.5% maintenance margin, its usual first tier for BTC and ETH. Check the coin's tier on Bybit or type it here.";
  $('d-size').hidden = !!p.errors.length; if (p.errors.length) return;
  const base = info(S.sym).base, d = dp(p.inputs.e);
  $('sizeSum').textContent = `${fu(p.notional, 0)} USDT position${p.effLev != null ? `, ${p.effLev.toFixed(1)}x your account` : ''}`;
  $('planKpis').innerHTML = [
    ['Size', `${fq(p.qty)} ${esc(base)}`, p.qty !== p.rawQty ? "rounded down to Bybit's step" : ''],
    ['Position value', fu(p.notional, 0) + ' USDT', p.effLev != null ? `${p.effLev.toFixed(1)}x your account` : ''],
    ['Margin', fu(p.im) + ' USDT', p.marginPct != null ? `${pct(p.marginPct, 1)} of account at ${p.inputs.lev}x` : ''],
    ['Loss at stop', fu(p.lossAtStop) + ' USDT', `${fu(p.riskActual)} price, ${fu(p.lossAtStop - p.riskActual)} fees`],
    ['Liquidation', fp(p.liq, d), `${pct(p.liqDistPct)} from entry, ${S.mode}`],
    ['Stop to liquidation', fp(Math.abs(p.stopToLiq), d), p.beforeStop ? 'liquidation comes first' : `${pct(p.stopToLiqPct)} of price past your stop`],
    ['Liquidation meets stop at', p.levAtStop == null ? 'n/a in cross' : !fin(p.levAtStop) ? 'never' : p.levAtStop.toFixed(1) + 'x', ''],
    ['Maintenance margin', (p.mmr * 100).toFixed(2) + '%', src === 'bybit' ? 'Bybit tier' : src === 'override' ? 'yours' : 'default']
  ].map(([a, v, x]) => `<div><dt>${esc(a)}</dt><dd>${v}${x ? `<small>${esc(x)}</small>` : ''}</dd></div>`).join('');
  const tgt = targetOf(p), base1 = { side: S.side, entry: p.inputs.e, stop: p.inputs.st, fee: p.inputs.fee, fund: fundingOf(p.inputs.e)?.perCoin || 0 };
  const line = (lab, px, n, me) => `<tr class="${me ? 'me' : ''}"><td>${esc(lab)}</td><td>${fp(px, d)}</td><td class="${n.win > 0 ? 'pos' : 'neg'}">${fsign(n.win * p.qty)}</td><td>${n.win > 0 ? n.rr.toFixed(2) + ' to 1' : 'a loss'}</td></tr>`;
  const list = p.tps.filter(t => t.px > 0).map(t => [`${t.k}R`, t.px, PC.netTrade({ ...base1, target: t.px }), false]);
  if (tgt && !tgt.wrong) { const same = list.findIndex(x => Math.abs(x[1] - tgt.px) < 1e-9 * tgt.px); if (same >= 0) list.splice(same, 1); }
  if (tgt && !tgt.wrong) list.push([tgt.custom ? 'Target' : `${tgt.k} to 1`, tgt.px, tgt.net, true]);
  $('tpLadder').innerHTML = `<table><thead><tr><th>Take profit</th><th>Price</th><th>USDT</th><th>Pays</th></tr></thead><tbody>${list.sort((a, b) => a[2].g - b[2].g).map(x => line(...x)).join('')}</tbody></table><p class="note" style="margin-top:8px">After fees and funding. 1R is the distance from entry to your stop.</p>`;
  $('planFoot').textContent = S.mode === 'cross'
    ? "The cross estimate assumes this is your only open position and your whole account backs it. Other positions move the real number."
    : "Liquidation uses Bybit's isolated formula, before any extra margin you add. Fees to close can move it slightly.";
}

function renderCarry() {
  const p = currentPlan(), nominal = p.errors.length ? 10000 : p.notional, ok = VENUES.filter(v => data[v]?.ok), coin = S.sym.replace(/USDT$/, '');
  const pay = (x, h) => PC.carry(S.side, nominal, x.rate, x.intervalH, h);
  if (ok.length) { const day = pay(data[ok[0]].d, 24); $('carryHead').textContent = Math.abs(day) < 0.005 ? `Holding this ${S.side} costs almost nothing in funding on ${ok[0]}.` : `Holding this ${S.side} for a day ${day < 0 ? 'costs' : 'pays'} you about ${fu(Math.abs(day))} USDT on ${ok[0]}.`; }
  else $('carryHead').textContent = readAt ? 'No venue answered, so there is no funding to show.' : 'Reading funding…';
  $('carrySub').textContent = `${coin} ${S.side} worth ${fu(nominal, 0)} USDT${p.errors.length ? ', an example until you set up a trade on Plan' : ', from your Plan'}.`;
  const amt = x => `<td class="${x < 0 ? 'neg' : 'pos'}">${fsign(x)}</td>`;
  $('carryTable').innerHTML = ok.length ? `<thead><tr><th>Venue</th><th>Rate</th><th>1 day</th><th>1 week</th></tr></thead><tbody>${ok.map(v => { const x = data[v].d;
    return `<tr class="${v === 'Bybit' ? 'me' : ''}"><td>${v}<small>${x.continuous ? 'paid continuously' : `every ${x.intervalH}h${x.next ? `, next ${fClock(x.next)}` : ''}`}</small></td><td>${pct(x.rate * 100, 4)}<small>${pct(PC.annualise(x.rate, x.intervalH), 1)} a year</small></td>${amt(pay(x, 24))}${amt(pay(x, 168))}</tr>`; }).join('')}</tbody>` : '';
  $('carryOff').textContent = ok.length ? goneTxt() : '';
}

function avg(a) { return a.length ? a.reduce((s, x) => s + x, 0) / a.length : null; }
function spark(vals, zero) {
  if (vals.length < 2) return '';
  const lo = Math.min(...vals, zero ? 0 : Infinity), hi = Math.max(...vals, zero ? 0 : -Infinity), sp = hi - lo || 1, W = 300, H = 46;
  const pt = (v, k) => `${(k / (vals.length - 1) * W).toFixed(1)},${(H - 4 - (v - lo) / sp * (H - 8)).toFixed(1)}`;
  const z = zero && lo < 0 && hi > 0 ? `<line x1="0" x2="${W}" y1="${H - 4 - (0 - lo) / sp * (H - 8)}" y2="${H - 4 - (0 - lo) / sp * (H - 8)}" stroke="var(--line)"/>` : '';
  return `<svg class="spark" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none">${z}<polyline fill="none" stroke="var(--hot)" stroke-width="2" vector-effect="non-scaling-stroke" points="${vals.map(pt).join(' ')}"/></svg>`;
}
function stats(x) {
  const wk = Date.now() - 7 * 864e5, f = x.fund.filter(y => y.t >= wk);
  const a7 = avg(f.map(y => y.r));
  const prem = fin(x.mark) && fin(x.index) && x.index ? (x.mark / x.index - 1) * 1e4 : null;
  let oiChg = null;
  if (x.oi.length >= 2) { const last = x.oi[x.oi.length - 1], ref = x.oi.find(y => y.t >= last.t - 24 * 36e5) || x.oi[0]; if (ref.usd) oiChg = (last.usd / ref.usd - 1) * 100; }
  const ls = x.ls.filter(y => fin(y.v)), lsNow = ls.length ? ls[ls.length - 1].v : null, lsPrev = ls.length > 1 ? ls[0].v : null;
  return { a7, prem, oiChg, lsNow, lsPrev, n: f.length };
}
function renderPos() {
  const ok = VENUES.filter(v => data[v]?.ok);
  if (!ok.length) { $('posHead').innerHTML = `<li>${readAt ? 'No venue answered.' : 'Reading…'}</li>`; $('posCards').innerHTML = ''; $('posOff').textContent = ''; return; }
  const st = Object.fromEntries(ok.map(v => [v, stats(data[v].d)]));
  const withAvg = ok.filter(v => st[v].a7 != null);
  const above = withAvg.filter(v => data[v].d.rate > st[v].a7).length;
  const facts = [];
  if (withAvg.length === 1) facts.push(`Funding on ${withAvg[0]} is ${above ? 'above' : 'below'} its 7-day average.`);
  else if (withAvg.length) facts.push(`Funding is above its 7-day average on ${above} of ${withAvg.length} venues.`);
  const bb = st.Bybit;
  if (bb?.oiChg != null) facts.push(`Bybit open interest is ${bb.oiChg >= 0 ? 'up' : 'down'} ${pct(Math.abs(bb.oiChg), 1)} over 24 hours.`);
  else if (st.OKX?.oiChg != null) facts.push(`OKX open interest is ${st.OKX.oiChg >= 0 ? 'up' : 'down'} ${pct(Math.abs(st.OKX.oiChg), 1)} over 24 hours.`);
  const lsv = bb?.lsNow != null ? ['Bybit', bb.lsNow] : st.OKX?.lsNow != null ? ['OKX', st.OKX.lsNow] : null;
  if (lsv) facts.push(`${lsv[0]} accounts are ${lsv[1].toFixed(2)} long for every 1 short.`);
  $('posHead').innerHTML = (facts.length ? facts : ['Positioning by venue.']).map(x => `<li>${esc(x)}</li>`).join('');
  $('posOff').textContent = goneTxt();
  $('posCards').innerHTML = ok.map(v => {
    const x = data[v].d, s = st[v], d = dp(x.mark);
    const rows = [
      ['Mark price', fp(x.mark, d)], ['Premium to index', s.prem != null ? `${fsign(s.prem / 100, 3)}%` : '–'],
      ['Funding', `${pct(PC.annualise(x.rate, x.intervalH), 1)}`, 'a year'], ['7-day average', s.a7 != null ? `${pct(PC.annualise(s.a7, x.intervalH), 1)}` : '–', 'a year'],
      ['Open interest', mUsd(x.oiUsd), s.oiChg != null ? `${spct(s.oiChg, 1)} in 24h` : ''],
      ...(s.lsNow != null ? [['Long to short accounts', s.lsNow.toFixed(2), s.lsPrev != null ? `${s.lsPrev.toFixed(2)} a day ago` : '']] : [])
    ];
    return `<div class="box"><h3>${v}</h3><dl class="kv">${rows.map(([a, val, x]) => `<div><dt>${a}</dt><dd>${val}${x ? `<small>${x}</small>` : ''}</dd></div>`).join('')}</dl>${spark(x.fund.map(y => y.r), true)}${x.fund.length > 1 ? `<small class="note">Funding rate, last ${x.fund.length} payments</small>` : ''}</div>`;
  }).join('');
}


// ---------- setup analysis + checklist ----------
function renderAnalysis() {
  document.querySelectorAll('#tfSeg button').forEach(x => x.setAttribute('aria-pressed', x.dataset.v === S.tf));
  const tfk = S.tf, tfn = TFS[tfk].name;
  if (!candles) {
    $('volSum').textContent = readAt ? "Candles didn't load for this symbol" : 'Reading candles…'; $('anaSrc').textContent = '';
    ['candles', 'atrTable', 'volLine', 'stopZones', 'targetZones', 'checks', 'chkSum'].forEach(id => $(id).innerHTML = '');
    renderAsym(currentPlan(), null, null); return;
  }
  const p = currentPlan(), E = num($('entry').value), Sx = num($('stop').value), dir = S.side === 'long' ? 1 : -1, hold = holdH();
  const m = markOf(), price = m?.px || candles.tf['60'].slice(-1)[0]?.c;
  const d = dp(price), f = x => fp(x, d);
  const cc = closed(candles.tf[tfk], tfk), atrs = {};
  for (const k of ['15', '60', '240', 'D']) atrs[k] = PC.atr(closed(candles.tf[k], k), 14);
  const atrV = atrs[tfk];
  $('anaSrc').textContent = `${candles.src} ${S.sym} candles, read ${fT(candles.at)}${snapAt ? ' (saved snapshot)' : ''}. ATR and swings use closed candles only.`;
  const lv = PC.levels({ price, tfName: tfn, c1: cc, c4: closed(candles.tf['240'], '240'), day: closed(candles.tf.D, 'D'), week: closed(candles.tf.W, 'W'), atrV });
  const tgt = targetOf(p), eff = E || price, k = minRr();
  const five = isCore() ? PC.fiveDayStop(S.side, eff, closed(candles.tf['240'], '240'), atrs['240']) : null;
  const an = PC.analyse({ five, atr4: atrs['240'], side: S.side, entry: eff, stop: Sx, target: tgt?.wrong ? null : tgt?.px, atrV, lv, tfName: tfn, fmt: f, when: fT,
    fee: (num($('fee').value) ?? 0) / 100, fund: fundingOf(eff)?.perCoin || 0, minRr: k, atrD: atrs.D, hold });
  // ATR table
  const dist = E > 0 && Sx > 0 ? Math.abs(E - Sx) : null;
  $('atrTable').innerHTML = `<thead><tr><th>Timeframe</th><th>ATR(14)</th><th>% of price</th><th>Your stop</th></tr></thead><tbody>${['15', '60', '240', 'D'].map(k => `<tr class="${k === tfk ? 'me' : ''}"><td>${TFS[k].name}</td><td>${atrs[k] ? f(atrs[k]) : '–'}</td><td>${atrs[k] ? pct(atrs[k] / price * 100) : '–'}</td><td>${dist && atrs[k] ? (dist / atrs[k]).toFixed(2) + ' ATR' : '–'}</td></tr>`).join('')}</tbody>`;
  const dc = closed(candles.tf.D, 'D').slice(-21), rv = PC.realisedVol(dc, 365), q0 = PC.reach(1, atrs.D, hold);
  $('volSum').textContent = q0 ? `About ${pct(q0.range / price * 100, 1)} from high to low over ${hold}h` : '';
  $('volLine').innerHTML = `${rv != null ? `Daily realised volatility over the last ${dc.length - 1} days: <b>${pct(rv, 0)}</b> a year. ` : ''}${q0 ? `Over your ${hold}h hold, expect about <b>${f(q0.range)}</b> (${pct(q0.range / price * 100)}) from high to low: daily ATR ${f(atrs.D)} × √(${hold} ÷ 24). Your entry sits somewhere inside that range, so a normal run one way is about half, <b>${f(q0.range / 2)}</b>.` : ''}`;
  // zones
  const cur = { stop: Sx, target: num($('target').value) };
  const zone = (z, kind, l1, l2) => { const on = cur[kind] > 0 && Math.abs(cur[kind] - z.px) < 0.6 * Math.pow(10, -dp(z.px));
    return `<div class="zone"><button class="use" type="button" aria-pressed="${on}" data-use="${kind}" data-px="${z.px}"><i></i><span><b class="p">${f(z.px)}</b>${pct(Math.abs(z.px - eff) / eff * 100)} away</span><span class="soft">${esc(z.label)}</span><span>${l1}</span>${l2 ? `<span>${l2}</span>` : ''}</button>${z.why ? `<details data-k="${esc(kind + z.label + f(z.px))}"><summary aria-label="Why ${f(z.px)}">Why</summary><ol>${[...z.why, `Data: ${candles.src} candles read ${fT(candles.at)}.`].map(w => `<li>${esc(w)}</li>`).join('')}</ol></details>` : ''}</div>`; };
  const reachTxt = q => !q ? '' : q.st === 'pass' ? `<span class="pos">within a normal ${hold}h run</span>` : q.st === 'warn' ? `<span class="warnc">a stretch in ${hold}h</span>` : `<span class="neg">unlikely in ${hold}h</span>`;
  const costTxt = c => `<b class="${c <= COST_OK ? 'pos' : c <= COST_BAD ? 'warnc' : 'neg'}">Costs add ${(c * 100).toFixed(0)}% to your risk</b>`;
  setHtml('stopZones', an.stopZones.map(z => { const lost = BT.lost[tfk]?.[parseFloat(z.label)];
    const row = { ...z, label: z.five ? `${z.label}, your rule` : z.lead ? `${z.label}, suggested first` : z.label, why: !z.level && lost ? [...z.why, `On past BTC and ETH prices with random entries, this stop at 3 to 1 lost about ${lost} per 100 risked on ${tfn}. Most of that was costs.`] : z.why };
    return zone(row, 'stop', costTxt(z.costR), `${z.pays ? `Pays ${k} to 1 from ${f(z.pays)}${z.reach ? `, ${reachTxt(z.reach)}` : ''}` : ''}${liqNote(z.px)}`); }).join('') || '<p class="note">Not enough candle history to suggest stops.</p>');
  const tz = z => zone(z, 'target', z.net ? `<b class="${z.net.rr >= k && z.group !== 'far' ? 'pos' : 'soft'}">${z.net.win > 0 ? z.net.rr.toFixed(2) + ' to 1' : 'a loss'}</b> after costs${z.net.win > 0 ? `, needs ${pc0(z.net.breakEven)} wins` : ''}` : 'Set a stop to see what this pays', reachTxt(z.reach));
  const grp = g => an.targetZones.filter(z => z.group === g), pays = grp('pays'), near = grp('near'), far = grp('far'), hasStop = an.targetZones.some(z => z.net);
  const minPx = Sx > 0 && !p.errors?.length ? PC.targetForNet({ side: S.side, entry: E, stop: Sx, fee: p.inputs.fee, fund: fundingOf(E)?.perCoin || 0 }, k) : null, mq = minPx ? PC.reach(Math.abs(minPx - E), atrs.D, hold) : null;
  const minRow = minPx ? zone({ px: minPx, label: `Where this trade starts to pay ${k} to 1`, why: [`The price where the win after fees and funding is exactly ${k} times the loss.`, ...netWhy({ px: minPx, net: PC.netTrade({ side: S.side, entry: E, stop: Sx, target: minPx, fee: p.inputs.fee, fund: fundingOf(E)?.perCoin || 0 }), winUsd: k * p.lossAtStop, lossUsd: p.lossAtStop }, p, f).slice(0, 3)] }, 'target', reachTxt(mq)) : '';
  const more = (key, label, list) => list.length ? `<details class="row more" data-k="${key}"><summary>${label}</summary>${list.map(tz).join('')}</details>` : '';
  const pickFar = far.filter(z => z.major).concat(far.filter(z => !z.major)).slice(0, 6).sort((a, b) => Math.abs(a.px - eff) - Math.abs(b.px - eff));
  setHtml('targetZones', !an.targetZones.length ? `${minRow}<p class="note">No levels found ${dir > 0 ? 'above' : 'below'} your entry in the candles read.</p>`
    : minRow + (hasStop ? `<p class="zg">Levels that pay ${k} to 1 or more in ${hold}h</p>` : '<p class="note">Set a stop first to see what each target pays.</p>')
      + (pays.slice(0, 5).map(tz).join('') || `<p class="note">None. ${near.length ? `The levels inside that range pay less than ${k} to 1 with this stop.` : 'No level sits inside that range.'} A longer hold or a better entry would change that.</p>`)
      + more('near', `${near.length} closer level${near.length === 1 ? '' : 's'} that pay${near.length === 1 ? 's' : ''} less than ${k} to 1`, near)
      + more('far', `${far.length > pickFar.length ? pickFar.length + ' of ' + far.length : far.length} level${far.length === 1 ? '' : 's'} beyond the ${hold}h range`, pickFar));
  const opts = picking === 'stop' ? an.stopZones.map(z => z.px) : picking === 'target' ? pays.concat(near).map(z => z.px).concat(minPx || []) : [];
  drawCandles(candles.tf[tfk].slice(-(innerWidth < 900 ? 60 : 100)), { E, S: Sx, T: tgt?.wrong ? null : tgt?.px, tName: tgt?.custom ? 'Target' : `${k} to 1`, L: p.errors?.length ? null : p.liq, opts, kind: picking }, lv, price, d);
  $('stopZones').hidden = picking !== 'stop'; $('targetZones').hidden = picking !== 'target';
  const out = renderChecks(p, { five, atrV, atrs, tfn, lv, an, tgt, dist, price, f, hold, k });
  renderAsym(p, tgt, { five, atrs, f, hold, tfn, noise: atrV && dist ? dist / atrV : null, checks: out });
  $('pickNow').textContent = p.errors?.length || !tgt?.net ? 'Tap a price to use it.' : tgt.custom ? tgt.net.win > 0 ? `Now ${tgt.net.rr.toFixed(2)} to 1: lose ${fu(tgt.lossUsd, 0)}, make ${fu(tgt.winUsd, 0)} USDT` : 'Now a loss after costs' : `Now pays ${k} to 1 from ${f(tgt.px)}`;
}
function liqNote(stopPx) {
  const e = num($('entry').value), lev = num($('lev').value);
  if (!(e > 0) || !(lev > 0)) return '';
  const l = PC.plan({ ...planInputs(), stop: stopPx });
  if (l.errors.length || !l.beforeStop) return '';
  const safe = isCore() ? PC.lossRules({ ...planInputs(), stop: stopPx, parts: S.parts })?.all?.cap : l.levAtStop && fin(l.levAtStop) ? Math.floor(l.levAtStop * 0.85) : null;
  return `<br><span class="neg">Liquidation comes first at ${lev}x.${safe >= 1 ? ` Use ${safe}x or less.` : ''}</span>`;
}
// What a check is called when it does not pass, so a warning reads as the problem.
const PROBLEM = { 'Stop outside normal noise': 'Your stop is inside normal noise', 'Liquidation beyond your stop': 'Liquidation comes before your stop', 'Reachable in your hold': 'The target is far for your hold',
  'Costs against your stop': 'Costs are high for this stop', 'Your risk survives a losing run': 'Too much risk for a losing run', 'Entry and data are current': 'Entry or data is out of date',
  'Rule: size': 'Too much risk on this coin', 'Rule: BTC and ETH together': 'Too much risk across BTC and ETH', 'Rule: stop': 'Your stop is inside the 5-day range', 'Rule: leverage': 'Leverage is too high for this stop' };
const nameOf = c => (c.st === 'warn' || c.st === 'fail') && PROBLEM[c.title] || c.title;
const ICON = { pass: '✓', warn: '!', fail: '✕', info: 'i' };
function renderChecks(p, o) {
  const out = [], { f, tfn } = o;
  const add = (st, title, detail, why, x) => out.push({ st, title, detail, why, ...x });
  if (p.errors?.length) { $('checks').innerHTML = ''; return out; }
  const E = p.inputs.e, Sx = p.inputs.st, dist = o.dist, dir = S.side === 'long' ? 1 : -1;
  // 1 noise
  if (o.atrV) {
    const x = dist / o.atrV;
    add(x >= 0.995 ? 'pass' : x >= 0.5 ? 'warn' : 'fail', 'Stop outside normal noise', `Your stop is ${x.toFixed(2)} times the average ${tfn} candle away.`,
      [`Stop distance = |${f(E)} − ${f(Sx)}| = ${f(dist)}`, `${tfn} ATR(14) = ${f(o.atrV)}: the average ${tfn} candle range, with gaps, over the last 14 closed candles (Wilder smoothing over the full history read)`, `${f(dist)} ÷ ${f(o.atrV)} = ${x.toFixed(2)} ATR`, 'Rule: 1 ATR or more passes, 0.5 to 1 is a caution, under 0.5 fails, because a stop inside one average candle can be hit by ordinary movement.', `Switch timeframe above to see this against 15m or 4h.`]);
  }
  // 2 structure
  const sw = o.lv.filter(l => l.kind !== 'round' && (dir > 0 ? l.px < E : l.px > E)).sort((a, b) => dir > 0 ? b.px - a.px : a.px - b.px)[0];
  if (sw) {
    const beyond = dir > 0 ? Sx < sw.px : Sx > sw.px;
    add('info', 'Nearest level', beyond ? `Your stop sits past the ${sw.label.toLowerCase()} at ${f(sw.px)}.` : `The ${sw.label.toLowerCase()} at ${f(sw.px)} is between your entry and your stop.`,
      [`Nearest level ${dir > 0 ? 'below' : 'above'} entry: ${sw.label} at ${f(sw.px)}${sw.why.at ? ', from ' + fT(sw.why.at) : ''}`, `Rule for that level: ${sw.why.rule}`, `Your stop: ${f(Sx)}, which is ${beyond ? 'past' : 'inside'} it`, 'A landmark, so it never passes or fails a trade. On past BTC and ETH prices, stops past a level did no better than stops at the same distance with no level behind them.']);
  }
  // 3 liquidation
  add(p.beforeStop ? 'fail' : 'pass', 'Liquidation beyond your stop', p.beforeStop ? `Liquidation at ${f(p.liq)} comes before your stop.` : `${pct(p.stopToLiqPct)} of price between your stop and liquidation at ${f(p.liq)}.`,
    [S.mode === 'cross' ? `Cross: liquidation where account equity (${fu(p.inputs.acct, 0)} USDT less fees, plus P&L) falls to maintenance margin, assuming this is your only position` : (dir > 0 ? 'Isolated, Bybit formula: (entry × size − entry × size ÷ leverage − deduction) ÷ (size × (1 − MMR))' : 'Isolated, Bybit formula: (entry × size + entry × size ÷ leverage + deduction) ÷ (size × (1 + MMR))'),
     `Inputs: entry ${f(E)}, size ${fq(p.qty)}, leverage ${p.inputs.lev}x, MMR ${(p.mmr * 100).toFixed(2)}%${p.ded ? ', deduction ' + fu(p.ded, 0) : ''} (${p.inputs.mmrSource === 'bybit' ? "Bybit's risk-limit tier for this size" : p.inputs.mmrSource})`, `Result: ${f(p.liq)}; stop ${f(Sx)}`, p.levAtStop && fin(p.levAtStop) ? `The two meet at about ${p.levAtStop.toFixed(1)}x.` : '', 'Rule: passes when the stop fills first.'].filter(Boolean));
  const T = o.tgt, k = o.k, N = T && !T.wrong ? T.net : null;
  // 4 net reward to risk
  if (T?.wrong) add('fail', 'Reward to risk after costs', `Your target ${f(T.px)} is on the losing side of a ${S.side} from ${f(E)}.`, [`A ${S.side} needs its target ${dir > 0 ? 'above' : 'below'} the entry. Change the target or the side.`]);
  else if (N) {
    const why = netWhy(T, p, f);
    if (T.custom) add(N.rr >= k - 0.005 ? 'pass' : 'fail', 'Reward to risk after costs', N.win > 0 ? `${N.rr.toFixed(2)} to 1 after costs, ${N.gross.toFixed(2)}R before. ${N.rr >= k - 0.005 ? 'At or above' : 'Below'} your minimum of ${k}.` : 'Fees and funding eat the whole gain at this target.', [...why, `Rule: at or above your minimum of ${k} passes, below it fails. You set the minimum above.`]);
    else add('info', 'Reward to risk after costs', `No target set. This stop pays ${k} to 1 from ${f(T.px)}.`, [...why, `That price is where the win after costs is exactly ${k} times the loss after costs. The checks below use it until you set a target.`]);
  } else add('fail', 'Reward to risk after costs', `No price pays ${k} to 1 on this short: it would have to fall below zero.`, ['Use a closer stop or a lower minimum.']);
  // 5 reach
  const rc = N ? PC.reach(N.g, o.atrs.D, o.hold) : null, tn = T?.custom ? 'Your target' : `The ${k} to 1 price`;
  if (rc) add(isCore() && !T.custom ? 'info' : rc.st, 'Reachable in your hold', `${tn} is ${pct(N.g / E * 100)} away. ${rc.st === 'pass' ? `A normal run in ${o.hold}h.` : `A normal ${o.hold}h run is about ${pct(rc.range / 2 / E * 100)}; a run this far is normal over about ${hrs(rc.typicalHold)}.`}`,
    [`Expected high-to-low range over ${o.hold}h = daily ATR ${f(o.atrs.D)} × √(${o.hold} ÷ 24) = ${f(rc.range)}`, `Distance ${f(N.g)} ÷ ${f(rc.range)} = ${rc.ratio.toFixed(2)} of that range`,
     `If price moves at random, the chance it touches this level at any point in ${o.hold}h, stop ignored, is about ${pc0(rc.touch)}`, `Hold at which this distance is half the expected range: 24 × (2 × ${f(N.g)} ÷ ${f(o.atrs.D)})² = ${hrs(rc.typicalHold)}`,
     'Rule: up to half the range passes, since entry sits inside the range and a one-way run averages half of it. Up to the full range is a caution, beyond it fails.', 'Limits: past volatility, and big moves happen more often than a random walk says.']);
  // 6 levels on the way
  if (N) {
    const way = o.an.inWay, minPx = PC.targetForNet(T.base, k), before = way.filter(l => l.major && (minPx == null || (dir > 0 ? l.px < minPx : l.px > minPx))), majors = way.filter(l => l.major);
    const nm = l => `${l.label.toLowerCase()} ${f(l.px)}`, below = N.rr < k - 0.005;
    add('info', 'Levels on the way', before.length ? `Price has to get through the ${before.slice(0, 2).map(nm).join(' and the ')}${before.length > 2 ? ` and ${before.length - 2} more` : ''} before it ${below ? 'reaches your target' : `pays ${k} to 1`}.`
      : majors.length ? `No daily or weekly level before ${k} to 1. After that comes the ${nm(majors[0])}.` : 'No daily or weekly level between your entry and the target.',
      [`Between entry and ${f(T.px)}: ${way.length} level${way.length === 1 ? '' : 's'}, ${majors.length} of them daily or weekly`, ...[...new Set([...before.slice(0, 5), ...way.slice(0, 5)])].sort((a, b) => Math.abs(a.px - E) - Math.abs(b.px - E)).slice(0, 7).map(l => `${l.label} ${f(l.px)}: ${l.net.win > 0 ? l.net.rr.toFixed(2) + ' to 1' : 'a loss'} after costs${l.level.why.at ? ' (' + fT(l.level.why.at) + ')' : ''}`),
       'A landmark, so it never passes or fails a trade. On past BTC and ETH prices, price turned back at a level no more often than at a random price nearby.', 'Lower-timeframe swings and round numbers are listed but do not count.']);
  }
  // 7 costs
  {
    const n0 = N || PC.netTrade({ side: S.side, entry: E, stop: Sx, target: E, fee: p.inputs.fee, fund: 0 }), fd = T?.fd, sh = (n0.feesLoss + n0.fund) / n0.d;
    add(sh <= COST_OK ? 'pass' : sh <= COST_BAD ? 'warn' : 'fail', 'Costs against your stop', `Fees${n0.fund ? ' and funding' : ''} add ${(sh * 100).toFixed(0)}% to your risk.${sh > COST_OK ? ' A wider stop makes this smaller.' : ''}${fd && fd.signed > 0 ? ` You'd also receive about ${fu(fd.signed * p.qty)} USDT funding, not counted.` : ''}`,
      [`Fees if stopped: ${pct(p.inputs.fee * 100, 3)} × (entry ${f(E)} + stop ${f(Sx)}) = ${f(n0.feesLoss)} per coin, ${fu(n0.feesLoss * p.qty)} USDT on your size`,
       fd ? `Funding: ${fd.v} ${pct(fd.rate * 100, 4)} every ${fd.intervalH}h, ${+fd.n.toFixed(2)} payment${fd.n === 1 ? '' : 's'} inside your ${o.hold}h hold = ${fsign(fd.signed * p.qty)} USDT for a ${S.side}, read ${fT(readAt)}` : 'Funding: no venue answered, so it is left out.',
       'Funding you would pay counts as a cost. Funding you would receive counts as zero, because the rate can flip.', `(${f(n0.feesLoss)} + ${f(n0.fund)}) ÷ stop distance ${f(n0.d)} = ${(sh * 100).toFixed(1)}%`,
       'Rule: up to 10% passes, 10 to 20% is a caution, above 20% fails. This share is roughly what a trade with no edge loses on average, whatever the target.', 'On past BTC and ETH prices with random entries at 3 to 1, stops with costs up to 10% lost about 5 per 100 risked, 10 to 20% about 9, 20 to 35% about 17.', 'Slippage is not included. Stops fill at market, so a fast move can cost more.']);
  }
  // 8 losing run
  const run = runOf(p, T);
  if (run) add(run.drop <= 0.2 ? 'pass' : run.drop <= 0.4 ? 'warn' : 'fail', 'Your risk survives a losing run', `${run.bad} losses in a row would take ${pc0(run.drop)} of your account at ${pct(run.share * 100, 1)} a trade.`, [...run.why, 'Rule: a drop up to 20% passes, 20 to 40% is a caution, above 40% fails. A 50% drop needs a 100% gain to get back.'], run.drop > 0.2 ? { fix: ['risk', unit() === 'pct' ? Math.floor(run.safe * 1000) / 10 : Math.floor(run.safe * p.inputs.acct)] } : {});
  // 9 own record
  if (N) {
    const m = PC.similarTrades(J, N.gross), band = `${(N.gross / 1.5).toFixed(1)}R to ${(N.gross * 1.5).toFixed(1)}R`;
    const why = [`Break-even win rate after costs = loss ÷ (loss + win) = ${f(N.loss)} ÷ (${f(N.loss)} + ${f(N.win)}) = ${pct(N.breakEven * 100, 1)}`, `Compared only with closed trades whose own target was ${band}: ${m.n} so far. Trades need a target saved in the journal to count.`, 'Why not your overall win rate: a farther target is hit less often, so a win rate earned on near targets would flatter this one.'];
    if (m.enough) add(m.lo > 0 ? 'pass' : m.hi < 0 ? 'fail' : 'warn', 'Your own record at this distance', `${m.n} similar trades averaged ${fsign(m.mean)}R after costs. ${m.lo > 0 ? 'Ahead by more than luck usually explains.' : m.hi < 0 ? 'Behind by more than luck usually explains.' : 'Still within what luck alone can do.'}`,
      [...why, `Average result ${fsign(m.mean)}R after fees, likely range ${fsign(m.lo)}R to ${fsign(m.hi)}R (average ± 1.96 standard errors)`, `Win rate ${pc0(m.win)}, likely range ${pc0(m.winLo)} to ${pc0(m.winHi)}`, 'Rule: passes when the whole range is above zero, fails when it is all below, caution in between.']);
    else add('info', 'Your own record at this distance', `Needs ${pc0(N.breakEven)} wins to break even. You have ${m.n} similar closed trade${m.n === 1 ? '' : 's'}; ${m.need} are needed before your record says much.`, [...why, `At ${m.need} trades this check starts to show your average result and how far luck could move it.`]);
  }
  for (const r of ruleChecks(p, o)) if (r.st) add(r.st, r.title, r.detail, r.why, r.fix ? { fix: r.fix } : {});
  // 10 price and data
  const age = (Date.now() - (candles.at || 0)) / 6e4, mk = markOf()?.px, gone = mk ? (dir > 0 ? mk <= Sx : mk >= Sx) : false, drift = mk && o.atrV ? Math.abs(mk - E) / o.atrV : 0;
  const now = N && mk && !gone && dir * (T.px - mk) > 0 ? PC.netTrade({ ...T.base, entry: mk, target: T.px }) : null;
  add(gone ? 'fail' : snapAt || age >= 5 || drift > 0.5 ? 'warn' : 'pass', 'Entry and data are current', gone ? `Price is ${f(mk)}, already past your stop.` : (snapAt ? `Saved snapshot from ${fT(snapAt)}, not live.` : `Candles from ${candles.src}, read ${Math.max(0, Math.round(age))} min ago.`) + (drift > 0.5 ? ` Price is ${f(mk)}, away from your entry.${now ? ` Entered there, the same stop and target pay ${now.win > 0 ? now.rr.toFixed(2) + ' to 1' : 'nothing'} after costs.` : ''}` : ''),
    [`Prices: ${VENUES.filter(v => data[v]?.ok).join(', ') || 'none'}`, `Candles: ${candles.src}${candles.src !== 'Bybit' ? " (Bybit's candles didn't load here)" : ''}`, mk ? `Mark ${f(mk)} against entry ${f(E)}: ${drift.toFixed(2)} ${tfn} ATR apart` : '', 'Rule: passes when read in the last 5 minutes with price within half an ATR of your entry. Fails when price is already past your stop. The page refreshes every minute while open; your entry stays as typed.'].filter(Boolean), { quiet: snapAt && !gone && drift <= 0.5 });
  const n = k => out.filter(x => x.st === k).length;
  $('chkSum').textContent = [[n('fail'), 'failed'], [n('warn'), 'to watch'], [n('pass'), 'passed'], [n('info'), 'for information']].filter(x => x[0]).map(x => x.join(' ')).join(', ');
  const order = { fail: 0, warn: 1, pass: 2, info: 3 };
  setHtml('checks', [...out].sort((a, b) => order[a.st] - order[b.st]).map(c => `<div class="chk"><span class="ic ${c.st}" role="img" aria-label="${{ pass: 'Passed', warn: 'Watch', fail: 'Failed', info: 'For information' }[c.st]}">${ICON[c.st]}</span><div><div class="ct" data-t="${esc(c.title)}">${esc(nameOf(c))}</div><div class="cd">${esc(c.detail)}</div>${how(c.title, c.why)}</div></div>`).join(''));
  return out;
}
// ---------- your loss rules, BTC and ETH only ----------
const PROOF = { yes: 'Proven in the test', lead: 'Promising, not proven', sense: 'Sensible, not proven better' };
function ruleChecks(p, o) {
  const r = p.rules, R = PC.RULES; if (!isCore() || !r?.all || r.small) return [];
  const { f } = o, acct = p.inputs.acct, coin = info(S.sym).base, out = [], open = openCore(), share = x => pct(x / acct * 100, 2), u = x => `${fu(x)} USDT`, inPct = unit() === 'pct', lim = 1.004;
  if (acct > 0) {
    const mine = p.whole + open.same, all = p.whole + open.total, room = Math.min(R.risk * acct - open.same, R.both * acct - open.total), fix = room > 0.02 * R.risk * acct ? ['risk', inPct ? Math.floor(room / acct * 1e4 + 1e-6) / 100 : Math.floor(room)] : null;
    const none = open.unknown ? ` ${open.unknown} open trade${open.unknown > 1 ? 's have' : ' has'} no size saved, so ${open.unknown > 1 ? 'they are' : 'it is'} not counted.` : '';
    const over = mine > R.risk * acct * lim, over2 = all > R.both * acct * lim;
    out.push({ st: over ? 'fail' : 'pass', title: 'Rule: size', detail: `You risk ${share(mine)} of your account on ${coin}${open.same > 0 ? `, ${u(open.same)} of it on a trade already open` : ''}. The limit is 0.5%.`, fix: over ? fix : null,
      why: [`This plan loses ${u(p.whole)} at the stop, fees included${p.two ? ', with both parts on' : ''}`, open.same > 0 ? `Open ${coin} trades in your journal still risk ${u(open.same)}. If one is closed, fill in its exit.` : `No other open ${coin} trade in your journal`, `(${fu(p.whole)} + ${fu(open.same)}) ÷ account ${fu(acct, 0)} = ${share(mine)}`, `${PROOF.sense}: size decided the worst fall. Risking 0.5% on each coin, the account typically fell 11% at worst; at 1% each, 21%.`] });
    out.push({ st: over2 ? 'fail' : 'pass', title: 'Rule: BTC and ETH together', detail: `${share(all)} of your account across both. The limit is 1%.${none}`, fix: over2 && !over ? fix : null,
      why: [...open.list.map(x => `Open ${x.t.sym.replace('USDT', '')} ${x.t.side} from ${f(x.t.entry)}: ${x.risk == null ? 'no size saved, not counted' : `still risks ${u(x.risk)}`}`), `This plan: ${u(p.whole)}. Together ${u(all)} ÷ ${fu(acct, 0)} = ${share(all)}`, `${PROOF.sense}: when a BTC trade lost, the ETH trade opened with it lost 74% of the time, against 57% normally. They are mostly one bet.`, 'Counts open trades in this journal only. A trade you did not log here is not seen.'] });
  }
  const E = p.inputs.e, Sx = p.inputs.st, dir = S.side === 'long' ? 1 : -1, hi = dir > 0 ? 'low' : 'high', v = o.five;
  if (v) { const ok = dir * (v.px - Sx) >= -0.0002 * E;
    out.push({ st: ok ? 'pass' : 'warn', title: 'Rule: stop', detail: ok ? `Your stop is beyond the 5-day ${hi}, ${f(v.ext)}.` : v.byAtr ? `The rule puts it at ${f(v.px)}, one average 4h candle from entry.` : `The rule puts it at ${f(v.px)}, just beyond the 5-day ${hi} of ${f(v.ext)}.`, fix: ok ? null : ['stop', v.px.toFixed(dp(v.px)), `Use ${f(v.px)}`],
      why: [`5-day ${hi} ${f(v.ext)}, from the last 30 finished 4h candles (${fT(v.at)}). 0.1% beyond it, and at least one 4h ATR (${f(o.atrs['240'])}) from entry: ${f(v.px)}`, `${PROOF.sense}: no stop position beat another, but trades without a stop lost about 330 per 100 planned when they lost.`, 'Set it on Bybit when you enter. Never move it further away.'] }); }
  const lev = p.inputs.lev, now = r.now, all = r.all, cap = all.cap, cross = S.mode === 'cross';
  const st = cross ? (all.liqFirst ? 'fail' : 'info') : lev > now.cap || all.liqFirst ? 'fail' : lev > cap ? 'warn' : 'pass', fix = cross || st === 'pass' ? null : ['lev', cap, `Use ${cap}x`];
  out.push({ st, title: 'Rule: leverage', fix, detail: all.liqFirst && !now.liqFirst ? `Once you add, liquidation at ${f(all.liq)} comes before your stop at ${f(Sx)}.${cross ? '' : ` Keep to ${cap}x.`}` : cross ? 'In cross margin your whole account backs the trade, so this limit does not apply.' : st === 'pass' ? `${lev}x is within the ${cap}x limit for this stop.` : `The limit is ${cap}x for this stop${r.two && now.cap > cap ? ` with both parts on, ${now.cap}x before you add` : ''}. You have ${lev}x.`,
    why: [`75 ÷ ${now.stopPct.toFixed(2)}% from entry to stop = ${(R.lev / now.stopPct).toFixed(1)}x for the first entry`, r.two ? `After the add your average entry is ${f(all.entry)}, so the same stop is ${all.stopPct.toFixed(2)}% away: 75 ÷ ${all.stopPct.toFixed(2)} = ${(R.lev / all.stopPct).toFixed(1)}x. Leverage covers the whole position, so this lower figure is the one to set.` : '', cross ? '' : `Liquidation at ${lev}x: ${f(now.liq)} now${r.two ? `, ${f(all.liq)} with both parts on` : ''}. Stop: ${f(Sx)}`, 'Also kept low enough that liquidation stays clear of the stop, and within what Bybit allows at this size.',
      `${PROOF.sense}: at 25x, 61% of past multi-day chases were liquidated before their 5-day stop. That test used one entry. The lower limit after an add is arithmetic from Bybit's formula.`].filter(Boolean) });
  return out;
}
function renderRules(p, o) {
  $('d-rules').hidden = !isCore(); if (!isCore()) return;
  const c = o ? ruleChecks(p, o) : [], by = t => c.find(x => x.title === 'Rule: ' + t), bad = c.filter(x => x.st === 'fail' || x.st === 'warn');
  $('rulesSum').textContent = !c.length ? 'Size, stop, leverage, adding and patience' : bad.length ? bad.map(x => nameOf(x)).join('. ') + '.' : 'This trade keeps to all of them.';
  const row = (x, t, proof, text) => `<div class="chk"><span class="ic ${x?.st || 'info'}" role="img" aria-label="${{ pass: 'Kept', warn: 'Watch', fail: 'Broken' }[x?.st] || 'For information'}">${ICON[x?.st || 'info']}</span><div><div class="ct">${t}</div><div class="cd">${text}</div><p class="note">${proof}</p></div></div>`;
  const worst = [by('size'), by('BTC and ETH together')].filter(Boolean).sort((a, b) => (b.st === 'fail') - (a.st === 'fail'))[0];
  setHtml('rulesBody', row(worst, '1. Size', PROOF.sense, 'Risk 0.5% of the account each on BTC and ETH, 1% in total.') + row(by('stop'), '2. Stop', PROOF.sense, 'Set it on Bybit when you enter, just beyond the 5-day low, or the high for a short. Never move it further away.')
    + row(by('leverage'), '3. Leverage', PROOF.sense, 'At most 75 ÷ the stop distance in percent, counted from your average entry once both parts are on.')
    + row(null, '4. Adding', PROOF.lead, 'Open with 30% of the risk. Add the rest once price has moved your way by the full stop distance. It won 5% more per dollar lost, with a 16% chance of luck.')
    + row(null, '5. Patience', PROOF.yes, "Don't cut a trade in its first 12 hours just because it's red. Cutting at 4 hours saved 24 per 100 risked and gave up 34 of winners.")
    + '<p class="note" style="margin-top:12px">Tested on BTC and ETH from 2020 to 2026, so they apply to those two only. When to take profit is yours.</p>');
}
function renderParts(p, T, f) {
  const r = p.rules, on = isCore() && r?.two && r.all && !r.small; $('asParts').hidden = !on; if (!on) return;
  const coin = esc(info(S.sym).base), dir = S.side === 'long' ? 1 : -1, tx = T?.custom && !T.wrong ? T.px : null, hit = tx && dir * (tx - r.add.px) > 0, gain = q => PC.netTrade({ side: S.side, entry: q.px, stop: p.inputs.st, target: tx, fee: p.inputs.fee, fund: 0 }).win * q.qty;
  $('asParts').innerHTML = `<h3>Enter in two parts</h3><table><thead><tr><th></th><th>Now</th><th>The add</th></tr></thead><tbody>${[['Price', f(r.first.px), f(r.add.px)], [`Size, ${coin}`, fq(r.first.qty), fq(r.add.qty)], ['Position, USDT', fu(r.first.notional, 0), fu(r.add.notional, 0)], [`Margin at ${p.inputs.lev}x`, fu(r.first.margin), fu(r.add.margin)], ['Loss at the stop', fu(r.first.loss), fu(r.add.loss)]].map(x => `<tr>${x.map(y => `<td>${y}</td>`).join('')}</tr>`).join('')}</tbody></table>
    <p>Both parts leave at ${f(p.inputs.st)}. If the stop hits after the add, you lose <b>${fu(r.loss)} USDT</b> in all.${hit ? ` At your target they make about ${fu(gain(r.first) + gain(r.add))} together.` : tx ? ' Your target comes before the add.' : ''} Adding is promising, not proven.</p>`;
}
// ---------- asymmetry card ----------
const hrs = h => h < 1.5 ? `${Math.round(h * 60)} minutes` : h < 48 ? `${Math.round(h)} hours` : `${(h / 24).toFixed(h < 240 ? 1 : 0)} days`;
function netWhy(T, p, f) {
  const N = T.net, fee = pct(p.inputs.fee * 100, 3), E = p.inputs.e;
  return [`Loss per coin = |${f(E)} − ${f(p.inputs.st)}| ${f(N.d)} + fees ${fee} × (entry + stop) ${f(N.feesLoss)} + funding ${f(N.fund)} = ${f(N.loss)}`,
    `Win per coin = |${f(T.px)} − ${f(E)}| ${f(N.g)} − fees ${fee} × (entry + exit) ${f(N.feesWin)} − funding ${f(N.fund)} = ${f(N.win)}`,
    `After costs: ${f(N.win)} ÷ ${f(N.loss)} = ${N.rr.toFixed(2)} to 1. Before costs: ${f(N.g)} ÷ ${f(N.d)} = ${N.gross.toFixed(2)}R`,
    `On ${fq(p.qty)} ${info(S.sym).base}: win ${fu(T.winUsd)} USDT, lose ${fu(T.lossUsd)} USDT`];
}
const RUN_N = 50;
function runOf(p, T) {
  if (!T?.net || !(p.inputs.acct > 0)) return null;
  const m = PC.similarTrades(J, T.net.gross), own = m.enough && m.win > 0 && m.win < 1, w = own ? m.win : T.net.breakEven; if (!(w > 0 && w < 1)) return null;
  const mid = PC.longestRun(w, RUN_N, 0.5), bad = Math.max(1, PC.longestRun(w, RUN_N, 0.1)), compound = unit() === 'pct', share = p.whole / p.inputs.acct, drop = PC.runDrop(share, bad, compound), safe = PC.riskForDrop(0.2, bad, compound);
  const odds = Math.round(1 / PC.runChance(w, bad, RUN_N));
  return { w, own, mid, bad, odds, share, drop, safe, compound, why: [
    `Win rate used: ${pct(w * 100, 1)}, ${own ? `your own on ${m.n} similar trades` : 'the break-even rate for this target, so a trader who only just covers costs'}`,
    `Over ${RUN_N} trades at that rate: a run of ${mid} or more losses is about as likely as not (${pc0(PC.runChance(w, mid, RUN_N))}), and a run of ${bad} or more happens about 1 time in ${odds}`,
    `Loss at the stop ${fu(p.whole)}${p.two ? ', both parts,' : ''} ÷ account ${fu(p.inputs.acct, 0)} = ${pct(share * 100, 2)} a trade`,
    compound ? `Drop after ${bad} losses, risk shrinking with the account = 1 − (1 − ${share.toFixed(4)})^${bad} = ${pc0(drop)}` : `Drop after ${bad} losses at the same USDT risk = ${bad} × ${pct(share * 100, 2)} = ${pc0(drop)}${share * bad > 1 ? ' (capped at the whole account)' : ''}`,
    `To keep that run to a 20% drop, risk about ${pct(safe * 100, 1)} a trade, ${fu(safe * p.inputs.acct)} USDT`, 'Assumes each trade is independent. Several coins moving together count as one bigger trade.'] };
}
const ROWS = ['check', 'odds', 'far', 'run', 'exit'];
function renderAsym(p, T, o) {
  renderRules(p, o); renderParts(p, T, o?.f || (x => fp(x, dp(x))));
  const k = minRr(), f = o?.f, st = num($('stop').value);
  const show = (t, x) => { $('asTitle').textContent = t; $('asText').textContent = x; };
  const act = list => { $('asAct').innerHTML = list.filter(Boolean).map(([attr, label, main]) => `<button type="button" class="${main ? 'main' : ''}" ${attr}>${esc(label)}</button>`).join(''); $('asAct').hidden = !list.filter(Boolean).length; };
  const off = () => { $('asBody').hidden = $('asScale').hidden = true; ROWS.forEach(r => { $('d-' + r).hidden = true; }); };
  const set = (id, px, label, main) => [`data-set="${id}" data-v="${px}"`, label, main];
  if (p.errors?.length) { off();
    if (p.tooSmall) { show('Too small to split', p.errors[0]); return act([['data-parts="one"', 'Enter all at once', true]]); }
    if (st > 0) { show('Check your prices', p.errors[0]); return act([]); }
    show('Add a stop to see the payoff', `You'll see what you'd lose, what you'd make after fees, and whether it beats ${k} to 1.`); return act(o?.five ? [set('stop', o.five.px.toFixed(dp(o.five.px)), `Use 5-day stop ${f(o.five.px)}`, true), ['data-pick="stop"', 'Other stops']] : [o && ['data-pick="stop"', 'Pick a stop', true]]); }
  if (!o) { off(); show("Candles didn't load", 'Your size and liquidation are still below. The payoff check needs candles, so try Refresh.'); return act([]); }
  if (T?.wrong) { off(); show('Your target is on the wrong side', `A ${S.side} from ${f(p.inputs.e)} can't make money at ${f(T.px)}.`); return act([['data-pick="target"', 'Pick a target', true]]); }
  if (!T) { off(); show(`Can't pay ${k} to 1`, `With this stop, a short would need a price below zero. Use a closer stop.`); return act([['data-pick="stop"', 'Pick a stop', true]]); }
  $('asBody').hidden = $('asScale').hidden = false; ROWS.forEach(r => { $('d-' + r).hidden = false; });
  const E = p.inputs.e, N = T.net, rc = PC.reach(N.g, o.atrs.D, o.hold), ok = N.rr >= k - 0.005, at = f(T.px), px = v => v.toFixed(dp(v)), minPx = PC.targetForNet(T.base, k);
  const costs = (N.feesLoss + N.fund) / N.d, heavy = !p.beforeStop && T.custom && ok && costs > COST_BAD;
  const beat = `It pays ${N.rr.toFixed(2)} to 1 after costs.`, safeLev = p.rules?.all ? p.rules.all.cap : p.levAtStop && fin(p.levAtStop) ? Math.floor(p.levAtStop * 0.85) : null;
  if (p.beforeStop) { show("Your stop won't protect you", `Liquidation at ${f(p.liq)} comes first, so the trade ends there and takes about ${fu(p.im, 0)} USDT of margin with it.`); act([safeLev >= 1 && set('lev', safeLev, `Use ${safeLev}x leverage`, true)]); }
  else if (!T.custom && isCore()) { show(`It pays ${k} to 1 from ${at}`, `That's ${pct(N.g / E * 100)} away. When to take profit is yours, so this is only a marker.`); act([['data-pick="target"', 'Pick a target']]); }
  else if (!T.custom) { show(`It pays ${k} to 1 from ${at}`, `That's ${pct(N.g / E * 100)} away${rc ? rc.st === 'pass' ? `, a normal move in ${o.hold}h` : rc.st === 'warn' ? `, a stretch in ${o.hold}h` : `, more than the usual range in ${o.hold}h` : ''}. Set a target to judge your own exit.`); act([['data-pick="target"', 'Pick a target', true], set('target', px(T.px), `Use ${at}`)]); }
  else if (!ok) { show('Not asymmetric after costs', N.win > 0 ? `Pays ${N.rr.toFixed(2)} to 1 after costs. Minimum ${k} to 1.` : 'Fees and funding eat the whole gain at this target.'); act([minPx && set('target', px(minPx), `Try ${f(minPx)} for ${k} to 1`)]); }
  else if (costs > COST_BAD) { show('Asymmetric, but costs are heavy', `${beat} But costs add ${(costs * 100).toFixed(0)}% to your risk, so you start well behind.`); act([['data-pick="stop"', 'Pick a wider stop']]); }
  else if (rc?.st === 'fail') { show('Asymmetric only on paper', `${beat} But the target is beyond the usual ${o.hold}h range. A move that far is normal over about ${hrs(rc.typicalHold)}.`); act([['data-pick="target"', 'Pick a closer target']]); }
  else if (o.noise != null && o.noise < 0.995) { show('Asymmetric, but on a tight stop', `${beat} The stop is inside one ordinary ${o.tfn} candle, so normal movement can hit it.`); act([['data-pick="stop"', 'Pick a wider stop']]); }
  else { show('Asymmetric after costs', `Pays ${N.rr.toFixed(2)} to 1 after costs. That's the payoff, not the odds of winning.`); act([]); }
  // the trade drawn to scale: loss and gain in the same units, with a mark where the gain reaches the minimum
  const gain = Math.max(0, N.win), full = N.loss + Math.max(gain, k * N.loss) * 1.02, w = x => (x / full * 100).toFixed(2), mark = +w(N.loss * (1 + k));
  $('asScale').innerHTML = `<div class="bar" role="img" aria-label="Loss ${fu(T.lossUsd)} USDT against gain ${fu(T.winUsd)} USDT, drawn to scale"><i class="l" style="width:${w(N.loss)}%"></i><i class="g" style="width:${w(gain)}%"></i></div><div class="min" style="left:${mark}%"><span>${k} to 1</span></div>
    <div class="ends"><div><small>${p.two ? 'Stop hits before you add' : 'If the stop hits'}</small><b class="l">−${fu(T.lossUsd)}</b></div><div><small>${p.two ? `This part at ${at}` : T.custom ? 'If the target hits' : `At ${at}`}</small><b class="${N.win > 0 ? 'g' : 'l'}">${fsign(T.winUsd)}</b> <small style="display:inline">USDT</small></div></div>`;
  $('asFacts').innerHTML = [[p.two ? 'Size now' : 'Size', `${fq(p.qty)} ${esc(info(S.sym).base)}`], ['Margin', `${fu(p.im)} USDT`], ['Liquidation', f(p.liq), p.beforeStop ? 'before your stop' : `${pct(p.stopToLiqPct)} past your stop`], ...(p.rules?.all && S.mode !== 'cross' ? [['Highest leverage', `${p.rules.all.cap}x`, p.rules.now.cap > p.rules.all.cap ? `${p.rules.now.cap}x until you add` : 'for this stop']] : []), ['Wins needed', pc0(N.breakEven), `chance alone gives ${pc0(N.chance)}`]].map(([a, b, c]) => `<div><dt>${a}</dt><dd>${b}${c ? `<small>${c}</small>` : ''}</dd></div>`).join('');
  // the one or two things that need attention
  const rank = c => (c.st === 'fail' ? 0 : 2) + (/^Costs/.test(c.title) ? 0 : 1);   // worst first, and the cost of the stop ahead of its equals
  const warn = p.warnings.filter(x => !/before your stop/.test(x)).map(x => ({ st: 'fail', title: 'Bybit may refuse this order', detail: x }));
  const bad = [...warn, ...(o.checks || []).filter(c => (c.st === 'fail' || c.st === 'warn') && !c.quiet && !/^Reward to risk/.test(c.title) && !(p.beforeStop && /^(Liquidation|Rule: leverage)/.test(c.title)) && !(/^Costs/.test(c.title) && heavy) && !(/^Reachable/.test(c.title) && T.custom && ok && !heavy && rc?.st === 'fail'))].sort((a, b) => rank(a) - rank(b));
  $('asWatch').innerHTML = bad.length ? `<h3>Before you trade</h3>${bad.slice(0, 2).map(c => `<div class="w"><b class="${c.st}">${ICON[c.st]}</b><div><strong>${esc(nameOf(c))}</strong><p>${esc(c.detail)}</p>${c.fix && c.fix[1] > 0 ? `<button class="fix" type="button" data-set="${c.fix[0]}" data-v="${c.fix[1]}">${c.fix[2] || `Risk ${c.fix[1]}${unit() === 'pct' ? '%' : ' USDT'} instead`}</button>` : ''}</div></div>`).join('')}` : '';
  $('allChecks').textContent = bad.length > 2 ? `See ${bad.length - 2} more` : 'See all checks';

  // ---- rows behind the answer
  const sd = rc?.sd, od = sd ? PC.twoBarrier(N.g, N.d, sd) : null, edge = (N.breakEven - N.chance) * 100;
  $('oddsSum').textContent = `Needs ${pc0(N.breakEven)} wins. Chance alone gives ${pc0(N.chance)}.`;
  setHtml('oddsBody', `<p>You need to win ${pc0(N.breakEven)} of trades like this to break even. A price with no direction would reach the target first ${pc0(N.chance)} of the time, so your read of the market has to add ${edge.toFixed(1)} points. On past BTC and ETH prices, random entries won about as often as chance.</p>
    ${od ? `<p>If price moved at random for ${o.hold}h, this comes first:</p><div class="odds" role="img" aria-label="Target ${pc0(od.target)}, stop ${pc0(od.stop)}, neither ${pc0(od.neither)}">${[['pos', od.target], ['neg', od.stop], ['soft', od.neither]].map(([c, v]) => v > 0.004 ? `<i class="${c}" style="flex:${v.toFixed(4)} 1 0"></i>` : '').join('')}</div><div class="legend note"><span><i style="background:var(--pos)"></i>Target ${pc0(od.target)}</span><span><i style="background:var(--neg)"></i>Stop ${pc0(od.stop)}</span><span><i style="background:var(--soft)"></i>Neither yet ${pc0(od.neither)}</span></div>` : ''}
    ${how('asym', [...netWhy(T, p, f),
    `Wins needed = loss ÷ (loss + win) = ${pct(N.breakEven * 100, 1)}`, `Wins by chance = stop distance ÷ (stop distance + target distance) = ${f(N.d)} ÷ ${f(N.d + N.g)} = ${pct(N.chance * 100, 1)}: how often a price with no direction reaches the target first, given unlimited time`,
    od ? `The bar adds the time limit: a random walk whose average range over ${o.hold}h is ${f(rc.range)} (daily ATR ${f(o.atrs.D)} × √(${o.hold} ÷ 24)), stopped at whichever level it meets first` : 'Daily candles are too short to add a time limit.',
    `Fee ${pct(p.inputs.fee * 100, 3)} each way at the actual exit price${T.fd ? `; funding from ${T.fd.v}, read ${fT(readAt)}` : ''}; candles from ${candles.src}, read ${fT(candles.at)}`, 'Limits: no slippage, and markets trend and gap more than a random walk. This is a yardstick for your setup, not a forecast.'])}`);
  const rows = [...new Set([1, 2, 3, 5, 8, k])].sort((a, b) => a - b).map(m => { const q = PC.targetForNet(T.base, m); if (!q) return null; const n = PC.netTrade({ ...T.base, target: q }), b = sd ? PC.twoBarrier(n.g, n.d, sd) : null; return { m, px: q, n, b, ev: n.chance * n.win - (1 - n.chance) * n.loss }; }).filter(Boolean);
  const exits = PC.exitPlans({ ...T.base, target: T.px }), run = runOf(p, T);
  $('farSum').textContent = 'Not by itself: it pays more but hits less often';
  setHtml('farBody', `<table><thead><tr><th>Pays</th><th>Price</th><th>Wins needed</th><th>By chance</th><th>In ${o.hold}h</th></tr></thead><tbody>${rows.map(r => `<tr class="${r.m === k ? 'me' : ''}"><td>${r.m} to 1</td><td>${f(r.px)}</td><td>${pc0(r.n.breakEven)}</td><td>${pc0(r.n.chance)}</td><td>${r.b ? pc0(r.b.target) : '–'}</td></tr>`).join('')}</tbody></table>
    <p class="note" style="margin-top:10px">By chance is how often a price with no direction gets there before your stop, with unlimited time and then within ${o.hold}h. On every row, chance alone loses about ${rows.length ? fu(-rows[0].ev * p.qty) : '–'} USDT a trade, which is the costs. A big payoff only earns money when your read is right often enough.</p>`);
  $('d-run').hidden = !run; $('d-exit').hidden = !exits;
  if (run) { $('runSum').textContent = `Plan for ${run.bad} losses in a row: ${pc0(run.drop)} of your account`;
    setHtml('runBody', `<p>At a ${pc0(run.w)} win rate, ${RUN_N} trades usually include ${run.mid} straight losses, and about 1 time in ${run.odds} there are ${run.bad} in a row. At ${pct(run.share * 100, 1)} a trade, ${run.bad} losses take <b class="${run.drop > 0.4 ? 'neg' : run.drop > 0.2 ? 'warnc' : 'pos'}">${pc0(run.drop)}</b> of your account.${run.drop > 0.2 ? ` Risking about ${fu(run.safe * p.inputs.acct, 0)} USDT (${pct(run.safe * 100, 1)}) keeps it to 20%.` : ''}</p>${how('runwhy', run.why)}`); }
  if (exits) { $('exitSum').textContent = `All at target pays ${exits[0].bestRr.toFixed(2)} to 1, half off early ${exits[1].bestRr.toFixed(2)}`;
    setHtml('exitBody', `<table><thead><tr><th>Exit</th><th>Best case</th><th>Full loss</th><th>In profit</th></tr></thead><tbody>${exits.map(x => `<tr class="${x.key === 'all' ? 'me' : ''}"><td>${x.label}</td><td class="${x.bestRr >= k - 0.005 ? 'pos' : ''}">${x.bestRr.toFixed(2)} to 1</td><td>${pc0(x.pFull)}</td><td>${pc0(x.pWin)}</td></tr>`).join('')}</tbody></table>
    <p class="note" style="margin-top:10px">Full loss and In profit are how often each happens if price moves at random with no time limit. Taking half off at 1R cuts full losses from ${pc0(exits[0].pFull)} to 50%, but caps the best case at ${exits[1].bestRr.toFixed(2)} to 1${exits[0].bestRr >= k - 0.005 && exits[1].bestRr < k ? `, below your minimum of ${k}` : ''}. By chance all three lose the same ${fu(-exits[0].ev * p.qty)} USDT a trade on average, so this is a choice between a smoother ride and keeping the big win.</p>
    ${how('exitwhy', [`1R is ${f(E + (S.side === 'long' ? 1 : -1) * N.d)}, the same distance from entry as your stop. Target: ${at}`, ...exits.map(x => `${x.label}: ` + x.outs.map(y => `${y.n} ${pc0(y.p)}, ${fsign(y.v * p.qty)} USDT`).join('; ')), 'Chances: from any point, a price with no direction reaches the upper level first with odds of distance to the lower ÷ distance between the two.', 'If your targets usually hit once 1R is reached, holding all of it earns more. If price often turns back after 1R, part off early does. Your journal will show which one is you.'])}`); }
}
// ---------- level picker: suggested stops or targets, with the chart, inside the ticket ----------
let picking = null;
function pick(kind) {
  picking = picking === kind ? null : kind;
  $('picker').hidden = !picking; $('pickTitle').textContent = picking === 'stop' ? 'Suggested stops' : 'Suggested targets';
  document.querySelectorAll('.aux[data-pick]').forEach(b => b.setAttribute('aria-expanded', b.dataset.pick === picking));
  const home = picking && innerWidth < 900 ? $('pickChart') : $('chartHome'); if ($('chartBox').parentNode !== home) home.appendChild($('chartBox'));
  renderAnalysis();
}
const renderMin = () => { const k = minRr(); $('minNote').textContent = `Your minimum is a preference, not an edge. At ${k} to 1 you need ${pc0(1 / (1 + k))} wins to break even.${BT.win[k] ? ` Random BTC and ETH entries won ${BT.win[k]}% in a 2020 to 2026 backtest.` : ''}`; };
function drawCandles(c, mk, lv, price, d) {
  const svg = $('candles'), W = svg.clientWidth || 640, H = svg.clientHeight || 240, longest = Math.max(...[mk.E, mk.S, mk.T, mk.L].filter(v => v > 0).map(v => fp(v, d).length), 7), m = { l: 0, r: 14 + 6.4 * (longest + 8), t: 10, b: 18 };   // room for 'Target ↑ 50,900.0'
  if (!c.length) { svg.innerHTML = ''; return; }
  let lo = Math.min(...c.map(x => x.l)), hi = Math.max(...c.map(x => x.h));
  const span = hi - lo;                          // a target far outside the candles gets an arrow instead of squashing the chart
  for (const v of mk.opts || []) if (v < hi + span && v > lo - span) { lo = Math.min(lo, v); hi = Math.max(hi, v); }
  for (const v of [mk.E, mk.S, mk.T]) if (v > 0 && (v !== mk.T || (v < hi + span && v > lo - span))) { lo = Math.min(lo, v); hi = Math.max(hi, v); }
  const pad = (hi - lo) * 0.06; lo -= pad; hi += pad;
  const Y = v => m.t + (hi - v) / (hi - lo) * (H - m.t - m.b), bw = (W - m.l - m.r) / c.length;
  let g = '';
  for (const v of mk.opts || []) if (v > lo && v < hi) g += `<line x1="${m.l}" x2="${W - m.r}" y1="${Y(v)}" y2="${Y(v)}" stroke="var(--${mk.kind === 'stop' ? 'warn' : 'pos'})" opacity=".75"/>`;
  const lines = mk.opts?.length ? [] : lv.filter(l => l.px > lo && l.px < hi).sort((a, b) => Math.abs(a.px - price) - Math.abs(b.px - price)).slice(0, 6);
  for (const l of lines) g += `<line x1="${m.l}" x2="${W - m.r}" y1="${Y(l.px)}" y2="${Y(l.px)}" stroke="var(--soft)" stroke-dasharray="2 4" opacity=".7"><title>${esc(l.label)} ${fp(l.px, d)}</title></line>`;
  c.forEach((x, k) => {
    const cx = m.l + (k + 0.5) * bw, up = x.c >= x.o, col = up ? 'var(--pos)' : 'var(--neg)';
    g += `<line x1="${cx}" x2="${cx}" y1="${Y(x.h)}" y2="${Y(x.l)}" stroke="${col}"/><rect x="${cx - bw * 0.35}" y="${Y(Math.max(x.o, x.c))}" width="${Math.max(1, bw * 0.7)}" height="${Math.max(1, Math.abs(Y(x.o) - Y(x.c)))}" fill="${col}"/>`;
  });
  const tag = [];
  const mark = (v, label, col, dash) => { if (!(v > 0)) return; const y = Y(v), inR = v >= lo && v <= hi, yy = inR ? y : (v < lo ? H - m.b : m.t);
    if (inR) g += `<line x1="${m.l}" x2="${W - m.r}" y1="${y}" y2="${y}" stroke="${col}" stroke-width="1.6" ${dash ? 'stroke-dasharray="6 4"' : ''}/>`;
    tag.push([yy, `${label}${inR ? '' : v < lo ? ' ↓' : ' ↑'} ${fp(v, d)}`, col]); };
  mark(mk.T, mk.tName || 'Target', 'var(--pos)'); mark(mk.E, 'Entry', 'var(--ink)'); mark(mk.S, 'Stop', 'var(--warn)'); mark(mk.L, 'Liq', 'var(--neg)', true);
  tag.sort((a, b) => a[0] - b[0]); for (let k = 1; k < tag.length; k++) if (tag[k][0] - tag[k - 1][0] < 14) tag[k][0] = tag[k - 1][0] + 14;
  const over = tag.length ? tag[tag.length - 1][0] - (H - 6) : 0; if (over > 0) for (const t of tag) t[0] -= over;
  for (const [y, t, col] of tag) g += `<text x="${W - m.r + 4}" y="${y + 4}" font-family="IBM Plex Sans Condensed, IBM Plex Sans, sans-serif" font-size="13" font-weight="600" fill="${col}">${esc(t)}</text>`;
  svg.innerHTML = g;
}

// ---------- journal ----------
let J = store.get('pc-journal-v1', []), editId = null, planAdd = null;
const saveJ = () => store.set('pc-journal-v1', J);
const nowLocal = () => { const d = new Date(Date.now() - new Date().getTimezoneOffset() * 6e4); return d.toISOString().slice(0, 16); };
function fillForm(t) {
  $('jDate').value = t.date || nowLocal(); $('jSym').value = t.sym || S.sym; $('jSide').value = t.side || 'long';
  for (const [k, id] of [['entry', 'jEntry'], ['stop', 'jStop'], ['target', 'jTarget'], ['exit', 'jExit'], ['qty', 'jQty'], ['fees', 'jFees']]) $(id).value = t[k] ?? '';
  $('jTags').value = (t.tags || []).join(', '); $('jWhy').value = t.why || ''; noteLiq();
}
// The readings saved with the trade in the form. An edit keeps what was saved unless you change the date or the symbol.
function formReads() {
  const was = editId && J.find(x => x.id === editId), date = $('jDate').value || nowLocal(), sym = $('jSym').value.trim().toUpperCase();
  return was && was.date === date && was.sym === sym ? { liq: was.liq || null, cr: was.cr || null, kept: true } : { liq: liqFor(sym, date), cr: crowdSave(sym, date) };
}
const liqTxt = t => `US liquidity ${WAY[t.liq.dir]} on ${fDay(t.liq.asOf)}, ${PC.withLiquidity(t) ? 'with' : 'against'} this trade`;
const crTxt = t => `${crowdWord(t.side, t.cr.rank)[0].toUpperCase() + crowdWord(t.side, t.cr.rank).slice(1)}, premium at ${(t.cr.rank * 100).toFixed(0)} of 100 on ${esc(t.cr.src)} to ${fDay(t.cr.asOf)}`;
// The part still to add, saved with a BTC or ETH trade opened in two parts. If you change the entry, stop or size in the form, it is worked out again from those.
function formAdd(t) {
  const was = editId && J.find(x => x.id === editId), a = was ? was.add : planAdd; if (!a || !isCore(t.sym) || t.exit > 0) return undefined;
  const o = was || planAdd.of; if (o.sym === t.sym && o.side === t.side && o.entry === t.entry && o.stop === t.stop && o.qty === t.qty) return { px: a.px, qty: a.qty };
  const n = PC.addFor(t.side, t.entry, t.stop, t.qty, (num($('fee').value) ?? 0) / 100), st = info(t.sym).qtyStep || 1e-4; return n ? { px: +n.px.toFixed(dpN(n.px)), qty: +PC.floorStep(n.qty, st).toFixed(8) } : undefined;
}
const coinOf = s => s.replace(/USDT$/, ''), addTxt = a => `${+a.qty.toFixed(8)} at ${fu(a.px, dpN(a.px))}`;
function noteAdd() { const a = formAdd(readForm()); $('jAdd').textContent = a?.qty > 0 ? `Still to add: ${addTxt(a)}, with the same stop.` : ''; }
function noteLiq() {
  noteAdd();
  const r = formReads(), side = $('jSide').value, sym = $('jSym').value.trim().toUpperCase();
  $('jLiq').textContent = r.liq ? `Saved with it: ${liqTxt({ side, liq: r.liq })}.` : 'No liquidity reading for this trade.';
  $('jCrowd').textContent = r.cr ? `Saved with it: ${crTxt({ side, cr: r.cr })}.` : CROWD_SYMS.includes(sym) ? 'No crowding reading for this trade.' : '';
}
function readForm() {
  return { date: $('jDate').value || nowLocal(), sym: $('jSym').value.trim().toUpperCase(), side: $('jSide').value,
    entry: num($('jEntry').value), stop: num($('jStop').value), target: num($('jTarget').value), exit: num($('jExit').value), qty: num($('jQty').value), fees: num($('jFees').value) ?? 0,
    tags: $('jTags').value.split(',').map(s => s.trim()).filter(Boolean), why: $('jWhy').value.trim() };
}
const jMsg = t => { $('jMsg').textContent = t; };
function openForm(title, t) { $('jForm').hidden = false; $('jNew').hidden = true; $('jFormTitle').textContent = title; fillForm(t); jMsg(''); }
function closeForm() { $('jForm').hidden = true; $('jNew').hidden = false; editId = planAdd = null; }
// Under an open BTC or ETH trade: what is left to add, and the 12-hour rule while it applies.
function openNote(t, r) {
  if (!r.open || !isCore(t.sym)) return '';
  const h = (Date.now() - Date.parse(t.date)) / 36e5, mk = t.sym === S.sym ? markOf()?.px : null, red = mk ? (t.side === 'short' ? mk > t.entry : mk < t.entry) : null, all = PC.openRisk(t, (num($('fee').value) ?? 0) / 100);
  const add = t.add?.qty > 0 ? `<p>Still to add: ${esc(addTxt(t.add))}, once price gets there. The stop would then cost about ${fu(all)} USDT in all.</p>` : '';
  return add + (h >= 0 && h < PC.RULES.patience ? `<p class="keep"><b>${red ? 'Red now, and that alone is no reason to cut it.' : "Don't cut it just because it's red."}</b> It has been open ${h < 1 ? 'under an hour' : `${Math.floor(h)}h`}, and cutting red trades in the first 12 hours lost more than it saved. Your stop still stands.</p>` : '');
}
function renderJournal() {
  const s = PC.journalStats(J);
  $('jStats').hidden = !J.length;
  $('jStats').innerHTML = [
    ['Win rate', s.winRate == null ? '–' : pct(s.winRate, 0), `${s.closed} closed, ${s.open} open`],
    ['Average result', s.avgR == null ? '–' : fsign(s.avgR, 2) + 'R', s.bestR != null ? `best ${fsign(s.bestR, 1)}R, worst ${fsign(s.worstR, 1)}R` : 'after costs'],
    ['Profit and loss', `<span class="${s.pnl >= 0 ? 'pos' : 'neg'}">${fsign(s.pnl)}</span>`, 'USDT after costs'],
    ['Profit factor', s.profitFactor == null ? '–' : fin(s.profitFactor) ? s.profitFactor.toFixed(2) : '∞', 'won ÷ lost']
  ].map(([k, v, x]) => `<div><small>${k}</small><b>${v}</b><small>${esc(x)}</small></div>`).join('');
  const closed = J.map(t => ({ t, s: PC.tradeStats(t) })).filter(x => !x.s.open).sort((a, b) => a.t.date.localeCompare(b.t.date));
  let c = 0; const cum = [0, ...closed.map(x => (c += x.s.pnl || 0))];
  $('jCurve').innerHTML = cum.length > 2 ? spark(cum, true).replace(/^<svg[^>]*>|<\/svg>$/g, '') : '';
  $('jCurve').setAttribute('viewBox', '0 0 300 46'); $('jCurve').setAttribute('preserveAspectRatio', 'none');
  $('jCurve').style.display = cum.length > 2 ? '' : 'none';
  const list = [...J].sort((a, b) => b.date.localeCompare(a.date));
  $('jList').innerHTML = list.length ? list.map(t => {
    const r = PC.tradeStats(t);
    const n = x => fu(x, dpN(x));
    return `<div class="trade"><div class="a"><span>${esc(t.sym)} <span class="${t.side === 'long' ? 'pos' : 'neg'}">${t.side}</span></span><span class="${r.open ? 'soft' : r.win ? 'pos' : 'neg'}">${r.open ? 'Open' : `${fsign(r.rn, 2)}R${r.pnl != null ? `, ${fsign(r.pnl)}` : ''}`}</span></div>
      <p>${esc(new Date(t.date).toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric' }))}. In at ${n(t.entry)}${t.exit ? `, out at ${n(t.exit)}` : ''}, stop ${n(t.stop)}${t.target ? `, target ${n(t.target)}` : ''}${t.qty ? `, size ${t.qty}` : ''}.</p>
      ${t.why ? `<p style="white-space:pre-wrap;color:var(--ink)">${esc(t.why)}</p>` : ''}${(t.tags || []).length ? `<p>${esc(t.tags.join(', '))}</p>` : ''}${PC.withLiquidity(t) != null ? `<p>${esc(liqTxt(t))}</p>` : ''}${PC.crowdedTrade(t) != null ? `<p>${crTxt(t)}</p>` : ''}
      ${openNote(t, r)}<div class="btns">${r.open && t.add?.qty > 0 ? `<button class="plain" data-a="${t.id}" type="button">I've added it</button>` : ''}<button class="plain" data-e="${t.id}" type="button">${r.open ? 'Close or edit' : 'Edit'}</button><button class="plain" data-d="${t.id}" type="button">Delete</button></div></div>`;
  }).join('') : '<p>No trades yet. Set one up on Plan and tap Log this setup, or log one here.</p>';
  const tags = {};
  for (const x of closed) for (const g of x.t.tags || []) (tags[g] ||= []).push(x.s);
  const tk = Object.keys(tags);
  $('jTagBox').innerHTML = tk.length ? `<h2 class="sec" style="margin:22px 0 4px">By tag</h2><div class="scroll"><table><thead><tr><th>Tag</th><th>Trades</th><th>Wins</th><th>Average R</th><th>USDT</th></tr></thead><tbody>${tk.map(g => {
    const a = tags[g], w = a.filter(s => s.win).length, rs = a.map(s => s.rn).filter(fin);
    return `<tr><td>${esc(g)}</td><td>${a.length}</td><td>${pct(w / a.length * 100, 0)}</td><td>${rs.length ? fsign(avg(rs), 2) : '–'}</td><td>${fsign(a.reduce((q, s) => q + (s.pnl || 0), 0))}</td></tr>`;
  }).join('')}</tbody></table></div>` : '';
  const line = (n, s) => `<tr><td>${n}</td><td>${s.n}</td><td>${pct(s.win * 100, 0)}</td><td>${fsign(s.mean, 2)}</td></tr>`;
  const box = (id, q, x) => { $(id).innerHTML = !q.tagged ? '' : `<h2 class="sec" style="margin:22px 0 4px">${x.title}</h2>${!q.enough ? `<p>${x.count(q)} Each side needs ${q.need} before comparing them says much.</p>`
    : `<table><thead><tr><th></th><th>Trades</th><th>Wins</th><th>Average R</th></tr></thead><tbody>${line(x.a, q.with)}${line(x.b, q.against)}</tbody></table>
      <p style="margin-top:8px">${x.name} did ${fu(Math.abs(q.diff))}R ${q.diff >= 0 ? 'better' : 'worse'} on average. ${q.lo > 0 || q.hi < 0 ? 'That is more than luck usually explains.' : 'That is still within what luck alone can do.'}</p>
      ${how(id, [`Difference ${fsign(q.diff)}R after costs, likely range ${fsign(q.lo)}R to ${fsign(q.hi)}R (± 1.96 standard errors)`, x.note])}`}`; };
  box('jLiqBox', PC.liquidityRecord(J), { title: 'With and against US liquidity', a: 'With it', b: 'Against it', name: 'Trades with liquidity', count: q => `${q.with.n} closed with it, ${q.against.n} against it.`,
    note: 'Counts closed trades with a stop and a saved reading. Several trades in the same week share one reading, so the real uncertainty is wider than this.' });
  box('jCrowdBox', PC.crowdRecord(J), { title: 'Crowded and not crowded', a: 'Crowded', b: 'Not crowded', name: 'Crowded trades', count: q => `${q.with.n} closed crowded, ${q.against.n} not crowded.`,
    note: 'Counts closed BTC and ETH trades with a stop and a saved reading, whatever the setup. The test covered multi-day breakout trades only. Trades close together share much of the same reading, so the real uncertainty is wider than this.' });
}
const CSV_COLS = ['date', 'symbol', 'side', 'entry', 'stop', 'exit', 'qty', 'fees', 'r', 'pnl', 'tags', 'reason', 'target', 'r_after_costs', 'liquidity', 'liquidity_change_bn', 'liquidity_date', 'crowding_rank', 'crowding_source', 'crowding_date', 'crowding_rank_2', 'crowding_source_2', 'crowding_date_2', 'add_price', 'add_size'];
function toCSV() {
  const q = v => { const s = String(v ?? ''); return /[",\n\r]/.test(s) || /^[=+\-@]/.test(s) && isNaN(+s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
  return [CSV_COLS.join(','), ...J.map(t => { const r = PC.tradeStats(t); return [t.date, t.sym, t.side, t.entry, t.stop, t.exit ?? '', t.qty, t.fees, r.r == null ? '' : r.r.toFixed(3), r.pnl == null ? '' : r.pnl.toFixed(2), (t.tags || []).join('; '), t.why, t.target ?? '', r.rn == null ? '' : r.rn.toFixed(3), WAY[t.liq?.dir] ?? '', t.liq?.chg ?? '', t.liq?.asOf ?? '', t.cr?.rank ?? '', t.cr?.src ?? '', t.cr?.asOf ?? '', t.cr?.other?.rank ?? '', t.cr?.other?.src ?? '', t.cr?.other?.asOf ?? '', t.add?.px ?? '', t.add?.qty ?? ''].map(q).join(','); })].join('\n');
}
function parseCSV(text) {
  const rows = []; let row = [], f = '', q = false;
  for (let k = 0; k < text.length; k++) {
    const c = text[k];
    if (q) { if (c === '"') { if (text[k + 1] === '"') { f += '"'; k++; } else q = false; } else f += c; }
    else if (c === '"') q = true; else if (c === ',') { row.push(f); f = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && text[k + 1] === '\n') k++; row.push(f); rows.push(row); row = []; f = ''; }
    else f += c;
  }
  if (f || row.length) { row.push(f); rows.push(row); }
  return rows.filter(r => r.some(x => x.trim()));
}

// ---------- events ----------
function bind() {
  $('symIn').value = S.sym; showRisk(); $('account').value = S.account; $('fee').value = S.fee; $('hold').value = S.hold; $('minRr').value = S.minRr; $('lev').value = defaultLev(S.sym); renderMin(); renderHold();
  $('symIn').addEventListener('focus', e => e.target.select());
  $('symIn').addEventListener('change', e => setSym(e.target.value));
  $('symIn').addEventListener('keydown', e => { if (e.key === 'Enter') { e.target.blur(); setSym(e.target.value); } });
  $('quick').addEventListener('click', e => {
    const b = e.target.closest('button'); if (!b) return;
    if (b.id === 'stockBtn') { $('symIn').value = ''; $('symIn').placeholder = 'Type a stock, e.g. NVDA'; $('symIn').focus(); return; }
    setSym(b.dataset.s);
  });
  document.querySelector('.seg.long').addEventListener('click', e => { const v = e.target.dataset.v; if (v) { S.side = v; save(); renderRisk(); renderCarry(); } });
  $('modeSeg').addEventListener('click', e => { const v = e.target.dataset.v; if (v) { S.mode = v; save(); renderRisk(); } });
  $('riskUnit').onclick = () => { const p = unit() !== 'pct', a = num($('account').value), v = isCore() ? (p ? '0.5' : a > 0 ? String(+(a * PC.RULES.risk).toFixed(2)) : '10') : p ? '1' : '100';
    if (isCore()) { S.coreUnit = p ? 'pct' : 'usdt'; S.coreRisk = v; } else { S.riskUnit = p ? 'pct' : 'usdt'; S.risk = v; } $('risk').value = v; save(); renderRisk(); renderCarry(); };
  const setParts = v => { S.parts = v === 'two'; save(); renderRisk(); renderCarry(); };
  $('partSeg').addEventListener('click', e => { const v = e.target.dataset.v; if (v) setParts(v); });
  $('useMark').onclick = () => { const m = markOf(); if (m) { $('entry').value = m.px.toFixed(dp(m.px)); renderRisk(); renderCarry(); } };
  for (const id of ['entry', 'stop', 'risk', 'account', 'lev', 'fee', 'mmrOv', 'dedOv', 'target', 'hold', 'minRr']) $(id).addEventListener('input', () => {
    if (id === 'risk') S[isCore() ? 'coreRisk' : 'risk'] = $('risk').value; if (id === 'account') S.account = $('account').value; if (id === 'fee') S.fee = $('fee').value; if (id === 'hold') S.hold = $('hold').value; if (id === 'minRr') { S.minRr = $('minRr').value; renderMin(); }
    if (id === 'lev' && num($('lev').value)) S.lev[S.sym] = num($('lev').value);
    save(); renderRisk(); renderCarry();
  });
  $('refresh').onclick = () => { liqTried = 0; crowdTried = {}; load(); };
  $('tfSeg').addEventListener('click', e => { const v = e.target.dataset.v; if (v) { S.tf = v; save(); renderHold(); renderPlan(); } });
  $('t-risk').addEventListener('click', e => {
    const use = e.target.closest('button[data-use]'), set = e.target.closest('button[data-set]'), pk = e.target.closest('button[data-pick]'), pt = e.target.closest('button[data-parts]'); if (pt) setParts(pt.dataset.parts);
    if (use) { const px = +use.dataset.px; $(use.dataset.use).value = px.toFixed(dp(px)); renderPlan(); }
    if (set) { $(set.dataset.set).value = set.dataset.v; $(set.dataset.set).dispatchEvent(new Event('input')); }
    if (pk) { if (picking !== pk.dataset.pick || pk.classList.contains('aux')) pick(pk.dataset.pick); if (picking && !pk.classList.contains('aux')) { $('ticket').scrollIntoView?.({ block: 'start' }); document.querySelector(`.aux[data-pick=${picking}]`).focus({ preventScroll: true }); } }
  });
  $('pickDone').onclick = () => { const k = picking; pick(k); document.querySelector(`.aux[data-pick=${k}]`).focus(); };
  $('allChecks').onclick = () => { $('d-check').open = true; $('d-check').scrollIntoView?.({ block: 'start' }); };
  document.querySelector('nav').addEventListener('click', e => { const t = e.target.dataset.t; if (t) showTab(t); });
  $('toJournal').onclick = () => {
    const p = currentPlan(), tg = targetOf(p); if (p.errors.length) return;
    const r = p.rules, q = +p.qty.toFixed(qtyDp()); editId = null; planAdd = p.two && r?.add ? { px: +r.add.px.toFixed(dp(r.add.px)), qty: +r.add.qty.toFixed(qtyDp()), of: { sym: S.sym, side: S.side, entry: p.inputs.e, stop: p.inputs.st, qty: q } } : null;
    openForm('Log this setup', { sym: S.sym, side: S.side, entry: p.inputs.e, stop: p.inputs.st, target: tg?.custom && !tg.wrong ? tg.px : null, qty: +p.qty.toFixed(qtyDp()) });
    showTab('jour'); $('jWhy').focus(); window.scrollTo({ top: 0 });
  };
  $('jSave').onclick = () => {
    const t = readForm(), r = formReads(); t.liq = r.liq || undefined; t.cr = r.cr || undefined; t.add = formAdd(t);
    const old = editId && J.find(x => x.id === editId), wider = old && isCore(t.sym) && !(t.exit > 0) && old.sym === t.sym && old.side === t.side && old.entry === t.entry && (t.side === 'short' ? t.stop > old.stop : t.stop < old.stop);
    if (!t.sym || !(t.entry > 0) || !(t.stop > 0)) { jMsg('A trade needs a symbol, an entry and a stop.'); return; }
    if (editId) { const k = J.findIndex(x => x.id === editId); if (k >= 0) J[k] = { ...J[k], ...t }; }
    else J.push({ id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6), ...t });
    saveJ(); renderRisk(); closeForm(); jMsg(wider ? 'Trade saved. Your stop is now further away than before, which breaks your second rule.' : 'Trade saved.'); renderJournal();
  };
  for (const id of ['jDate', 'jSym', 'jSide']) $(id).addEventListener('input', () => { noteLiq(); if (id === 'jSym') loadCrowd($('jSym').value.trim().toUpperCase()); });
  for (const id of ['jEntry', 'jStop', 'jQty', 'jExit']) $(id).addEventListener('input', noteAdd);
  $('jNew').onclick = () => { editId = planAdd = null; openForm('Log a trade', {}); };
  $('jCancel').onclick = closeForm;
  $('jList').addEventListener('click', e => {
    const b = e.target.closest('button'); if (!b) return;
    if (b.dataset.d && !b.dataset.sure) { b.dataset.sure = 1; b.textContent = 'Tap again to delete'; setTimeout(() => { if (b.isConnected) { delete b.dataset.sure; b.textContent = 'Delete'; } }, 4000); return; }
    if (b.dataset.d) { J = J.filter(x => x.id !== b.dataset.d); saveJ(); renderJournal(); }
    if (b.dataset.a) { const t = J.find(x => x.id === b.dataset.a), a = t?.add; if (a) { const q = t.qty + a.qty; t.entry = +((t.entry * t.qty + a.px * a.qty) / q).toFixed(dpN(t.entry) + 2); t.qty = +q.toFixed(8); delete t.add; saveJ(); renderJournal(); jMsg(`Added. Your average entry is ${fu(t.entry, dpN(t.entry))} on ${t.qty} ${coinOf(t.sym)}. Edit it if your fill was different.`); } }
    if (b.dataset.e) { const t = J.find(x => x.id === b.dataset.e); if (t) { editId = t.id; planAdd = null; openForm('Edit trade', t); $('jForm').scrollIntoView?.({ block: 'start' }); if (!t.exit) $('jExit').focus({ preventScroll: true }); } }
  });
  $('jExport').onclick = () => {
    const blob = new Blob([toCSV()], { type: 'text/csv' }), a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = `perp-journal-${new Date().toISOString().slice(0, 10)}.csv`; document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  };
  $('jCopy').onclick = () => { const no = () => jMsg('Copying was refused here. Use Export CSV instead.'); try { navigator.clipboard.writeText(toCSV()).then(() => jMsg('Copied. Paste it into Notes or a sheet to keep it.'), no); } catch (e) { no(); } };
  $('jImport').onchange = async e => {
    const f = e.target.files[0]; if (!f) return;
    const rows = parseCSV(await f.text()); const h = rows.shift()?.map(x => x.trim().toLowerCase()) || [];
    const ix = k => h.indexOf(k); let added = 0;
    for (const r of rows) {
      const g = k => ix(k) >= 0 ? r[ix(k)] : '';
      const t = { date: g('date'), sym: g('symbol').toUpperCase(), side: g('side') === 'short' ? 'short' : 'long', entry: num(g('entry')), stop: num(g('stop')), target: num(g('target')), exit: num(g('exit')), qty: num(g('qty')), fees: num(g('fees')) ?? 0, tags: g('tags').split(/[;,]/).map(s => s.trim()).filter(Boolean), why: g('reason') };
      const lq = { rising: 'up', falling: 'down' }[g('liquidity').trim().toLowerCase()], ld = g('liquidity_date').trim(); if (lq && /^\d{4}-\d\d-\d\d$/.test(ld)) t.liq = { dir: lq, chg: num(g('liquidity_change_bn')), asOf: ld };
      const cr = k => { const v = num(g('crowding_rank' + k)), src = g('crowding_source' + k).trim(), d = g('crowding_date' + k).trim(); return v > 0 && v <= 1 && ['Bybit', 'Binance'].includes(src) && /^\d{4}-\d\d-\d\d$/.test(d) ? { rank: v, src, asOf: d } : null; };
      if (num(g('add_price')) > 0 && num(g('add_size')) > 0) t.add = { px: num(g('add_price')), qty: num(g('add_size')) };
      if (cr('')) t.cr = { ...cr(''), ...(cr('_2') ? { other: cr('_2') } : {}) };
      if (!t.sym || !(t.entry > 0) || !(t.stop > 0)) continue;
      if (J.some(x => x.date === t.date && x.sym === t.sym && x.entry === t.entry && x.side === t.side)) continue;
      J.push({ id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6), ...t }); added++;
    }
    saveJ(); renderJournal(); e.target.value = ''; jMsg(`Imported ${added} trade${added === 1 ? '' : 's'}.`);
  };
}
function showTab(t) {
  if (!['risk', 'carry', 'pos', 'jour'].includes(t)) t = 'risk';
  tab = t; store.set('pc-tab', t);
  for (const id of ['risk', 'carry', 'pos', 'jour']) $('t-' + id).hidden = id !== t;
  document.querySelectorAll('nav button').forEach(b => b.setAttribute('aria-selected', b.dataset.t === t));
  if (t === 'jour') renderJournal(); if (t === 'risk' && candles) renderAnalysis();
}

if (window.ResizeObserver) { const roC = new ResizeObserver(() => { if (candles) renderAnalysis(); }); roC.observe($('candles')); }
bind();
// Inside a Claude preview an update reloads the page: put the setup being typed back.
const hot = window.claude?.hot, FORM = ['entry', 'stop', 'target'];
hot?.snapshot?.(() => ({ sym: S.sym, v: FORM.map(i => $(i).value) }));
hot?.ready?.(d => { if (d?.sym === S.sym && d.v) { FORM.forEach((i, n) => { if (d.v[n]) $(i).value = d.v[n]; }); renderAll(); } });
fillForm({}); showTab(tab); renderJournal(); renderAll(); load(true);
window.__pc = { data: () => data, plan: currentPlan, setSym, J: () => J };
})();
