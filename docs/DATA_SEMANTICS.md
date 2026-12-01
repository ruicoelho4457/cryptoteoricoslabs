# Dicionário de dados e limitações (para analistas e agentes)

Este documento é devolvido pela ferramenta MCP `get_data_semantics`. Escrito em inglês porque é lido por modelos.

## Identificação e tempo
- **Instrument key**: `<exchange>:<spot|swap|future>:<ccxt symbol>`. `binance:spot:BTC/USDT` ≠ `binance:swap:BTC/USDT:USDT`
  (perpétuo linear) ≠ `binance:swap:BTC/USD:BTC` (perpétuo inverso). Get keys from `search_instruments`.
- **Timestamps**: milliseconds since epoch, UTC. A candle's `ts` is its OPEN time.
- **Exchanges**: binance, coinbase (spot only), kraken (spot only), bybit, okx, kucoin (spot + derivatives), hyperliquid, bitget.
  All data is public market data; there is no trading, account or fund access.

## Candles
- Columns: `ts, open, high, low, close, volume, closed, confirmed`.
- `closed=0` → candle still forming (values change). `closed=1, confirmed=0` → period ended but the exchange REST has not yet
  stabilised the final values (seconds after close). `closed=1, confirmed=1` → confirmed by two consistent REST reads (or old history).
  For exact work use confirmed candles only.
- **Gaps are real**: periods without trades are absent on some exchanges (KuCoin futures, illiquid spot pairs). They are reported in `gaps`
  and never interpolated. Do not assume a fixed row count per time span.
- **Volume** is in base-asset units for spot and linear perpetuals (measured on all exchanges) and for Binance inverse/futures.
  `volumeUnit="unknown"` means not measured (e.g. KuCoin futures contract lots, dated futures on Bybit/OKX/Bitget): do not convert.
- **History limits**: Kraken serves only the 720 most recent candles per timeframe. Coinbase/OKX return 300 per request, KuCoin futures 200
  (the app paginates). Coinbase has no candle WebSocket: live candles are built from trades (`origin=derived`) and confirmed by REST.
- Timeframes differ per exchange (Binance has 1s; Coinbase has no 3m/4h/1w; Kraken has 2w). Use `get_capabilities`. Weekly/monthly
  candle anchors differ by exchange.

## Trades
- Only live (WebSocket) trades exist; the app has no trade history backfill. Persisted trades exist only after `pin_collector kind=trades persist=true`.
- `side` is the **taker (aggressor) side** only on binance, bybit and okx (measured). Elsewhere it is null: do not infer delta/CVD there.
- Trade `amount` is in base units except on exchanges/instruments with `volumeUnit="unknown"` (contract lots).

## 24h tickers
- `get_tickers` / `/api/exchanges/:id/tickers`: REST `fetchTickers` of a whole market type, cached 10 s (stale-while-revalidate). `changePct` is the exchange's 24h change (or computed from open/previous close);
  `volumeUsd` is an APPROXIMATE USD volume used only for ranking (quote volume converted when the quote is a stable/USD or a `<quote>/USDT` pair exists; OKX perpetuals are estimated from base volume x contract size).
  Stable/stable pairs (e.g. USDC/USDT) are ranked last. Bitget spot lists tokenized assets whose reported volumes are implausible at the source.

## Order book
- Live L2 snapshots of the best N levels per side (`CTL_BOOK_DEPTH`, default 20; Kraken 25; Bybit subscription 50; KuCoin up to ~100). Snapshots are
  throttled (`CTL_BOOK_INTERVAL_MS`, default 250 ms) and never repeated. Crossed books are never published.
- The exchange's raw incremental updates are not exposed (the CCXT library maintains the book). Historical order book is not stored.
- `withinBps` liquidity figures are only meaningful when `reachBps` covers that distance.

## Derivatives (perpetuals/futures only)
- Open interest, funding rate and next funding time come by REST (every `CTL_DERIVATIVES_POLL_MS`, default 10 s). Mark price (and index on
  Binance/KuCoin) updates ~1/s by WebSocket on binance, okx and kucoin; on bybit, hyperliquid and bitget mark/index come from REST.
  OKX does not provide index price. Coinbase and Kraken have no derivatives here.
- Funding rate is per funding period (usually 8 h; some exchanges 1 h/4 h), as a fraction (0.0001 = 0.01 %).
- History: `get_derivatives_history` reads open interest / funding / long-short ratio from the exchange where offered (binance, bybit, okx;
  kucoin: open interest and funding). The app also records its own samples when a derivatives collector is pinned with persist.

## Liquidations
- binance, bybit, okx (OKX emulated by CCXT) only. **Partial by design** (Binance: at most 1 event per second per symbol). Never sum as total market liquidations.
  `orderSide` is the side of the liquidation ORDER: `sell` = a long position was liquidated (forced sell), `buy` = a short was liquidated (forced buy). Bybit sends the POSITION side, which is inverted when normalizing (measured live: same second, same price drop — Binance `S: SELL`, OKX `side: sell / posSide: long`, Bybit `S: Buy`). `amount` is in base currency (OKX contracts × the catalog contract size); `quoteValue` is the notional (inverse contracts: contracts × contract size, in USD).

## Reliability notes
- Each collector reports a state: live, stale (silent), recovering (reconnecting with backoff and REST backfill), stopped. Live tools return it as `collector.state`.
- Rate limits: the app uses the exchanges' public endpoints with CCXT rate limiting and retries on HTTP 429. Large exports are paginated and can take minutes.
- All numbers are IEEE-754 doubles as delivered by CCXT (no arbitrary-precision decimals).

## Analysis workflow that works well
1. `app_overview` → `get_capabilities` → `search_instruments`.
2. Bulk history: `export_dataset` (CSV) and load it in your own tooling. Quick looks: `get_candles` (≤ 1000 rows) with its `summary`.
3. Live questions (flow, spread, imbalance, liquidations): `watch_*` for 10–60 s.
4. Want data to accumulate for later? `pin_collector` (trades / derivatives with persist) then `export_dataset`.
