// node test-dom.js : runs the page in jsdom with mocked exchange answers (shapes as read from each venue's API / docs).
const path = require('path');
const { JSDOM } = require(process.env.JSDOM || 'jsdom');
const fs = require('fs');
const dir = __dirname;
const now = Date.now(), H = 36e5;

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
  return url => {
    if (url.endsWith('snapshot.json')) { if (mode !== 'snapshot') throw new Error('no'); return JSON.parse(fs.readFileSync(path.join(dir, 'snapshot.json'), 'utf8')); }
    if (mode === 'snapshot') throw new Error('csp');
    if (url.includes('bybit') || url.includes('bytick')) {
      if (mode === 'nobybit') throw new Error('blocked');
      if (url.includes('/kline')) { const iv = url.match(/interval=(\w+)/)[1]; return { retCode: 0, result: { list: series(iv === 'W' ? 20 : iv === 'D' ? 60 : 200, MS[iv], url.includes('NVDA') ? 182 : 49300) } }; }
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

async function run(mode) {
  const html = fs.readFileSync(path.join(dir, 'index.html'), 'utf8').replace(/<script src="[^"]+"><\/script>/g, '');
  const dom = new JSDOM(html, { url: 'https://votilo.github.io/perp-cockpit/', runScripts: 'outside-only', pretendToBeVisual: true });
  const w = dom.window, errs = [];
  w.addEventListener('error', e => errs.push(e.message));
  const fx = fixtures(mode);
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
  const T = [], ok = (c, m) => T.push([!!c, m]), txt = id => $(id).textContent.replace(/\s+/g, ' ').trim();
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
  ok([seen['15'], seen['60']].every(z => /2 ATR, suggested first/.test(z[0])) && !seen['240'].some(x => /suggested first/.test(x)), '2 ATR leads on 15m and 1h only');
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
