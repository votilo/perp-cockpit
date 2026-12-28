// node test-dom.js : runs the page in jsdom with mocked exchange answers (shapes as read from each venue's API / docs).
const path = require('path');
const { JSDOM } = require(process.env.JSDOM || 'jsdom');
const fs = require('fs');
const dir = __dirname;
const now = Date.now(), H = 36e5; let calls = [];

function series(n, ms, start) {   // deterministic wavy random walk, newest first like the APIs
  const out = []; let p = start, s = 7;
  for (let k = n - 1; k >= 0; k--) { s = (s * 9301 + 49297) % 233280; const r = s / 233280 - 0.5; const o = p; p = p * (1 + r * 0.01 + Math.sin(k / 6) * 0.002); const h = Math.max(o, p) * 1.002, l = Math.min(o, p) * 0.998; out.push([String(now - k * ms - (now % ms)), String(o), String(h), String(l), String(p), '1', '1']); }
  return out.reverse();
}
const MS = { '15': 9e5, '60': 36e5, '240': 144e5, D: 864e5, W: 6048e5 }, OKXB = { '15m': '15', '1H': '60', '4H': '240', '1Dutc': 'D', '1Wutc': 'W' };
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
  const sat = Math.floor(now / 864e5) - (Math.floor(now / 864e5) + 5) % 7, day = n => new Date(n * 864e5).toISOString().slice(0, 10);
  const weeks = miss => ({ source: 'FRED', updated: new Date(now).toISOString(), weeks: Array.from({ length: 40 }, (_, i) => { const w = sat - 3 - 7 * (39 - i + miss); return [day(w), 6700000 + i * 10000, 850000, 2, day(w + 1)]; }) });
  // crowding: Bybit rises all year, so its last week is the highest; Binance's copy falls, and is a day behind (three days in the preview)
  const D0 = Math.floor(now / 864e5), crowd = miss => ({ source: 'Binance', updated: new Date(now).toISOString(), days: Array.from({ length: 470 }, (_, i) => [day(D0 - miss - 470 + i), (mode === 'live' ? -i : i) * 1e-6, i * 1e-6]) });
  return url => {
    calls.push(url);
    if (url.endsWith('crowding.json')) { if (mode === 'snapshot' && /^http/.test(url)) throw new Error('csp'); return crowd(mode === 'snapshot' ? 2 : 1); }
    if (url.endsWith('liquidity.json')) { if (mode === 'snapshot') { if (/^http/.test(url)) throw new Error('csp'); return weeks(1); } if (mode === 'nobybit') return weeks(2); return weeks(/^http/.test(url) ? 0 : 1); }
    if (url.endsWith('snapshot.json')) { if (mode !== 'snapshot') throw new Error('no'); return JSON.parse(fs.readFileSync(path.join(dir, 'snapshot.json'), 'utf8')); }
    if (mode === 'snapshot') throw new Error('csp');
    if (url.includes('bybit') || url.includes('bytick')) {
      if (mode === 'nobybit') throw new Error('blocked');
      if (url.includes('/kline')) { const iv = url.match(/interval=(\w+)/)[1]; return { retCode: 0, result: { list: series(iv === 'W' ? 20 : iv === 'D' ? 60 : 200, MS[iv], url.includes('NVDA') ? 182 : 49300) } }; }
      if (url.includes('/premium-index-price-kline')) { const q = new URL(url).searchParams, a = +q.get('start'), b = +q.get('end'), out = []; for (let t = b; t >= a; t -= H) out.push([String(t), '0', '0', '0', String((Math.floor(t / 864e5) - D0 + 500) * 1e-6)]); if (out.length > 1000) throw new Error('over the limit'); return { retCode: 0, result: { list: out } }; }
      const k = Object.keys(by).find(k => url.includes('/market/' + k));
      const sym = (url.match(/symbol=([A-Z0-9]+)/) || [])[1];
      const r = typeof by[k] === 'function' ? by[k](sym) : by[k];
      return { retCode: 0, retMsg: 'OK', result: r };
    }
    if (url.includes('okx.com')) {
      if (url.includes('market/candles')) { const b = url.match(/bar=(\w+)/)[1]; return { code: '0', data: series(b === '1Wutc' ? 20 : b === '1Dutc' ? 60 : 200, MS[OKXB[b]], 49300) }; }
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

const day0 = k => new Date((Math.floor(now / 864e5) - k) * 864e5).toISOString().slice(0, 10);
async function run(mode) {
  const html = fs.readFileSync(path.join(dir, 'index.html'), 'utf8').replace(/<script src="[^"]+"><\/script>/g, '');
  const dom = new JSDOM(html, { url: 'https://votilo.github.io/perp-cockpit/', runScripts: 'outside-only', pretendToBeVisual: true });
  const w = dom.window, errs = [];
  w.addEventListener('error', e => errs.push(e.message));
  calls = []; const fx = fixtures(mode);
  w.fetch = async url => { try { const body = fx(url); return { ok: true, status: 200, json: async () => JSON.parse(JSON.stringify(body)) }; } catch (e) { throw new w.TypeError('Failed to fetch'); } };
  w.ResizeObserver = class { observe() {} }; w.innerWidth = 390;
  w.alert = () => {}; w.confirm = () => true; w.scrollTo = () => {}; w.HTMLElement.prototype.scrollIntoView = () => {};
  try {
    w.eval(fs.readFileSync(path.join(dir, 'calc.js'), 'utf8'));
    w.eval(fs.readFileSync(path.join(dir, 'app.js'), 'utf8'));
  } catch (e) { errs.push(e.stack); }
  await new Promise(r => setTimeout(r, 300));
  const d = w.document, $ = id => d.getElementById(id), out = {};
  const type = (id, v) => { $(id).value = v; $(id).dispatchEvent(new w.Event('input')); };
  out.status = $('status').textContent; out.chips = $('chips').textContent;
  out.entry = $('entry').value;
  const T = [], ok = (c, m) => T.push([!!c, m]);
  // BTC opens on the loss rules; the older checks below then run with one entry and a risk in USDT, as before
  ok($('risk').value === '0.5' && $('riskUnit').textContent === '%' && !$('partSeg').hidden && d.querySelector('#partSeg [data-v=two]').getAttribute('aria-pressed') === 'true', 'BTC starts at 0.5% of the account, in two parts');
  d.querySelector('#partSeg [data-v=one]').click(); $('riskUnit').click(); ok($('risk').value === '10' && $('riskUnit').textContent === 'USDT', 'and 0.5% of 2,000 in USDT is 10');
  if (mode !== 'snapshot') { type('entry', '50000'); type('stop', '49000'); } type('risk', '100'); type('account', '2000');
  out.lev = $('lev').value;
  out.kpis = [...d.querySelectorAll('#planKpis > div')].map(k => k.textContent.replace(/\s+/g, ' ').trim());
  out.alerts = $('asWatch').textContent.trim(); out.mmrNote = $('mmrNote').textContent;
  type('stop', '47000'); out.badAlert = $('asTitle').textContent.trim();
  type('stop', '49000');
  d.querySelector('#modeSeg button[data-v=cross]').click(); out.cross = [...d.querySelectorAll('#planKpis > div')][4].textContent.replace(/\s+/g, ' ').trim();
  d.querySelector('#modeSeg button[data-v=isolated]').click();
  out.carry = [...d.querySelectorAll('#carryTable tbody tr')].map(r => r.textContent.replace(/\s+/g, ' ').trim());
  out.posHead = $('posHead').textContent; out.posCards = d.querySelectorAll('#posCards .box').length;
  out.bybitCard = d.querySelector('#posCards .box')?.textContent.replace(/\s+/g, ' ').trim();
  // journal: log setup, close it, stats, CSV
  $('toJournal').click(); type('jExit', '52000'); $('jWhy').value = 'test, with "quotes"'; $('jTags').value = 'breakout, CPI'; $('jSave').click();
  out.jStats = $('jStats').textContent.replace(/\s+/g, ' ').trim(); out.jList = $('jList').textContent.replace(/\s+/g, ' ').trim().slice(0, 140);
  out.tagTable = $('jTagBox').textContent.replace(/\s+/g, ' ').trim();
  out.stored = w.localStorage.getItem('pc-journal-v1').length > 10;
  if (mode === 'live') { // switch to a stock perp
    w.__pc.setSym('NVDA'); await new Promise(r => setTimeout(r, 300));
    out.stock = { sym: $('symIn').value, lev: $('lev').value, px: $('px').textContent.replace(/\s+/g, ' '), chips: $('chips').textContent, entry: $('entry').value };
  }
  if (mode === 'live') { type('stop', '180.6'); type('risk', '50'); }
  if (mode === 'snapshot') { type('entry', '49700'); type('stop', '49100'); type('lev', '25'); }
  out.anaSrc = $('anaSrc').textContent; out.atr = $('atrTable').textContent.replace(/\s+/g, ' ').trim();
  out.stopZones = [...d.querySelectorAll('#stopZones .zone .zh')].map(z => z.textContent.replace(/\s+/g, ' ').trim());
  out.targetZones = [...d.querySelectorAll('#targetZones .zone .zh')].map(z => z.textContent.replace(/\s+/g, ' ').trim()).slice(0, 3);
  out.zoneWhy = d.querySelector('#stopZones details ol')?.textContent.replace(/\s+/g, ' ').trim();
  out.checks = [...d.querySelectorAll('#checks .chk')].map(c => c.querySelector('.ic').textContent + ' ' + c.querySelector('.ct').textContent + ': ' + c.querySelector('.cd').textContent);
  out.chkWhy = [...d.querySelectorAll('#checks details ol')].map(o => o.textContent.replace(/\s+/g, ' ').trim().slice(0, 160)).slice(0, 3);
  out.vol = $('volLine').textContent; out.candleSvg = $('candles').innerHTML.length;
  const useBtn = d.querySelector('#stopZones button.use'); if (useBtn) { useBtn.click(); out.stopAfterUse = $('stop').value; }
  // ---- asymmetry card and checks ----
  const txt = id => $(id).textContent.replace(/\s+/g, ' ').trim();
  const chk = t => { const c = [...d.querySelectorAll('#checks .chk')].find(x => x.querySelector('.ct').dataset.t === t); return c ? { st: c.querySelector('.ic').className.replace('ic ', ''), cd: c.querySelector('.cd').textContent } : null; };
  const nvda = $('symIn').value === 'NVDAUSDT', [e0, s0, near, farT, wild] = nvda ? [182, 180, 186, 192, 260] : [49700, 49100, 50900, 51900, 90000];
  d.querySelector('[data-v=long]').click(); type('risk', '100'); type('entry', e0); type('stop', s0); type('target', ''); type('minRr', '3'); type('hold', '24');
  const start = txt('asTitle'); ok(/^It pays 3 to 1 from/.test(start), 'blank target shows where the minimum starts: ' + start);
  ok(chk('Reward to risk after costs').st === 'info', 'no target is not a pass');
  type('target', near); ok(txt('asTitle') === 'Not asymmetric after costs' && chk('Reward to risk after costs').st === 'fail', 'a 2R target before costs is under 3 after costs: ' + txt('asText'));
  { const m = txt('asScale').match(/stop hits−([\d.]+)/); ok(m && +m[1] > 98 && +m[1] < 104, 'loss shown is the risk typed plus any funding: ' + m?.[1]); }
  type('minRr', '1.5'); ok(/^Asymmetric/.test(txt('asTitle')), 'lowering the minimum changes the verdict'); type('minRr', '3');
  type('target', farT); ok(chk('Reward to risk after costs').st === 'pass', 'far enough target passes: ' + chk('Reward to risk after costs').cd); ok(chk('Levels on the way').st !== 'fail', 'levels on the way never fail a trade');
  if (!nvda) { type('stop', '49463.8'); type('target', '51000'); if (mode === 'snapshot') { ok(/costs are heavy/.test(txt('asTitle')) && chk('Costs against your stop').st === 'fail', 'costs above 20% of the risk lead the verdict: ' + txt('asText')); type('fee', '0.01'); ok(/tight stop/.test(txt('asTitle')), 'a payoff bought with a stop inside the noise is called out'); type('fee', '0.055'); } type('stop', s0); }
  // backtest changes
  ok(chk('Nearest level')?.st === 'info' && chk('Levels on the way').st === 'info', 'levels are landmarks: they neither pass nor fail');
  type('hold', ''); const seen = {};
  for (const [v, name, h] of [['15', '15m', 12], ['60', '1h', 36], ['240', '4h', 96]]) { d.querySelector(`#tfSeg [data-v="${v}"]`).click(); const zs = [...d.querySelectorAll('#stopZones .use')].map(x => x.textContent); seen[v] = zs;
    ok(txt('setLine').includes(`Hold ${h}h`) && $('hold').placeholder === `${h} (${name} chart)`, `blank hold follows the ${name} chart: ${h}h`); ok(zs.every(x => /Costs add \d+% to your risk/.test(x)), `every ${name} stop shows its cost`); }
  if (nvda || mode === 'snapshot') ok([seen['15'], seen['60']].every(z => /2 ATR, suggested first/.test(z[0])) && !seen['240'].some(x => /suggested first/.test(x)), '2 ATR leads on 15m and 1h only');
  else ok(Object.values(seen).every(z => /Just beyond the 5-day low, your rule/.test(z[0]) && !z.some(x => /suggested first/.test(x))), 'the 5-day stop leads on every chart: ' + seen['60'][0]);
  type('lev', '100'); ok(/Use \d+x or less/.test(seen['240'].join()) || /Use \d+x or less/.test(txt('stopZones')), 'a stop past liquidation says what leverage fits'); type('lev', nvda ? '10' : '25');
  type('hold', '30'); d.querySelector('#tfSeg [data-v="60"]').click(); ok(txt('setLine').includes('Hold 30h'), 'a hold you typed stays when the chart changes'); type('hold', '24');
  type('minRr', '3'); ok(/preference, not an edge/.test(txt('minNote')) && /22%/.test(txt('minNote')), 'the minimum is called a preference, with what random entries won'); type('minRr', '4'); ok(!/Random/.test(txt('minNote')), 'no backtest figure where none was measured'); type('minRr', '3');
  type('target', near); const go = d.querySelector('#asAct [data-set=target]'); go.click(); ok(chk('Reward to risk after costs').st === 'pass', 'one tap moves the target to where it pays the minimum: ' + $('target').value);
  // level picker
  d.querySelector('.aux[data-pick=stop]').click(); ok(!$('picker').hidden && !$('stopZones').hidden && $('targetZones').hidden && $('picker').contains($('candles')), 'Levels opens suggested stops with the chart');
  const z = [...d.querySelectorAll('#stopZones .use')][1]; z.click(); ok(+$('stop').value > 0 && Math.abs(+$('stop').value - +z.dataset.px) < 1 && d.querySelectorAll('#stopZones .use[aria-pressed=true]').length === 1, 'tapping a level fills the stop and marks it');
  d.querySelector('.aux[data-pick=target]').click(); ok($('stopZones').hidden && !$('targetZones').hidden, 'and targets the same way'); d.querySelector('#targetZones .use').click(); ok(/ to 1: lose /.test(txt('pickNow')), 'result updates inside the picker: ' + txt('pickNow'));
  { const b = d.querySelector('#asAct [data-pick]'); if (b) { b.click(); ok(!$('picker').hidden, 'a pick button in the answer never closes the list'); } }
  $('pickDone').click(); ok($('picker').hidden && $('chartHome').contains($('candles')), 'Done closes it and puts the chart back'); type('stop', s0);
  type('target', wild); ok(txt('asTitle') === 'Asymmetric only on paper' && chk('Reachable in your hold').st === 'fail', 'an out-of-reach target is called out');
  type('target', e0 - 1); ok(/wrong side/.test(txt('asTitle')) && $('asBody').hidden && chk('Reward to risk after costs').st === 'fail', 'target on the wrong side fails');
  type('target', farT); type('lev', '100'); ok(/won't protect you/.test(txt('asTitle')) && d.querySelector('#asAct [data-set=lev]'), 'liquidation before the stop comes first'); d.querySelector('#asAct [data-set=lev]').click(); ok(!/won't protect you/.test(txt('asTitle')), 'the offered leverage fixes it: ' + $('lev').value + 'x'); type('lev', nvda ? '10' : '25');
  ok(chk('Your risk survives a losing run').st === 'fail', '5% a trade does not survive a losing run'); type('risk', '15'); ok(chk('Your risk survives a losing run').st === 'pass', 'a smaller risk does');
  const det = d.querySelector('#oddsBody details'); det.open = true; const ck = d.querySelector('#checks details'); ck.open = true; type('risk', '16'); ok(d.querySelector('#oddsBody details').open && d.querySelector('#checks details').open, 'open explanations stay open when numbers update');
  ok([...d.querySelectorAll('#checks .chk, #stopZones .zone, #targetZones .zone')].every(x => x.querySelectorAll('details li').length >= 2), 'every check and zone explains itself');
  d.querySelector('[data-v=short]').click(); type('stop', e0 + (e0 - s0)); type('target', e0 - (farT - e0)); ok(chk('Reward to risk after costs').st === 'pass', 'short mirrors long: ' + chk('Reward to risk after costs').cd);
  $('toJournal').click(); ok(+$('jTarget').value > 0, 'logging a setup saves its target');
  ok(!$('jForm').hidden, 'log form opens'); $('jCancel').click(); ok($('jForm').hidden, 'and cancels');
  { const n = d.querySelectorAll('#jList .trade').length, del = d.querySelector('#jList [data-d]'); del.click(); ok(d.querySelectorAll('#jList .trade').length === n, 'delete asks for a second tap'); del.click(); ok(d.querySelectorAll('#jList .trade').length === n - 1, 'and then deletes'); }
  // US liquidity
  { const J = () => w.__pc.J();
    if (nvda) { ok($('d-liq').hidden, 'stock perps show no liquidity line'); w.__pc.setSym('BTC'); await new Promise(r => setTimeout(r, 300)); type('entry', 50000); type('stop', 49000); }
    d.querySelector('[data-v=long]').click(); if (!nvda) { type('entry', e0); type('stop', s0); } const side = () => txt('liqTitle');
    if (mode === 'live') { ok(/is rising, with your long/.test(side()) && /Up \$80bn in 8 weeks\. Fed figures for/.test(txt('liqSum')), 'the newer of the two copies is used: ' + side() + ' | ' + txt('liqSum')); d.querySelector('[data-v=short]').click(); ok(/against your short/.test(side()), 'and it follows the side'); d.querySelector('[data-v=long]').click(); }
    if (mode === 'snapshot') ok(/was last rising/.test(side()) && /Newer ones are due/.test(txt('liqSum')), 'one week late is said plainly: ' + side() + ' | ' + txt('liqSum'));
    if (mode === 'nobybit') { ok(/out of date/.test(side()) && !/rising|falling/.test(side() + txt('liqSum')), 'out-of-date figures give no direction: ' + side() + ' | ' + txt('liqSum')); ok(J().every(t => !t.liq), 'and are not saved with a trade'); }
    ok(/not a proven edge/.test(txt('liqBody')) && $('liqBody').querySelectorAll('.how li').length >= 5, 'the caveat and the workings open from it');
    ok(![...d.querySelectorAll('#checks .ct')].some(x => /liquidity/i.test(x.textContent)), 'it is not a check');
    if (mode !== 'nobybit') {
      const n = J().length; $('toJournal').click(); ok(/Saved with it: US liquidity rising on \w+ \d+, with this trade/.test(txt('jLiq')), 'the form says what is saved: ' + txt('jLiq')); $('jSave').click(); const t = J()[n]; ok(t.liq.dir === 'up' && t.liq.chg === 80 && /^\d{4}-/.test(t.liq.asOf), 'a trade keeps the reading and its date: ' + JSON.stringify(t.liq)); ok(/US liquidity rising on \w+ \d+, with this trade/.test(txt('jList')), 'and shows it');
      t.liq.chg = 12.3; d.querySelector(`#jList [data-e="${t.id}"]`).click(); type('jExit', '51000'); $('jSave').click(); ok(J()[n].exit === 51000 && J()[n].liq.chg === 12.3, 'closing a trade later keeps the reading it was logged with');
      ok(/closed with it, \d+ against it\. Each side needs 20/.test(txt('jLiqBox')), 'too few trades: only a count');
      let csv = ''; Object.defineProperty(w.navigator, 'clipboard', { value: { writeText: async s => { csv = s; } }, configurable: true }); $('jCopy').click(); await new Promise(r => setTimeout(r, 20)); const last = csv.trim().split('\n').pop();
      ok(/liquidity,liquidity_change_bn,liquidity_date/.test(csv) && /,rising,12\.3,\d{4}-\d\d-\d\d,/.test(last), 'CSV carries it');
      const imp = async text => { Object.defineProperty($('jImport'), 'files', { value: [{ text: async () => text }], configurable: true }); $('jImport').dispatchEvent(new w.Event('change')); await new Promise(r => setTimeout(r, 20)); };
      const all = J().length; J().splice(0, all); await imp(csv); ok(J().length === all && J()[all - 1].liq.chg === 12.3 && J()[all - 1].liq.dir === 'up', 'and brings it back');
      J().splice(0); await imp('date,symbol,side,entry,stop,exit,qty,fees,r,pnl,tags,reason,target,r_after_costs\n2026-12-01T10:00,BTCUSDT,long,100,99,102,1,0,2,2,old,"kept",103,2'); ok(J().length === 1 && !J()[0].liq && J()[0].why === 'kept' && !/US liquidity/.test(txt('jList')) && txt('jLiqBox') === '', 'an older export and trades without a reading still work');
      d.querySelector('#jList [data-e]').click(); ok(/No liquidity reading/.test(txt('jLiq')), 'an old trade is not given one afterwards'); $('jCancel').click();
      const mkL = (dir, k) => Array.from({ length: 22 }, (_, i) => ({ id: dir + i, date: '2026-12-01T10:00', sym: 'BTCUSDT', side: 'long', entry: 100, stop: 99, exit: i % 3 ? 99 : 100 + k, qty: 1, fees: 0, tags: [], why: '', liq: { dir, chg: 1, asOf: '2026-11-25' } })); J().push(...mkL('up', 4), ...mkL('down', 1)); d.querySelector('nav [data-t=jour]').click();
      ok(/Withit2236%/.test(txt('jLiqBox').replace(/ /g, '')) && /better on average/.test(txt('jLiqBox')) && /luck/.test(txt('jLiqBox')), 'with 20 each side the comparison appears: ' + txt('jLiqBox').slice(0, 150));
    } type('risk', '16'); }
  // crowding
  { const J = () => w.__pc.J(), wait = () => new Promise(r => setTimeout(r, 60)), side = v => d.querySelector(`[data-v=${v}]`).click(), prem = () => calls.filter(u => u.includes('premium-index-price-kline')), L = () => txt('crowdTitle') + ' | ' + txt('crowdSum');
    J().splice(0); if (nvda) { w.__pc.setSym('NVDA'); await wait(); ok($('d-crowd').hidden, 'stock perps show no crowding line'); type('entry', 182); type('stop', 180); $('toJournal').click(); ok(txt('jCrowd') === '', 'nor in the form'); $('jSave').click(); ok(J().length === 1 && !('cr' in JSON.parse(w.localStorage.getItem('pc-journal-v1'))[0]), 'and nothing is saved with one'); J().splice(0); w.__pc.setSym('SOL'); await wait(); ok($('d-crowd').hidden, 'nor do other coins'); w.__pc.setSym('BTC'); await wait(); }
    type('entry', 50000); type('stop', 49000); type('target', 54000); side('long'); const verdict = txt('asTitle'), checks = d.querySelectorAll('#checks .chk').length;
    ok(!$('d-crowd').hidden && ![...d.querySelectorAll('#checks .ct')].some(x => /crowd/i.test(x.textContent)) && !/crowd/i.test(verdict + txt('asWatch')), 'BTC shows it, outside the verdict and the checks');
    if (mode === 'live') {
      ok(prem().filter(u => u.includes('BTC')).length === 10 && prem().length === 10, 'a year of hourly history takes 10 calls, once: ' + prem().length); ok(/^Your long is crowded \| BTC premium is higher than 99% of the past year\. Bybit, to \w+ \d+\. Binance says not crowded\.$/.test(L()), 'Bybit first, and it says when Binance disagrees: ' + L());
      side('short'); ok(/^Your short is not crowded/.test(L()) && /Binance says crowded/.test(L()), 'it follows the side: ' + L()); side('long');
      ok($('crowdBody').querySelectorAll('tbody tr').length === 2, 'both exchanges in the details'); $('refresh').click(); await wait(); ok(prem().length === 10, 'days already read are not read again');
      w.__pc.setSym('ETH'); await wait(); ok(prem().length === 20 && /^Your long is crowded \| ETH/.test(L()) && !/says/.test(L()), 'ETH has its own: ' + L()); w.__pc.setSym('BTC'); await wait(); type('entry', 50000); type('stop', 49000); type('target', 54000); }
    if (mode === 'nobybit') { ok(/^Your long is crowded \| .* Binance, to/.test(L()) && /a day behind/.test(txt('crowdBody')) && /history didn't load/.test(txt('crowdBody')), "Binance's copy stands in, and says it is a day behind: " + L()); ok(new Set(prem().map(u => new URL(u).search)).size === 1, 'the rest of the year is not asked for when Bybit is silent'); }
    if (mode === 'snapshot') { ok(/out of date/.test(L()) && !/is crowded|not crowded/.test(L()), 'old figures give no reading: ' + L()); $('toJournal').click(); ok(/No crowding reading/.test(txt('jCrowd')), 'the form says so'); $('jSave').click(); ok(J().length === 1 && !J()[0].cr && !/premium at/.test(txt('jList')) && txt('jCrowdBox') === '', 'and nothing is saved'); }
    else {
      ok(/not a proven edge/.test(txt('crowdBody')) && $('crowdBody').querySelectorAll('.how li').length >= 6, 'the caveat and the workings open from it');
      $('toJournal').click(); ok(/^Saved with it: Crowded, premium at 100 of 100 on (Bybit|Binance) to \w+ \d+\.$/.test(txt('jCrowd')), 'the form says what is saved: ' + txt('jCrowd')); $('jSide').value = 'short'; $('jSide').dispatchEvent(new w.Event('input')); ok(/Not crowded/.test(txt('jCrowd')), 'and follows the side there'); $('jSide').value = 'long';
      $('jSave').click(); const t = J()[0]; ok(t.cr.rank === 1 && t.cr.src === (mode === 'live' ? 'Bybit' : 'Binance') && t.cr.asOf === day0(mode === 'live' ? 1 : 2) && (mode === 'live' ? t.cr.other.src === 'Binance' && t.cr.other.rank < 0.01 : !t.cr.other), 'a trade keeps rank, exchange and date: ' + JSON.stringify(t.cr)); ok(/Crowded, premium at 100 of 100/.test(txt('jList')), 'and shows it');
      t.cr.rank = 0.7; d.querySelector(`#jList [data-e="${t.id}"]`).click(); type('jExit', '51000'); $('jSave').click(); ok(J()[0].exit === 51000 && J()[0].cr.rank === 0.7, 'closing a trade later keeps the reading it was logged with'); ok(/1 closed crowded, 0 not crowded\. Each side needs 20/.test(txt('jCrowdBox')), 'too few trades: only a count');
      let csv = ''; Object.defineProperty(w.navigator, 'clipboard', { value: { writeText: async s => { csv = s; } }, configurable: true }); $('jCopy').click(); await wait(); const keep = JSON.stringify(J()[0].cr);
      const imp = async text => { Object.defineProperty($('jImport'), 'files', { value: [{ text: async () => text }], configurable: true }); $('jImport').dispatchEvent(new w.Event('change')); await wait(); };
      J().splice(0); await imp(csv); ok(J().length === 1 && JSON.stringify(J()[0].cr) === keep, 'CSV carries it out and back: ' + csv.trim().split('\n').pop().split(',').slice(-6).join());
      J().splice(0); await imp('date,symbol,side,entry,stop,exit,qty,fees,r,pnl,tags,reason,target,r_after_costs,liquidity,liquidity_change_bn,liquidity_date\n2026-12-01T10:00,BTCUSDT,long,100,99,102,1,0,2,2,old,"kept",103,2,rising,10,2026-11-25'); ok(J().length === 1 && !J()[0].cr && J()[0].liq.dir === 'up' && !/premium at/.test(txt('jList')) && txt('jCrowdBox') === '', 'trades and exports from before still work, with no crowding');
      d.querySelector('#jList [data-e]').click(); ok(/No crowding reading/.test(txt('jCrowd')), 'an old trade is not given one afterwards'); $('jCancel').click();
      const mk = (rank, k) => Array.from({ length: 22 }, (_, i) => ({ id: 'c' + rank + i, date: '2026-12-01T10:00', sym: 'BTCUSDT', side: 'long', entry: 100, stop: 99, exit: i % 3 ? 99 : 100 + k, qty: 1, fees: 0, tags: [], why: '', cr: { rank, src: 'Bybit', asOf: '2026-11-30' } })); J().push(...mk(0.9, 1), ...mk(0.4, 4)); d.querySelector('nav [data-t=jour]').click();
      ok(/Crowded2236%/.test(txt('jCrowdBox').replace(/ /g, '')) && /Crowded trades did [\d.]+R worse on average/.test(txt('jCrowdBox')) && /luck/.test(txt('jCrowdBox')), 'with 20 each side the comparison appears: ' + txt('jCrowdBox').slice(0, 170));
    } type('risk', '16'); }
  // loss rules
  if (mode !== 'snapshot') { const step = mode === 'live', J = () => w.__pc.J(), wait = () => new Promise(r => setTimeout(r, 60)), side = v => d.querySelector(`.seg.long [data-v=${v}]`).click(), rule = t => chk('Rule: ' + t), rows = () => [...d.querySelectorAll('#asParts tbody tr')].map(r => [...r.children].map(c => c.textContent)), iso = h => { const x = new Date(Date.now() - h * H); return new Date(x - x.getTimezoneOffset() * 6e4).toISOString().slice(0, 16); };
    J().splice(0); type('account', '10000'); d.querySelector('#tfSeg [data-v="60"]').click(); type('hold', ''); type('minRr', '3');
    if (mode === 'live') { w.__pc.setSym('NVDA'); await wait(); ok($('d-rules').hidden && $('partSeg').hidden && $('asParts').hidden && $('riskUnit').textContent === 'USDT', 'stock perps get none of it and keep their own risk setting'); type('entry', 182); type('stop', 180); ok(![...d.querySelectorAll('#checks .ct')].some(x => /^Rule/.test(x.dataset.t)), 'nor the rule checks'); w.__pc.setSym('BTC'); await wait(); }
    d.querySelector('#partSeg [data-v=two]').click(); if ($('riskUnit').textContent !== '%') $('riskUnit').click(); side('long'); type('target', ''); type('stop', ''); type('entry', 50000); type('lev', '25');
    const use = d.querySelector('#asAct [data-set=stop]'); ok(/^Use 5-day stop/.test(use.textContent), 'no stop yet: one tap uses the 5-day stop: ' + use.textContent); use.click(); ok(+$('stop').value === +use.dataset.v && rule('stop').st === 'pass', 'and it keeps the rule');
    type('stop', '47500'); ok(/won't protect you/.test(txt('asTitle')) && /Use 9x leverage/.test(txt('asAct')) && rule('leverage').st === 'fail', '25x on a 5% stop: liquidated first, one tap to 9x: ' + rule('leverage').cd); d.querySelector('#asAct [data-set=lev]').click();
    ok($('lev').value === '9' && rule('leverage').st === 'pass' && /Highest leverage9x15x until you add/.test(txt('asFacts')), 'at 9x it holds'); const R = rows(); ok(/^52,500/.test(R[0][2]) && +R[4][1] <= 15 && +R[4][2] <= 35 && (step ? R[2][1] === '250' && R[2][2] === '315' : R[2][1] === '294' && R[2][2] === '364' && R[4][1] === '15.00' && R[4][2] === '35.00'), 'the 10,000 example, 15 now and 35 on the add, rounded down to the size step when known: ' + JSON.stringify(R)); ok((step ? /you lose 43\.10 USDT in all/ : /you lose 50\.00 USDT in all/).test(txt('asParts')), 'never more than 50 in all: ' + txt('asParts').slice(-120));
    type('lev', '15'); ok(rule('leverage').st === 'fail' && /Once you add, liquidation at [\d,.]+ comes before your stop/.test(rule('leverage').cd) && /Leverage is too high/.test(txt('asWatch')), '15x is fine for the first part, not after the add: ' + rule('leverage').cd); d.querySelector('#asWatch [data-set=lev]').click(); ok($('lev').value === '9', 'the fix sets 9x'); d.querySelector('#partSeg [data-v=one]').click(); type('lev', '15'); ok(rule('leverage').st === 'pass' && $('asParts').hidden, 'all at once, 15x is the limit'); d.querySelector('#partSeg [data-v=two]').click(); type('lev', '9');
    type('stop', '49500'); ok(rule('stop').st === 'warn' && /inside the 5-day range/.test($('checks').textContent), 'a stop inside the range is a caution: ' + rule('stop').cd); type('stop', '47500');
    type('risk', '1'); ok(rule('size').st === 'fail' && /Too much risk on this coin/.test(txt('asWatch')) && /broken|Too much risk/.test(txt('rulesSum')), '1% on one coin breaks the rule: ' + rule('size').cd); const fx2 = d.querySelector('#asWatch [data-set=risk]'); fx2.click(); ok($('risk').value === '0.5' && rule('size').st === 'pass' && rule('BTC and ETH together').st === 'pass', 'one tap puts it back to 0.5%');
    J().push({ id: 'e1', date: iso(30), sym: 'ETHUSDT', side: 'long', entry: 2000, stop: 1900, qty: 0.8, fees: 0, tags: [], why: '' }); type('risk', '0.5'); ok(rule('size').st === 'pass' && rule('BTC and ETH together').st === 'fail' && /across BTC and ETH/.test($('checks').textContent), 'an open ETH trade counts towards the 1%: ' + rule('BTC and ETH together').cd); J()[0].exit = 2100; type('risk', '0.5'); ok(rule('BTC and ETH together').st === 'pass', 'and stops counting once closed'); J()[0].exit = null; J()[0].stop = 2000; type('risk', '0.5'); ok(/0\.5\d?% of your account across both/.test(rule('BTC and ETH together').cd) || rule('BTC and ETH together').st === 'pass', 'a stop at entry risks only fees'); J().splice(0);
    ok(!/target is far/.test($('checks').textContent) && /only a marker/.test(txt('asText')), 'no target set: profit-taking is left to you'); ok(d.querySelectorAll('#rulesBody .chk').length === 5 && (txt('rulesBody').match(/Sensible, not proven better/g) || []).length === 3 && /Promising, not proven/.test(txt('rulesBody')) && /Proven in the test/.test(txt('rulesBody')), 'five rules, each marked for how well it is backed');
    if (step) { type('account', '500'); ok(txt('asTitle') === 'Too small to split' && d.querySelector('#asAct [data-parts=one]'), 'a risk too small to split says so'); d.querySelector('#asAct [data-parts=one]').click(); ok(txt('asTitle') !== 'Too small to split', 'and one tap enters all at once'); d.querySelector('#partSeg [data-v=two]').click(); type('account', '10000'); type('risk', '0.5'); }
    // logging in two parts
    $('toJournal').click(); ok(/^Still to add: 0\.00\d+ at 52,500(\.0)?, with the same stop\.$/.test(txt('jAdd')), 'the form says what is still to add: ' + txt('jAdd')); const q1 = +$('jQty').value; $('jSave').click(); let t = J()[0]; ok(t.add.px === 52500 && t.add.qty > 0 && t.qty === q1 && JSON.parse(w.localStorage.getItem('pc-journal-v1'))[0].add.px === 52500, 'the first part is logged with the add: ' + JSON.stringify([t.qty, t.add]));
    ok(/Still to add/.test(txt('jList')) && /no reason to cut it|Don't cut it just because it's red/.test(txt('jList')) && /under an hour/.test(txt('jList')), 'the open trade shows the add and the 12-hour rule'); t.date = iso(11.5); d.querySelector('nav [data-t=jour]').click(); ok(/open 11h/.test(txt('jList')), 'still there at 11 hours'); t.date = iso(12.1); d.querySelector('nav [data-t=jour]').click(); ok(!/no reason to cut|Don't cut/.test(txt('jList')) && /Still to add/.test(txt('jList')), 'gone after 12');
    let csv = ''; Object.defineProperty(w.navigator, 'clipboard', { value: { writeText: async x => { csv = x; } }, configurable: true }); $('jCopy').click(); await wait(); const kept = JSON.stringify(t.add); J().splice(0); Object.defineProperty($('jImport'), 'files', { value: [{ text: async () => csv }], configurable: true }); $('jImport').dispatchEvent(new w.Event('change')); await wait(); t = J()[0]; ok(JSON.stringify(t.add) === kept, 'CSV carries the add');
    d.querySelector('#jList [data-e]').click(); type('jStop', '47000'); ok(/at 53,000/.test(txt('jAdd')), 'a changed stop moves the add: ' + txt('jAdd')); $('jSave').click(); ok(/further away than before/.test(txt('jMsg')) && J()[0].add.px === 53000, 'and widening the stop is called out'); d.querySelector('#jList [data-e]').click(); type('jStop', '47500'); $('jSave').click(); ok(txt('jMsg') === 'Trade saved.' && J()[0].add.px === 52500, 'tightening it is not');
    const b = J()[0], tot = b.qty + b.add.qty, avgE = (b.qty * 50000 + b.add.qty * 52500) / tot; d.querySelector('#jList [data-a]').click(); ok(!b.add && Math.abs(b.entry - avgE) < 0.01 && Math.abs(b.qty - tot) < 1e-9 && !d.querySelector('#jList [data-a]') && !/Still to add/.test(txt('jList')), 'marking the add done blends the entry: ' + txt('jMsg')); d.querySelector('#jList [data-e]').click(); type('jExit', '55000'); $('jSave').click(); ok(J()[0].exit === 55000 && !('add' in JSON.parse(w.localStorage.getItem('pc-journal-v1'))[0]), 'and it closes as usual');
    J().splice(0); J().push({ id: 'old', date: iso(3), sym: 'BTCUSDT', side: 'short', entry: 50000, stop: 51000, qty: 0.01, fees: 0, tags: [], why: 'from before' }, { id: 'nv', date: iso(3), sym: 'NVDAUSDT', side: 'long', entry: 182, stop: 180, qty: 1, fees: 0, tags: [], why: '' }); d.querySelector('nav [data-t=jour]').click(); ok((txt('jList').match(/first 12 hours/g) || []).length === 1 && !/Still to add/.test(txt('jList')) && /from before/.test(txt('jList')), 'trades saved before still show, with the 12-hour rule on BTC only'); J().splice(0);
    // short
    d.querySelector('nav [data-t=risk]').click(); side('short'); type('entry', 50000); type('stop', 52500); type('lev', '10'); { const r = rows(); ok(/^47,500/.test(r[0][2]) && /^Now/.test(txt('asParts').replace(/^.*?parts/, '').trim()) && rule('leverage'), 'a short adds lower: ' + r[0].join(' ') + ' | ' + rule('leverage').cd); } side('long'); type('risk', '0.5'); }
  type('stop', ''); ok(/Add a stop/.test(txt('asTitle')) && $('asBody').hidden, 'no stop: prompt only');
  ok(!/NaN|undefined|Infinity|null/.test(d.body.textContent), 'no broken numbers on the page'); ok(!errs.length, 'no script errors ' + errs.join());
  out.tests = T;
  out.errs = errs;
  w.close();
  return out;
}

(async () => {
  let bad = 0;
  for (const m of (process.argv[2] ? process.argv[2].split(',') : ['live', 'nobybit', 'snapshot'])) { console.log('=== mode', m); const o = await run(m); for (const [c, t] of o.tests) { if (!c) bad++; console.log(c ? 'ok  ' : 'FAIL', t); } if (process.env.VERBOSE) console.log(JSON.stringify(m === 'live' ? o : m === 'snapshot' ? {status:o.status, chips:o.chips, kpis:o.kpis, anaSrc:o.anaSrc, atr:o.atr, vol:o.vol, stopZones:o.stopZones, targetZones:o.targetZones, checks:o.checks, chkWhy:o.chkWhy, posHead:o.posHead, carry:o.carry, errs:o.errs} : {status:o.status, liq:o.kpis?.[3], anaSrc:o.anaSrc, checks:o.checks, errs:o.errs}, null, 1)); }
  console.log(bad ? `\n${bad} FAILED` : '\nAll page checks passed'); process.exit(bad ? 1 : 0);
})();
