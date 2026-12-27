# Perp cockpit

A read-only page to open before a perpetual futures trade. No API keys, no orders.

**Layout.** The Plan tab is a trade ticket (side, entry, stop, target, risk), then the answer: the verdict, loss and gain drawn to the same scale with a mark at your minimum, size, margin, liquidation, and the one or two things to fix. Levels next to Stop and Target opens the suggested prices with the chart inside the ticket. Settings you rarely change sit in one line under the ticket. Everything else is a closed row under Behind the answer, and every result still opens its working.

- **Plan, asymmetry after costs:** what a win pays against what a stop-out costs once fees (at each exit price) and funding over your hold are in, checked against a minimum reward to risk you set (default 3 to 1). Next to it: the win rate you need, the win rate chance alone gives, a table showing that a farther target is no edge by itself, losing runs against your account, and all-out against part-off exits.
- **Plan, setup analysis:** ATR on 15m/1h/4h/1d; stop zones (2 ATR first on 15m and 1h, then 1 and 1.5 ATR and just past levels at least 1 ATR away), each led by its cost and with the price where it starts to pay your minimum; target zones from swing, daily and weekly highs and lows, prior day and week, and round numbers, grouped by what they pay after costs and whether they are reachable in your hold; a candle chart; and a 10-point pre-trade checklist. Every zone and check opens to show the inputs, formula, rule and data time behind it. Candles from Bybit, OKX as fallback.
- **Plan, sizing:** position size so that a stop-out, fees included, costs the risk you typed; margin; liquidation price from Bybit's published formula (isolated) or a single-position cross estimate; stop-to-liquidation distance; take-profit levels.
- **Plan, US liquidity:** one line under the answer says whether US net liquidity is rising or falling and whether that is with or against your side. It opens to the figures, their dates, the workings and the caveat. It is information only: it never passes or fails a trade.
- **Plan, crowding (BTC and ETH only):** one line says whether your side is the crowded one, how this week's perp premium ranks against the past year, which exchange that comes from and the last day it covers. It opens to both exchanges side by side, the workings and the caveat. Information only, like liquidity.
- **Funding:** live funding on Bybit, OKX, Bitget, Deribit and Binance, and what holding your position for a day or a week costs or pays.
- **Market:** open interest and its 24h change, funding against its 7-day average, perp premium to index, account long/short ratio.
- **Journal:** trades saved in your browser (localStorage), with their target, win rate, average R after costs, P&L, CSV export and import. The checklist only judges a target by closed trades aimed about as far, and only from 20 of them.

Each logged trade also keeps the liquidity reading that applied on its date, in the CSV too. Trades logged before this have none and still work. The Journal compares trades with and against liquidity once each side has 20 closed.

BTC and ETH trades keep their crowding rank, exchange and date the same way, with the second exchange's rank beside it when it had loaded, and the Journal compares crowded with not crowded from 20 closed on each side. When the figures are missing or more than a day behind, nothing is saved.

Bybit is the primary venue: maintenance margin comes from its public risk-limit tiers, and its stock perps appear in the symbol list. All data is read from public endpoints in your browser. Liquidation prices are estimates; the exchange's position tab is the final word. For information only, not investment advice.

`snapshot.json` is a saved BTC snapshot from OKX, used only when no live data can load (for example in a Claude preview).

## What the backtest changed (Dec 25, 2026)

The rules were tested on random entries, long and short, on Binance BTC and ETH perps (1-minute bars, July 2020 to November 2026, 0.055% a side, real funding). They won about as often as chance, so costs decided the result. This says nothing about your own entries.

- **Cost of the stop comes first.** Costs above 10% of the risk are a caution, above 20% a fail and the verdict. Average loss per 100 risked at 3 to 1: about 5 with costs up to 10%, 9 at 10 to 20%, 17 at 20 to 35%.
- **2 ATR is suggested first on 15m and 1h**, where it lost less than 1 ATR in both 2020 to 2023 and 2024 to 2026. Level stops closer than 1 ATR are not suggested.
- **The minimum of 3 to 1 is a preference.** On 1h with a 1.5 ATR stop, random entries won 22% and needed 25%.
- **Levels are landmarks.** They did no better than random prices as stops or turning points, so they no longer pass or fail a trade.
- **Hold follows the chart** when left blank: 12h on 15m, 36h on 1h, 96h on 4h, about how long winning 3 to 1 trades took.
- **A suggested stop past liquidation says what leverage fits.**

## US liquidity

Net liquidity = Fed total assets - Treasury cash - overnight reverse repo, read once a week (Saturday 00:00 UTC, that week's Wednesday figures, Thursday for reverse repo) and compared with 8 weeks earlier. This is the rule that was backtested, and it is not a proven edge.

FRED can't be read from a web page, so `.github/workflows/liquidity.yml` runs `tools/update-liquidity.js` on GitHub after each Fed release and saves `liquidity.json` here when the figures change. No key is needed. The page always shows the date of its figures. If a week is missing it says newer ones are due, and after two missing weeks it stops giving a direction. To refresh by hand: Actions, Liquidity figures, Run workflow.

## Crowding

The perp's premium over spot (the exchange's own premium index): hourly closes averaged by UTC day, then over the last 7 full days, ranked among the last 365 daily readings as known at 00:00 UTC. A long is crowded in the top third, a short in the bottom third. This is the rule that was tested on 266 multi-day breakout trades (BTC and ETH, 2020 to 2026, after costs): crowded ones lost 13 per 100 risked, the rest made 34. That has a 9% chance of being luck against a pass mark of 1%, 2026 went the other way on 11 trades, and about half the gap also showed on random entries. It is not a proven edge, and stock perps were not tested.

- **Bybit first.** The page reads `/v5/market/premium-index-price-kline` itself: about 10 calls per coin the first time, one a day after that. Only daily averages are kept in the browser.
- **Binance second.** The test used Binance prices. `.github/workflows/crowding.yml` runs `tools/update-crowding.js` each day, which reads Binance's public archive, checks each file's checksum and saves `crowding.json`. No key is needed. Binance publishes a day about 8 to 11 hours after it ends, so this copy can be a day behind; in the test a day-old reading agreed 9 times in 10. After two missing days there is no reading.
- The two exchanges can disagree, because the premium moves in a narrow band. The page says so when they do.

## Assumptions worth knowing

- Reach: the expected high-to-low range over a hold is daily ATR x sqrt(hours / 24). A one-way run averages half of that.
- Odds by chance come from a random walk with no drift, scaled so its average range matches that figure. Markets trend, gap and have fatter tails.
- Funding you would pay counts as a cost; funding you would receive does not count. Slippage is not included.
- Losing runs assume independent trades, over 50 trades, at the break-even win rate until your journal has enough similar trades.

Tests: `node test.js` (maths), `node test-dom.js` (page in jsdom with mocked exchange answers; needs jsdom).

When calc.js or app.js changes, raise the `?v=` number on both script tags in index.html, so a phone never mixes an old page with a new script.
