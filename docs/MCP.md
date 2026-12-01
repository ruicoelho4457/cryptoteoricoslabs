# MCP: Claude Code e Codex a usar a app

A app expõe um servidor MCP no próprio processo: **`http://127.0.0.1:8788/mcp`** (Streamable HTTP, sem sessão). O Claude Code e o Codex ligam-se
ao mesmo processo que serve a interface, por isso partilham coletores, cache e ligações às exchanges. **A app tem de estar a correr** (`npm run start`).

## Ligar (uma vez)
```bash
claude mcp add --scope user --transport http crypto-teoricos-labs http://127.0.0.1:8788/mcp
codex mcp add crypto-teoricos-labs --url http://127.0.0.1:8788/mcp
```
Verificar: `claude mcp list` (deve mostrar ✔ Connected) e `codex mcp list`. Remover: `claude mcp remove crypto-teoricos-labs` / `codex mcp remove crypto-teoricos-labs`.
Outra porta: `CTL_PORT=8790 npm run start` e usar essa porta nos comandos. Desligar o MCP: `CTL_MCP=0`.

## Ferramentas (23)
| Grupo | Ferramenta | Para quê |
|---|---|---|
| Análise | `get_order_flow` | painel de fluxo por vela (Volume, Delta, CVD, Liq Δ) em moeda de cotação; `null` = desconhecido; ver `docs/ORDER_FLOW.md` |
| Análise | `get_obfvg` | indicador OB/FVG v14.7.4-R (porte do Pine do utilizador): sinais SUPER/REV/CONT com entrada, SL, TP, resultado A/B, painel de estado, eficácia e carteira de lotes; `export: bars_csv\|signals_csv` grava em `exportDir`. Calcula no servidor sobre o histórico pedido (`history` 1000/5000/20000/max; o 1.º cálculo em `max` pode demorar minutos) |
| Análise | `get_strategy` | backtest das estratégias do utilizador (`galaxylevel_r24`, `obfvg_saidas`) com o emulador de ordens do TradingView (ordens ao fecho, execução na abertura seguinte, comissão e derrapagem): resumo, operações, posição aberta, ordens pendentes e CSV da janela de dados; só simulação, nada é enviado |
| Análise | `simulate_portfolio` | back-test de UMA estratégia (galaxylevel_r24 ou obfvg_saidas; `timeframe`) numa LISTA de ativos com um só saldo: várias posições ao mesmo tempo, equity da carteira para dimensionar (o lucro realizado conta), entradas sem saldo recusadas e registadas, limites opcionais; só simulação |
| Análise | `get_indicator` | indicadores técnicos (Supertrend, SMC, UT Bot, EMA, RSI divergence) calculados com o mesmo motor do gráfico; parâmetros validados, `list_indicators` devolve o catálogo |
| Descoberta | `get_tickers` | estatísticas 24h de um mercado inteiro (maiores movimentos, mais negociados); filtro opcional `quote` (USDT, USDC, EUR…) e lista das cotações existentes em `quotes` |
| | `app_overview` | começar aqui: exchanges, mercados, coletores, convenções, lista de ferramentas |
| | `get_data_semantics` | dicionário de dados e limitações (`docs/DATA_SEMANTICS.md`) |
| | `get_capabilities` | o que cada exchange oferece (REST/WS), timeframes, limites medidos |
| | `search_instruments` | catálogo completo de ativos → chaves de instrumento (sem `exchange`, pesquisa em todas) |
| Histórico | `get_candles` | velas OHLCV (≤1000 linhas) + resumo estatístico |
| | `get_derivatives_history` | open interest / funding / long-short vindos da exchange |
| | `get_stored_trades`, `get_derivatives_samples` | o que a própria app gravou |
| | **`export_dataset`** | grava CSV/JSONL local (até 100 000 velas) para análise com pandas/duckdb |
| Tempo real | `snapshot_orderbook`, `watch_orderbook` | livro L2 e estatísticas (spread, desequilíbrio, liquidez por bps) |
| | `watch_trades` | N segundos de transações agregadas (VWAP, delta onde validado, maiores negócios) |
| | `watch_derivatives`, `watch_liquidations` | mark/index/funding/OI e liquidações (cobertura parcial) |
| Gravação | `list_collectors`, `pin_collector`, `unpin_collector` | deixar a app a gravar trades/derivados para analisar depois |

Exemplos de pedidos: "compara o spread e o desequilíbrio do livro de BTC na Binance, Kraken e Coinbase durante 20 s", "exporta 30 000 velas de 5m de
ETH perpétuo na Bybit e calcula a volatilidade realizada por hora", "grava trades e derivados de SOL na OKX e amanhã analisa o fluxo".

## Como é feito (e como estender)
- `src/mcp/tools/*.ts` — uma ferramenta por `defineTool(...)`; `src/mcp/tools/index.ts` lista-as; `src/mcp/server.ts` serve-as; `src/mcp/aggregate.ts` tem as
  agregações puras. As ferramentas chamam o `MarketDataService` diretamente (mesma fonte de verdade da API e da interface).
- **Regra**: toda a funcionalidade nova da app (indicadores, scanners, novos coletores, novas exchanges) passa a existir para os dois clientes acrescentando
  um ficheiro de ferramenta. O teste `test/unit/mcp.test.ts` falha se uma ferramenta tiver nome repetido, descrição fraca ou for de escrita sem estar declarada.
- Descrições em inglês (são lidas pelo modelo) e com unidades, limites e avisos. Resultados grandes (> 120 000 caracteres) são recusados com indicação para usar `export_dataset`.
- Ficheiros exportados vão para `data/exports/` (ou `CTL_EXPORT_DIR`), com um `.meta.json` ao lado. O Codex (sandbox só de leitura) e o Claude Code podem pedir
  permissão para ler fora da pasta de trabalho: aponta `CTL_EXPORT_DIR` para uma pasta que eles já vejam, se preferires.

## Segurança
Só dados públicos. Não existe nenhuma ferramenta de ordens, contas ou fundos (o teste de registo e `npm run audit:readonly` verificam). Duas ferramentas
(`pin_collector`, `unpin_collector`) alteram apenas a configuração local de gravação da própria app. O endpoint só aceita POST, Host local e, se existir, Origin local
(defesa contra *DNS rebinding*); a app só escuta em `127.0.0.1`.
