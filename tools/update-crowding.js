// Writes crowding.json: Binance's hourly premium index for the BTC and ETH perps, averaged by UTC day, from its public archive (no key).
// node tools/update-crowding.js   reads only the days not saved yet, checks each file against Binance's checksum
// One row a day: [date, BTC average premium, ETH average premium], as fractions. null = Binance has no full day there. Nothing is estimated.
const fs = require('fs'), path = require('path'), zlib = require('zlib'), crypto = require('crypto');
const OUT = path.join(__dirname, '..', 'crowding.json'), DAY = 864e5, KEEP = 470, SYMS = ['BTCUSDT', 'ETHUSDT'];
const HOSTS = ['https://data.binance.vision', 'https://s3-ap-northeast-1.amazonaws.com/data.binance.vision'];   // the same files; the second is the store behind the first
const iso = t => new Date(t).toISOString().slice(0, 10), ms = d => Date.parse(d + 'T00:00:00Z');

function unzip(b) {                                 // the first file in a zip, read from its central directory
  let e = b.length - 22; while (e >= 0 && b.readUInt32LE(e) !== 0x06054b50) e--; if (e < 0) throw new Error('not a zip file');
  const c = b.readUInt32LE(e + 16); if (b.readUInt32LE(c) !== 0x02014b50) throw new Error('damaged zip file');
  const how = b.readUInt16LE(c + 10), size = b.readUInt32LE(c + 20), h = b.readUInt32LE(c + 42), at = h + 30 + b.readUInt16LE(h + 26) + b.readUInt16LE(h + 28), raw = b.subarray(at, at + size);
  return (how === 8 ? zlib.inflateRawSync(raw) : raw).toString('utf8');
}
function dayMean(csv, date) {                       // average of the hourly closes; at least 20 of the 24 hours, all on that day
  const v = new Map();
  for (const l of csv.trim().split(/\r?\n/)) { const r = l.split(','); if (!/^\d{13,16}$/.test(r[0])) continue; const t = r[0].length > 13 ? Math.floor(r[0] / 1000) : +r[0], c = +r[4];
    if (iso(t) !== date) throw new Error(`${date}: a row from ${iso(t)}`); if (r[4] === '' || !isFinite(c) || Math.abs(c) >= 0.05) throw new Error(`${date}: premium out of range: ${r[4]}`); v.set(t, c); }
  return v.size >= 20 ? +([...v.values()].reduce((a, x) => a + x, 0) / v.size).toFixed(10) : null;
}
async function get(p) {                             // null when Binance doesn't have the file (yet)
  let err;
  for (let k = 0; k < 4; k++) for (const h of HOSTS) {
    try { const r = await fetch(`${h}/${p}`, { signal: AbortSignal.timeout(30000) }); if (r.status === 404) return null; if (!r.ok) throw new Error('HTTP ' + r.status); return Buffer.from(await r.arrayBuffer()); }
    catch (e) { err = e; await new Promise(z => setTimeout(z, 500 * (k + 1))); }
  }
  throw new Error(`${p}: ${err.message}`);
}
async function readDay(sym, d) {
  const p = `data/futures/um/daily/premiumIndexKlines/${sym}/1h/${sym}-1h-${d}.zip`, z = await get(p); if (!z) return undefined;
  const c = await get(p + '.CHECKSUM'); if (!c) return undefined;
  if (crypto.createHash('sha256').update(z).digest('hex') !== c.toString().trim().split(/\s+/)[0]) throw new Error(`${sym} ${d}: checksum differs`);
  return dayMean(unzip(z), d);
}
function check(days) {
  if (days.length < 380) throw new Error('too few days: ' + days.length);
  days.forEach((r, i) => { if (i && ms(r[0]) - ms(days[i - 1][0]) !== DAY) throw new Error('days out of order at ' + r[0]); if (![1, 2].every(k => r[k] === null || (typeof r[k] === 'number' && Math.abs(r[k]) < 0.05))) throw new Error('figures out of range on ' + r[0]); });
}
async function main() {
  const old = fs.existsSync(OUT) ? JSON.parse(fs.readFileSync(OUT, 'utf8')) : null, had = new Map((old?.days || []).map(r => [r[0], r])), last = old?.days?.at(-1)?.[0];
  const end = Math.floor(Date.now() / DAY) * DAY - DAY, want = Array.from({ length: KEEP }, (_, i) => iso(end - (KEEP - 1 - i) * DAY));
  let days;
  try {
    const todo = want.filter(d => !had.has(d)), got = new Map();
    await Promise.all(Array.from({ length: 12 }, async () => { while (todo.length) { const d = todo.shift(); got.set(d, await Promise.all(SYMS.map(s => readDay(s, d)))); } }));
    const row = d => had.get(d) || [d, ...got.get(d)];
    let n = want.length; while (n && row(want[n - 1]).slice(1).some(v => v === undefined)) n--;      // the newest days aren't published yet
    days = want.slice(0, n).map(row).map(([d, ...v]) => [d, ...v.map(x => x ?? null)]); check(days);
    if (last && days.at(-1)[0] < last) throw new Error('older than the saved file');
  } catch (e) {
    console.log('Not updated: ' + e.message); process.exitCode = last && Date.now() - ms(last) < 4 * DAY ? 0 : 1; return;   // a miss is retried by the next run; only a real gap is reported as a failure
  }
  if (last === days.at(-1)[0]) { console.log('No new figures. Latest day: ' + last); process.exitCode = Date.now() - ms(last) < 4 * DAY ? 0 : 1; return; }
  fs.writeFileSync(OUT, `{"source":"Binance public archive: premiumIndexKlines 1h, BTCUSDT and ETHUSDT perps","updated":"${new Date().toISOString()}","columns":["day_utc","btc_premium_avg","eth_premium_avg"],\n"days":[\n${days.map(r => JSON.stringify(r)).join(',\n')}\n]}\n`);
  console.log(`Saved ${days.length} days to ${days.at(-1)[0]}`);
}
module.exports = { unzip, dayMean, check };
if (require.main === module) main();
