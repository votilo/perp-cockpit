// node test-dom.js : runs the page in jsdom with mocked exchange answers (shapes as read from each venue's API / docs).
const path = require('path');
const { JSDOM } = require(process.env.JSDOM || 'jsdom');
const fs = require('fs');
const dir = __dirname;
const now = Date.now(), H = 36e5;

function fixtures(mode) {
  const by = {
    'instruments-info': { list: [
      { symbol: 'BTCUSDT', baseCoin: 'BTC', quoteCoin: 'USDT', contractType: 'LinearPerpetual', status: 'Trading', fundingInterval: 480, lotSizeFilter: { qtyStep: '0.001', minOrderQty: '0.001' }, priceFilter: { tickSize: '0.10' }, leverageFilter: { maxLeverage: '100.00' }, marketRegion: '', underlyingTicker: '' },
      { symbol: 'ETHUSDT', baseCoin: 'ETH', quoteCoin: 'USDT', contractType: 'LinearPerpetual', status: 'Trading', fundingInterval: 480, lotSizeFilter: { qtyStep: '0.01', minOrderQty: '0.01' }, priceFilter: { tickSize: '0.01' }, leverageFilter: { maxLeverage: '100.00' } },
      { symbol: 'NVDAUSDT', baseCoin: 'NVDA', quoteCoin: 'USDT', contractType: 'LinearPerpetual', status: 'Trading', fundingInterval: 240, lotSizeFilter: { qtyStep: '0.01', minOrderQty: '0.01' }, priceFilter: { tickSize: '0.01' }, leverageFilter: { maxLeverage: '20.00' }, marketRegion: 'US', underlyingTicker: 'NVDA', fullName: 'NVIDIA Corporation' }
    ], nextPageCursor: '' },
    tickers: s => ({ list: [s === 'NVDAUSDT'
      ? { symbol: s, lastPrice: '182.40', indexPrice: '182.30', markPrice: '182.35', price24hPcnt: '0.012', openInterestValue: '35000000', fundingRate: '0.00005', nextFundingTime: String(now + 2 * H), fundingIntervalHour: '4' }
      : { symbol: s, lastPrice: '49330.0', indexPrice: '49332.4', markPrice: '49338.3', price24hPcnt: '0.0459', openInterestValue: '5400000000', fundingRate: '0.0001', nextFundingTime: String(now + 3 * H), fundingIntervalHour: '8' }] }),
    'funding/history': { list: Array.from({ length: 22 }, (_, k) => ({ symbol: 'BTCUSDT', fundingRate: String(0.00005 + k * 0.000002), fundingRateTimestamp: String(now - k * 8 * H) })) },
    'open-interest': { list: Array.from({ length: 25 }, (_, k) => ({ openInterest: String(110000 - k * 200), timestamp: String(now - k * H) })) },
    'account-ratio': { list: Array.from({ length: 25 }, (_, k) => ({ symbol: 'BTCUSDT', buyRatio: String(0.6 - k * 0.002), sellRatio: String(0.4 + k * 0.002), timestamp: String(now - k * H) })) },
    'risk-limit': { list: [
      { id: 1, symbol: 'BTCUSDT', riskLimitValue: '2000000', maintenanceMargin: '0.005', initialMargin: '0.01', isLowestRisk: 1, maxLeverage: '100.00', mmDeduction: '0' },
      { id: 2, symbol: 'BTCUSDT', riskLimitValue: '2600000', maintenanceMargin: '0.0056', initialMargin: '0.0122', isLowestRisk: 0, maxLeverage: '82.00', mmDeduction: '1200' }] }
  };
  return url => {
    if (url.includes('bybit') || url.includes('bytick')) {
      if (mode === 'nobybit') throw new Error('blocked');
      const k = Object.keys(by).find(k => url.includes('/market/' + k));
      const sym = (url.match(/symbol=([A-Z0-9]+)/) || [])[1];
      const r = typeof by[k] === 'function' ? by[k](sym) : by[k];
      return { retCode: 0, retMsg: 'OK', result: r };
    }
    if (url.includes('okx.com')) {
      if (url.includes('public/funding-rate?')) return { code: '0', data: [{ instId: 'BTC-USDT-SWAP', fundingRate: '0.000021', fundingTime: String(now + 3 * H), nextFundingTime: String(now + 11 * H) }] };
      if (url.includes('mark-price')) return { code: '0', data: [{ markPx: '49340.1' }] };
      if (url.includes('index-tickers')) return { code: '0', data: [{ idxPx: '49335.0', ts: String(now) }] };
      if (url.includes('funding-rate-history')) return { code: '0', data: Array.from({ length: 21 }, (_, k) => ({ fundingRate: '0.00003', realizedRate: '0.00003', fundingTime: String(now - k * 8 * H) })) };
      if (url.includes('open-interest-history')) return { code: '0', data: Array.from({ length: 25 }, (_, k) => [String(now - k * H), '1', '1', String(1.65e9 - k * 1e6)]) };
      if (url.includes('long-short')) return { code: '0', data: Array.from({ length: 25 }, (_, k) => [String(now - k * H), String(1.37 + k * 0.003)]) };
    }
    if (url.includes('bitget.com')) {
      if (url.includes('/ticker?')) return { code: '00000', data: [{ symbol: 'BTCUSDT', markPrice: '49324.9', indexPrice: '49350.17', fundingRate: '-0.000011', holdingAmount: '39251.04' }] };
      if (url.includes('current-fund-rate')) return { code: '00000', data: [{ fundingRate: '-0.000011', fundingRateInterval: '8', nextUpdate: String(now + 3 * H) }] };
      if (url.includes('history-fund-rate')) return { code: '00000', data: Array.from({ length: 21 }, (_, k) => ({ fundingRate: '0.00007', fundingTime: String(now - k * 8 * H) })) };
    }
    if (url.includes('deribit.com')) {
      if (url.includes('/ticker?')) return { result: { mark_price: 49338.33, index_price: 49332.41, open_interest: 700700590, funding_8h: 2.81e-6 } };
      if (url.includes('funding_rate_history')) return { result: Array.from({ length: 168 }, (_, k) => ({ timestamp: now - (167 - k) * H, interest_8h: 1e-5 })) };
    }
    throw new Error('blocked ' + url);   // Binance etc.
  };
}

async function run(mode) {
  const html = fs.readFileSync(path.join(dir, 'index.html'), 'utf8').replace(/<script src="[^"]+"><\/script>/g, '');
  const dom = new JSDOM(html, { url: 'https://votilo.github.io/perp-cockpit/', runScripts: 'outside-only', pretendToBeVisual: true });
  const w = dom.window, errs = [];
  w.addEventListener('error', e => errs.push(e.message));
  const fx = fixtures(mode);
  w.fetch = async url => { try { const body = fx(url); return { ok: true, status: 200, json: async () => JSON.parse(JSON.stringify(body)) }; } catch (e) { throw new w.TypeError('Failed to fetch'); } };
  w.ResizeObserver = class { observe() {} };
  w.alert = () => {}; w.confirm = () => true; w.scrollTo = () => {};
  try {
    w.eval(fs.readFileSync(path.join(dir, 'calc.js'), 'utf8'));
    w.eval(fs.readFileSync(path.join(dir, 'app.js'), 'utf8'));
  } catch (e) { errs.push(e.stack); }
  await new Promise(r => setTimeout(r, 300));
  const d = w.document, $ = id => d.getElementById(id), out = {};
  const type = (id, v) => { $(id).value = v; $(id).dispatchEvent(new w.Event('input')); };
  out.status = $('status').textContent; out.chips = $('chips').textContent;
  out.entry = $('entry').value;
  type('entry', '50000'); type('stop', '49000'); type('risk', '100'); type('account', '2000');
  out.lev = $('lev').value;
  out.kpis = [...d.querySelectorAll('#planKpis .kpi')].map(k => k.textContent.replace(/\s+/g, ' ').trim());
  out.alerts = $('planAlerts').textContent.trim(); out.mmrNote = $('mmrNote').textContent;
  type('stop', '47000'); out.badAlert = $('planAlerts').textContent.trim();
  type('stop', '49000');
  d.querySelector('#modeSeg button[data-v=cross]').click(); out.cross = [...d.querySelectorAll('#planKpis .kpi')][3].textContent.replace(/\s+/g, ' ').trim();
  d.querySelector('#modeSeg button[data-v=isolated]').click();
  out.carry = [...d.querySelectorAll('#carryTable tbody tr')].map(r => r.textContent.replace(/\s+/g, ' ').trim());
  out.posHead = $('posHead').textContent; out.posCards = d.querySelectorAll('#posCards .vcard').length;
  out.bybitCard = d.querySelector('#posCards .vcard')?.textContent.replace(/\s+/g, ' ').trim();
  // journal: log setup, close it, stats, CSV
  $('toJournal').click(); type('jExit', '52000'); $('jWhy').value = 'test, with "quotes"'; $('jTags').value = 'breakout, CPI'; $('jSave').click();
  out.jStats = $('jStats').textContent.replace(/\s+/g, ' ').trim(); out.jList = $('jList').textContent.replace(/\s+/g, ' ').trim().slice(0, 140);
  out.tagTable = $('jTagBox').textContent.replace(/\s+/g, ' ').trim();
  out.stored = w.localStorage.getItem('pc-journal-v1').length > 10;
  if (mode !== 'nobybit') { // switch to a stock perp
    w.__pc.setSym('NVDA'); await new Promise(r => setTimeout(r, 300));
    out.stock = { sym: $('symIn').value, lev: $('lev').value, px: $('px').textContent.replace(/\s+/g, ' '), chips: $('chips').textContent, entry: $('entry').value };
  }
  out.errs = errs;
  w.close();
  return out;
}

(async () => {
  for (const m of ['live', 'nobybit']) { console.log('=== mode', m); const o = await run(m); console.log(JSON.stringify({status:o.status, liq:o.kpis[3], bad:o.badAlert, stock:o.stock, errs:o.errs}, null, 1)); }
  process.exit(0);
})();
