// Writes liquidity.json: weekly Fed total assets, Treasury cash and overnight reverse repo from FRED's public CSV links (no key).
// node tools/update-liquidity.js            fetch from FRED
// node tools/update-liquidity.js --from DIR read WALCL.csv, WTREGEN.csv and RRPONTSYD.csv from a folder instead
// One row a week: [Wednesday, Fed assets $m, Treasury account $m (week average), reverse repo $bn on Thursday, date of that reverse repo figure].
// The file changes only when the figures do. Nothing is filled in or estimated.
const fs = require('fs'), path = require('path');
const OUT = path.join(__dirname, '..', 'liquidity.json'), DAY = 864e5, KEEP = 110;
const iso = t => new Date(t).toISOString().slice(0, 10), ms = d => Date.parse(d + 'T00:00:00Z');

function parse(csv, id) {
  const rows = csv.trim().split(/\r?\n/).slice(1).map(l => l.split(',')).filter(r => /^\d{4}-\d\d-\d\d$/.test(r[0]) && r[1] !== '' && r[1] !== '.' && isFinite(+r[1]));
  if (rows.length < 60) throw new Error(`${id}: only ${rows.length} rows, not the expected file`);
  return new Map(rows.map(r => [r[0], +r[1]]));
}
function build(fa, tga, rrp) {
  const weeks = [], rd = [...rrp.keys()].sort();
  for (const w of [...fa.keys()].filter(d => tga.has(d)).sort().slice(-KEEP)) {
    const thu = iso(ms(w) + DAY), d = rd.filter(x => x <= thu).pop();
    if (!d || ms(thu) - ms(d) > 5 * DAY) continue;                         // no reverse repo figure near that week: leave the week out
    weeks.push([w, fa.get(w), tga.get(w), rrp.get(d), d]);
  }
  return weeks;
}
function check(weeks) {
  if (weeks.length < 60) throw new Error('too few complete weeks: ' + weeks.length);
  for (const [w, a, t, r] of weeks) {
    if (new Date(ms(w)).getUTCDay() !== 3) throw new Error(w + ' is not a Wednesday');
    if (!(a > 3e6 && a < 2e7 && t > 0 && t < 4e6 && r >= 0 && r < 5e3)) throw new Error('figures out of range on ' + w + ', perhaps a change of units');
  }
}
async function get(id) {
  const since = iso(Date.now() - (KEEP + 6) * 7 * DAY); let err;
  for (let k = 0; k < 4; k++) {
    try {
      const r = await fetch(`https://fred.stlouisfed.org/graph/fredgraph.csv?id=${id}&cosd=${since}`, { headers: { 'User-Agent': 'Mozilla/5.0' }, signal: AbortSignal.timeout(30000) });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return parse(await r.text(), id);
    } catch (e) { err = e; await new Promise(z => setTimeout(z, 5000 * (k + 1))); }
  }
  throw new Error(`${id}: ${err.message}`);
}
async function main() {
  const k = process.argv.indexOf('--from'), ids = ['WALCL', 'WTREGEN', 'RRPONTSYD'];
  const old = fs.existsSync(OUT) ? JSON.parse(fs.readFileSync(OUT, 'utf8')) : null, last = old?.weeks?.at(-1)?.[0];
  let weeks;
  try {
    const s = []; for (const id of ids) s.push(k > 0 ? parse(fs.readFileSync(path.join(process.argv[k + 1], id + '.csv'), 'utf8'), id) : await get(id));
    weeks = build(...s); check(weeks);
    if (last && weeks.at(-1)[0] < last) throw new Error('older than the saved file');
  } catch (e) {
    console.log('Not updated: ' + e.message);
    const age = last ? (Date.now() - ms(last)) / DAY : Infinity;            // a miss is retried by the next run; only a real gap is reported as a failure
    process.exitCode = age > 14 ? 1 : 0; return;
  }
  if (old && JSON.stringify(old.weeks) === JSON.stringify(weeks)) { console.log('No new figures. Latest week: ' + last); return; }
  fs.writeFileSync(OUT, `{"source":"FRED: WALCL, WTREGEN, RRPONTSYD","updated":"${new Date().toISOString()}","columns":["week_wednesday","fed_assets_musd","treasury_account_musd","reverse_repo_busd","reverse_repo_date"],\n"weeks":[\n${weeks.map(w => JSON.stringify(w)).join(',\n')}\n]}\n`);
  console.log(`Saved ${weeks.length} weeks to ${weeks.at(-1)[0]}`);
}
module.exports = { parse, build, check };
if (require.main === module) main();
