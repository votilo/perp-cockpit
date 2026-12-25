# Perp cockpit

A read-only page to open before a perpetual futures trade. No API keys, no orders.

**Layout.** The Plan tab is a trade ticket (side, entry, stop, target, risk), then the answer: the verdict, loss and gain drawn to the same scale with a mark at your minimum, size, margin, liquidation, and the one or two things to fix. Levels next to Stop and Target opens the suggested prices with the chart inside the ticket. Settings you rarely change sit in one line under the ticket. Everything else is a closed row under Behind the answer, and every result still opens its working.

- **Plan, asymmetry after costs:** what a win pays against what a stop-out costs once fees (at each exit price) and funding over your hold are in, checked against a minimum reward to risk you set (default 3 to 1). Next to it: the win rate you need, the win rate chance alone gives, a table showing that a farther target is no edge by itself, losing runs against your account, and all-out against part-off exits.
- **Plan, setup analysis:** ATR on 15m/1h/4h/1d; stop zones (1, 1.5, 2 ATR and just past recent levels), each with its cost and the price where it starts to pay your minimum; target zones from swing, daily and weekly highs and lows, prior day and week, and round numbers, grouped by what they pay after costs and whether they are reachable in your hold; a candle chart; and a 10-point pre-trade checklist. Every zone and check opens to show the inputs, formula, rule and data time behind it. Candles from Bybit, OKX as fallback.
- **Plan, sizing:** position size so that a stop-out, fees included, costs the risk you typed; margin; liquidation price from Bybit's published formula (isolated) or a single-position cross estimate; stop-to-liquidation distance; take-profit levels.
- **Funding:** live funding on Bybit, OKX, Bitget, Deribit and Binance, and what holding your position for a day or a week costs or pays.
- **Market:** open interest and its 24h change, funding against its 7-day average, perp premium to index, account long/short ratio.
- **Journal:** trades saved in your browser (localStorage), with their target, win rate, average R after costs, P&L, CSV export and import. The checklist only judges a target by closed trades aimed about as far, and only from 20 of them.

Bybit is the primary venue: maintenance margin comes from its public risk-limit tiers, and its stock perps appear in the symbol list. All data is read from public endpoints in your browser. Liquidation prices are estimates; the exchange's position tab is the final word. For information only, not investment advice.

`snapshot.json` is a saved BTC snapshot from OKX, used only when no live data can load (for example in a Claude preview).

## Assumptions worth knowing

- Reach: the expected high-to-low range over a hold is daily ATR x sqrt(hours / 24). A one-way run averages half of that.
- Odds by chance come from a random walk with no drift, scaled so its average range matches that figure. Markets trend, gap and have fatter tails.
- Funding you would pay counts as a cost; funding you would receive does not count. Slippage is not included.
- Losing runs assume independent trades, over 50 trades, at the break-even win rate until your journal has enough similar trades.

Tests: `node test.js` (maths), `node test-dom.js` (page in jsdom with mocked exchange answers; needs jsdom).
