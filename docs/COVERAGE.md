# Cobertura de dados por exchange (medida ao vivo, 2026-11-02)

Cada célula foi **testada contra a exchange real** (`test/live/04-exchanges.test.ts` e `test/live/05-categories.test.ts`, sem chaves).
"—" = a exchange não expõe o dado via CCXT (o pedido é recusado com erro claro, não falha em silêncio).

| | Binance | Coinbase | Kraken | Bybit | OKX | KuCoin | Hyperliquid* | Bitget* |
|---|---|---|---|---|---|---|---|---|
| Catálogo completo de ativos | 4714 | 1027¹ | 1464 | 3532 | 4297 | 1694 | 861 | 4517 |
| Mercados | spot, perp, fut | spot | spot | spot, perp, fut | spot, perp, fut | spot, perp, fut | spot, perp | spot, perp |
| Velas históricas (REST, paginadas) | ✓ | ✓ (300/pág.) | ✓ **máx. 720** | ✓ | ✓ (300/pág.) | ✓ (fut: 200/pág., sem minutos vazios) | ✓ | ✓ |
| Velas em tempo real | WS | trades→vela² | WS | WS | WS | WS | WS | WS |
| Vela fechada confirmada por REST (= API crua) | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| Transações em tempo real | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| Lado agressor validado | ✓ | ✗³ | ✗³ | ✓ | ✓ | ✗³ | ✗³ | ✗⁴ |
| Livro L2 em tempo real | ✓ | ✓ | ✓ (25) | ✓ (50) | ✓ | ✓ (≤100) | ✓ | ✓ |
| Open interest (REST periódico) | ✓ | — | — | ✓ | ✓ | ✓ (fut) | ✓ | ✓ |
| Funding + próximo funding | ✓ | — | — | ✓ | ✓ | ✓ | ✓ | ✓ |
| Mark price | WS | — | — | REST⁵ | WS | WS | REST⁵ | REST |
| Index price | ✓ | — | — | ✓⁵ | — | ✓ | ✓⁵ | ✓ |
| Liquidações (parciais) | ✓ | — | — | ✓ | ✓ (emulado) | — | — | — |
| Histórico de OI / funding | ✓ / ✓ | — | — | ✓ / ✓ | ✓ / ✓ | ✓ / ✓ | n/t | n/t |
| Histórico de rácio long/short | ✓ | — | — | ✓ | ✓ | n/t | n/t | n/t |

\* extras (fora das seis principais). ¹ inclui produtos de derivados da Coinbase; só o spot está ativo. ² a Coinbase não tem
`watchOHLCV`: as velas são construídas de `watchTrades` e confirmadas por REST ao fecharem.
⁵ Mark/index vêm do pedido REST de funding (não há WebSocket de mark nestas exchanges). n/t = não testado (o CCXT pode oferecê-lo; não está validado aqui).
³ Medido: inconclusivo ou incoerente — o lado fica **ausente** (nunca adivinhado). ⁴ Resultado bom mas com poucas amostras.

## Limitações que exigem adaptadores nativos (não são falhas)
- Incrementais brutos do livro, sequência exposta e *heatmap* histórico: o CCXT mantém o livro internamente e só entrega instantâneos.
- Volume taker/delta por vela, nº de negócios e flag de fecho `x` das velas (a Binance envia-os; o CCXT descarta-os).
- Kraken: mais de 720 velas por timeframe exigiria reconstruir velas a partir do histórico de transações.
- Liquidações: cobertura parcial por desenho (Binance: no máximo 1 por segundo e símbolo); nunca somar como total de mercado.
- Index price: a OKX não o entrega pelos métodos usados (o stream de mark só traz o mark).
