# Perp cockpit

A read-only page to open before a perpetual futures trade. No API keys, no orders.

- **Plan, setup analysis:** ATR on 15m/1h/4h/1d, stop zones (1, 1.5, 2 ATR and just past recent swing or prior-day levels), target zones (swing highs and lows, prior day and week high and low, round numbers) in R, a candle chart with your levels, and an 8-point pre-trade checklist. Every zone and check opens to show the inputs, formula, rule and data time behind it. Candles from Bybit, OKX as fallback.
- **Plan, sizing:** position size from entry, stop and risk; margin; liquidation price from Bybit's published formula (isolated) or a single-position cross estimate; stop-to-liquidation distance; 1R/2R/3R targets.
- **Carry:** live funding on Bybit, OKX, Bitget, Deribit and Binance, and what holding your position for a day or a week costs or pays.
- **Positioning:** open interest and its 24h change, funding against its 7-day average, perp premium to index, account long/short ratio.
- **Journal:** trades saved in your browser (localStorage), win rate, average R, P&L, CSV export and import.

Bybit is the primary venue: maintenance margin comes from its public risk-limit tiers, and its stock perps appear in the symbol list. All data is read from public endpoints in your browser. Liquidation prices are estimates; the exchange's position tab is the final word. For information only, not investment advice.

`snapshot.json` is a saved BTC snapshot from OKX, used only when no live data can load (for example in a Claude preview).

Tests: `node test.js` (maths), `node test-dom.js` (page in jsdom with mocked exchange answers; needs jsdom).
