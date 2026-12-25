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
  'D': { by: 'D', okx: '1Dutc', ms: 864e5, n: 60, name: '1d' }, 'W': { by: 'W', okx: '1Wutc', ms: 6048e5, n: 20, name: '1w' } };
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

// ---------- state ----------
const S = Object.assign({ sym: 'BTCUSDT', side: 'long', mode: 'isolated', risk: '100', riskUnit: 'usdt', account: '2000', fee: '0.055', hold: '24', tf: '60', lev: {}, recent: [] },
  store.get('pc-settings', {}));
let data = {}, candles = null, snapAt = null, readAt = null, timer = null, loadSeq = 0, tab = store.get('pc-tab', 'risk');
const save = () => store.set('pc-settings', S);

const defaultLev = sym => S.lev[sym] ?? (info(sym).stock ? 10 : /^(BTC|ETH)USDT$/.test(sym) ? 25 : 10);
const markOf = () => { for (const v of VENUES) if (data[v]?.ok && fin(data[v].d.mark)) return { v, px: data[v].d.mark }; return null; };
function dp(px) {
  const t = info(S.sym).tick;
  if (t > 0) return Math.min(8, Math.max(0, -Math.floor(Math.log10(t) + 1e-9)));
  if (!fin(px)) return 2;
  return px >= 1000 ? 1 : px >= 10 ? 2 : px >= 1 ? 4 : 6;
}
const fp = (x, d) => fin(x) ? x.toLocaleString(undefined, { minimumFractionDigits: d, maximumFractionDigits: d }) : '–';
const fu = (x, d = 2) => fin(x) ? (x < 0 ? '−' : '') + Math.abs(x).toLocaleString(undefined, { minimumFractionDigits: d, maximumFractionDigits: d }) : '–';
const fsign = (x, d = 2) => fin(x) ? (x > 0 ? '+' : x < 0 ? '−' : '') + Math.abs(x).toLocaleString(undefined, { minimumFractionDigits: d, maximumFractionDigits: d }) : '–';
const pct = (x, d = 2) => fin(x) ? (x < 0 ? '−' : '') + Math.abs(x).toFixed(d) + '%' : '–';
const spct = (x, d = 2) => fin(x) ? (x > 0 ? '+' : x < 0 ? '−' : '') + Math.abs(x).toFixed(d) + '%' : '–';
const mUsd = x => !fin(x) ? '–' : x >= 1e9 ? '$' + (x / 1e9).toFixed(2) + 'bn' : '$' + (x / 1e6).toFixed(x >= 1e8 ? 0 : 1) + 'm';
const fT = ms => new Date(ms).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
const fClock = ms => new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
const until = ms => { const m = Math.round((ms - Date.now()) / 6e4); if (m < 0) return 'due'; return m >= 60 ? `in ${Math.floor(m / 60)}h ${m % 60}m` : `in ${m}m`; };
const qtyDp = () => { const s = info(S.sym).qtyStep; return s > 0 ? Math.min(8, Math.max(0, -Math.floor(Math.log10(s) + 1e-9))) : 4; };

// ---------- loading ----------
async function load(first) {
  const seq = ++loadSeq, sym = S.sym;
  $('status').textContent = `Reading ${sym}…`;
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
  $('symIn').value = s; $('entry').value = ''; $('stop').value = ''; $('target').value = ''; candles = null;
  $('lev').value = defaultLev(s);
  data = {}; renderAll(); load();
}

// ---------- render ----------
function renderAll() { renderHeader(); renderRisk(); renderCarry(); renderPos(); }
const renderPlan = () => { renderRisk(); renderCarry(); };
function renderHeader() {
  const b = data.Bybit, m = markOf(), d = m ? dp(m.px) : 2, i = info(S.sym);
  if (snapAt) for (const v of VENUES) if (data[v] && !data[v].ok) data[v].why = 'not in snapshot';
  $('px').innerHTML = m ? `<span class="big">${fp(m.px, d)}</span><small>${esc(m.v)} mark${b?.ok && fin(b.d.chg24) ? ` · <span class="${b.d.chg24 >= 0 ? 'pos' : 'neg'}">${spct(b.d.chg24)}</span> 24h` : ''}${i.stock ? ` · stock perp${i.name ? ', ' + esc(i.name) : ''}` : ''}</small>` : '';
  const ok = VENUES.filter(v => data[v]?.ok);
  if (!readAt) $('status').textContent = `Reading ${S.sym}…`;
  else if (snapAt) $('status').textContent = `Live data can't load here, so this shows a saved snapshot of ${S.sym} from ${fT(snapAt)}. Prices are not live.`;
  else if (b?.ok) $('status').textContent = `Live from Bybit · read ${fT(readAt)} · updates every minute`;
  else if (ok.length) $('status').textContent = `Bybit didn't answer here, so prices come from ${ok[0]}. Read ${fT(readAt)}. Liquidation uses your MMR setting.`;
  else $('status').textContent = 'No venue answered. Check the connection and tap Refresh.';
  $('chips').innerHTML = VENUES.map(v => { const r = data[v]; const s = !r ? 'reading' : r.ok ? (snapAt ? 'snapshot' : 'live') : r.why; return `<span class="chip ${r && !r.ok ? 'down' : ''}"><b>${v}</b> ${s}</span>`; }).join('');
}

function targetOf(p) {
  if (!p || p.errors?.length) return null;
  const T = num($('target').value), E = p.inputs.e, dist = Math.abs(E - p.inputs.st), dir = S.side === 'long' ? 1 : -1;
  const px = T > 0 ? T : E + dir * 2 * dist, r = dir * (px - E) / dist, gross = p.qty * dir * (px - E);
  return { px, r, gross, net: gross - p.openFee - p.qty * px * p.inputs.fee, custom: T > 0 };
}
function planInputs() {
  const acct = num($('account').value), rv = num($('risk').value), i = info(S.sym), b = data.Bybit?.ok ? data.Bybit.d : null;
  const mo = num($('mmrOv').value), dov = num($('dedOv').value), tiers = mo == null && b?.tiers?.length ? b.tiers : null;
  return { side: S.side, entry: num($('entry').value), stop: num($('stop').value), risk: S.riskUnit === 'pct' ? (acct > 0 && rv != null ? acct * rv / 100 : null) : rv,
    account: acct, lev: num($('lev').value), fee: (num($('fee').value) ?? 0) / 100, mode: S.mode, tiers, mmr: mo != null ? mo / 100 : 0.005, mmrAuto: mo == null,
    ded: dov ?? 0, dedOverride: dov, qtyStep: i.qtyStep, minQty: i.minQty };
}
function currentPlan() {
  const e = num($('entry').value), st = num($('stop').value), acct = num($('account').value), lev = num($('lev').value), fee = (num($('fee').value) ?? 0) / 100;
  const rv = num($('risk').value), risk = S.riskUnit === 'pct' ? (acct > 0 && rv != null ? acct * rv / 100 : null) : rv;
  const i = info(S.sym), b = data.Bybit?.ok ? data.Bybit.d : null;
  const mo = num($('mmrOv').value), dov = num($('dedOv').value);
  const tiers = mo == null && b?.tiers?.length ? b.tiers : null;
  const p = PC.plan({ side: S.side, entry: e, stop: st, risk, account: acct, lev, fee, mode: S.mode,
    tiers, mmr: mo != null ? mo / 100 : 0.005, mmrAuto: mo == null, ded: dov ?? 0, dedOverride: dov, qtyStep: i.qtyStep, minQty: i.minQty });
  p.inputs = { e, st, acct, lev, fee, risk, mmrSource: mo != null ? 'override' : tiers ? 'bybit' : 'default' };
  return p;
}

function renderRisk() { renderNumbers(); renderAnalysis(); }
function renderNumbers() {
  document.querySelectorAll('.seg.long button').forEach(x => x.setAttribute('aria-pressed', x.dataset.v === S.side));
  document.querySelectorAll('#modeSeg button').forEach(x => x.setAttribute('aria-pressed', x.dataset.v === S.mode));
  $('riskUnit').textContent = S.riskUnit === 'pct' ? '%' : 'USDT';
  $('riskLbl').firstChild.textContent = S.riskUnit === 'pct' ? 'Risk (% of account)' : 'Risk (USDT)';
  const p = currentPlan();
  const src = p.inputs.mmrSource;
  $('mmrNote').textContent = src === 'bybit' && p.tier ? `Bybit tier for positions up to ${mUsd(p.tier.limit)}: maintenance margin ${(p.tier.mmr * 100).toFixed(2)}%${p.tier.ded ? `, deduction ${fu(p.tier.ded, 0)} USDT` : ''}, max ${p.tier.maxLev}x.`
    : src === 'override' ? 'Using your maintenance margin override.' : "Bybit's tiers didn't load here, so this uses 0.5% maintenance margin, Bybit's usual first tier for BTC and ETH. Check the coin's tier on Bybit or set an override.";
  if (p.errors.length) { $('planErr').innerHTML = `<p class="note card">${esc(p.errors[0])}</p>`; $('planOut').hidden = true; return; }
  $('planErr').innerHTML = ''; $('planOut').hidden = false;
  const base = info(S.sym).base, d = dp(p.inputs.e), qd = qtyDp();
  $('planKpis').innerHTML = [
    ['Size', `${fp(p.qty, qd)} ${esc(base)}`, p.qty !== p.rawQty ? `rounded down to Bybit's step; risk ${fu(p.riskActual)} USDT` : `${pct(p.stopDistPct)} to your stop`],
    ['Notional', fu(p.notional, 0) + ' USDT', p.effLev != null ? `${p.effLev.toFixed(1)}x your account` : ''],
    ['Margin', fu(p.im) + ' USDT', p.marginPct != null ? `${pct(p.marginPct, 1)} of account at ${p.inputs.lev}x` : ''],
    ['Liquidation', fp(p.liq, d), `${pct(p.liqDistPct)} from entry · ${S.mode}`],
    ['Stop to liquidation', (p.beforeStop ? '−' : '') + fp(Math.abs(p.stopToLiq), d), p.beforeStop ? 'liquidation is first' : `${pct(p.stopToLiqPct)} of price beyond your stop`],
    ['Loss at stop', fu(p.lossAtStop) + ' USDT', `incl. ${fu(p.lossAtStop - p.riskActual)} fees`],
    ['Liq. hits stop at', p.levAtStop == null ? 'n/a in cross' : !fin(p.levAtStop) ? 'never' : p.levAtStop.toFixed(1) + 'x', 'leverage where the two meet'],
    ['Maint. margin', (p.mmr * 100).toFixed(2) + '%', src === 'bybit' ? 'Bybit tier' : src]
  ].map(([k, v, s]) => `<div class="kpi"><small>${esc(k)}</small><div class="big">${v}</div><small>${esc(s)}</small></div>`).join('');
  const al = [];
  if (p.beforeStop) al.push(['bad', `Liquidation at ${fp(p.liq, d)} comes before your stop at ${fp(p.inputs.st, d)}, so the stop would never fill.${fin(p.levAtStop) ? ` At this stop, liquidation only sits beyond it below about ${p.levAtStop.toFixed(1)}x.` : ''}`]);
  for (const w of p.warnings) if (!/before your stop/.test(w)) al.push(['warn', w]);
  if (!al.length) al.push(['good', `Your stop fills before liquidation, with ${pct(p.stopToLiqPct)} of price to spare.`]);
  $('planAlerts').innerHTML = al.map(([c, t]) => `<div class="alert ${c}">${esc(t)}</div>`).join('');
  // price line
  const pts = [['Liq', p.liq, 'var(--neg)'], ['Stop', p.inputs.st, 'var(--warn)'], ['Entry', p.inputs.e, 'var(--ink)'], ...p.tps.map(t => [t.k + 'R', t.px, 'var(--pos)'])];
  const lo = Math.min(...pts.map(x => x[1])), hi = Math.max(...pts.map(x => x[1])), sp = hi - lo || 1;
  $('planBar').innerHTML = '<div class="track"></div>' + pts.map(([l, v, c], k) => `<div class="m" style="left:${4 + (v - lo) / sp * 92}%;${k % 2 ? 'top:24px' : ''}"><i style="background:${c}"></i>${l}</div>`).join('');
  const tgt = targetOf(p);
  const tgtCell = tgt && !p.tps.some(t => Math.abs(t.px - tgt.px) < 1e-9) ? `<div style="grid-column:1/-1"><small class="soft">Your target · ${tgt.r.toFixed(2)}R</small><b>${fp(tgt.px, d)}</b><small class="${tgt.gross >= 0 ? 'pos' : 'neg'}">${fsign(tgt.gross)} USDT</small> <small class="soft">${fu(tgt.net)} after fees</small></div>` : '';
  $('tpLadder').innerHTML = tgtCell + p.tps.map(t => `<div><small class="soft">${t.k}R</small><b>${fp(t.px, d)}</b><small class="pos">+${fu(t.gross)} USDT</small><br><small class="soft">${fu(t.net)} after fees</small></div>`).join('');
  $('planFoot').textContent = S.mode === 'cross'
    ? "Cross estimate assumes this is your only open position and your whole account balance backs it. Other positions and collateral haircuts move the real number."
    : "Bybit's isolated formula: maintenance margin from the risk-limit tier for this position size, before any extra margin you add. Fees to close can move it slightly.";
}

function renderCarry() {
  const p = currentPlan(); const nominal = p.errors.length ? 10000 : p.notional;
  $('carryHead').textContent = `Funding on ${S.side === 'long' ? 'a long' : 'a short'} ${S.sym.replace(/USDT$/, '')} of ${fu(nominal, 0)} USDT`;
  $('carrySub').textContent = p.errors.length ? 'No valid setup on the Risk tab yet, so this uses 10,000 USDT notional.' : 'Notional from your Risk tab. Negative means you pay.';
  const rows = VENUES.map(v => {
    const r = data[v]; if (!r?.ok) return `<tr><td>${v}</td><td colspan="6" class="soft">${r ? r.why : 'reading'}</td></tr>`;
    const x = r.d, day = PC.carry(S.side, nominal, x.rate, x.intervalH, 24), wk = PC.carry(S.side, nominal, x.rate, x.intervalH, 168);
    return `<tr class="${v === 'Bybit' ? 'me' : ''}"><td>${v}</td><td class="${x.rate < 0 ? 'neg' : ''}">${pct(x.rate * 100, 4)}</td><td>${x.intervalH}h</td><td>${pct(PC.annualise(x.rate, x.intervalH))}</td><td>${x.continuous ? 'continuous' : x.next ? `${fClock(x.next)}${snapAt ? "" : ` <span class="soft">${until(x.next)}</span>`}` : '–'}</td><td class="${day < 0 ? 'neg' : 'pos'}">${fsign(day)}</td><td class="${wk < 0 ? 'neg' : 'pos'}">${fsign(wk)}</td></tr>`;
  }).join('');
  $('carryTable').innerHTML = `<thead><tr><th>Venue</th><th>Rate</th><th>Every</th><th>Yearly</th><th>Next</th><th>1 day</th><th>1 week</th></tr></thead><tbody>${rows}</tbody>`;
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
  if (!ok.length) { $('posHead').textContent = readAt ? 'No venue answered.' : 'Reading…'; $('posCards').innerHTML = ''; return; }
  const st = Object.fromEntries(ok.map(v => [v, stats(data[v].d)]));
  const withAvg = ok.filter(v => st[v].a7 != null);
  const above = withAvg.filter(v => data[v].d.rate > st[v].a7).length;
  const facts = [];
  if (withAvg.length) facts.push(`Funding is above its 7-day average on ${above} of ${withAvg.length} venues.`);
  const bb = st.Bybit;
  if (bb?.oiChg != null) facts.push(`Bybit open interest is ${bb.oiChg >= 0 ? 'up' : 'down'} ${pct(Math.abs(bb.oiChg), 1)} over 24 hours.`);
  else if (st.OKX?.oiChg != null) facts.push(`OKX open interest is ${st.OKX.oiChg >= 0 ? 'up' : 'down'} ${pct(Math.abs(st.OKX.oiChg), 1)} over 24 hours.`);
  const lsv = bb?.lsNow != null ? ['Bybit', bb.lsNow] : st.OKX?.lsNow != null ? ['OKX', st.OKX.lsNow] : null;
  if (lsv) facts.push(`${lsv[0]} accounts are ${lsv[1].toFixed(2)} long for every 1 short.`);
  $('posHead').textContent = facts.join(' ') || 'Positioning by venue.';
  $('posCards').innerHTML = ok.map(v => {
    const x = data[v].d, s = st[v], d = dp(x.mark);
    const rows = [
      ['Mark', fp(x.mark, d)], ['Premium to index', s.prem != null ? `${fsign(s.prem, 1)} bp` : '–'],
      ['Funding now', `${pct(PC.annualise(x.rate, x.intervalH))} yr`], ['7-day average', s.a7 != null ? `${pct(PC.annualise(s.a7, x.intervalH))} yr` : '–'],
      ['Open interest', mUsd(x.oiUsd)], ...(s.oiChg != null ? [['OI 24h change', spct(s.oiChg, 1)]] : []),
      ...(s.lsNow != null ? [['Long/short accounts', `${s.lsNow.toFixed(2)}${s.lsPrev != null ? ` <span class="soft">(${s.lsPrev.toFixed(2)} 24h ago)</span>` : ''}`]] : [])
    ];
    return `<div class="vcard"><h3>${v}<small class="soft" style="font:12px Inter">${x.continuous ? 'funding continuous' : `every ${x.intervalH}h`}</small></h3><dl>${rows.map(([k, val]) => `<dt>${k}</dt><dd>${val}</dd>`).join('')}</dl>${spark(x.fund.map(y => y.r), true)}${x.fund.length > 1 ? `<small class="soft">Funding, last ${x.fund.length} payments</small>` : ''}</div>`;
  }).join('') + VENUES.filter(v => data[v] && !data[v].ok).map(v => `<div class="vcard soft"><h3>${v}</h3>${data[v].why}</div>`).join('');
}


// ---------- setup analysis + checklist ----------
function renderAnalysis() {
  document.querySelectorAll('#tfSeg button').forEach(x => x.setAttribute('aria-pressed', x.dataset.v === S.tf));
  const tfk = S.tf, tfn = TFS[tfk].name;
  if (!candles) { $('anaSrc').textContent = readAt ? "Candles didn't load for this symbol, so the analysis is off. The sizing below still works." : 'Reading candles…'; ['candles', 'candLeg', 'atrTable', 'volLine', 'stopZones', 'targetZones', 'checks', 'chkSum'].forEach(id => $(id).innerHTML = ''); return; }
  const p = currentPlan(), E = num($('entry').value), Sx = num($('stop').value), dir = S.side === 'long' ? 1 : -1;
  const m = markOf(), price = m?.px || candles.tf['60'].slice(-1)[0]?.c;
  const d = dp(price), f = x => fp(x, d);
  const cc = closed(candles.tf[tfk], tfk), atrs = {};
  for (const k of ['15', '60', '240', 'D']) atrs[k] = PC.atr(closed(candles.tf[k], k), 14);
  const atrV = atrs[tfk];
  $('anaSrc').textContent = `${candles.src} ${S.sym} candles, read ${fT(candles.at)}${snapAt ? ' (saved snapshot)' : ''}. ATR and swings use closed candles only.`;
  const lv = PC.levels({ price, tfName: tfn, c1: cc, c4: closed(candles.tf['240'], '240'), day: closed(candles.tf.D, 'D'), week: closed(candles.tf.W, 'W'), atrV });
  const tgt = targetOf(p);
  const an = PC.analyse({ side: S.side, entry: E || price, stop: Sx, target: tgt?.px, atrV, lv, tfName: tfn, fmt: f, when: fT });
  // ATR table
  const dist = E > 0 && Sx > 0 ? Math.abs(E - Sx) : null;
  $('atrTable').innerHTML = `<thead><tr><th>Timeframe</th><th>ATR(14)</th><th>% of price</th><th>Your stop</th></tr></thead><tbody>${['15', '60', '240', 'D'].map(k => `<tr class="${k === tfk ? 'me' : ''}"><td>${TFS[k].name}</td><td>${atrs[k] ? f(atrs[k]) : '–'}</td><td>${atrs[k] ? pct(atrs[k] / price * 100) : '–'}</td><td>${dist && atrs[k] ? (dist / atrs[k]).toFixed(2) + ' ATR' : '–'}</td></tr>`).join('')}</tbody>`;
  const dc = closed(candles.tf.D, 'D').slice(-21), rv = PC.realisedVol(dc, 365), hold = num($('hold').value) || 24;
  const mv = atrs.D ? atrs.D * Math.sqrt(hold / 24) : null;
  $('volLine').innerHTML = `${rv != null ? `Daily realised volatility over the last ${dc.length - 1} days: <b>${pct(rv, 0)}</b> a year. ` : ''}${mv ? `Over your ${hold}h hold, a typical move is about <b>±${f(mv)}</b> (${pct(mv / price * 100)}), worked out as daily ATR ${f(atrs.D)} × √(${hold} ÷ 24).` : ''}`;
  // zones
  const zoneHtml = (z, kind) => `<div class="zone"><div class="zh"><div><b>${f(z.px)}</b> <small>${esc(z.label)} · ${pct(Math.abs(z.px - (E || price)) / (E || price) * 100)} from entry${z.r != null ? ` · ${z.r.toFixed(2)}R` : ''}${kind === 'stop' && atrV ? ` · ${(Math.abs(z.px - (E || price)) / atrV).toFixed(1)} ${tfn} ATR` : ''}${kind === 'stop' ? liqNote(z.px) : ''}</small></div><button class="use" type="button" data-use="${kind}" data-px="${z.px}">Use</button></div><details><summary>How this was worked out</summary><ol>${z.why.map(w => `<li>${esc(w)}</li>`).join('')}<li>Data: ${esc(candles.src)} candles read ${esc(fT(candles.at))}.</li></ol></details></div>`;
  $('stopZones').innerHTML = an.stopZones.map(z => zoneHtml(z, 'stop')).join('') || '<p class="note">Not enough candle history for stop zones.</p>';
  $('targetZones').innerHTML = an.targetZones.map(z => zoneHtml(z, 'target')).join('') || '<p class="note">No levels found ahead of your entry in the candles read.</p>';
  drawCandles(candles.tf[tfk].slice(-80), { E, S: Sx, T: tgt?.px, L: p.errors?.length ? null : p.liq }, lv, price, d);
  renderChecks(p, { atrV, atrs, tfn, lv, an, tgt, dist, price, f, hold });
}
function liqNote(stopPx) {
  const e = num($('entry').value), lev = num($('lev').value);
  if (!(e > 0) || !(lev > 0)) return '';
  const l = PC.plan({ ...planInputs(), stop: stopPx });
  if (l.errors.length) return '';
  return l.beforeStop ? ` · <span class="neg">liquidation first at ${lev}x</span>` : ` · <span class="pos">clear of liquidation</span>`;
}
function renderChecks(p, o) {
  const out = [], { f, tfn } = o;
  const add = (st, title, detail, why) => out.push({ st, title, detail, why });
  if (p.errors?.length) { $('chkSum').textContent = 'Enter an entry and a stop to run the checklist.'; $('checks').innerHTML = ''; return; }
  const E = p.inputs.e, Sx = p.inputs.st, dist = o.dist, dir = S.side === 'long' ? 1 : -1;
  // 1 noise
  if (o.atrV) {
    const x = dist / o.atrV;
    add(x >= 1 ? 'pass' : x >= 0.5 ? 'warn' : 'fail', 'Stop outside normal noise', `Your stop is ${x.toFixed(2)} ${tfn} ATR away.`,
      [`Stop distance = |${f(E)} − ${f(Sx)}| = ${f(dist)}`, `${tfn} ATR(14) = ${f(o.atrV)}: the average ${tfn} candle range, with gaps, over the last 14 closed candles (Wilder smoothing over the full history read)`, `${f(dist)} ÷ ${f(o.atrV)} = ${x.toFixed(2)} ATR`, 'Rule: 1 ATR or more passes, 0.5 to 1 is a caution, under 0.5 fails, because a stop inside one average candle can be hit by ordinary movement.', `Switch timeframe above to see this against 15m or 4h.`]);
  }
  // 2 structure
  const sw = o.lv.filter(l => l.kind !== 'round' && (dir > 0 ? l.px < E : l.px > E)).sort((a, b) => dir > 0 ? b.px - a.px : a.px - b.px)[0];
  if (sw) {
    const beyond = dir > 0 ? Sx < sw.px : Sx > sw.px;
    add(beyond ? 'pass' : 'warn', 'Stop beyond the nearest level', beyond ? `Your stop sits past the ${sw.label.toLowerCase()} at ${f(sw.px)}.` : `The ${sw.label.toLowerCase()} at ${f(sw.px)} is between your entry and your stop.`,
      [`Nearest level ${dir > 0 ? 'below' : 'above'} entry: ${sw.label} at ${f(sw.px)}${sw.why.at ? ', from ' + fT(sw.why.at) : ''}`, `Rule for that level: ${sw.why.rule}`, `Your stop: ${f(Sx)}, which is ${beyond ? 'past' : 'inside'} it`, `Rule: a stop past a level the market already turned at passes. One inside it is a caution, since a retest of that level can take the stop before the idea is proven wrong.`]);
  }
  // 3 liquidation
  add(p.beforeStop ? 'fail' : 'pass', 'Liquidation beyond your stop', p.beforeStop ? `Liquidation at ${f(p.liq)} comes before your stop.` : `${pct(p.stopToLiqPct)} of price between your stop and liquidation at ${f(p.liq)}.`,
    [S.mode === 'cross' ? `Cross: liquidation where account equity (${fu(p.inputs.acct, 0)} USDT less fees, plus P&L) falls to maintenance margin, assuming this is your only position` : (dir > 0 ? 'Isolated, Bybit formula: (entry × size − entry × size ÷ leverage − deduction) ÷ (size × (1 − MMR))' : 'Isolated, Bybit formula: (entry × size + entry × size ÷ leverage + deduction) ÷ (size × (1 + MMR))'),
     `Inputs: entry ${f(E)}, size ${fp(p.qty, qtyDp())}, leverage ${p.inputs.lev}x, MMR ${(p.mmr * 100).toFixed(2)}%${p.ded ? ', deduction ' + fu(p.ded, 0) : ''} (${p.inputs.mmrSource === 'bybit' ? "Bybit's risk-limit tier for this size" : p.inputs.mmrSource})`, `Result: ${f(p.liq)}; stop ${f(Sx)}`, p.levAtStop && fin(p.levAtStop) ? `The two meet at about ${p.levAtStop.toFixed(1)}x.` : '', 'Rule: passes when the stop fills first.'].filter(Boolean));
  // 4 room to target
  const T = o.tgt, inWay = o.an.inWay;
  if (T) {
    const first = inWay[0];
    const st = !first ? 'pass' : first.r >= 2 ? 'pass' : first.r >= 1 ? 'warn' : 'fail';
    add(st, 'Room to your target', first ? `${first.label} at ${f(first.px)} sits at ${first.r.toFixed(2)}R, before your ${T.r.toFixed(2)}R target.` : `No level found between entry and your ${T.r.toFixed(2)}R target.`,
      [`Target ${f(T.px)}${T.custom ? ' (yours)' : ' (2R, since the target box is blank)'}`, `Levels checked: ${tfn} and 4h swing highs and lows, prior day and week high and low, round numbers`, ...inWay.slice(0, 4).map(l => `${l.label} ${f(l.px)} = ${l.r.toFixed(2)}R${l.why.at ? ' (' + fT(l.why.at) + ')' : ''}`), 'Rule: the first level in the way at 2R or more passes, 1 to 2R is a caution, under 1R fails, because price often stalls at levels where it turned before.']);
  }
  // 5 reward:risk vs your record
  if (T) {
    const be = 1 / (1 + T.r) * 100, js = PC.journalStats(J), rows = J.map(PC.tradeStats).filter(x => !x.open && fin(x.r));
    const wins = rows.filter(x => x.r > 0), losses = rows.filter(x => x.r <= 0);
    const aw = wins.length ? wins.reduce((s, x) => s + x.r, 0) / wins.length : null, al = losses.length ? losses.reduce((s, x) => s + x.r, 0) / losses.length : null;
    const why = [`Reward:risk = (target − entry) ÷ (entry − stop) = ${T.r.toFixed(2)}`, `Break-even win rate if every trade ends at the target or the stop = 1 ÷ (1 + ${T.r.toFixed(2)}) = ${be.toFixed(1)}%, before fees`];
    if (js.closed >= 5 && js.winRate != null) {
      const w = js.winRate / 100, evPlan = w * T.r - (1 - w), evHist = w * (aw ?? 0) + (1 - w) * (al ?? 0);
      why.push(`Your journal: ${js.closed} closed trades, win rate ${pct(js.winRate, 0)}, average win ${aw != null ? aw.toFixed(2) + 'R' : '–'}, average loss ${al != null ? al.toFixed(2) + 'R' : '–'}`,
        `Expected value at this target = ${w.toFixed(2)} × ${T.r.toFixed(2)} − ${(1 - w).toFixed(2)} × 1 = ${evPlan.toFixed(2)}R, about ${fu(evPlan * p.riskActual)} USDT on ${fu(p.riskActual)} risk`,
        `On your actual average win and loss instead: ${evHist.toFixed(2)}R per trade`, 'Rule: passes when your recorded win rate is above the break-even rate for this target.');
      add(js.winRate > be ? 'pass' : 'warn', 'Target against your own record', `Needs ${be.toFixed(0)}% wins; your journal shows ${pct(js.winRate, 0)}. Expected value ${fsign(evPlan, 2)}R.`, why);
    } else {
      why.push(`Your journal has ${js.closed} closed trade${js.closed === 1 ? '' : 's'}. At 5 or more, this check compares the break-even rate with your own win rate and works out expected value.`);
      add('info', 'Target against your own record', `This target needs ${be.toFixed(0)}% of trades to win to break even.`, why);
    }
  }
  // 6 funding over hold
  const fv = data.Bybit?.ok ? ['Bybit', data.Bybit.d] : VENUES.filter(v => data[v]?.ok).map(v => [v, data[v].d])[0];
  if (fv) {
    const [vn, x] = fv, cost = PC.carry(S.side, p.notional, x.rate, x.intervalH, o.hold), share = -cost / p.riskActual * 100;
    add(cost >= 0 ? 'pass' : share < 10 ? 'pass' : 'warn', 'Funding over your hold', cost >= 0 ? `You'd receive about ${fu(cost)} USDT over ${o.hold}h.` : `About ${fu(-cost)} USDT over ${o.hold}h, ${pct(share, 1)} of your risk.`,
      [`${vn} funding ${pct(x.rate * 100, 4)} every ${x.intervalH}h, read ${fT(readAt)}`, `${o.hold}h ÷ ${x.intervalH}h = ${(o.hold / x.intervalH).toFixed(2)} payments × ${fu(p.notional, 0)} notional × rate = ${fsign(cost)} USDT for a ${S.side}`, 'Assumes the rate stays where it is, which it rarely does.', 'Rule: passes when funding costs under 10% of your risk, or pays you.']);
  }
  // 7 risk size
  if (p.inputs.acct > 0) {
    const rp = p.riskActual / p.inputs.acct * 100;
    add(rp <= 2 ? 'pass' : rp <= 5 ? 'warn' : 'fail', 'Risk against account', `${pct(rp, 1)} of your account at risk to the stop.`,
      [`${fu(p.riskActual)} risk ÷ ${fu(p.inputs.acct, 0)} account = ${pct(rp, 2)}`, `Fees add about ${fu(p.lossAtStop - p.riskActual)} if stopped out`, 'Rule: up to 2% passes, 2 to 5% is a caution, above 5% fails. The 1 to 2% line is a common guideline; set your own risk above.']);
  }
  // 8 data age
  const age = (Date.now() - (candles.at || 0)) / 6e4;
  add(snapAt ? 'warn' : age < 5 ? 'pass' : 'warn', 'Data is fresh', snapAt ? `Saved snapshot from ${fT(snapAt)}, not live.` : `Candles from ${candles.src}, read ${Math.max(0, Math.round(age))} min ago.`,
    [`Prices: ${VENUES.filter(v => data[v]?.ok).join(', ') || 'none'}`, `Candles: ${candles.src}${candles.src !== 'Bybit' ? " (Bybit's candles didn't load here)" : ''}`, 'Rule: passes when read in the last 5 minutes. The page refreshes every minute while open.']);
  const n = k => out.filter(x => x.st === k).length;
  $('chkSum').textContent = `${n('pass')} pass, ${n('warn')} caution, ${n('fail')} fail${n('info') ? `, ${n('info')} for information` : ''}.`;
  const icon = { pass: '✓', warn: '!', fail: '✕', info: 'i' };
  $('checks').innerHTML = out.map(c => `<div class="chk"><div class="ic ${c.st}" aria-label="${c.st}">${icon[c.st]}</div><div><div class="ct">${esc(c.title)}</div><div class="cd">${esc(c.detail)}</div></div><details><summary>How this was worked out</summary><ol>${c.why.map(w => `<li>${esc(w)}</li>`).join('')}</ol></details></div>`).join('');
}
function drawCandles(c, mk, lv, price, d) {
  const svg = $('candles'), W = svg.clientWidth || 640, H = svg.clientHeight || 260, m = { l: 6, r: 70, t: 10, b: 18 };
  if (!c.length) { svg.innerHTML = ''; return; }
  let lo = Math.min(...c.map(x => x.l)), hi = Math.max(...c.map(x => x.h));
  for (const v of [mk.E, mk.S, mk.T]) if (v > 0) { lo = Math.min(lo, v); hi = Math.max(hi, v); }
  const pad = (hi - lo) * 0.06; lo -= pad; hi += pad;
  const Y = v => m.t + (hi - v) / (hi - lo) * (H - m.t - m.b), bw = (W - m.l - m.r) / c.length;
  let g = '';
  const lines = lv.filter(l => l.px > lo && l.px < hi).sort((a, b) => Math.abs(a.px - price) - Math.abs(b.px - price)).slice(0, 6);
  for (const l of lines) g += `<line x1="${m.l}" x2="${W - m.r}" y1="${Y(l.px)}" y2="${Y(l.px)}" stroke="var(--soft)" stroke-dasharray="2 4" opacity=".7"><title>${esc(l.label)} ${fp(l.px, d)}</title></line>`;
  c.forEach((x, k) => {
    const cx = m.l + (k + 0.5) * bw, up = x.c >= x.o, col = up ? 'var(--pos)' : 'var(--neg)';
    g += `<line x1="${cx}" x2="${cx}" y1="${Y(x.h)}" y2="${Y(x.l)}" stroke="${col}"/><rect x="${cx - bw * 0.35}" y="${Y(Math.max(x.o, x.c))}" width="${Math.max(1, bw * 0.7)}" height="${Math.max(1, Math.abs(Y(x.o) - Y(x.c)))}" fill="${col}"/>`;
  });
  const tag = [];
  const mark = (v, label, col, dash) => { if (!(v > 0)) return; const y = Y(v), inR = v >= lo && v <= hi, yy = inR ? y : (v < lo ? H - m.b : m.t);
    if (inR) g += `<line x1="${m.l}" x2="${W - m.r}" y1="${y}" y2="${y}" stroke="${col}" stroke-width="1.6" ${dash ? 'stroke-dasharray="6 4"' : ''}/>`;
    tag.push([yy, `${label}${inR ? '' : v < lo ? ' ↓' : ' ↑'} ${fp(v, d)}`, col]); };
  mark(mk.T, 'Target', 'var(--pos)'); mark(mk.E, 'Entry', 'var(--ink)'); mark(mk.S, 'Stop', 'var(--warn)'); mark(mk.L, 'Liq', 'var(--neg)', true);
  tag.sort((a, b) => a[0] - b[0]); for (let k = 1; k < tag.length; k++) if (tag[k][0] - tag[k - 1][0] < 13) tag[k][0] = tag[k - 1][0] + 13;
  for (const [y, t, col] of tag) g += `<text x="${W - m.r + 4}" y="${y + 4}" style="fill:${col};font-weight:600">${esc(t)}</text>`;
  svg.innerHTML = g;
  $('candLeg').innerHTML = `<span>Last ${c.length} ${TFS[S.tf].name} candles</span><span><i style="background:var(--soft)"></i>dotted: nearest key levels</span>`;
}

// ---------- journal ----------
let J = store.get('pc-journal-v1', []), editId = null;
const saveJ = () => store.set('pc-journal-v1', J);
const nowLocal = () => { const d = new Date(Date.now() - new Date().getTimezoneOffset() * 6e4); return d.toISOString().slice(0, 16); };
function fillForm(t) {
  $('jDate').value = t.date || nowLocal(); $('jSym').value = t.sym || S.sym; $('jSide').value = t.side || 'long';
  for (const [k, id] of [['entry', 'jEntry'], ['stop', 'jStop'], ['exit', 'jExit'], ['qty', 'jQty'], ['fees', 'jFees']]) $(id).value = t[k] ?? '';
  $('jTags').value = (t.tags || []).join(', '); $('jWhy').value = t.why || '';
}
function readForm() {
  return { date: $('jDate').value || nowLocal(), sym: $('jSym').value.trim().toUpperCase(), side: $('jSide').value,
    entry: num($('jEntry').value), stop: num($('jStop').value), exit: num($('jExit').value), qty: num($('jQty').value), fees: num($('jFees').value) ?? 0,
    tags: $('jTags').value.split(',').map(s => s.trim()).filter(Boolean), why: $('jWhy').value.trim() };
}
function renderJournal() {
  const s = PC.journalStats(J);
  $('jStats').innerHTML = [
    ['Trades', `${s.closed}`, `${s.open} open`], ['Win rate', s.winRate == null ? '–' : pct(s.winRate, 0), 'closed trades'],
    ['Average R', s.avgR == null ? '–' : fsign(s.avgR, 2) + 'R', s.bestR != null ? `best ${fsign(s.bestR, 1)}R, worst ${fsign(s.worstR, 1)}R` : ''],
    ['Total P&L', `<span class="${s.pnl >= 0 ? 'pos' : 'neg'}">${fsign(s.pnl)}</span>`, s.profitFactor == null ? 'USDT' : `profit factor ${fin(s.profitFactor) ? s.profitFactor.toFixed(2) : '∞'}`]
  ].map(([k, v, x]) => `<div class="kpi"><small>${k}</small><div class="big">${v}</div><small>${esc(x)}</small></div>`).join('');
  const closed = J.map(t => ({ t, s: PC.tradeStats(t) })).filter(x => !x.s.open).sort((a, b) => a.t.date.localeCompare(b.t.date));
  let c = 0; const cum = [0, ...closed.map(x => (c += x.s.pnl))];
  $('jCurve').innerHTML = cum.length > 2 ? spark(cum, true).replace(/^<svg[^>]*>|<\/svg>$/g, '') : '';
  $('jCurve').setAttribute('viewBox', '0 0 300 46'); $('jCurve').setAttribute('preserveAspectRatio', 'none');
  $('jCurve').style.display = cum.length > 2 ? '' : 'none';
  const list = [...J].sort((a, b) => b.date.localeCompare(a.date));
  $('jList').innerHTML = list.length ? list.map(t => {
    const r = PC.tradeStats(t);
    return `<div class="trade"><div class="t1">${esc(t.sym)} <span class="${t.side === 'long' ? 'pos' : 'neg'}">${t.side}</span> · ${esc(t.date.replace('T', ' '))}</div>
      <div class="${r.open ? 'soft' : r.pnl >= 0 ? 'pos' : 'neg'}">${r.open ? 'open' : `${fsign(r.r, 2)}R · ${fsign(r.pnl)}`}</div>
      <div class="soft">${fu(t.entry, dpN(t.entry))} → ${t.exit ? fu(t.exit, dpN(t.exit)) : '…'} · stop ${fu(t.stop, dpN(t.stop))} · ${t.qty ?? '–'}</div><div class="soft">${esc((t.tags || []).join(', '))}</div>
      ${t.why ? `<div class="why">${esc(t.why)}</div>` : ''}
      <div class="acts"><button data-e="${t.id}" type="button">${r.open ? 'Close or edit' : 'Edit'}</button><button data-d="${t.id}" type="button">Delete</button></div></div>`;
  }).join('') : '<p class="note">No trades yet. Log one here, or tap "Log this setup" on the Risk tab.</p>';
  const tags = {};
  for (const x of closed) for (const g of x.t.tags || []) (tags[g] ||= []).push(x.s);
  const tk = Object.keys(tags);
  $('jTagBox').innerHTML = tk.length ? `<h2>By tag</h2><div class="scroll"><table><thead><tr><th>Tag</th><th>Trades</th><th>Win rate</th><th>Avg R</th><th>P&amp;L</th></tr></thead><tbody>${tk.map(g => {
    const a = tags[g], w = a.filter(s => s.pnl > 0).length, rs = a.map(s => s.r).filter(fin);
    return `<tr><td>${esc(g)}</td><td>${a.length}</td><td>${pct(w / a.length * 100, 0)}</td><td>${rs.length ? fsign(avg(rs), 2) : '–'}</td><td>${fsign(a.reduce((q, s) => q + s.pnl, 0))}</td></tr>`;
  }).join('')}</tbody></table></div>` : '';
}
const dpN = x => !fin(x) ? 2 : x >= 1000 ? 1 : x >= 10 ? 2 : x >= 1 ? 4 : 6;
const CSV_COLS = ['date', 'symbol', 'side', 'entry', 'stop', 'exit', 'qty', 'fees', 'r', 'pnl', 'tags', 'reason'];
function toCSV() {
  const q = v => { const s = String(v ?? ''); return /[",\n\r]/.test(s) || /^[=+\-@]/.test(s) && isNaN(+s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
  return [CSV_COLS.join(','), ...J.map(t => { const r = PC.tradeStats(t); return [t.date, t.sym, t.side, t.entry, t.stop, t.exit ?? '', t.qty, t.fees, r.r == null ? '' : r.r.toFixed(3), r.pnl == null ? '' : r.pnl.toFixed(2), (t.tags || []).join('; '), t.why].map(q).join(','); })].join('\n');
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
  $('symIn').value = S.sym; $('risk').value = S.risk; $('account').value = S.account; $('fee').value = S.fee; $('hold').value = S.hold; $('lev').value = defaultLev(S.sym);
  $('symIn').addEventListener('change', e => setSym(e.target.value));
  $('symIn').addEventListener('keydown', e => { if (e.key === 'Enter') { e.target.blur(); setSym(e.target.value); } });
  $('quick').addEventListener('click', e => {
    const b = e.target.closest('button'); if (!b) return;
    if (b.id === 'stockBtn') { $('symIn').value = ''; $('symIn').placeholder = 'Type a stock, e.g. NVDA'; $('symIn').focus(); return; }
    setSym(b.dataset.s);
  });
  document.querySelector('.seg.long').addEventListener('click', e => { const v = e.target.dataset.v; if (v) { S.side = v; save(); renderRisk(); renderCarry(); } });
  $('modeSeg').addEventListener('click', e => { const v = e.target.dataset.v; if (v) { S.mode = v; save(); renderRisk(); } });
  $('riskUnit').onclick = () => { S.riskUnit = S.riskUnit === 'pct' ? 'usdt' : 'pct'; $('risk').value = S.riskUnit === 'pct' ? '1' : '100'; S.risk = $('risk').value; save(); renderRisk(); renderCarry(); };
  $('useMark').onclick = () => { const m = markOf(); if (m) { $('entry').value = m.px.toFixed(dp(m.px)); renderRisk(); renderCarry(); } };
  for (const id of ['entry', 'stop', 'risk', 'account', 'lev', 'fee', 'mmrOv', 'dedOv', 'target', 'hold']) $(id).addEventListener('input', () => {
    if (id === 'risk') S.risk = $('risk').value; if (id === 'account') S.account = $('account').value; if (id === 'fee') S.fee = $('fee').value; if (id === 'hold') S.hold = $('hold').value;
    if (id === 'lev' && num($('lev').value)) S.lev[S.sym] = num($('lev').value);
    save(); renderRisk(); renderCarry();
  });
  $('refresh').onclick = () => load();
  $('tfSeg').addEventListener('click', e => { const v = e.target.dataset.v; if (v) { S.tf = v; save(); renderAnalysis(); } });
  $('anaCard').addEventListener('click', e => {
    const b = e.target.closest('button[data-use]'); if (!b) return;
    const px = +b.dataset.px, dd = dp(px);
    $(b.dataset.use === 'stop' ? 'stop' : 'target').value = px.toFixed(dd);
    renderRisk(); renderCarry();
    b.textContent = 'Set'; setTimeout(() => { b.textContent = 'Use'; }, 1200);
  });
  document.querySelector('nav').addEventListener('click', e => { const t = e.target.dataset.t; if (t) showTab(t); });
  $('toJournal').onclick = () => {
    const p = currentPlan(); if (p.errors.length) return;
    editId = null; fillForm({ sym: S.sym, side: S.side, entry: p.inputs.e, stop: p.inputs.st, qty: +p.qty.toFixed(qtyDp()) });
    $('jFormTitle').textContent = 'Log a trade'; $('jCancel').hidden = true; showTab('jour'); $('jWhy').focus();
  };
  $('jSave').onclick = () => {
    const t = readForm();
    if (!t.sym || !(t.entry > 0) || !(t.stop > 0)) { alert('A trade needs a symbol, an entry and a stop.'); return; }
    if (editId) { const k = J.findIndex(x => x.id === editId); if (k >= 0) J[k] = { ...J[k], ...t }; }
    else J.push({ id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6), ...t });
    saveJ(); editId = null; fillForm({}); $('jFormTitle').textContent = 'Log a trade'; $('jCancel').hidden = true; renderJournal();
  };
  $('jCancel').onclick = () => { editId = null; fillForm({}); $('jFormTitle').textContent = 'Log a trade'; $('jCancel').hidden = true; };
  $('jList').addEventListener('click', e => {
    const b = e.target.closest('button'); if (!b) return;
    if (b.dataset.d && confirm('Delete this trade?')) { J = J.filter(x => x.id !== b.dataset.d); saveJ(); renderJournal(); }
    if (b.dataset.e) { const t = J.find(x => x.id === b.dataset.e); if (t) { editId = t.id; fillForm(t); $('jFormTitle').textContent = 'Edit trade'; $('jCancel').hidden = false; $('jExit').focus(); window.scrollTo({ top: $('jFormTitle').offsetTop - 10, behavior: 'smooth' }); } }
  });
  $('jExport').onclick = () => {
    const blob = new Blob([toCSV()], { type: 'text/csv' }), a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = `perp-journal-${new Date().toISOString().slice(0, 10)}.csv`; document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  };
  $('jImport').onchange = async e => {
    const f = e.target.files[0]; if (!f) return;
    const rows = parseCSV(await f.text()); const h = rows.shift()?.map(x => x.trim().toLowerCase()) || [];
    const ix = k => h.indexOf(k); let added = 0;
    for (const r of rows) {
      const g = k => ix(k) >= 0 ? r[ix(k)] : '';
      const t = { date: g('date'), sym: g('symbol').toUpperCase(), side: g('side') === 'short' ? 'short' : 'long', entry: num(g('entry')), stop: num(g('stop')), exit: num(g('exit')), qty: num(g('qty')), fees: num(g('fees')) ?? 0, tags: g('tags').split(/[;,]/).map(s => s.trim()).filter(Boolean), why: g('reason') };
      if (!t.sym || !(t.entry > 0) || !(t.stop > 0)) continue;
      if (J.some(x => x.date === t.date && x.sym === t.sym && x.entry === t.entry && x.side === t.side)) continue;
      J.push({ id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6), ...t }); added++;
    }
    saveJ(); renderJournal(); e.target.value = ''; alert(`Imported ${added} trade${added === 1 ? '' : 's'}.`);
  };
}
function showTab(t) {
  tab = t; store.set('pc-tab', t);
  for (const id of ['risk', 'carry', 'pos', 'jour']) $('t-' + id).hidden = id !== t;
  document.querySelectorAll('nav button').forEach(b => b.setAttribute('aria-selected', b.dataset.t === t));
  if (t === 'jour') renderJournal();
}

if (window.ResizeObserver) { const roC = new ResizeObserver(() => { if (candles) renderAnalysis(); }); roC.observe($('candles')); }
bind(); fillForm({}); showTab(tab); renderJournal(); renderAll(); load(true);
window.__pc = { data: () => data, plan: currentPlan, setSym, J: () => J };
})();
